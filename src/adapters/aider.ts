/**
 * Aider adapter (authoritative reference: docs/research-final/aider.md).
 *
 * Aider is a terminal pair-programming tool without tool-calling agent
 * artifacts.  Its customization surface is:
 *  - read-only context files (CONVENTIONS.md convention + `.aider.conf.yml`
 *    `read:` list)
 *  - `.aider.conf.yml` YAML config options (preserved in bundle extra)
 *
 * Everything else (rules, skills, commands, agents, MCP, hooks, permissions)
 * has no native Aider equivalent.  Rules/skills/commands are appended as
 * always-on sections of CONVENTIONS.md with `approximated` diagnostics where
 * sensible; agents/MCP/hooks/permissions are dropped with diagnostics.
 * `.aider.conf.yml` is written with YAML deep-merge so unrelated keys survive.
 */

import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  ALL_KINDS,
  createBundle,
  diag,
  hookItemName,
  isPlainObject,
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
  wantKind,
} from './common.js';
import {
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import { registerToolMap } from '../ir/tools.js';
import { asString } from '../util/frontmatter.js';
import { pathExists, readTextIfExists } from '../util/fs.js';
import type {
  Adapter,
  ArtifactKind,
  Bundle,
  Command,
  Diagnostic,
  Instruction,
  PlannedFile,
  Scope,
  Skill,
} from '../ir/types.js';

// ---------------------------------------------------------------------------
// Registration (Aider documents no tool names and no event hooks)
// ---------------------------------------------------------------------------

registerToolMap('aider', {
  toCanonical: {},
  fromCanonical: {},
});

export const aiderPlaceholders: PlaceholderCodec = {
  id: 'aider',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    // Aider context files document no placeholder substitution.
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Aider read-only context files have no placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('aider', aiderPlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'aider' as const;
const CONFIG_FILE = '.aider.conf.yml';
const CONVENTIONS_FILE = 'CONVENTIONS.md';

function copyPlainObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? (stripUndefinedDeep(value) as Record<string, unknown>) : {};
}

function filesMapPut(map: Map<string, PlannedFile>, file: PlannedFile): void {
  map.set(file.path, file);
}

function normalizeRelPath(raw: string): string | undefined {
  const s = raw.trim().replace(/\\/g, '/');
  if (s.length === 0 || s.startsWith('/') || s.startsWith('~') || /^[A-Za-z]:/.test(s)) return undefined;
  if (/^https?:\/\//i.test(s)) return undefined;
  const normalized = path.posix.normalize(s);
  if (normalized === '.' || normalized.length === 0 || normalized.startsWith('../') || normalized === '..') return undefined;
  if (normalized.split('/').some((seg) => seg === '' || seg === '..')) return undefined;
  return normalized;
}

function safeRelFile(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  if (/^[A-Za-z]:/.test(rel) || /[\u0000-\u001f\u007f]/.test(rel)) return false;
  if (rel === CONFIG_FILE) return false;
  return rel.split('/').every(
    (s) => s.length > 0 && s !== '.' && s !== '..' && Buffer.byteLength(s, 'utf8') <= 200,
  );
}

interface ReadConfigResult {
  exists: boolean;
  config: Record<string, unknown>;
}

async function readConfig(root: string, bundle: Bundle): Promise<ReadConfigResult> {
  const filePath = path.join(root, CONFIG_FILE);
  const text = await readTextIfExists(filePath);
  if (text === undefined) return { exists: false, config: {} };
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (err) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'parse-error',
        'instructions',
        `${CONFIG_FILE} is not valid YAML: ${err instanceof Error ? err.message : String(err)}`,
        CONFIG_FILE,
      ),
    );
    return { exists: true, config: {} };
  }
  if (parsed === null || parsed === undefined) return { exists: true, config: {} };
  if (!isPlainObject(parsed)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'instructions', `${CONFIG_FILE} top-level value is not a mapping`, CONFIG_FILE),
    );
    return { exists: true, config: {} };
  }
  return { exists: true, config: parsed };
}

