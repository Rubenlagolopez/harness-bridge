/**
 * harness-bridge public API.
 *
 *   readHarness(id, opts)  -> canonical IR Bundle
 *   writeHarness(id, ...)  -> plan + safe write under --out
 *   convert(opts)          -> read source, plan/write each target, loss report data
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ARTIFACT_KINDS } from './ir/types.js';
import { getAdapter, detectHarnesses, listAdapters, isHarnessId } from './adapters/registry.js';
import { writePlannedFiles, type WriteResult } from './util/fs.js';
import { expandInstructionImports } from './util/imports.js';
import type {
  Adapter,
  AdapterOptions,
  ArtifactKind,
  Bundle,
  Diagnostic,
  HarnessId,
  PlannedFile,
  Scope,
} from './ir/types.js';

const ALL_KINDS: ArtifactKind[] = [...ARTIFACT_KINDS];

export * from './ir/types.js';
export * from './ir/placeholders.js';
export * from './ir/tools.js';
export * from './ir/events.js';
export * from './util/frontmatter.js';
export * from './util/fs.js';
export * from './util/diagnostics.js';
export * from './util/imports.js';
export { parseModelMap } from './util/model-map.js';
export * from './adapters/registry.js';
export { claudeCodeAdapter } from './adapters/claude-code.js';
export { opencodeAdapter } from './adapters/opencode.js';
export { agentsMdAdapter } from './adapters/agents-md.js';

function normalizeKinds(kinds?: ArtifactKind[]): ArtifactKind[] {
  if (!kinds || kinds.length === 0) return [...ALL_KINDS];
  return kinds;
}

export interface ReadOptions {
  src?: string;
  scope?: Scope;
  kinds?: ArtifactKind[];
}

export interface ReadResult {
  adapter: Adapter;
  root: string;
  bundle: Bundle;
}

export async function readHarness(id: HarnessId | string, opts: ReadOptions = {}): Promise<Bundle> {
  const result = await readHarnessDetailed(id, opts);
  return result.bundle;
}

export async function readHarnessDetailed(id: HarnessId | string, opts: ReadOptions = {}): Promise<ReadResult> {
  const adapter = getAdapter(id);
  const scope: Scope = opts.scope ?? 'project';
  const src = opts.src ?? (scope === 'user' ? os.homedir() : '.');
  const srcStat = await fs.stat(src).catch(() => undefined);
  if (!srcStat || !srcStat.isDirectory()) {
    throw new Error(`Source directory '${src}' does not exist or is not a directory`);
  }
  const bundle = await adapter.read(src, { scope, kinds: normalizeKinds(opts.kinds) });
  return { adapter, root: src, bundle };
}

export interface WriteHarnessOptions {
  out?: string;
  kinds?: ArtifactKind[];
  force?: boolean;
  dryRun?: boolean;
  options?: AdapterOptions;
  /** Model names to replace, see `PlanOptions.modelMap`. */
  modelMap?: Record<string, string>;
}

export interface WriteHarnessResult {
  files: PlannedFile[];
  diagnostics: Diagnostic[];
  write?: WriteResult;
}

export async function writeHarness(
  id: HarnessId | string,
  bundle: Bundle,
  opts: WriteHarnessOptions = {},
): Promise<WriteHarnessResult> {
  const adapter = getAdapter(id);
  const kinds = normalizeKinds(opts.kinds);
  const plan = adapter.plan(bundle, { kinds, options: opts.options, modelMap: opts.modelMap });
  const outDir = opts.out ?? '.';
  if (opts.dryRun) {
    return { files: plan.files, diagnostics: plan.diagnostics };
  }
  const write = await writePlannedFiles(outDir, plan.files, { force: opts.force === true });
  return { files: plan.files, diagnostics: plan.diagnostics, write };
}

export interface ConvertOptions {
  from: HarnessId | 'auto';
  to: HarnessId | HarnessId[];
  src?: string;
  out?: string;
  kinds?: ArtifactKind[];
  scope?: Scope;
  force?: boolean;
  dryRun?: boolean;
  options?: AdapterOptions;
  /** Model names to replace, see `PlanOptions.modelMap`. */
  modelMap?: Record<string, string>;
  /**
   * Inline `@path` instruction imports for targets without imports.  Done here
   * and not in `plan`, which never reads files; see `expandInstructionImports`.
   */
  expandImports?: boolean;
}

