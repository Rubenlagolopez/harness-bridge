/**
 * Shared helpers for the Cursor (Agents Window) and Grok (Cursor Terminal UI)
 * adapters.  Both surfaces share the AGENTS.md instruction format and the
 * subagent markdown schema (name/description/model/readonly/is_background), and
 * neither has a documented placeholder substitution syntax for skills/commands.
 */

import * as path from 'node:path';
import {
  copyPlainObject,
  diag,
  isPlainObject,
  kebabFromPath,
  reportForeignExtras,
  resolveModel,
  setItemExtra,
  sortByName,
  toKebab,
  trimBody,
} from './common.js';
import {
  placeholderFallback,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import { parseRuleString } from '../ir/tools.js';
import {
  asBoolean,
  asString,
  parseFrontmatter,
  serializeFrontmatter,
} from '../util/frontmatter.js';
import { isHarnessVariable } from './harness-variables.js';
import { readTextIfExists, walkFiles } from '../util/fs.js';
import type {
  Agent,
  Bundle,
  Diagnostic,
  PlannedFile,
  Scope,
} from '../ir/types.js';

export type SurfaceId = 'cursor' | 'grok';

/** Skills/commands in Cursor/Grok have no documented placeholder substitution. */
export function plainPlaceholderCodec(id: SurfaceId, label: string): PlaceholderCodec {
  return {
    id,
    supports: { skills: [], commands: [] },
    toCanonical(text: string): string {
      return text;
    },
    fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
      const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
      const out = replaceCanonicalPlaceholders(text, (token) => {
        diagnostics.push({
          code: 'lossy',
          message: `${label} has no documented placeholder substitution syntax; ${token.raw} replaced with readable text`,
        });
        return placeholderFallback(token);
      });
      return { text: out, diagnostics };
    },
  };
}

// ---------------------------------------------------------------------------
// Cursor/Grok variable syntax helpers
// ---------------------------------------------------------------------------

/** Convert bare `${NAME}` env references (Copilot/Claude) to Cursor `${env:NAME}`; harness variables stay literal. */
export function cursorEnvSyntax(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
    if (isHarnessVariable('mcp', name)) return match;
    return `\${env:${name}}`;
  });
}

/** Convert Cursor `${env:NAME}` references to bare `${NAME}` (Copilot/Grok style). */
export function bareEnvSyntax(value: string): string {
  return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => `\${${name}}`);
}

export function mapStrings(values: string[], fn: (v: string) => string): string[];
export function mapStrings(values: Record<string, string>, fn: (v: string) => string): Record<string, string>;
export function mapStrings(
  values: string[] | Record<string, string>,
  fn: (v: string) => string,
): string[] | Record<string, string> {
  if (Array.isArray(values)) return values.map(fn);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) out[k] = fn(v);
  return out;
}

// ---------------------------------------------------------------------------
// Subagents (shared schema on both surfaces)
// ---------------------------------------------------------------------------

export interface AgentSurfaceConfig {
  adapterId: SurfaceId;
  /** POSIX directory relative to the scope root, e.g. `.cursor/agents` or `.grok/agents` */
  dirRel: string;
  label: string;
}

export async function readSurfaceAgents(
  root: string,
  scope: Scope,
  bundle: Bundle,
  cfg: AgentSurfaceConfig,
): Promise<void> {
  const agentsRoot = path.join(root, ...cfg.dirRel.split('/'));
  const files = (await walkFiles(agentsRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const agents: Agent[] = [];
  for (const rel of files) {
    const text = await readTextIfExists(path.join(agentsRoot, ...rel.split('/')));
    if (text === undefined) continue;
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'agents',
          `Agent file '${rel}' has invalid frontmatter and was skipped: ${parsed.error}`,
          rel,
        ),
      );
      continue;
    }
    const data = parsed.data;
    const fmName = asString(data.name);
    const name = toKebab(fmName ?? kebabFromPath(rel), 'agent');
    const agent: Agent = {
      name,
      scope,
      sourcePath: `${cfg.dirRel}/${rel}`,
      description: asString(data.description) ?? '',
      body: trimBody(parsed.body),
    };
    const model = asString(data.model);
    if (model !== undefined && model.trim().length > 0 && model.trim() !== 'inherit') {
      agent.model = model;
    }
    const readonly = asBoolean(data.readonly);
    if (readonly === true) agent.disallowedTools = ['bash', 'edit', 'write'];

    const extra: Record<string, unknown> = {};
    if (asBoolean(data.is_background) === true) extra.is_background = true;
    const mappedKeys = new Set(['name', 'description', 'model', 'readonly', 'is_background']);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!mappedKeys.has(k)) extraFm[k] = v;
    }
    extra.frontmatter = extraFm;
    setItemExtra(agent, cfg.adapterId, extra);
    agents.push(agent);
  }
  bundle.agents.push(...sortByName(agents));
}