function readListFromConfig(
  config: Record<string, unknown>,
  bundle: Bundle,
): string[] {
  const raw = config.read;
  if (raw === undefined) return [];
  const entries: string[] = [];
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (t.length > 0) entries.push(t);
    return entries;
  }
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (typeof value !== 'string') {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'instructions', `${CONFIG_FILE} "read" contains a non-string entry; skipped`, CONFIG_FILE),
        );
        continue;
      }
      const trimmed = value.trim();
      if (trimmed.length > 0) entries.push(trimmed);
    }
    return entries;
  }
  bundle.diagnostics.push(
    diag(
      'warn',
      'parse-error',
      'instructions',
      `${CONFIG_FILE} "read" must be a string or list of strings; skipped`,
      CONFIG_FILE,
    ),
  );
  return [];
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const { config } = await readConfig(root, bundle);
  const readEntries = readListFromConfig(config, bundle);

  // Preserve all config keys except the mapped `read` list.
  const extraConfig: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (k === 'read') continue;
    extraConfig[k] = v;
  }
  if (Object.keys(extraConfig).length > 0) {
    bundle.extra ??= {};
    const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
    existing.config = stripUndefinedDeep(extraConfig);
    bundle.extra[ADAPTER_ID] = existing;
  }

  const candidates: string[] = [];
  const pushCandidate = (raw: string) => {
    const rel = normalizeRelPath(raw);
    if (rel === undefined) {
      if (raw.trim().length > 0) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'unverified',
            'instructions',
            `Read entry '${raw}' points outside the project or is not a local file and was not read`,
            raw,
          ),
        );
      }
      return;
    }
    if (!candidates.includes(rel)) candidates.push(rel);
  };
  for (const entry of readEntries) pushCandidate(entry);
  if (await pathExists(path.join(root, CONVENTIONS_FILE))) pushCandidate(CONVENTIONS_FILE);

  const instructions: Instruction[] = [];
  for (const rel of candidates) {
    const text = await readTextIfExists(path.join(root, ...rel.split('/')));
    if (text === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'instructions', `Read file '${rel}' was not found; skipped`, rel),
      );
      continue;
    }
    const dir = path.posix.dirname(rel);
    const ins: Instruction = {
      name: kebabFromPath(rel, false),
      scope,
      sourcePath: rel,
      dir: dir === '.' ? '' : dir,
      body: text,
    };
    setItemExtra(ins, ADAPTER_ID, { file: rel });
    instructions.push(ins);
  }
  bundle.instructions.push(...sortByName(instructions));
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  if (wantKind(kinds, 'instructions')) await readInstructions(root, opts.scope, bundle);
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

function renderSkillSection(skill: Skill, body: string): string {
  const lines: string[] = [`## Skill: ${skill.name}`];
  if (skill.description.trim().length > 0) lines.push('', skill.description.trim());
  if (body.trim().length > 0) lines.push('', body.trim());
  return lines.join('\n');
}

function renderCommandSection(cmd: Command, body: string): string {
  const lines: string[] = [`## Command: ${cmd.name}`];
  if (cmd.description !== undefined && cmd.description.trim().length > 0) {
    lines.push('', cmd.description.trim());
  }
  if (body.trim().length > 0) lines.push('', body.trim());
  return lines.join('\n');
}

interface InstructionGroup {
  entries: { ins: Instruction; ownHint: boolean }[];
}

function plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const conventionsSections: string[] = [];

  // ---- instructions -------------------------------------------------------
  const groups = new Map<string, InstructionGroup>();
  const addInstruction = (target: string, ins: Instruction, ownHint: boolean) => {
    const group = groups.get(target) ?? { entries: [] };
    group.entries.push({ ins, ownHint });
    groups.set(target, group);
  };

  if (wantKind(kinds, 'instructions')) {
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file', 'instructionsEntry']);
      const iExtra = isPlainObject(ins.extra?.[ADAPTER_ID]) ? ins.extra[ADAPTER_ID] : {};
      const hint = asString(iExtra.file);
      let target = CONVENTIONS_FILE;
      let ownHint = false;
      if (hint !== undefined) {
        if (safeRelFile(hint)) {
          target = hint;
          ownHint = true;
        } else {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'instructions',
              `Instruction '${ins.name}' has unsafe file hint '${hint}'; appended to ${CONVENTIONS_FILE} instead`,
              ins.name,
            ),
          );
        }
      }
      if (!ownHint) {
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'instructions',
            `Instruction '${ins.name}' written to ${CONVENTIONS_FILE} as always-read context (Aider has no per-harness instruction file layout; nested/local placement is lost)`,
            ins.name,
          ),
        );
      }
      addInstruction(target, ins, ownHint);
    }
  }

  // ---- rules fallback: appended to CONVENTIONS.md -------------------------
  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
    }
    const fallback = planRulesAsInstructionSections(bundle.rules, ADAPTER_ID, {
      allowNestedDirs: false,
      nestedFileName: CONVENTIONS_FILE,
    });
    diagnostics.push(...fallback.diagnostics);
    for (const sections of fallback.sectionsByDir.values()) {
      for (const section of sections) conventionsSections.push(section);
    }
  }

  // ---- skills fallback: appended to CONVENTIONS.md ------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of sortByName(bundle.skills)) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName', 'frontmatterName']);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'skills',
          `Skill '${skill.name}' has no Aider skill format; appended to ${CONVENTIONS_FILE} as always-on context (activation logic and scripts/supporting files are lost)`,
          skill.name,
        ),
      );
      const droppedFields: string[] = [];
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) droppedFields.push('allowedTools');
      if (skill.disableModelInvocation !== undefined) droppedFields.push('disableModelInvocation');
      if (skill.license !== undefined) droppedFields.push('license');
      if (skill.compatibility !== undefined) droppedFields.push('compatibility');
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) droppedFields.push('metadata');
      if (droppedFields.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'skills',
            `Field(s) ${droppedFields.join(', ')} are not representable in Aider; dropped for skill '${skill.name}'`,
            skill.name,
          ),
        );
      }
      if (skill.files.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'skills',
            `Supporting files (${skill.files.map((f) => f.path).join(', ')}) cannot be discovered or bundled by Aider; dropped`,
            skill.name,
          ),
        );
      }
      const ph = aiderPlaceholders.fromCanonical(skill.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'skills', d.message, skill.name));
      conventionsSections.push(renderSkillSection(skill, ph.text));
    }
  }

  // ---- commands fallback: appended to CONVENTIONS.md ----------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command argumentHint '${cmd.argumentHint}' has no Aider equivalent; dropped`,
            cmd.name,
          ),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag(
            'warn',
            'model',
            'commands',
            `Model '${cmd.model}' for command '${cmd.name}' has no Aider command equivalent; dropped (verify model config in ${CONFIG_FILE})`,
            cmd.name,
          ),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in Aider; dropped`, cmd.name),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command allowedTools (${cmd.allowedTools.join(', ')}) are not representable in Aider; dropped`,
            cmd.name,
          ),
        );
      }
      const ph = aiderPlaceholders.fromCanonical(cmd.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'commands', d.message, cmd.name));
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' has no Aider command template format; appended to ${CONVENTIONS_FILE} as a prompt section (placeholders replaced, no slash-command invocation)`,
          cmd.name,
        ),
      );
      conventionsSections.push(renderCommandSection(cmd, ph.text));
    }
  }

  if (conventionsSections.length > 0) {
    const existing = groups.get(CONVENTIONS_FILE);
    if (!existing) {
      groups.set(CONVENTIONS_FILE, { entries: [] });
    }
  }

  // Write instruction / appended-section files and collect the read list.
  const readList: string[] = [];
  for (const [target, group] of groups) {
    const hasSections = target === CONVENTIONS_FILE && conventionsSections.length > 0;
    let content: string;
    if (group.entries.length === 0) {
      content = conventionsSections.map((s) => s.trim()).filter((s) => s.length > 0).join('\n\n');
      if (content.length > 0) content += '\n';
    } else if (group.entries.length === 1) {
      const { ins } = group.entries[0]!;
      if (hasSections) {
        const parts: string[] = [];
        if (ins.body.trim().length > 0) parts.push(ins.body.trim());
        for (const s of conventionsSections) if (s.trim().length > 0) parts.push(s.trim());
        content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
      } else {
        content = ins.body;
      }
    } else {
      for (const { ins } of group.entries) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Multiple instructions (${group.entries.map((e) => e.ins.name).join(', ')}) merged into ${target}; Aider has one read-only context file per path`,
            ins.name,
          ),
        );
      }
      const parts: string[] = [];
      for (const { ins } of group.entries) {
        if (ins.body.trim().length > 0) parts.push(ins.body.trim());
      }
      if (hasSections) {
        for (const s of conventionsSections) if (s.trim().length > 0) parts.push(s.trim());
      }
      content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
    }
    filesMapPut(files, { path: target, content });
    readList.push(target);
  }
  if (conventionsSections.length > 0 && !readList.includes(CONVENTIONS_FILE)) {
    readList.push(CONVENTIONS_FILE);
  }
  readList.sort();

  // ---- agents: no equivalent -> dropped -----------------------------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'agents',
          `Agent '${agent.name}' has no Aider equivalent (Aider has no agent/subagent files or system-prompt field); dropped (prompt, tools/model/mode restrictions lost)`,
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
          `MCP server '${server.name}' has no Aider equivalent (Aider has no MCP client configuration); dropped`,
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
          `Hook for event '${hook.event}' (${hook.type} handler) has no Aider equivalent; Aider has no lifecycle hook system, dropped`,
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
              `Permission rule '${rule}' (${effect}) has no Aider equivalent (Aider only offers yes-always); dropped`,
              rule,
            ),
          );
        }
      }
    }
  }

  // ---- .aider.conf.yml ----------------------------------------------------
  const ownBundleExtra = isPlainObject(bundle.extra?.[ADAPTER_ID]) ? bundle.extra[ADAPTER_ID] : {};
  const ownConfig = copyPlainObject(ownBundleExtra.config);
  const config: Record<string, unknown> = { ...ownConfig };
  if (readList.length > 0) config.read = readList;
  if (Object.keys(config).length > 0) {
    let content = stringifyYaml(config, { lineWidth: 0 });
    if (!content.endsWith('\n')) content += '\n';
    filesMapPut(files, { path: CONFIG_FILE, content, merge: 'yaml' });
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const aiderAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Aider',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'none',
    skills: 'none',
    commands: 'none',
    agents: 'none',
    mcp: 'none',
    hooks: 'none',
    permissions: 'none',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, CONFIG_FILE))) ||
      (await pathExists(path.join(root, CONVENTIONS_FILE)))
    );
  },
  read,
  plan,
};

export default aiderAdapter;
