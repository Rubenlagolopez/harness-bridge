/**
 * Roo Code adapter (authoritative reference: docs/research-final/roo-code.md).
 *
 * Roo Code was archived on 2026-05-15; every plan emits a warn diagnostic.
 *
 * Reads/writes:
 *  - instructions: root AGENTS.md (or AGENT.md fallback)
 *  - rules: .roo/rules/** (plus .roorules fallback, .clinerules legacy
 *    fallback, and mode-specific .roo/rules-{slug}/ / .roorules-{slug})
 *  - skills: .roo/skills, .roo/skills-{slug}, compatible .agents/skills roots
 *  - commands: .roo/commands/**\/*.md (description, argument-hint, mode)
 *  - agents: .roomodes YAML/JSON customModes (groups -> tools, edit fileRegex)
 *  - mcp: .roo/mcp.json (stdio + streamable-http/sse, timeout seconds,
 *    alwaysAllow/watchPaths/disabledTools)
 *  - hooks / permissions: not supported -> dropped with diagnostics
 */

import { readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  ALL_KINDS,
  copyPlainObject,
  createBundle,
  diag,
  filesMapPut,
  hookItemName,
  isPlainObject,
  kebabFromPath,
  permissionDropDiagnostic,
  plannedFileMap,
  renderPlaceholders,
  reportForeignBundleExtras,
  reportForeignExtras,
  reportSkillPathsDropped,
  safeRelFile,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
} from './common.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import { isMcpCanonical, parseRuleString, registerToolMap } from '../ir/tools.js';
import {
  asArguments,
  asBoolean,
  asString,
  asStringList,
  asStringRecord,
  parseFrontmatter,
  serializeFrontmatter,
} from '../util/frontmatter.js';
import {
  pathExists,
  readBytesIfExists,
  readJsonStrictIfExists,
  readTextIfExists,
  walkDirs,
  walkFiles,
} from '../util/fs.js';
import type {
  Adapter,
  Agent,
  ArtifactKind,
  Bundle,
  Command,
  Diagnostic,
  Instruction,
  McpServer,
  PlannedFile,
  Rule,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

// ---------------------------------------------------------------------------
// Tool map + placeholder codec registration
// ---------------------------------------------------------------------------

registerToolMap('roo-code', {
  toCanonical: {
    read_file: 'read',
    write_to_file: 'write',
    edit_file: 'edit',
    apply_diff: 'edit',
    insert_content: 'edit',
    search_and_replace: 'edit',
    execute_command: 'bash',
    search_files: 'grep',
    list_files: 'list',
    list_code_definition_names: 'list',
    new_task: 'task',
  },
  fromCanonical: {
    read: 'read_file',
    write: 'write_to_file',
    edit: 'edit_file',
    bash: 'execute_command',
    grep: 'search_files',
    list: 'list_files',
    task: 'new_task',
  },
});

export const rooCodePlaceholders: PlaceholderCodec = {
  id: 'roo-code',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    // Roo Code documents no placeholder substitution syntax.
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Roo Code has no placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('roo-code', rooCodePlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'roo-code' as const;
const MODE_SLUG_RE = /^[a-zA-Z0-9-]+$/;
const ROO_RULE_IGNORED_EXT = /\.(bak|cache|log|tmp)$/i;

function ignoredRuleFile(rel: string): boolean {
  const base = rel.split('/').pop() ?? rel;
  if (base === '.DS_Store' || base === 'Thumbs.db') return true;
  return ROO_RULE_IGNORED_EXT.test(base);
}

async function listSubdirs(absDir: string): Promise<string[]> {
  try {
    const entries = await readdir(absDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

async function listRootFiles(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  if (scope !== 'project') return; // Roo documents no global AGENTS.md; global rules live in ~/.roo/rules
  let rel: string | undefined;
  if (await pathExists(path.join(root, 'AGENTS.md'))) rel = 'AGENTS.md';
  else if (await pathExists(path.join(root, 'AGENT.md'))) rel = 'AGENT.md';
  if (!rel) return;
  const text = await readTextIfExists(path.join(root, rel));
  if (text === undefined || text.trim().length === 0) return; // empty/whitespace-only AGENTS.md is ignored
  const ins: Instruction = {
    name: kebabFromPath(rel, false),
    scope,
    sourcePath: rel,
    dir: '',
    body: text,
  };
  setItemExtra(ins, ADAPTER_ID, { file: rel });
  bundle.instructions.push(ins);
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rules: Rule[] = [];
  const rooRoot = path.join(root, '.roo');

  const generalDir = path.join(rooRoot, 'rules');
  const generalFiles = (await walkFiles(generalDir)).filter((f) => !ignoredRuleFile(f));
  if (generalFiles.length > 0) {
    for (const rel of generalFiles) {
      const text = await readTextIfExists(path.join(generalDir, ...rel.split('/')));
      if (text === undefined) continue;
      rules.push({
        name: kebabFromPath(rel),
        scope,
        sourcePath: `.roo/rules/${rel}`,
        activation: 'always',
        body: trimBody(text),
      });
    }
  } else if (scope === 'project') {
    // Single-file fallbacks: .roorules preferred, then legacy .clinerules.
    for (const fallback of ['.roorules', '.clinerules']) {
      const text = await readTextIfExists(path.join(root, fallback));
      if (text === undefined) continue;
      rules.push({
        name: kebabFromPath(fallback),
        scope,
        sourcePath: fallback,
        activation: 'always',
        body: trimBody(text),
      });
      break;
    }
  }

  // Mode-specific rules directories under .roo/rules-{slug}.
  const rooSubdirs = await listSubdirs(rooRoot);
  const modeDirs = rooSubdirs.filter((d) => d.startsWith('rules-') && d.length > 'rules-'.length);
  const modeSlugs = new Set(modeDirs.map((d) => d.slice('rules-'.length)));

  // Mode-specific single-file fallbacks in the workspace root.
  if (scope === 'project') {
    for (const f of await listRootFiles(root)) {
      const m = /^\.(?:roorules|clinerules)-(.+)$/.exec(f);
      if (m && m[1]) modeSlugs.add(m[1]);
    }
  }

  for (const slug of [...modeSlugs].sort()) {
    const modeDirRel = `rules-${slug}`;
    const modeDirAbs = path.join(rooRoot, modeDirRel);
    const files = (await walkFiles(modeDirAbs)).filter((f) => !ignoredRuleFile(f));
    if (files.length > 0) {
      for (const rel of files) {
        const text = await readTextIfExists(path.join(modeDirAbs, ...rel.split('/')));
        if (text === undefined) continue;
        const rule: Rule = {
          name: kebabFromPath(rel),
          scope,
          sourcePath: `.roo/${modeDirRel}/${rel}`,
          activation: 'always',
          body: trimBody(text),
        };
        setItemExtra(rule, ADAPTER_ID, { mode: slug });
        rules.push(rule);
      }
      continue;
    }
    if (scope !== 'project') continue; // no global fallback file documented
    for (const fallback of [`.roorules-${slug}`, `.clinerules-${slug}`]) {
      const text = await readTextIfExists(path.join(root, fallback));
      if (text === undefined) continue;
      const rule: Rule = {
        name: toKebab(`${slug}-rules`, 'rule'),
        scope,
        sourcePath: fallback,
        activation: 'always',
        body: trimBody(text),
      };
      setItemExtra(rule, ADAPTER_ID, { mode: slug });
      rules.push(rule);
      break;
    }
  }

  bundle.rules.push(...sortByName(rules));
}

interface SkillRootCandidate {
  abs: string;
  label: string;
  mode?: string;
  rank: number;
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: SkillRootCandidate[] = [];
  const rooBase = path.join(root, '.roo');
  const agentsBase = path.join(root, '.agents');
  const rooSubdirs = await listSubdirs(rooBase);
  const agentsSubdirs = await listSubdirs(agentsBase);
  for (const d of rooSubdirs) {
    if (d === 'skills') candidates.push({ abs: path.join(rooBase, d), label: '.roo/skills', rank: 1 });
    else if (d.startsWith('skills-') && d.length > 'skills-'.length) {
      candidates.push({
        abs: path.join(rooBase, d),
        label: `.roo/${d}`,
        mode: d.slice('skills-'.length),
        rank: 0,
      });
    }
  }
  for (const d of agentsSubdirs) {
    if (d === 'skills') candidates.push({ abs: path.join(agentsBase, d), label: '.agents/skills', rank: 3 });
    else if (d.startsWith('skills-') && d.length > 'skills-'.length) {
      candidates.push({
        abs: path.join(agentsBase, d),
        label: `.agents/${d}`,
        mode: d.slice('skills-'.length),
        rank: 2,
      });
    }
  }
  candidates.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.label < b.label ? -1 : a.label > b.label ? 1 : 0));

  const winners = new Map<string, { cand: SkillRootCandidate; folder: string }>();
  for (const cand of candidates) {
    for (const folder of await listSubdirs(cand.abs)) {
      const skillFile = path.join(cand.abs, folder, 'SKILL.md');
      if (!(await pathExists(skillFile))) continue;
      const prev = winners.get(folder);
      if (prev) {
        if (prev.cand.rank > cand.rank) {
          bundle.diagnostics.push(
            diag(
              'warn',
              'lossy',
              'skills',
              `Skill '${folder}' from ${prev.cand.label} is overridden by higher-priority ${cand.label}`,
              toKebab(folder, 'skill'),
            ),
          );
          winners.set(folder, { cand, folder });
        } else {
          bundle.diagnostics.push(
            diag(
              'warn',
              'lossy',
              'skills',
              `Skill '${folder}' from ${cand.label} is overridden by higher-priority ${prev.cand.label}`,
              toKebab(folder, 'skill'),
            ),
          );
        }
        continue;
      }
      winners.set(folder, { cand, folder });
    }
  }

  const skills: Skill[] = [];
  for (const { cand, folder } of [...winners.values()].sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0))) {
    const name = toKebab(folder, 'skill');
    const sourcePath = `${cand.label}/${folder}/SKILL.md`;
    const text = (await readTextIfExists(path.join(cand.abs, folder, 'SKILL.md'))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'skills', `Skill '${name}' has invalid frontmatter: ${parsed.error}`, name),
      );
    }
    const data = parsed.data;
    const fmName = asString(data.name);
    if (fmName !== undefined && fmName !== folder) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'skills',
          `Skill name '${fmName}' does not match directory '${folder}' (Roo Code requires exact match)`,
          name,
          'name',
        ),
      );
    }
    const description = asString(data.description) ?? '';
    if (description.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'skills', `Skill '${name}' is missing the required description`, name),
      );
    } else if (description.trim().length > 1024) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'skills', `Skill '${name}' description exceeds Roo Code's 1024-character limit`, name),
      );
    }

    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'name' || k === 'description') continue;
      extraFm[k] = v;
    }
    const skill: Skill = {
      name,
      scope,
      sourcePath,
      description,
      body: rooCodePlaceholders.toCanonical(trimBody(parsed.body)),
      files: [],
    };
    const extra: Record<string, unknown> = {};
    if (Object.keys(extraFm).length > 0) extra.frontmatter = extraFm;
    if (folder !== name) extra.dirName = folder;
    if (fmName !== undefined && fmName !== folder) extra.frontmatterName = fmName;
    if (cand.mode !== undefined) extra.mode = cand.mode;
    setItemExtra(skill, ADAPTER_ID, extra);

    const skillFiles = await walkFiles(path.join(cand.abs, folder));
    const supporting: SkillFile[] = [];
    for (const f of skillFiles) {
      if (f === 'SKILL.md') continue;
      if (!safeRelFile(f)) continue;
      const bytes = await readBytesIfExists(path.join(cand.abs, folder, ...f.split('/')));
      if (bytes !== undefined) supporting.push({ path: f, content: bytes });
    }
    supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    skill.files = supporting;
    skills.push(skill);
  }
  bundle.skills.push(...sortByName(skills));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const commandsRoot = path.join(root, '.roo', 'commands');
  const files = (await walkFiles(commandsRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const commands: Command[] = [];
  for (const rel of files) {
    const name = kebabFromPath(rel);
    const sourcePath = `.roo/commands/${rel}`;
    const text = (await readTextIfExists(path.join(commandsRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `Command '${name}' has invalid frontmatter: ${parsed.error}`, name),
      );
    }
    const data = parsed.data;
    const cmd: Command = {
      name,
      scope,
      sourcePath,
      body: rooCodePlaceholders.toCanonical(trimBody(parsed.body)),
    };
    const description = asString(data.description);
    if (description !== undefined) cmd.description = description;
    const argumentHint = asString(data['argument-hint']);
    if (argumentHint !== undefined) cmd.argumentHint = argumentHint;
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'description' || k === 'argument-hint') continue;
      extraFm[k] = v;
    }
    if (Object.keys(extraFm).length > 0) setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
    commands.push(cmd);
  }
  bundle.commands.push(...sortByName(commands));
}