export function planSurfaceAgents(
  bundle: Bundle,
  files: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
  cfg: AgentSurfaceConfig,
  modelMap?: Record<string, string>,
): void {
  const readOnlyTools = new Set(['read', 'grep', 'glob', 'list', 'webfetch', 'websearch']);
  for (const agent of bundle.agents) {
    // Cursor and Grok have the same fields for agents.
    const fromSurface = bundle.source === 'cursor' || bundle.source === 'grok';
    reportForeignExtras(cfg.adapterId, 'agents', agent.name, agent.extra, diagnostics, fromSurface ? ['is_background'] : []);
    const aExtra = isPlainObject(agent.extra?.[cfg.adapterId]) ? agent.extra![cfg.adapterId]! : {};
    const extraFm = copyPlainObject(aExtra.frontmatter);
    const safeName = toKebab(agent.name, 'agent');
    if (safeName !== agent.name) {
      diagnostics.push(
        diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for ${cfg.label}`, agent.name, 'name'),
      );
    }
    const fm: Record<string, unknown> = { ...extraFm };
    fm.name = safeName;
    if (agent.description.trim().length > 0) fm.description = agent.description;
    else delete fm.description;
    if (agent.model !== undefined) {
      fm.model = resolveModel(
        cfg.adapterId,
        'agents',
        agent.name,
        agent.model,
        modelMap,
        diagnostics,
        `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for ${cfg.label}`,
      );
    } else {
      delete fm.model;
    }

    let readonly: boolean | undefined;
    if (agent.tools !== undefined) {
      const tools = agent.tools.map((t) => parseRuleString(t).tool);
      if (agent.tools.length > 0 && tools.every((t) => readOnlyTools.has(t))) {
        readonly = true;
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'agents',
            `${cfg.label} subagents have no tools allowlist; agent '${agent.name}' tools (${agent.tools.join(', ')}) approximated as readonly: true`,
            agent.name,
            'tools',
          ),
        );
      } else {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `${cfg.label} subagents have no tools allowlist; agent '${agent.name}' tools (${agent.tools.join(', ')}) not carried over`,
            agent.name,
            'tools',
          ),
        );
      }
    }
    if (agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
      const disallowed = new Set(agent.disallowedTools.map((t) => parseRuleString(t).tool));
      if (['bash', 'edit', 'write'].every((t) => disallowed.has(t))) {
        readonly = true;
        if (!fromSurface) diagnostics.push(
          diag(
            'warn',
            'approximated',
            'agents',
            `Agent '${agent.name}' disallowedTools (${agent.disallowedTools.join(', ')}) approximated as readonly: true for ${cfg.label}`,
            agent.name,
            'disallowedTools',
          ),
        );
      } else {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `${cfg.label} subagents have no tools allowlist; agent '${agent.name}' disallowedTools (${agent.disallowedTools.join(', ')}) not carried over`,
            agent.name,
            'disallowedTools',
          ),
        );
      }
    }
    if (agent.mode !== undefined) {
      diagnostics.push(
        diag('warn', 'lossy', 'agents', `Agent '${agent.name}' mode '${agent.mode}' has no ${cfg.label} subagent equivalent; omitted`, agent.name, 'mode'),
      );
    }
    if (readonly === true) fm.readonly = true;
    else delete fm.readonly;
    if (agent.extra?.cursor?.is_background === true || agent.extra?.grok?.is_background === true) fm.is_background = true;
    else delete fm.is_background;

    const content = serializeFrontmatter(fm, agent.body.trim());
    files.set(`${cfg.dirRel}/${safeName}.md`, { path: `${cfg.dirRel}/${safeName}.md`, content });
  }
}
