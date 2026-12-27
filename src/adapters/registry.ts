/**
 * Adapter registry.  Importing an adapter module also registers its tool and
 * event maps (module top-level `registerToolMap` / `registerEventMap` calls),
 * so importing this registry is enough to initialise every map.
 */

import * as path from 'node:path';
import { HARNESS_IDS, type Adapter, type ArtifactKind, type Bundle, type Diagnostic, type HarnessId, type Hook, type PlannedFile } from '../ir/types.js';
import { claudeCodeAdapter } from './claude-code.js';
import { opencodeAdapter } from './opencode.js';
import { agentsMdAdapter } from './agents-md.js';
import { codexAdapter } from './codex.js';
import { geminiCliAdapter } from './gemini-cli.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';
import { grokAdapter } from './grok.js';
import { windsurfAdapter } from './windsurf.js';
import { clineAdapter } from './cline.js';
import { kiroAdapter } from './kiro.js';
import { rooCodeAdapter } from './roo-code.js';
import { zedAdapter } from './zed.js';
import { aiderAdapter } from './aider.js';
import { renameServerReferences } from '../config.js';
import { claimName, diag, hookItemName, isPlainObject, normalizeMcpPart, renamedDiagnostic, switchedOffIn, wantKind, withCommandLine } from './common.js';
import { harnessVariableDiagnostics } from './harness-variables.js';
import { portablePermissions, WEAKENED } from './permission-rules.js';
import { DOCUMENTED_EVENTS } from '../ir/events.js';
import { parseRuleString } from '../ir/tools.js';
import { statSafe, withSourceReads } from '../util/fs.js';
import { isPrivateFile, COPILOT_IMPORT_FILES, moveImports } from '../util/imports.js';

const registry = new Map<HarnessId, Adapter>();

/**
 * Take out the hooks on events that only the source harness has.  Adapters
 * write `other:<name>` back as `<name>`, which in another harness would be a
 * hook that never runs, without a word about it.
 */
function withoutForeignEvents(
  target: Adapter,
  bundle: Bundle,
  kinds: ArtifactKind[],
): { bundle: Bundle; diagnostics: Diagnostic[] } {
  const documented = DOCUMENTED_EVENTS[target.id];
  if (!documented || bundle.source === target.id || !wantKind(kinds, 'hooks')) return { bundle, diagnostics: [] };
  const diagnostics: Diagnostic[] = [];
  const hooks = bundle.hooks.filter((hook) => {
    const name = /^other:(.*)$/s.exec(hook.event)?.[1];
    if (name === undefined || documented.includes(name)) return true;
    const similar = documented.find((event) => event.toLowerCase() === name.toLowerCase());
    const hint = similar === undefined ? '' : ` (its '${similar}' event may be what you want)`;
    const message = `${target.displayName} has no '${name}' event, so the hook would never run; dropped${hint}`;
    diagnostics.push(diag('warn', 'dropped', 'hooks', message, hookItemName(hook)));
    return false;
  });
  return { bundle: diagnostics.length > 0 ? { ...bundle, hooks } : bundle, diagnostics };
}

/** User settings that Windows keeps outside `~/.config` (docs/research-final/zed.md:35, windsurf.md:387). */
const WINDOWS_USER_DIRS: Partial<Record<HarnessId, { posix: string; windows: string }>> = {
  zed: { posix: '.config/zed', windows: '%APPDATA%\\Zed' },
  windsurf: { posix: '.config/devin', windows: '%APPDATA%\\devin' },
};

/** On Windows, say that the user files are read from and written to another folder than the tool uses. */
function userDirDiagnostics(adapter: Adapter, kinds: ArtifactKind[], applies: (dir: string) => boolean): Diagnostic[] {
  const dirs = WINDOWS_USER_DIRS[adapter.id];
  if (!dirs || process.platform !== 'win32' || !applies(dirs.posix)) return [];
  const message = `On Windows ${adapter.displayName} keeps its user files in ${dirs.windows}, but harness-bridge only knows ~/${dirs.posix}; copy the files by hand`;
  return [diag('warn', 'unverified', kinds[0] ?? 'instructions', message)];
}

/**
 * Two files can get the same normalized name (`a/b.md` and `a-b.md`, or any two
 * names in Chinese).  Targets name files after it, so one would replace the other.
 */