function readGroups(
  groupsRaw: unknown,
  modeSlug: string,
  bundle: Bundle,
): { tools: string[]; editRestrictions: Record<string, unknown>[]; otherGroups: string[] } {
  const tools: string[] = [];
  const editRestrictions: Record<string, unknown>[] = [];
  const otherGroups: string[] = [];
  const addTool = (t: string) => {
    if (!tools.includes(t)) tools.push(t);
  };
  if (!Array.isArray(groupsRaw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'agents', `Mode '${modeSlug}' has no valid groups array; skipped`, modeSlug),
    );
    return { tools, editRestrictions, otherGroups };
  }
  for (const g of groupsRaw) {
    if (typeof g === 'string') {
      if (g === 'read' || g === 'edit' || g === 'command') {
        addTool(g === 'command' ? 'bash' : g);
      } else if (g === 'modes') {
        addTool('task');
      } else if (g === 'mcp' || g === 'browser') {
        if (!otherGroups.includes(g)) otherGroups.push(g);
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Mode '${modeSlug}' has unknown tool group '${g}'; preserved`, modeSlug),
        );
        if (!otherGroups.includes(g)) otherGroups.push(g);
      }
      continue;
    }
    if (Array.isArray(g) && g.length === 2 && g[0] === 'edit' && isPlainObject(g[1])) {
      const opts = g[1];
      const fileRegex = asString(opts.fileRegex);
      if (fileRegex === undefined) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Mode '${modeSlug}' has an edit restriction without fileRegex; skipped`, modeSlug),
        );
        continue;
      }
      addTool('edit');
      editRestrictions.push(stripUndefinedDeep({ ...opts, fileRegex }) as Record<string, unknown>);
      continue;
    }
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'agents', `Mode '${modeSlug}' has an invalid group entry; skipped`, modeSlug),
    );
  }
  return { tools, editRestrictions, otherGroups };
}

