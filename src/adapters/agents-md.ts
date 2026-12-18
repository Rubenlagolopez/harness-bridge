/**
 * Generic AGENTS.md + Agent Skills adapter
 * (authoritative reference: docs/research-final/standards.md).
 *
 *  - instructions: AGENTS.md at root and nested package directories
 *  - skills: .agents/skills/<name>/SKILL.md (+ supporting files) per the
 *    Agent Skills open standard
 *  - rules: fallback -> sections appended to AGENTS.md / nested AGENTS.md
 *  - commands: fallback -> Agent Skills (with approximated diagnostics)
 *  - agents/mcp/hooks/permissions: no equivalent in the standard -> dropped
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  canonicalToolList,
  createBundle,
  diag,
  harnessToolList,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  planRulesAsInstructionSections,
  plannedFileMap,
  reportForeignBundleExtras,
  reportSkillPathsDropped,
  reportForeignExtras,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
} from './common.js';
import { agentsMdPlaceholders } from '../ir/placeholders.js';
import { registerToolMap, type ToolContext } from '../ir/tools.js';
import {
  asString,
  asStringRecord,
  parseFrontmatter,
  serializeFrontmatter,
} from '../util/frontmatter.js';
import {
  pathExists,
  readBytesIfExists,
  readTextIfExists,
  walkDirs,
  walkFiles,
} from '../util/fs.js';
import type {
  Adapter,
  ArtifactKind,
  Bundle,
  Command,
  Diagnostic,
  Instruction,
  PlannedFile,
  Rule,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

const ADAPTER_ID = 'agents-md' as const;

// Agent Skills `allowed-tools` uses Claude-Code-style notation per the spec.
registerToolMap('agents-md', {
  toCanonical: {
    Read: 'read',
    Write: 'write',
    Edit: 'edit',
    Bash: 'bash',
    Grep: 'grep',
    Glob: 'glob',
    WebFetch: 'webfetch',
    WebSearch: 'websearch',
    TodoWrite: 'todo',
    NotebookEdit: 'notebook',
    Skill: 'skill',
  },
  fromCanonical: {
    read: 'Read',
    write: 'Write',
    edit: 'Edit',
    bash: 'Bash',
    grep: 'Grep',
    glob: 'Glob',
    webfetch: 'WebFetch',
    websearch: 'WebSearch',
    todo: 'TodoWrite',
    notebook: 'NotebookEdit',
    skill: 'Skill',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      const m = /^mcp__(.+?)__(.+)$/.exec(raw);
      if (!m) return undefined;
      return `mcp:${m[1]}:${m[2]}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool}`;
    },
  },
});

const CTX_EMPTY: ToolContext = {};

function copyPlainObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? (stripUndefinedDeep(value) as Record<string, unknown>) : {};
}

function safeRelFile(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  if (/^[A-Za-z]:/.test(rel) || /[\u0000-\u001f\u007f]/.test(rel)) return false;
  return rel.split('/').every(
    (s) => s.length > 0 && s !== '.' && s !== '..' && Buffer.byteLength(s, 'utf8') <= 200,
  );
}

function firstNonEmptyLine(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t.length > 0) return t;
  }
  return '';
}

function filesMapPut(map: Map<string, PlannedFile>, file: PlannedFile): void {
  map.set(file.path, file);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: { dir: string; rel: string }[] = [{ dir: '', rel: 'AGENTS.md' }];
  if (scope === 'project') {
    const dirs = await walkDirs(root, {
      skipDirs: ['.agents', 'dist', 'build', 'out', 'vendor', '.next', '.claude', '.opencode'],
    });
    for (const dir of dirs) candidates.push({ dir, rel: joinPath(dir, 'AGENTS.md') });
  }
  const instructions: Instruction[] = [];
  for (const c of candidates) {
    const text = await readTextIfExists(path.join(root, ...c.rel.split('/')));
    if (text === undefined) continue;
    instructions.push({
      name: kebabFromPath(c.rel, false),
      scope,
      sourcePath: c.rel,
      dir: c.dir,
      body: text,
    });
  }
  bundle.instructions.push(...instructions);
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const skillsRoot = path.join(root, '.agents', 'skills');
  const files = await walkFiles(skillsRoot);
  const directSkillFiles = files.filter((rel) => {
    const segs = rel.split('/');
    return segs.length === 2 && segs[1] === 'SKILL.md';
  });
  const skills: Skill[] = [];
  for (const rel of directSkillFiles) {
    const dirName = rel.split('/')[0] ?? '';
    if (dirName.length === 0) continue;
    const name = toKebab(dirName, 'skill');
    const sourcePath = `.agents/skills/${rel}`;
    const text = (await readTextIfExists(path.join(skillsRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'skills', `Skill '${name}' has invalid frontmatter: ${parsed.error}`, name),
      );
    }
    const data = parsed.data;
    const fmName = asString(data.name);
    if (fmName !== undefined && fmName !== dirName) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'skills',
          `Skill name '${fmName}' does not match directory '${dirName}' (Agent Skills requires name == parent directory)`,
          name,
        ),
      );
    }
    const description = asString(data.description) ?? '';
    if (description.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'skills', `Skill '${name}' is missing the required description (Agent Skills spec)`, name),
      );
    }
    const rawBody = trimBody(parsed.body);
    const skill: Skill = {
      name,
      scope,
      sourcePath,
      description,
      body: agentsMdPlaceholders.toCanonical(rawBody),
      files: [],
    };
    if (data['allowed-tools'] !== undefined) {
      const tools = canonicalToolList(ADAPTER_ID, data['allowed-tools'], 'skills', name, bundle.diagnostics, CTX_EMPTY);
      if (tools !== undefined) skill.allowedTools = tools;
    }
    const license = asString(data.license);
    if (license !== undefined) skill.license = license;
    const compatibility = asString(data.compatibility);
    if (compatibility !== undefined) skill.compatibility = compatibility;
    const metadata = asStringRecord(data.metadata);
    if (metadata !== undefined) skill.metadata = metadata;

    const mappedKeys = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!mappedKeys.has(k)) extraFm[k] = v;
    }
    const extra: Record<string, unknown> = { frontmatter: extraFm };
    if (name !== dirName) extra.dirName = dirName;
    if (fmName !== undefined && fmName !== dirName) extra.frontmatterName = fmName;
    setItemExtra(skill, ADAPTER_ID, extra);

    const prefix = `${dirName}/`;
    const supporting: SkillFile[] = [];
    for (const f of files) {
      if (!f.startsWith(prefix)) continue;
      const inner = f.slice(prefix.length);
      if (inner === 'SKILL.md') continue;
      if (!safeRelFile(inner)) continue;
      const bytes = await readBytesIfExists(path.join(skillsRoot, ...f.split('/')));
      if (bytes !== undefined) supporting.push({ path: inner, content: bytes });
    }
    supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    skill.files = supporting;
    skills.push(skill);
  }
  bundle.skills.push(...sortByName(skills));
}

async function read(_root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  if (wantKind(kinds, 'instructions')) await readInstructions(_root, opts.scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(_root, opts.scope, bundle);
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

interface PendingInstructionFile {
  instructionBodies: string[];
  instructionNames: string[];
  ruleSections: string[];
}

function planSkillFrontmatter(
  name: string,
  description: string,
  opts: { kind: ArtifactKind; item: string; diagnostics: Diagnostic[] },
): { description: string; warnings: string[] } {
  let desc = description;
  if (desc.length === 0) {
    opts.diagnostics.push(
      diag('warn', 'lossy', opts.kind, `Skill '${name}' has no description; Agent Skills requires a non-empty description`, opts.item),
    );
  }
  if (desc.length > 1024) {
    opts.diagnostics.push(
      diag('warn', 'lossy', opts.kind, `Description for '${name}' is ${desc.length} chars; truncated to the Agent Skills 1024-char limit`, opts.item),
    );
    desc = desc.slice(0, 1024);
  }
  return { description: desc, warnings: [] };
}

function plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };

  // ---- instructions + rules fallback --------------------------------------
  const pending = new Map<string, PendingInstructionFile>();
  const ensurePending = (rel: string): PendingInstructionFile => {
    let p = pending.get(rel);
    if (!p) {
      p = { instructionBodies: [], instructionNames: [], ruleSections: [] };
      pending.set(rel, p);
    }
    return p;
  };

  if (wantKind(kinds, 'instructions')) {
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics);
      if (ins.scope === 'user') {
        diagnostics.push(
          diag('warn', 'unverified', 'instructions', `AGENTS.md defines no standard user-global file; instruction '${ins.name}' written to AGENTS.md under --out`, ins.name),
        );
      }
      const rel = joinPath(ins.dir, 'AGENTS.md');
      const p = ensurePending(rel);
      p.instructionBodies.push(ins.body);
      p.instructionNames.push(ins.name);
    }
  }

  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
    }
    const fallback = planRulesAsInstructionSections(bundle.rules, ADAPTER_ID, {
      allowNestedDirs: true,
      nestedFileName: 'AGENTS.md',
    });
    diagnostics.push(...fallback.diagnostics);
    for (const [dir, sections] of fallback.sectionsByDir) {
      const p = ensurePending(joinPath(dir, 'AGENTS.md'));
      p.ruleSections.push(...sections);
    }
  }

  for (const [rel, p] of pending) {
    if (p.instructionBodies.length > 1) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'instructions',
          `Multiple instructions (${p.instructionNames.join(', ')}) merged into ${rel}; AGENTS.md has one file per directory`,
          rel,
        ),
      );
    }
    const parts: string[] = [];
    for (const b of p.instructionBodies) if (b.trim().length > 0) parts.push(b.trim());
    for (const s of p.ruleSections) if (s.trim().length > 0) parts.push(s.trim());
    filesMapPut(files, { path: rel, content: parts.length > 0 ? parts.join('\n\n') + '\n' : '' });
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      if (skill.scope === 'user') {
        diagnostics.push(
          diag('warn', 'unverified', 'skills', `Agent Skills defines no standard user-global path; skill '${skill.name}' written to .agents/skills under --out`, skill.name),
        );
      }
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Agent Skills directory`, skill.name),
        );
      }
      const dirName = asString(sExtra.dirName);
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;

      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      const desc = planSkillFrontmatter(skill.name, skill.description, { kind: 'skills', item: skill.name, diagnostics });
      fm.description = desc.description;
      if (skill.license !== undefined) fm.license = skill.license;
      if (skill.compatibility !== undefined) {
        let compat = skill.compatibility;
        if (compat.length > 500) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Compatibility for '${skill.name}' is ${compat.length} chars; truncated to 500`, skill.name),
          );
          compat = compat.slice(0, 500);
        }
        fm.compatibility = compat;
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) fm.metadata = skill.metadata;
      else delete fm.metadata;
      if (skill.allowedTools !== undefined) {
        const mapped = harnessToolList(ADAPTER_ID, skill.allowedTools, 'skills', skill.name, diagnostics, ctx);
        fm['allowed-tools'] = mapped.join(' ');
      } else {
        delete fm['allowed-tools'];
      }
      if (skill.disableModelInvocation !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `disableModelInvocation is not part of the Agent Skills standard (agents-md); dropped for '${skill.name}'`, skill.name),
        );
      }
      const ph = agentsMdPlaceholders.fromCanonical(skill.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'skills', d.message, skill.name));
      const content = serializeFrontmatter(fm, ph.text.trim());
      filesMapPut(files, { path: `.agents/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'dropped', 'skills', `Supporting file '${f.path}' has an unsafe path and was dropped`, skill.name));
          continue;
        }
        filesMapPut(files, { path: `.agents/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands fallback: -> Agent Skills --------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Agent Skills directory`, cmd.name));
      }
      const fm: Record<string, unknown> = { name: safeName };
      const rawDesc = cmd.description ?? firstNonEmptyLine(cmd.body) ?? '';
      const description = rawDesc.length > 0 ? rawDesc : `Converted command '${cmd.name}'`;
      const desc = planSkillFrontmatter(safeName, description, { kind: 'commands', item: cmd.name, diagnostics });
      fm.description = desc.description;
      if (cmd.allowedTools !== undefined) {
        const mapped = harnessToolList(ADAPTER_ID, cmd.allowedTools, 'commands', cmd.name, diagnostics, ctx);
        fm['allowed-tools'] = mapped.join(' ');
      }
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' is not representable in an Agent Skill; dropped`, cmd.name),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no agents-md equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in an Agent Skill; dropped`, cmd.name),
        );
      }
      const ph = agentsMdPlaceholders.fromCanonical(cmd.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'commands', d.message, cmd.name));
      const target = `.agents/skills/${safeName}/SKILL.md`;
      if (files.has(target)) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command '${cmd.name}' converted to a skill at ${target}, which was already planned by another artifact and was not overwritten`, cmd.name),
        );
        continue;
      }
      const content = serializeFrontmatter(fm, ph.text.trim());
      filesMapPut(files, { path: target, content });
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' converted to an Agent Skill at ${target}; slash-command invocation semantics are lost (Agent Skills has no disable-model-invocation field)`,
          cmd.name,
        ),
      );
    }
  }

  // ---- agents: no equivalent -> dropped -----------------------------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'agents',
          `Agent '${agent.name}' has no equivalent in agents-md (AGENTS.md and Agent Skills define no agent/subagent artifact); dropped`,
          agent.name,
        ),
      );
    }
  }

  // ---- MCP: no equivalent -> dropped --------------------------------------
  if (wantKind(kinds, 'mcp')) {
    for (const server of bundle.mcpServers) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'mcp',
          `MCP server '${server.name}' has no equivalent in agents-md (AGENTS.md and Agent Skills define no MCP configuration); dropped`,
          server.name,
        ),
      );
    }
  }

  // ---- hooks: no equivalent -> dropped ------------------------------------
  if (wantKind(kinds, 'hooks')) {
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'hooks',
          `Hook for event '${hook.event}' has no equivalent in agents-md; dropped`,
          hookItemName(hook),
        ),
      );
    }
  }

  // ---- permissions: no equivalent -> dropped ------------------------------
  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
    if (bundle.permissions !== undefined) {
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        for (const rule of bundle.permissions[effect]) {
          diagnostics.push(
            diag(
              'warn',
              'dropped',
              'permissions',
              `Permission rule '${rule}' (${effect}) has no equivalent in agents-md; dropped`,
              rule,
            ),
          );
        }
      }
    }
  }

  return { files: [...files.values()], diagnostics };
}

export const agentsMdAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'AGENTS.md + Agent Skills (generic)',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'none',
    skills: 'partial',
    commands: 'none',
    agents: 'none',
    mcp: 'none',
    hooks: 'none',
    permissions: 'none',
  },
  async detect(root: string): Promise<boolean> {
    return (await pathExists(path.join(root, 'AGENTS.md'))) || (await pathExists(path.join(root, '.agents')));
  },
  read,
  plan,
};

export default agentsMdAdapter;