function separateNames(bundle: Bundle): void {
  for (const kind of ['rules', 'skills', 'commands', 'agents'] as const) {
    const taken = new Map<string, string>();
    for (const [i, item] of bundle[kind].entries()) {
      const { name } = item;
      item.name = claimName(taken, name, String(i));
      if (item.name === name) continue;
      bundle.diagnostics.push(renamedDiagnostic(kind, name, item.name, item.sourcePath));
      // The harness itself keeps the folder of a skill.
      const own = item.extra?.[bundle.source] ?? {};
      const folder = path.posix.basename(path.posix.dirname(item.sourcePath ?? ''));
      if (kind === 'skills' && own.dirName === undefined && !['', 'skills'].includes(folder)) item.extra = { ...item.extra, [bundle.source]: { ...own, dirName: folder } };
    }
  }
  // A skill without a folder gets one named after it, which can be the folder of another skill.
  const folders = new Map<string, string>();
  const hasFolder = (skill: Bundle['skills'][number]): boolean => skill.extra?.[bundle.source]?.dirName !== undefined;
  for (const skill of [...bundle.skills.filter(hasFolder), ...bundle.skills.filter((other) => !hasFolder(other))]) {
    const own = skill.extra?.[bundle.source] ?? {};
    const folder = typeof own.dirName === 'string' ? own.dirName : skill.name;
    const unique = claimName(folders, folder, skill.name);
    if (unique === folder) continue;
    skill.extra = { ...skill.extra, [bundle.source]: { ...own, dirName: unique } };
    bundle.diagnostics.push(diag('warn', 'lossy', 'skills', `The folder '${folder}' already belongs to another skill; the one from ${skill.sourcePath ?? skill.name} goes to '${unique}' in ${bundle.source}`, skill.name, 'name'));
  }
}

/**
 * Rules spell the server `my.server` as `my_server` in some harnesses.  Use its
 * real name, which others need; the adapters that want the other one make it.
 */
function resolveServerNames(bundle: Bundle): void {
  const names = new Set(bundle.mcpServers.map((server) => server.name));
  const real = [...names].filter((name) => !names.has(normalizeMcpPart(name))).map((name) => [normalizeMcpPart(name), name] as const);
  const isUnique = (part: string): boolean => real.filter(([other]) => other === part).length === 1;
  renameServerReferences(bundle, new Map(real.filter(([part]) => isUnique(part))));
}

/** Remember which supporting files of a skill can be run; the adapters only read their content. */
async function readExecutableBits(root: string, bundle: Bundle): Promise<void> {
  for (const skill of bundle.skills) {
    if (skill.sourcePath === undefined) continue;
    for (const file of skill.files) {
      const st = await statSafe(path.join(root, path.posix.dirname(skill.sourcePath), file.path));
      if (st?.isFile() && (Number(st.mode) & 0o100) !== 0) file.executable = true;
    }
  }
}

/** Set the mode of the planned files that are executable files of a skill. */
function writeExecutableBits(bundle: Bundle, files: PlannedFile[]): void {
  const executable = new Set(bundle.skills.flatMap((skill) => skill.files.filter((file) => file.executable).map((file) => file.content)));
  for (const file of files) if (typeof file.content !== 'string' && executable.has(file.content)) file.mode ??= 0o755;
}

/** In Claude Code a pattern in `disallowedTools` removes the whole tool (claude-code.md:390); elsewhere it would only limit it. */
function withWholeDisallowedTools(target: HarnessId, bundle: Bundle): Bundle {
  if (bundle.source !== 'claude-code' || target === 'claude-code' || !bundle.agents.some((agent) => agent.disallowedTools)) return bundle;
  const agents = bundle.agents.map((agent) =>
    agent.disallowedTools ? { ...agent, disallowedTools: [...new Set(agent.disallowedTools.map((tool) => parseRuleString(tool).tool))] } : agent);
  return { ...bundle, agents };
}

/** Harnesses that document `*` for all tools of an agent; elsewhere no list says the same. */
const ALL_TOOLS_WILDCARD = new Set<HarnessId>(['copilot', 'gemini-cli', 'kiro']);