async function readModes(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  if (scope !== 'project') return; // global custom_modes.yaml lives in extension globalStorage (path UNVERIFIED)
  const file = path.join(root, '.roomodes');
  const text = await readTextIfExists(file);
  if (text === undefined) return;
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (err) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'parse-error',
        'agents',
        `.roomodes is not valid YAML/JSON: ${err instanceof Error ? err.message : String(err)}`,
        '.roomodes',
      ),
    );
    return;
  }
  if (!isPlainObject(parsed)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'agents', '.roomodes top-level value is not an object', '.roomodes'));
    return;
  }
  if (!Array.isArray(parsed.customModes)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'agents', '.roomodes has no customModes array', '.roomodes'),
    );
    return;
  }
  const topExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (k === 'customModes') continue;
    topExtra[k] = v;
  }
  if (Object.keys(topExtra).length > 0) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'unverified',
        'agents',
        `.roomodes has unexpected top-level keys (${Object.keys(topExtra).join(', ')}); preserved in extra`,
        '.roomodes',
      ),
    );
    bundle.extra ??= {};
    const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
    existing.roomodesTopExtra = topExtra;
    bundle.extra[ADAPTER_ID] = existing;
  }

  const agents: Agent[] = [];
  for (const modeRaw of parsed.customModes) {
    if (!isPlainObject(modeRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', '.roomodes customModes entry is not an object; skipped', '.roomodes'),
      );
      continue;
    }
    const slugRaw = asString(modeRaw.slug);
    if (slugRaw === undefined || !MODE_SLUG_RE.test(slugRaw)) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'agents',
          `.roomodes mode has missing or invalid slug '${slugRaw ?? ''}'; skipped`,
          slugRaw ?? '.roomodes',
        ),
      );
      continue;
    }
    const displayName = asString(modeRaw.name);
    const roleDefinition = asString(modeRaw.roleDefinition);
    if (displayName === undefined || displayName.length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Mode '${slugRaw}' is missing required name; skipped`, slugRaw),
      );
      continue;
    }
    if (roleDefinition === undefined || roleDefinition.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Mode '${slugRaw}' is missing required roleDefinition; skipped`, slugRaw),
      );
      continue;
    }
    if (!Array.isArray(modeRaw.groups)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Mode '${slugRaw}' is missing required groups array; skipped`, slugRaw),
      );
      continue;
    }

    const { tools, editRestrictions, otherGroups } = readGroups(modeRaw.groups, slugRaw, bundle);
    const name = toKebab(slugRaw, 'mode');
    const agent: Agent = {
      name,
      scope,
      sourcePath: '.roomodes',
      description: asString(modeRaw.description) ?? '',
      body: trimBody(roleDefinition),
      mode: 'primary',
    };
    agent.tools = tools; // also when empty: such a mode has none of these tools

    const extra: Record<string, unknown> = {};
    if (slugRaw !== name) extra.slug = slugRaw;
    if (displayName !== slugRaw) extra.displayName = displayName;
    const customInstructions = asString(modeRaw.customInstructions);
    if (customInstructions !== undefined) extra.customInstructions = customInstructions;
    const whenToUse = asString(modeRaw.whenToUse);
    if (whenToUse !== undefined) extra.whenToUse = whenToUse;
    const source = asString(modeRaw.source);
    if (source !== undefined) extra.source = source;
    if (modeRaw.rulesFiles !== undefined) extra.rulesFiles = stripUndefinedDeep(modeRaw.rulesFiles);
    if (editRestrictions.length > 0) extra.editRestrictions = editRestrictions;
    if (otherGroups.length > 0) extra.otherGroups = otherGroups;
    const mappedKeys = new Set([
      'slug',
      'name',
      'roleDefinition',
      'groups',
      'description',
      'whenToUse',
      'customInstructions',
      'source',
      'rulesFiles',
    ]);
    const unknownFields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(modeRaw)) {
      if (mappedKeys.has(k)) continue;
      unknownFields[k] = v;
    }
    if (Object.keys(unknownFields).length > 0) {
      extra.extraFields = unknownFields;
      bundle.diagnostics.push(
        diag(
          'warn',
          'unverified',
          'agents',
          `Mode '${slugRaw}' has fields outside the .roomodes schema (${Object.keys(unknownFields).join(', ')}); preserved in extra`,
          name,
        ),
      );
    }
    setItemExtra(agent, ADAPTER_ID, extra);
    agents.push(agent);
  }
  bundle.agents.push(...sortByName(agents));
}

async function readMcp(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  if (scope !== 'project') return; // global mcp_settings.json path is UNVERIFIED
  const filePath = path.join(root, '.roo', 'mcp.json');
  const res = await readJsonStrictIfExists(filePath);
  if (!res.exists) return;
  if (res.error) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', `.roo/mcp.json is not valid JSON: ${res.error}`, '.roo/mcp.json'),
    );
    return;
  }
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', '.roo/mcp.json top-level value is not an object', '.roo/mcp.json'),
    );
    return;
  }
  const topExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res.value)) {
    if (k === 'mcpServers') continue;
    topExtra[k] = v;
  }
  if (Object.keys(topExtra).length > 0) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'unverified',
        'mcp',
        `.roo/mcp.json has unexpected top-level keys (${Object.keys(topExtra).join(', ')}); preserved in extra`,
        '.roo/mcp.json',
      ),
    );
    bundle.extra ??= {};
    const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
    existing.mcpTopExtra = topExtra;
    bundle.extra[ADAPTER_ID] = existing;
  }
  const serversRaw = res.value.mcpServers;
  if (serversRaw === undefined) return;
  if (!isPlainObject(serversRaw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', '.roo/mcp.json "mcpServers" is not an object', '.roo/mcp.json'),
    );
    return;
  }
  const servers: McpServer[] = [];
  for (const [name, entryRaw] of Object.entries(serversRaw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const typeRaw = asString(entry.type);
    const url = asString(entry.url);
    const command = asString(entry.command);
    let transport: McpServer['transport'];
    if (url !== undefined) {
      if (typeRaw === undefined) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'parse-error',
            'mcp',
            `MCP server '${name}' has a url but no type (Roo Code requires "streamable-http" or "sse"); skipped`,
            name,
          ),
        );
        continue;
      }
      if (typeRaw === 'streamable-http') transport = 'http';
      else if (typeRaw === 'sse') transport = 'sse';
      else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has unsupported type '${typeRaw}'; skipped`, name),
        );
        continue;
      }
    } else if (command !== undefined) {
      if (typeRaw !== undefined && typeRaw !== 'stdio') {
        bundle.diagnostics.push(
          diag(
            'warn',
            'parse-error',
            'mcp',
            `MCP server '${name}' has command but type '${typeRaw}' (remote type without url); skipped`,
            name,
          ),
        );
        continue;
      }
      transport = 'stdio';
    } else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has neither command nor url; skipped`, name),
      );
      continue;
    }

    const server: McpServer = { name, scope, sourcePath: '.roo/mcp.json', transport };
    if (transport === 'stdio') {
      if (command !== undefined) server.command = command;
      const args = asArguments(entry.args);
      if (args !== undefined && args.length > 0) server.args = args;
      const env = asStringRecord(entry.env);
      if (env !== undefined && Object.keys(env).length > 0) server.env = env;
      const cwd = asString(entry.cwd);
      if (cwd !== undefined) server.cwd = cwd;
    } else {
      server.url = url;
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
    }
    const disabled = asBoolean(entry.disabled);
    if (disabled !== undefined && typeof entry.disabled === 'boolean') server.enabled = !entry.disabled;
    if (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout)) {
      if (!Number.isInteger(entry.timeout) || entry.timeout < 1 || entry.timeout > 3600) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${name}' timeout ${entry.timeout} is outside Roo Code's documented integer range 1-3600 seconds`,
            name,
          ),
        );
      }
      server.timeoutMs = Math.round(entry.timeout * 1000);
    }
    if (entry.disabledTools !== undefined) {
      const disabledTools = asStringList(entry.disabledTools);
      if (disabledTools !== undefined && disabledTools.length > 0) server.excludeTools = disabledTools;
    }

    const mappedKeys = new Set([
      'command',
      'args',
      'cwd',
      'env',
      'type',
      'url',
      'headers',
      'disabled',
      'timeout',
      'disabledTools',
    ]);
    const extraEntry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extraEntry[k] = v;
    }
    promoteMcpFields(ADAPTER_ID, server, extraEntry);
    setItemExtra(server, ADAPTER_ID, extraEntry);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  if (wantKind(kinds, 'agents')) await readModes(root, scope, bundle);
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle);
  // hooks and permissions are not supported by Roo Code.
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

