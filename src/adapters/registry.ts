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
import { claimName, diag, hookItemName, isPlainObject, normalizeMcpPart, renamedDiagnostic, shellWord, wantKind } from './common.js';
import { harnessVariableDiagnostics } from './harness-variables.js';
import { portablePermissions } from './permission-rules.js';
import { DOCUMENTED_EVENTS } from '../ir/events.js';
import { parseRuleString } from '../ir/tools.js';
import { asStringList } from '../util/frontmatter.js';
import { readingNotes, statSafe } from '../util/fs.js';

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
      if (item.name !== name) bundle.diagnostics.push(renamedDiagnostic(kind, name, item.name, item.sourcePath));
    }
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

/** Where the source harness has switched `hook` off, or undefined when it runs. */
function switchedOffIn({ source, extra }: Bundle, hook: Hook): string | undefined {
  const own = hook.extra?.[source] ?? {};
  const settings = extra?.[source]?.settings;
  if (source === 'claude-code') return isPlainObject(settings) && settings.disableAllHooks === true ? '.claude/settings.json (disableAllHooks)' : undefined;
  if (source === 'kiro') return own.enabled === false ? `${hook.sourcePath ?? 'its file'} (enabled: false)` : undefined;
  if (source === 'copilot') {
    const files = extra?.copilot?.hooksFiles;
    const file = isPlainObject(files) ? files[String(own.file)] : undefined;
    return isPlainObject(file) && file.disableAllHooks === true ? `${String(own.file)} (disableAllHooks)` : undefined;
  }
  if (source !== 'gemini-cli' || !isPlainObject(settings) || !isPlainObject(settings.hooksConfig)) return undefined;
  const { enabled, disabled } = settings.hooksConfig;
  return enabled === false || (Array.isArray(disabled) && disabled.includes(own.name ?? hook.command)) ? '.gemini/settings.json (hooksConfig)' : undefined;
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
    let command = hook.command;
    if (commandKey === 'exec') {
      command = [command ?? '', ...(asStringList(own.args) ?? [])].map(shellWord).join(' ');
      delete own.args;
    } else {
      const shell = commandKey === 'powershell' ? 'PowerShell' : 'Bash';
      diagnostics.push(diag('warn', 'approximated', 'hooks', `The command of this hook is only for ${shell} in Copilot; ${target} runs it on every system`, hookItemName(hook), 'command'));
    }
    return { ...hook, command, extra: { ...hook.extra, copilot: own } };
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

const LINK_KINDS: [folder: RegExp, kind: ArtifactKind][] = [
  [/\/(?:rules|steering|instructions)(?:\/|$)/, 'rules'],
  [/\/skills?(?:\/|$)/, 'skills'],
  [/\/(?:commands?|prompts|workflows)(?:\/|$)/, 'commands'],
  [/\/agents?(?:\/|$)/, 'agents'],
  [/\/hooks(?:\/|$)/, 'hooks'],
  [/\/policies(?:\/|$)/, 'permissions'],
];

/**
 * The links in harness folders that were passed over, and the files that lost
 * bytes.  Links may lead out of the project, so they are not followed.
 */
function readingDiagnostics(root: string, { links, notUtf8 }: { links: ReadonlySet<string>; notUtf8: ReadonlySet<string> }): Diagnostic[] {
  const relative = (files: ReadonlySet<string>): string[] => [...files].map((file) => path.relative(root, file).split(path.sep).join('/')).sort();
  const kindOf = (rel: string): ArtifactKind => LINK_KINDS.find(([folder]) => folder.test(`/${rel}`))?.[1] ?? 'instructions';
  return [
    ...relative(links)
      .filter((rel) => rel.startsWith('.'))
      .map((rel) => diag('warn', 'dropped', kindOf(rel), `'${rel}' is a symbolic link; links are not followed, so what it leads to is not converted`, rel)),
    ...relative(notUtf8).map((rel) => diag('warn', 'lossy', kindOf(rel), `${rel} is not valid UTF-8; the characters that cannot be read were replaced`, rel, 'encoding')),
  ];
}

/** Register an adapter together with the plan checks that are the same for every target. */
function register(adapter: Adapter): void {
  registry.set(adapter.id, {
    ...adapter,
    async read(root, opts) {
      const notes = { links: new Set<string>(), notUtf8: new Set<string>() };
      const bundle = await readingNotes.run(notes, () => adapter.read(root, opts));
      bundle.diagnostics.push(...readingDiagnostics(root, notes));
      if (opts.scope === 'user') bundle.scope = 'user';
      separateNames(bundle);
      resolveServerNames(bundle);
      await readExecutableBits(root, bundle);
      bundle.diagnostics.push(...userDirDiagnostics(adapter, opts.kinds, () => opts.scope === 'user'));
      return bundle;
    },
    plan(source, opts) {
      const unique = withoutRepeatedInstructions(adapter.id, source, opts.kinds);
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
      const lost = new Set(plan.diagnostics.filter((d) => d.kind === 'permissions' && d.code === 'dropped').map((d) => d.item));
      plan.diagnostics = plan.diagnostics.filter((d) => {
        const origin = d.kind === 'permissions' && d.code === 'dropped' && d.item !== undefined ? rules.origins.get(d.item) : undefined;
        return origin === undefined || origin === d.item || !lost.has(origin);
      });
      for (const d of plan.diagnostics) {
        // Name permission rules as they are in the source.
        if (d.kind === 'permissions' && d.item !== undefined) d.item = rules.origins.get(d.item) ?? d.item;
      }
      const reported = new Set(plan.diagnostics.filter((d) => d.kind === 'permissions').map((d) => d.item));
      const translations = rules.diagnostics.filter((d) => d.level !== 'info' || !reported.has(d.item));
      plan.diagnostics.push(...unique.diagnostics, ...enabled.diagnostics, ...commands.diagnostics, ...events.diagnostics, ...translations, ...harnessVariableDiagnostics(adapter.id, bundle, opts.kinds, plan));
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