function withAllTools(target: HarnessId, bundle: Bundle): Bundle {
  if (bundle.source === target || ALL_TOOLS_WILDCARD.has(target) || !bundle.agents.some((agent) => agent.tools?.includes('*'))) return bundle;
  return { ...bundle, agents: bundle.agents.map((agent) => (agent.tools?.includes('*') ? { ...agent, tools: undefined } : agent)) };
}

/** Hooks that are switched off would run in a harness without that switch, as disabled MCP servers would. */
function withoutDisabledHooks(target: HarnessId, bundle: Bundle, kinds: ArtifactKind[]): { bundle: Bundle; diagnostics: Diagnostic[] } {
  if (bundle.source === target || !wantKind(kinds, 'hooks')) return { bundle, diagnostics: [] };
  const diagnostics: Diagnostic[] = [];
  const hooks = bundle.hooks.filter((hook) => {
    const place = switchedOffIn(bundle, hook);
    if (place === undefined) return true;
    diagnostics.push(diag('warn', 'dropped', 'hooks', `Hook is switched off in ${place}; left out so that it does not run in ${target}`, hookItemName(hook)));
    return false;
  });
  return { bundle: diagnostics.length > 0 ? { ...bundle, hooks } : bundle, diagnostics };
}

/** Copilot hooks can have a command per system, or a program with a list of arguments; elsewhere there is one command line. */
function withOneCommand(target: HarnessId, bundle: Bundle, kinds: ArtifactKind[]): { bundle: Bundle; diagnostics: Diagnostic[] } {
  if (bundle.source !== 'copilot' || target === 'copilot' || !wantKind(kinds, 'hooks')) return { bundle, diagnostics: [] };
  const diagnostics: Diagnostic[] = [];
  const hooks = bundle.hooks.map((hook) => {
    const { commandKey, ...own } = hook.extra?.copilot ?? {};
    if (typeof commandKey !== 'string') return hook;
    delete own[commandKey];
    if (commandKey === 'exec') return withCommandLine(hook);
    {
      const shell = commandKey === 'powershell' ? 'PowerShell' : 'Bash';
      diagnostics.push(diag('warn', 'approximated', 'hooks', `The command of this hook is only for ${shell} in Copilot; ${target} runs it on every system`, hookItemName(hook), 'command'));
    }
    return { ...hook, extra: { ...hook.extra, copilot: own } };
  });
  return { bundle: { ...bundle, hooks }, diagnostics };
}

/** `CLAUDE.md` is often a copy of or a link to `AGENTS.md`; a harness that reads both must not give the text twice. */
function withoutRepeatedInstructions(target: HarnessId, bundle: Bundle, kinds: ArtifactKind[]): { bundle: Bundle; diagnostics: Diagnostic[] } {
  if (bundle.source === target || !wantKind(kinds, 'instructions')) return { bundle, diagnostics: [] };
  const seen = new Map<string, string>();
  const diagnostics: Diagnostic[] = [];
  const instructions = bundle.instructions.filter((item) => {
    const key = JSON.stringify([item.dir, item.scope, item.body.replaceAll('\r\n', '\n').trim()]);
    const first = seen.get(key);
    if (item.body.trim() === '' || first === undefined) {
      seen.set(key, item.sourcePath ?? item.name);
      return true;
    }
    diagnostics.push(diag('info', 'dropped', 'instructions', `${item.sourcePath ?? item.name} has the same text as ${first}; written once`, item.name));
    return false;
  });
  return { bundle: diagnostics.length > 0 ? { ...bundle, instructions } : bundle, diagnostics };
}

/** `CLAUDE.local.md` and `AGENTS.local.md` are for one person and usually not in Git; the files of the target are shared. */
function withoutPrivateInstructions(target: HarnessId, bundle: Bundle, kinds: ArtifactKind[]): { bundle: Bundle; diagnostics: Diagnostic[] } {
  if (bundle.source === target || !wantKind(kinds, 'instructions')) return { bundle, diagnostics: [] };
  const isPrivate = ({ sourcePath }: { sourcePath?: string }): boolean => isPrivateFile(sourcePath ?? '');
  const diagnostics = bundle.instructions
    .filter(isPrivate)
    .map((item) => diag('warn', 'dropped', 'instructions', `'${item.sourcePath}' is a private file and is left out, because the files written for ${target} are shared; copy what the others may see by hand`, item.name));
  return { bundle: diagnostics.length > 0 ? { ...bundle, instructions: bundle.instructions.filter((item) => !isPrivate(item)) } : bundle, diagnostics };
}