function planRule(
  rule: Rule,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
): void {
  reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
  const rExtra = isPlainObject(rule.extra?.[ADAPTER_ID]) ? rule.extra[ADAPTER_ID] : {};
  const safeName = toKebab(rule.name, 'rule');
  if (safeName !== rule.name) {
    diagnostics.push(diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for Roo Code rules path`, rule.name, 'name'));
  }
  if (rule.description !== undefined && rule.description.length > 0) {
    diagnostics.push(
      diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' is not supported by Roo Code rules; not carried over`, rule.name, 'description'),
    );
  }
  let body = rule.body.trim();
  if (rule.activation !== 'always') {
    if (rule.activation === 'glob' && rule.globs && rule.globs.length > 0) {
      const scope = `Applies to files matching ${rule.globs.map((g) => `\`${g}\``).join(', ')}.`;
      body = body.length > 0 ? `${scope}\n\n${body}` : scope;
    }
    diagnostics.push(
      diag(
        'warn',
        'approximated',
        'rules',
        `Rule activation '${rule.activation}' is not supported by Roo Code rules; written as an always-on rule${rule.activation === 'glob' && rule.globs?.length ? ' with glob scope stated in prose' : ''}`,
        rule.name,
        'activation',
      ),
    );
  }
  let mode: string | undefined;
  const rawMode = asString(rExtra.mode);
  if (rawMode !== undefined && rawMode.length > 0) {
    if (MODE_SLUG_RE.test(rawMode)) mode = rawMode;
    else {
      diagnostics.push(
        diag('warn', 'lossy', 'rules', `Mode-specific rule mode '${rawMode}' is not a valid Roo mode slug; written as a general rule`, rule.name),
      );
    }
  }
  const rel = mode ? `.roo/rules-${mode}/${safeName}.md` : `.roo/rules/${safeName}.md`;
  const content = body.length > 0 ? `${body}\n` : '';
  filesMapPut(files, { path: rel, content });
}

function planInstructions(
  bundle: Bundle,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
): void {
  const projectGroups = new Map<string, { ins: Instruction; ownHint: boolean }[]>();
  for (const ins of bundle.instructions) {
    reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
    if (ins.scope === 'user') {
      // Roo has no user-scope AGENTS.md; global rules live in ~/.roo/rules/.
      const safeName = toKebab(ins.name, 'instruction');
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'instructions',
          `Roo Code has no user-scope AGENTS.md; instruction '${ins.name}' approximated as global rule file .roo/rules/${safeName}.md`,
          ins.name,
        ),
      );
      const rel = `.roo/rules/${safeName}.md`;
      if (files.has(rel)) {
        diagnostics.push(
          diag('warn', 'lossy', 'instructions', `Instruction '${ins.name}' path ${rel} conflicts with another planned file and was overwritten`, ins.name),
        );
      }
      filesMapPut(files, { path: rel, content: ins.body });
      continue;
    }
    const hint = asString(ins.extra?.[ADAPTER_ID]?.file);
    const ownHint = (hint === 'AGENTS.md' || hint === 'AGENT.md') && ins.dir === '';
    const target = ownHint ? hint! : 'AGENTS.md';
    const list = projectGroups.get(target) ?? [];
    list.push({ ins, ownHint });
    projectGroups.set(target, list);
  }

  for (const [rel, group] of projectGroups) {
    if (group.length > 1) {
      for (const { ins } of group) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Multiple instructions (${group.map((g) => g.ins.name).join(', ')}) merged into ${rel}; Roo Code supports only one root AGENTS.md/AGENT.md`,
            ins.name,
          ),
        );
      }
      const merged = group
        .map((g) => g.ins.body.trim())
        .filter((b) => b.length > 0)
        .join('\n\n');
      filesMapPut(files, { path: rel, content: merged.length > 0 ? `${merged}\n` : '' });
      continue;
    }
    const { ins, ownHint } = group[0]!;
    if (!ownHint) {
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'instructions',
          `Instruction '${ins.name}' flattened into ${rel} (Roo Code supports only root AGENTS.md/AGENT.md; nested/local instruction files have no Roo equivalent)`,
          ins.name,
        ),
      );
    } else if (ins.dir !== '') {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'instructions',
          `Nested instruction '${ins.name}' from '${ins.dir}' flattened into ${rel}; Roo Code only loads the workspace-root file`,
          ins.name,
        ),
      );
    }
    if (ins.body.trim().length === 0) {
      diagnostics.push(
        diag('warn', 'lossy', 'instructions', `Instruction '${ins.name}' is empty; Roo Code ignores empty AGENTS.md files`, ins.name),
      );
    }
    filesMapPut(files, { path: rel, content: ins.body });
  }
}