export interface ConvertTargetResult {
  id: HarnessId;
  files: PlannedFile[];
  diagnostics: Diagnostic[];
  write?: WriteResult;
}

export interface ConvertResult {
  from: HarnessId;
  source: Bundle;
  targets: ConvertTargetResult[];
}

export async function resolveSourceHarness(from: HarnessId | 'auto', src: string): Promise<HarnessId> {
  if (from !== 'auto') {
    if (!isHarnessId(from)) throw new Error(`Unknown source harness id '${from}'`);
    return from;
  }
  const detected = await detectHarnesses(src);
  const implemented = detected.filter((id) => Object.values(getAdapter(id).supports).some((s) => s !== 'none'));
  const candidates = implemented.length > 0 ? implemented : detected;
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length === 0) throw new Error(`No harness configuration detected in '${src}'`);
  throw new Error(`Multiple harnesses detected in '${src}' (${candidates.join(', ')}); pass --from explicitly`);
}

/**
 * Hook command handlers often point at script files inside the source tree
 * (e.g. `.claude/hooks/lint.sh`).  Script files are not part of the canonical
 * IR and are never copied, so converting makes those references dangle.
 * Return one lossy diagnostic per referenced file that exists in the source
 * tree, so the conversion report tells the user to copy/rewrite it.
 */
async function hookScriptDiagnostics(bundle: Bundle, srcRoot: string): Promise<Diagnostic[]> {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const hook of bundle.hooks) {
    if (hook.type !== 'command' || !hook.command) continue;
    const tokens = hook.command.split(/\s+/);
    for (const raw of tokens) {
      const token = raw.replace(/^["'`(]+|["'`),;]+$/g, '');
      if (token.length === 0 || token.startsWith('-') || token.startsWith('/') || token.startsWith('~')) continue;
      if (/[$*?{}|<>]/.test(token)) continue;
      if (seen.has(token)) continue;
      const abs = path.resolve(srcRoot, token);
      const rel = path.relative(path.resolve(srcRoot), abs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      try {
        const st = await fs.stat(abs);
        if (!st.isFile()) continue;
      } catch {
        continue;
      }
      seen.add(token);
      out.push({
        level: 'warn',
        code: 'lossy',
        kind: 'hooks',
        item: hook.event,
        message: `Hook command references '${token}', a script file in the source tree; hook scripts are not copied — copy it to the target (and adjust the path) so the hook keeps working`,
      });
    }
  }
  return out;
}

export async function convert(opts: ConvertOptions): Promise<ConvertResult> {
  const scope: Scope = opts.scope ?? 'project';
  const src = opts.src ?? (scope === 'user' ? os.homedir() : '.');
  const outDir = opts.out ?? '.';
  const kinds = normalizeKinds(opts.kinds);
  const toList = Array.isArray(opts.to) ? opts.to : [opts.to];
  if (toList.length === 0) throw new Error('No target harness specified');
  for (const id of toList) {
    if (!isHarnessId(id)) throw new Error(`Unknown target harness id '${id}'`);
  }
  const srcStat = await fs.stat(src).catch(() => undefined);
  if (!srcStat || !srcStat.isDirectory()) {
    throw new Error(`Source directory '${src}' does not exist or is not a directory`);
  }
  const from = await resolveSourceHarness(opts.from, src);
  const sourceAdapter = getAdapter(from);
  const bundle = await sourceAdapter.read(src, { scope, kinds });
  const scriptDiags = await hookScriptDiagnostics(bundle, src);
  const targets: ConvertTargetResult[] = [];
  for (const targetId of toList) {
    const target = getAdapter(targetId);
    const expanded = opts.expandImports ? await expandInstructionImports(bundle, src, targetId) : undefined;
    const plan = target.plan(expanded?.bundle ?? bundle, { kinds, options: opts.options, modelMap: opts.modelMap });
    if (expanded) plan.diagnostics.push(...expanded.diagnostics);
    if (targetId !== from) plan.diagnostics.push(...scriptDiags.map((d) => ({ ...d })));
    let write: WriteResult | undefined;
    if (!opts.dryRun) {
      write = await writePlannedFiles(outDir, plan.files, { force: opts.force === true });
    }
    targets.push({ id: targetId, files: plan.files, diagnostics: plan.diagnostics, write });
  }
  return { from, source: bundle, targets };
}

export { listAdapters };