/** The targets expand `@path` themselves, relative to the file it is in, and can have that file in another folder. */
function withMovedImports(target: HarnessId, bundle: Bundle): Bundle {
  const folders: Partial<Record<HarnessId, string>> = { 'claude-code': '.claude', 'gemini-cli': '.gemini' };
  if (bundle.source === target || !(folders[bundle.source] || bundle.source === 'copilot') || !folders[target]) return bundle;
  const instructions = bundle.instructions.map((item) => {
    if (bundle.source === 'copilot' && !COPILOT_IMPORT_FILES.has(path.posix.basename(item.sourcePath ?? ''))) return item;
    const from = path.posix.dirname(item.sourcePath ?? 'x').replace(/^\.$/, '');
    const to = item.scope === 'user' ? folders[target]! : item.dir;
    return from === to ? item : { ...item, body: moveImports(item.body, from, to) };
  });
  return { ...bundle, instructions };
}

const LINK_KINDS: [folder: RegExp, kind: ArtifactKind][] = [
  [/\/(?:rules|steering|instructions)(?:\/|$)/i, 'rules'],
  [/\/skills?(?:\/|$)/i, 'skills'],
  [/\/(?:commands?|prompts|workflows)(?:\/|$)/i, 'commands'],
  [/\/agents?(?:\/|$)/, 'agents'],
  [/\/hooks(?:\/|$)/i, 'hooks'],
  [/\/policies(?:\/|$)/, 'permissions'],
];

/**
 * The links in harness folders that were passed over, and the files that lost
 * bytes.  Links may lead out of the project, so they are not followed.
 */
function readingDiagnostics(root: string, { links, notUtf8, refused }: { links: ReadonlySet<string>; notUtf8: ReadonlySet<string>; refused: ReadonlyMap<string, string> }): Diagnostic[] {
  const relative = (files: ReadonlySet<string>): string[] => [...files].map((file) => path.relative(root, file).split(path.sep).join('/')).sort();
  const kindOf = (rel: string): ArtifactKind => LINK_KINDS.find(([folder]) => folder.test(`/${rel}`))?.[1] ?? 'instructions';
  return [
    ...[...refused].map(([file, reason]) => {
      const rel = path.relative(root, file).split(path.sep).join('/');
      return diag('warn', 'dropped', kindOf(rel), `Skipped '${rel}' because ${reason}`, rel);
    }),
    ...relative(links)
      .filter((rel) => /^(?:\.|(?:Documents\/)?Cline\/)/.test(rel))
      .map((rel) => diag('warn', 'dropped', kindOf(rel), `'${rel}' is a symbolic link; links are not followed, so what it leads to is not converted`, rel)),
    ...relative(notUtf8).map((rel) => diag('warn', 'lossy', kindOf(rel), `${rel} is not valid UTF-8; the characters that cannot be read were replaced`, rel, 'encoding')),
  ];
}

const sourceTexts = new WeakMap<Bundle, ReadonlyMap<string, string>>();

/** The text files that `bundle` was read from, by absolute path; empty for a bundle from elsewhere. */
export const textsOf = (bundle: Bundle): ReadonlyMap<string, string> => sourceTexts.get(bundle) ?? new Map<string, string>();