function planSkills(
  bundle: Bundle,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
): void {
  for (const skill of bundle.skills) {
    reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName', 'frontmatterName']);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
    const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
    const extraFm = copyPlainObject(sExtra.frontmatter);
    let folder = toKebab(skill.name, 'skill');
    if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
      diagnostics.push(
        diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Roo Code skill directory`, skill.name, 'name'),
      );
    }
    const dirName = asString(sExtra.dirName);
    if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
    if (folder.length > 64) {
      const trimmed = folder.slice(0, 64).replace(/-+$/g, '');
      diagnostics.push(
        diag('warn', 'lossy', 'skills', `Skill directory '${folder}' exceeds Roo Code's 64-character limit; truncated to '${trimmed}'`, skill.name, 'name'),
      );
      folder = trimmed;
    }

    if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'skills',
          `Skill allowedTools (${skill.allowedTools.join(', ')}) are not documented as parsed by Roo Code; not carried over`,
          skill.name,
          'allowedTools',
        ),
      );
    }
    if (skill.disableModelInvocation !== undefined) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'skills',
          `disableModelInvocation is not documented as parsed by Roo Code skills; not carried over for '${skill.name}'`,
          skill.name,
          'disableModelInvocation',
        ),
      );
    }
    if (skill.license !== undefined) {
      diagnostics.push(diag('warn', 'lossy', 'skills', `Skill license '${skill.license}' is not documented as parsed by Roo Code; not carried over`, skill.name, 'license'));
    }
    if (skill.compatibility !== undefined) {
      diagnostics.push(diag('warn', 'lossy', 'skills', `Skill compatibility is not documented as parsed by Roo Code; not carried over`, skill.name, 'compatibility'));
    }
    if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
      diagnostics.push(diag('warn', 'lossy', 'skills', `Skill metadata is not documented as parsed by Roo Code; not carried over`, skill.name, 'metadata'));
    }

    const fm: Record<string, unknown> = { ...extraFm };
    fm.name = asString(sExtra.frontmatterName) ?? folder;
    let description = skill.description.trim();
    if (description.length === 0) {
      diagnostics.push(
        diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; Roo Code requires one`, skill.name, 'description'),
      );
    } else if (description.length > 1024) {
      diagnostics.push(
        diag('warn', 'lossy', 'skills', `Skill '${skill.name}' description is ${description.length} chars; truncated to Roo Code's 1024-char limit`, skill.name, 'description'),
      );
      description = description.slice(0, 1024);
    }
    fm.description = description;

    const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, rooCodePlaceholders, 'skills', skill, diagnostics);
    const content = serializeFrontmatter(fm, bodyText.trim());
    const mode = asString(sExtra.mode);
    const base = mode && MODE_SLUG_RE.test(mode) ? `.roo/skills-${mode}` : '.roo/skills';
    if (mode !== undefined && !MODE_SLUG_RE.test(mode)) {
      diagnostics.push(
        diag('warn', 'lossy', 'skills', `Mode-specific skill mode '${mode}' is not a valid Roo mode slug; written to .roo/skills`, skill.name),
      );
    }
    filesMapPut(files, { path: `${base}/${folder}/SKILL.md`, content });
    for (const f of skill.files) {
      if (!safeRelFile(f.path)) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
        continue;
      }
      filesMapPut(files, { path: `${base}/${folder}/${f.path}`, content: f.content });
    }
  }
}

