/**
 * Harness variables such as `${CLAUDE_SKILL_DIR}`: values only the harness that
 * defines them fills in.  They have no portable equivalent, so every adapter
 * writes them unchanged and this module reports them, once per item and
 * variable, for all adapters (it runs in the registry, after `plan`).
 */

import type { ArtifactKind, Bundle, Diagnostic, HarnessId, PlannedFile } from '../ir/types.js';
import { diag, hookItemName, wantKind } from './common.js';

type VariableKind = Extract<ArtifactKind, 'skills' | 'commands' | 'agents' | 'mcp' | 'hooks'>;

interface HarnessVariables {
  names: readonly string[];
  kinds: readonly VariableKind[];
  /** Harnesses documented to provide the variables in those kinds. */
  providers: readonly HarnessId[];
  /** Set when a provider fills them in only in files with this name. */
  providerFile?: RegExp;
}

const TEXT_KINDS = ['skills', 'commands', 'agents'] as const;

/** Sources: docs/research-final/{claude-code,gemini-cli,cursor,github-copilot,windsurf}.md. */
const HARNESS_VARIABLES: readonly HarnessVariables[] = [
  {
    names: ['CLAUDE_SESSION_ID', 'CLAUDE_EFFORT', 'CLAUDE_SKILL_DIR', 'CLAUDE_PROJECT_DIR'],
    kinds: TEXT_KINDS,
    providers: ['claude-code'],
  },
  { names: ['CLAUDE_PROJECT_DIR'], kinds: ['mcp'], providers: ['claude-code'] },
  { names: ['CLAUDE_PROJECT_DIR'], kinds: ['hooks'], providers: ['claude-code', 'gemini-cli'] },
  {
    names: ['CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA'],
    kinds: [...TEXT_KINDS, 'mcp', 'hooks'],
    providers: ['claude-code'],
  },
  {
    names: ['GEMINI_PROJECT_DIR', 'GEMINI_PLANS_DIR', 'GEMINI_SESSION_ID', 'GEMINI_CWD'],
    kinds: ['hooks'],
    providers: ['gemini-cli'],
  },
  { names: ['ROOT_WORKSPACE_PATH', 'DEVIN_PROJECT_DIR'], kinds: ['hooks'], providers: ['windsurf'] },
  {
    names: ['GROK_HOOK_EVENT', 'GROK_HOOK_NAME', 'GROK_SESSION_ID', 'GROK_WORKSPACE_ROOT', 'GROK_PLUGIN_ROOT', 'GROK_PLUGIN_DATA'],
    kinds: ['hooks'],
    providers: ['grok'],
  },
  { names: ['selection'], kinds: ['commands'], providers: ['copilot'], providerFile: /\.prompt\.md$/ },
  {
    names: ['workspaceFolder', 'workspaceFolderBasename', 'userHome', 'pathSeparator', '/'],
    kinds: ['mcp'],
    providers: ['cursor'],
  },
];

/** True for variables that look like `${ENV_VAR}` in items of `kind` but must not be rewritten as one. */
export function isHarnessVariable(kind: VariableKind, name: string): boolean {
  return HARNESS_VARIABLES.some((v) => v.kinds.includes(kind) && v.names.includes(name));
}

interface VariableItem {
  kind: VariableKind;
  name: string;
  field: string;
  text: string;
}

function variableItems(bundle: Bundle, kinds: ArtifactKind[]): VariableItem[] {
  const items: VariableItem[] = [];
  for (const kind of TEXT_KINDS) {
    for (const item of bundle[kind]) items.push({ kind, name: item.name, field: 'body', text: item.body });
  }
  for (const s of bundle.mcpServers) {
    const text = JSON.stringify([s.command, s.args, s.env, s.cwd, s.url, s.headers, s.headersHelper, s.oauth]);
    items.push({ kind: 'mcp', name: s.name, field: 'value', text });
  }
  for (const h of bundle.hooks) {
    items.push({ kind: 'hooks', name: hookItemName(h), field: 'command', text: h.command ?? '' });
  }
  return items.filter((item) => wantKind(kinds, item.kind));
}

/** `${NAME}`; hook commands run in a shell, where `$NAME` is the same variable. */
function usesVariable(item: VariableItem, name: string): boolean {
  if (item.text.includes(`\${${name}}`)) return true;
  return item.kind === 'hooks' && new RegExp(`\\$${name}(?!\\w)`).test(item.text);
}

/** Report harness variables that `plan` wrote for a target that does not provide them. */
export function harnessVariableDiagnostics(
  targetId: HarnessId,
  bundle: Bundle,
  kinds: ArtifactKind[],
  plan: { files: PlannedFile[]; diagnostics: Diagnostic[] },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const written = plan.files.map((f) => (typeof f.content === 'string' ? f.content : '')).join('\n');
  const isWritten = ({ text }: VariableItem): boolean => written.includes(text) || written.includes(JSON.stringify(text).slice(1, -1));
  for (const item of variableItems(bundle, kinds)) {
    const own = [...plan.diagnostics, ...out].filter((d) => d.kind === item.kind && d.item === item.name);
    // Several hooks can have the same name; one of them may be dropped and another written.
    if (own.some((d) => d.code === 'dropped' && d.field === undefined) && !(item.kind === 'hooks' && isWritten(item))) continue;
    for (const group of HARNESS_VARIABLES) {
      if (!group.kinds.includes(item.kind)) continue;
      const { providerFile } = group;
      const providesHere = providerFile === undefined || plan.files.some((f) => providerFile.test(f.path));
      if (group.providers.includes(targetId) && providesHere) continue;
      for (const name of group.names) {
        const variable = `\${${name}}`;
        if (!usesVariable(item, name) || !written.includes(name)) continue;
        if (own.some((d) => d.message.includes(variable))) continue;
        const message = `Variable ${variable} is filled in by ${group.providers.join('/')}${providerFile ? ' prompt files' : ''} only; written as literal text for ${targetId}`;
        out.push(diag('warn', 'lossy', item.kind, message, item.name, item.field));
      }
    }
  }
  return out;
}