/** Register an adapter together with the plan checks that are the same for every target. */
function register(adapter: Adapter): void {
  registry.set(adapter.id, {
    ...adapter,
    async read(root, opts) {
      const bundle = await withSourceReads(root, async (notes) => {
        const read = await adapter.read(root, opts);
        sourceTexts.set(read, notes.texts);
        read.diagnostics.push(...readingDiagnostics(root, notes));
        return read;
      });
      if (opts.scope === 'user') bundle.scope = 'user';
      separateNames(bundle);
      resolveServerNames(bundle);
      await readExecutableBits(root, bundle);
      bundle.diagnostics.push(...userDirDiagnostics(adapter, opts.kinds, () => opts.scope === 'user'));
      return bundle;
    },
    plan(source, opts) {
      const shared = withoutPrivateInstructions(adapter.id, source, opts.kinds);
      const unique = withoutRepeatedInstructions(adapter.id, withMovedImports(adapter.id, shared.bundle), opts.kinds);
      const enabled = withoutDisabledHooks(adapter.id, unique.bundle, opts.kinds);
      const commands = withOneCommand(adapter.id, enabled.bundle, opts.kinds);
      const events = withoutForeignEvents(adapter, commands.bundle, opts.kinds);
      const rules = wantKind(opts.kinds, 'permissions') && adapter.supports.permissions !== 'none'
        ? portablePermissions(adapter.id, events.bundle, opts, adapter.plan)
        : { bundle: events.bundle, diagnostics: [], origins: new Map<string, string>() };
      const bundle = withAllTools(adapter.id, withWholeDisallowedTools(adapter.id, rules.bundle));
      const plan = adapter.plan(bundle, opts);
      writeExecutableBits(bundle, plan.files);
      // One rule can be read as several, such as `edit(x)` for `read(x)`: when they are all lost, say it once.
      // The same text can be an `allow` rule and a `deny` rule; only the loss of the latter weakens something.
      const lossOf = (item: string | undefined, { message }: Diagnostic): string => `${message.includes(WEAKENED)} ${item}`;
      const lost = new Set(plan.diagnostics.filter((d) => d.kind === 'permissions' && d.code === 'dropped').map((d) => lossOf(d.item, d)));
      plan.diagnostics = plan.diagnostics.filter((d) => {
        const origin = d.kind === 'permissions' && d.code === 'dropped' && d.item !== undefined ? rules.origins.get(d.item) : undefined;
        return origin === undefined || origin === d.item || !lost.has(lossOf(origin, d));
      });
      for (const d of plan.diagnostics) {
        // Name permission rules as they are in the source.
        if (d.kind === 'permissions' && d.item !== undefined) d.item = rules.origins.get(d.item) ?? d.item;
      }
      const reported = new Set(plan.diagnostics.filter((d) => d.kind === 'permissions').map((d) => d.item));
      const translations = rules.diagnostics.filter((d) => d.level !== 'info' || !reported.has(d.item));
      plan.diagnostics.push(...shared.diagnostics, ...unique.diagnostics, ...enabled.diagnostics, ...commands.diagnostics, ...events.diagnostics, ...translations, ...harnessVariableDiagnostics(adapter.id, bundle, opts.kinds, plan));
      plan.diagnostics.push(...userDirDiagnostics(adapter, opts.kinds, (dir) => plan.files.some((file) => file.path.startsWith(`${dir}/`))));
      return plan;
    },
  });
}

register(claudeCodeAdapter);
register(opencodeAdapter);
register(codexAdapter);
register(geminiCliAdapter);
register(copilotAdapter);
register(cursorAdapter);
register(grokAdapter);
register(windsurfAdapter);
register(clineAdapter);
register(kiroAdapter);
register(rooCodeAdapter);
register(zedAdapter);
register(aiderAdapter);
register(agentsMdAdapter);

export function isHarnessId(value: string): value is HarnessId {
  return (HARNESS_IDS as readonly string[]).includes(value);
}

export function getAdapter(id: string): Adapter {
  if (!isHarnessId(id)) {
    throw new Error(`Unknown harness id '${id}'. Valid ids: ${HARNESS_IDS.join(', ')}`);
  }
  const adapter = registry.get(id);
  if (!adapter) throw new Error(`No adapter registered for '${id}'`);
  return adapter;
}

export function listAdapters(): Adapter[] {
  return HARNESS_IDS.map((id) => getAdapter(id));
}

export function adaptersMap(): ReadonlyMap<HarnessId, Adapter> {
  return registry;
}

/** Every adapter with at least one supported artifact kind. */
export function implementedAdapters(): Adapter[] {
  return listAdapters().filter((a) => Object.values(a.supports).some((s) => s !== 'none'));
}

export async function detectHarnesses(root: string): Promise<HarnessId[]> {
  const detected: HarnessId[] = [];
  for (const adapter of listAdapters()) {
    if (await adapter.detect(root)) detected.push(adapter.id);
  }
  return detected;
}