function planCommands(
  bundle: Bundle,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
): void {
  for (const cmd of bundle.commands) {
    reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
    const cExtra = isPlainObject(cmd.extra?.[ADAPTER_ID]) ? cmd.extra[ADAPTER_ID] : {};
    const extraFm = copyPlainObject(cExtra.frontmatter);
    const fm: Record<string, unknown> = { ...extraFm };
    if (cmd.description !== undefined) fm.description = cmd.description;
    else delete fm.description;
    if (cmd.argumentHint !== undefined) fm['argument-hint'] = cmd.argumentHint;
    else delete fm['argument-hint'];
    if (cmd.model !== undefined) {
      diagnostics.push(
        diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Roo Code command field; dropped (Roo remembers per-mode models at runtime)`, cmd.name),
      );
    }
    if (cmd.agent !== undefined) {
      diagnostics.push(
        diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not supported by Roo Code command frontmatter; not carried over`, cmd.name, 'agent'),
      );
    }
    if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
      diagnostics.push(
        diag('warn', 'lossy', 'commands', `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported by Roo Code commands; not carried over`, cmd.name, 'allowedTools'),
      );
    }
    const safeName = toKebab(cmd.name, 'command');
    if (safeName !== cmd.name) {
      diagnostics.push(diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Roo Code command path`, cmd.name, 'name'));
    }
    const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, rooCodePlaceholders, 'commands', cmd, diagnostics);
    const content = serializeFrontmatter(fm, bodyText.trim());
    filesMapPut(files, { path: `.roo/commands/${safeName}.md`, content });
  }
}

const TOOL_TO_ROO_GROUP: Record<string, string> = {
  read: 'read',
  list: 'read',
  grep: 'read',
  glob: 'read',
  edit: 'edit',
  write: 'edit',
  bash: 'command',
  task: 'modes',
};

function buildMode(
  agent: Agent,
  diagnostics: Diagnostic[],
): Record<string, unknown> | undefined {
  const aExtra = isPlainObject(agent.extra?.[ADAPTER_ID]) ? agent.extra[ADAPTER_ID] : {};
  const slugRaw = asString(aExtra.slug) ?? toKebab(agent.name, 'mode');
  let slug = slugRaw;
  if (!MODE_SLUG_RE.test(slug)) {
    slug = toKebab(slug, 'mode');
    diagnostics.push(
      diag('warn', 'lossy', 'agents', `Agent name '${slugRaw}' normalized to '${slug}' for Roo mode slug`, agent.name, 'name'),
    );
  } else if (aExtra.slug === undefined && slug !== agent.name) {
    diagnostics.push(
      diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${slug}' for Roo mode slug`, agent.name, 'name'),
    );
  }

  const displayName = asString(aExtra.displayName) ?? slug;
  const roleDefinition = agent.body.trim();
  if (roleDefinition.length === 0) {
    diagnostics.push(
      diag('warn', 'lossy', 'agents', `Agent '${agent.name}' has an empty system prompt; Roo Code modes require a non-empty roleDefinition`, agent.name, 'body'),
    );
  }
  const fallbackRole = roleDefinition.length > 0 ? roleDefinition : agent.description.trim().length > 0 ? agent.description.trim() : displayName;

  const mode: Record<string, unknown> = copyPlainObject(aExtra.extraFields);
  mode.slug = slug;
  mode.name = displayName.length > 0 ? displayName : slug;
  if (agent.description.length > 0) mode.description = agent.description;
  else delete mode.description;
  mode.roleDefinition = fallbackRole;
  const customInstructions = asString(aExtra.customInstructions);
  if (customInstructions !== undefined) mode.customInstructions = customInstructions;
  const whenToUse = asString(aExtra.whenToUse);
  if (whenToUse !== undefined) mode.whenToUse = whenToUse;
  const source = asString(aExtra.source);
  if (source !== undefined) mode.source = source;
  if (aExtra.rulesFiles !== undefined) mode.rulesFiles = aExtra.rulesFiles;

  const groups: unknown[] = [];
  const seen = new Set<string>();
  const addGroup = (g: string) => {
    if (seen.has(g)) return;
    seen.add(g);
    groups.push(g);
  };

  for (const tool of agent.tools ?? []) {
    const parsed = parseRuleString(tool);
    if (isMcpCanonical(parsed.tool)) {
      addGroup('mcp');
      diagnostics.push(
        diag('warn', 'approximated', 'agents', `Agent '${agent.name}' MCP tool '${tool}' approximated by enabling the whole Roo 'mcp' group`, agent.name, 'tools'),
      );
      continue;
    }
    const group = TOOL_TO_ROO_GROUP[parsed.tool];
    if (group) {
      addGroup(group);
      if (parsed.specifier !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent '${agent.name}' tool '${tool}' written as the whole Roo '${group}' group; '(${parsed.specifier})' is not carried over`, agent.name, 'tools'),
        );
      }
    } else {
      diagnostics.push(
        diag('warn', 'lossy', 'agents', `Tool '${tool}' has no Roo Code mode group equivalent; not carried over`, agent.name, 'tools'),
      );
    }
  }

  const restrictions = Array.isArray(aExtra.editRestrictions) ? aExtra.editRestrictions : [];
  for (const r of restrictions) {
    if (!isPlainObject(r) || typeof r.fileRegex !== 'string') continue;
    if (!seen.has('edit')) addGroup('edit');
    groups.push(['edit', stripUndefinedDeep(r)]);
  }

  const otherGroups = Array.isArray(aExtra.otherGroups) ? aExtra.otherGroups : [];
  for (const og of otherGroups) {
    if (typeof og === 'string') addGroup(og);
  }

  if (groups.length === 0 && agent.tools === undefined) {
    addGroup('read');
    addGroup('edit');
    addGroup('command');
    addGroup('mcp');
    diagnostics.push(
      diag(
        'warn',
        'approximated',
        'agents',
        `Agent '${agent.name}' has no explicit tool restrictions; Roo modes require groups, so the documented tool groups were enabled`,
        agent.name,
        'tools',
      ),
    );
  }
  mode.groups = groups;

  if (agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'agents',
        `Agent '${agent.name}' disallowedTools (${agent.disallowedTools.join(', ')}) cannot be expressed in Roo mode groups; not carried over`,
        agent.name,
        'disallowedTools',
      ),
    );
  }
  if (agent.mode !== undefined && agent.mode !== 'primary') {
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'agents',
        `Agent mode '${agent.mode}' cannot be represented by a Roo custom mode (modes are primary selectable modes)`,
        agent.name,
        'mode',
      ),
    );
  }
  if (agent.model !== undefined) {
    diagnostics.push(
      diag(
        'warn',
        'model',
        'agents',
        `Model '${agent.model}' for agent '${agent.name}' has no .roomodes field; dropped (Roo remembers per-mode models at runtime)`,
        agent.name,
      ),
    );
  }
  return mode;
}

function planAgents(
  bundle: Bundle,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
): void {
  const modesProject: Record<string, unknown>[] = [];
  const modesUser: Record<string, unknown>[] = [];
  const sorted = sortByName(bundle.agents);
  for (const agent of sorted) {
    reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics);
    const mode = buildMode(agent, diagnostics);
    if (!mode) continue;
    if (agent.scope === 'user') {
      diagnostics.push(
        diag(
          'warn',
          'unverified',
          'agents',
          `Roo Code global custom modes live in custom_modes.yaml under the extension global settings directory (path UNVERIFIED); mode '${agent.name}' written to harness-bridge-out/roo-code/custom_modes.yaml under --out`,
          agent.name,
        ),
      );
      modesUser.push(mode);
    } else {
      modesProject.push(mode);
    }
  }
  const rooExtra = isPlainObject(bundle.extra?.[ADAPTER_ID]) ? bundle.extra[ADAPTER_ID] : {};
  if (modesProject.length > 0) {
    const payload: Record<string, unknown> = {};
    const topExtra = copyPlainObject(rooExtra.roomodesTopExtra);
    Object.assign(payload, topExtra);
    payload.customModes = modesProject;
    let content = stringifyYaml(payload, { lineWidth: 0 });
    if (!content.endsWith('\n')) content += '\n';
    filesMapPut(files, { path: '.roomodes', content, merge: 'yaml' });
  }
  if (modesUser.length > 0) {
    const content = stringifyYaml({ customModes: modesUser }, { lineWidth: 0 });
    filesMapPut(files, {
      path: 'harness-bridge-out/roo-code/custom_modes.yaml',
      content: content.endsWith('\n') ? content : content + '\n',
    });
  }
}

function planMcp(
  bundle: Bundle,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
): void {
  const projectServers: Record<string, unknown> = {};
  const userServers: Record<string, unknown> = {};
  let anyProject = false;
  let anyUser = false;
  for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics)) {
    reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
    const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
    const entry: Record<string, unknown> = { ...sExtra };
    delete entry.type;
    delete entry.command;
    delete entry.args;
    delete entry.env;
    delete entry.cwd;
    delete entry.url;
    delete entry.headers;
    delete entry.disabled;
    delete entry.disabledTools;
    delete entry.timeout;

    if (server.transport === 'stdio') {
      if (!server.command) {
        diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
        continue;
      }
      entry.command = server.command;
      if (server.args && server.args.length > 0) entry.args = server.args;
      if (server.env && Object.keys(server.env).length > 0) entry.env = server.env;
      if (server.cwd !== undefined) entry.cwd = server.cwd;
      if (server.url !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has a url on a stdio server; not carried over`, server.name, 'url'));
      }
    } else {
      if (!server.url) {
        diagnostics.push(
          diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name),
        );
        continue;
      }
      entry.type = server.transport === 'sse' ? 'sse' : 'streamable-http';
      entry.url = server.url;
      if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
      if (server.cwd !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `Remote MCP server '${server.name}' has cwd, which Roo Code only documents for stdio; not carried over`, server.name, 'cwd'),
        );
      }
    }
    if (server.enabled !== undefined) entry.disabled = !server.enabled;
    if (server.timeoutMs !== undefined) {
      const exact = server.timeoutMs / 1000;
      let seconds = Math.round(exact);
      if (seconds !== exact) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeoutMs ${server.timeoutMs} rounded to ${seconds} seconds`, server.name, 'timeoutMs'),
        );
      }
      if (seconds < 1) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeout ${seconds}s clamped to Roo Code minimum 1s`, server.name, 'timeoutMs'),
        );
        seconds = 1;
      } else if (seconds > 3600) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeout ${seconds}s clamped to Roo Code maximum 3600s`, server.name, 'timeoutMs'),
        );
        seconds = 3600;
      }
      entry.timeout = seconds;
    }
    if (server.excludeTools && server.excludeTools.length > 0) entry.disabledTools = server.excludeTools;
    if (server.includeTools && server.includeTools.length > 0) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'mcp',
          `MCP server '${server.name}' includeTools (${server.includeTools.join(', ')}) are not supported by Roo Code MCP config; not carried over`,
          server.name,
          'includeTools',
        ),
      );
    }

    if (server.scope === 'user') {
      diagnostics.push(
        diag(
          'warn',
          'unverified',
          'mcp',
          `Roo Code global MCP config lives in mcp_settings.json under the extension global settings directory (path UNVERIFIED); server '${server.name}' written to harness-bridge-out/roo-code/mcp_settings.json under --out`,
          server.name,
        ),
      );
      userServers[server.name] = entry;
      anyUser = true;
    } else {
      projectServers[server.name] = entry;
      anyProject = true;
    }
  }

  const rooExtra = isPlainObject(bundle.extra?.[ADAPTER_ID]) ? bundle.extra[ADAPTER_ID] : {};
  const topExtra = copyPlainObject(rooExtra.mcpTopExtra);
  if (anyProject || Object.keys(topExtra).length > 0) {
    const payload: Record<string, unknown> = { ...topExtra, mcpServers: projectServers };
    filesMapPut(files, { path: '.roo/mcp.json', content: JSON.stringify(payload, null, 2) + '\n', merge: 'json' });
  }
  if (anyUser) {
    const payload = { mcpServers: userServers };
    filesMapPut(files, {
      path: 'harness-bridge-out/roo-code/mcp_settings.json',
      content: JSON.stringify(payload, null, 2) + '\n',
    });
  }
}

function plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];

  diagnostics.push(
    diag(
      'warn',
      'unverified',
      kinds[0] ?? 'instructions',
      'Roo Code (roo-code) was archived on 2026-05-15; generated files are legacy/best-effort and the docs snapshot is frozen',
      'roo-code',
    ),
  );

  if (wantKind(kinds, 'instructions')) planInstructions(bundle, files, diagnostics);
  if (wantKind(kinds, 'rules')) {
    for (const rule of sortByName(bundle.rules)) planRule(rule, files, diagnostics);
  }
  if (wantKind(kinds, 'skills')) planSkills(bundle, files, diagnostics);
  if (wantKind(kinds, 'commands')) planCommands(bundle, files, diagnostics);
  if (wantKind(kinds, 'agents')) planAgents(bundle, files, diagnostics);
  if (wantKind(kinds, 'mcp')) planMcp(bundle, files, diagnostics);

  if (wantKind(kinds, 'hooks')) {
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'hooks',
          `Roo Code has no lifecycle hook system; hook for event '${hook.event}' (${hook.type} handler) cannot be converted and was dropped`,
          hookItemName(hook),
        ),
      );
    }
  }

  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
    if (bundle.permissions !== undefined) {
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        for (const rule of bundle.permissions[effect]) {
          diagnostics.push(
            permissionDropDiagnostic(
              effect,
              rule,
              `Permission rule '${rule}' (${effect}) has no Roo Code equivalent (no file-based permission policy); dropped`,
            ),
          );
        }
      }
    }
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const rooCodeAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Roo Code (archived)',
  status: 'archived',
  supports: {
    instructions: 'full',
    rules: 'partial',
    skills: 'partial',
    commands: 'partial',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'none',
    permissions: 'none',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, '.roo'))) ||
      (await pathExists(path.join(root, '.roomodes'))) ||
      (await pathExists(path.join(root, '.roorules')))
    );
  },
  read,
  plan,
};

export default rooCodeAdapter;
