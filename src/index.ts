/**
 * harness-bridge public API.
 *
 *   readHarness(id, opts)  -> canonical IR Bundle
 *   writeHarness(id, ...)  -> plan + safe write under --out
 *   convert(opts)          -> read source, plan/write each target, loss report data
 *   check(opts)            -> compare what convert would write with disk, writing nothing
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ARTIFACT_KINDS } from './ir/types.js';
import { getAdapter, detectHarnesses, listAdapters, isHarnessId } from './adapters/registry.js';
import { applySourceOverrides, ignorePatternsFor, type SourceOverrides } from './config.js';
import { readHookScripts } from './hook-scripts.js';
import { rewriteSecrets, writtenRewrite, type SecretMode, type SecretVariable } from './secrets.js';
import { diffComparison } from './util/diff.js';
import { comparePlannedFiles, writePlannedFiles, type FileComparison, type WriteResult } from './util/fs.js';
import { withoutSourceText } from './util/mask.js';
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
export * from './config.js';
export { SECRET_MODES, type SecretMode, type SecretVariable } from './secrets.js';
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
  const bundle = await readBundle(adapter, src, scope, normalizeKinds(opts.kinds));
  return { adapter, root: src, bundle };
}

/** Read a source tree. Parser messages quote the file, so the quoted text is cut from the diagnostics. */
async function readBundle(adapter: Adapter, src: string, scope: Scope, kinds: ArtifactKind[]): Promise<Bundle> {
  const bundle = await adapter.read(src, { scope, kinds });
  for (const d of bundle.diagnostics) {
    if (d.code === 'parse-error') d.message = withoutSourceText(d.message);
  }
  return bundle;
}

export interface WriteHarnessOptions {
  out?: string;
  kinds?: ArtifactKind[];
  force?: boolean;
  dryRun?: boolean;
  options?: AdapterOptions;
  /** Model names to replace, see `PlanOptions.modelMap`. */
  modelMap?: Record<string, string>;
  /** What to do with literal secrets; default `copy`. */
  secrets?: SecretMode;
}

export interface WriteHarnessResult {
  files: PlannedFile[];
  diagnostics: Diagnostic[];
  /** Environment variables the written config expects (`secrets: 'env'`). */
  variables?: SecretVariable[];
  write?: WriteResult;
}

export async function writeHarness(
  id: HarnessId | string,
  bundle: Bundle,
  opts: WriteHarnessOptions = {},
): Promise<WriteHarnessResult> {
  const { id: _id, ...plan } = planTarget(getAdapter(id), bundle, normalizeKinds(opts.kinds), opts);
  if (opts.dryRun) return plan;
  return { ...plan, write: await writePlannedFiles(opts.out ?? '.', plan.files, { force: opts.force === true }) };
}

/** What to convert; shared by `convert` and `check`. */
export interface ConversionOptions extends SourceOverrides {
  from: HarnessId | 'auto';
  to: HarnessId | HarnessId[];
  src?: string;
  out?: string;
  kinds?: ArtifactKind[];
  scope?: Scope;
  options?: AdapterOptions;
  /** Model names to replace, see `PlanOptions.modelMap`. */
  modelMap?: Record<string, string>;
  /**
   * Inline `@path` instruction imports for targets without imports.  Done here
   * and not in `plan`, which never reads files; see `expandInstructionImports`.
   */
  expandImports?: boolean;
  /**
   * What to do with literal secrets in MCP `env`/headers and similar fields:
   * `copy` them (default), write a reference to an environment variable
   * (`env`), or leave them out (`strip`).
   */
  secrets?: SecretMode;
  /**
   * Copy scripts that hook commands run through a project-relative path into
   * the target's hook folder and point the commands to the copies.  Default:
   * only report them.
   */
  copyHookScripts?: boolean;
}

export interface ConvertOptions extends ConversionOptions {
  force?: boolean;
  dryRun?: boolean;
}

/** A planned file compared with the output tree, without its (unmasked) content. */
export interface CheckedFile extends Omit<FileComparison, 'before' | 'after'> {
  /** Unified diff from disk to what convert would write, secrets masked; only with `diff: true`. */
  diff?: string;
}

export interface ConvertTargetResult {
  id: HarnessId;
  files: PlannedFile[];
  diagnostics: Diagnostic[];
  /** Environment variables the target config expects (`secrets: 'env'`); names only. */
  variables?: SecretVariable[];
  write?: WriteResult;
  /** Dry run only: where each entry of `files` would really go. */
  preview?: CheckedFile[];
}

export interface ConvertResult {
  from: HarnessId;
  source: Bundle;
  targets: ConvertTargetResult[];
  /** `ignore` and `rename` entries that matched nothing. */
  warnings?: string[];
}

export interface CheckOptions extends ConversionOptions {
  diff?: boolean;
}

export interface CheckTargetResult {
  id: HarnessId;
  files: CheckedFile[];
  diagnostics: Diagnostic[];
  variables?: SecretVariable[];
}

export interface CheckResult {
  from: HarnessId;
  source: Bundle;
  targets: CheckTargetResult[];
  warnings?: string[];
  /** True when convert would change nothing. */
  inSync: boolean;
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

interface PlannedTarget {
  id: HarnessId;
  files: PlannedFile[];
  diagnostics: Diagnostic[];
  variables?: SecretVariable[];
}

/** Plan one target, applying the secrets mode. */
function planTarget(
  adapter: Adapter,
  source: Bundle,
  kinds: ArtifactKind[],
  opts: { options?: AdapterOptions; modelMap?: Record<string, string>; secrets?: SecretMode },
): PlannedTarget {
  const mode = opts.secrets ?? 'copy';
  const rewrite = rewriteSecrets(source, adapter.id, mode, kinds);
  const plan = adapter.plan(rewrite.bundle, { kinds, options: opts.options, modelMap: opts.modelMap });
  if (mode === 'copy') return { id: adapter.id, files: plan.files, diagnostics: plan.diagnostics };
  const { diagnostics, variables } = writtenRewrite(rewrite, plan);
  return {
    id: adapter.id,
    files: plan.files.map((file) => (file.merge ? { ...file, reportLiteralSecrets: true } : file)),
    diagnostics: [...plan.diagnostics, ...diagnostics],
    ...(variables.length > 0 ? { variables } : {}),
  };
}

/** Read the source and plan every target. Writes nothing. */
async function planConversion(
  opts: ConversionOptions,
): Promise<{ from: HarnessId; source: Bundle; targets: PlannedTarget[]; warnings?: string[] }> {
  const scope: Scope = opts.scope ?? 'project';
  const src = opts.src ?? (scope === 'user' ? os.homedir() : '.');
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
  const source = await readBundle(getAdapter(from), src, scope, kinds);
  const warnings = applySourceOverrides(source, opts, kinds);
  const ignoredScripts = new Set<string>();
  const planScripts = await readHookScripts(source, src, {
    copy: opts.copyHookScripts === true,
    isIgnored: (rel) => {
      const patterns = ignorePatternsFor(opts.ignore ?? [], rel);
      for (const pattern of patterns) ignoredScripts.add(`ignore pattern '${pattern}' matched nothing`);
      return patterns.length > 0;
    },
  });
  const sameTree = path.resolve(src) === path.resolve(opts.out ?? '.');
  const targets: PlannedTarget[] = [];
  for (const id of toList) {
    const scripts = planScripts(id, sameTree);
    const expanded = opts.expandImports ? await expandInstructionImports(scripts.bundle, src, id) : undefined;
    const planned = planTarget(getAdapter(id), expanded?.bundle ?? scripts.bundle, kinds, opts);
    if (expanded) planned.diagnostics.push(...expanded.diagnostics);
    scripts.finish(planned);
    targets.push(planned);
  }
  // A pattern that only matched a script did match something.
  const unmatched = warnings.filter((warning) => !ignoredScripts.has(warning));
  return { from, source, targets, ...(unmatched.length > 0 ? { warnings: unmatched } : {}) };
}

/** Compare every planned target with the output tree. */
async function compareTargets(outDir: string, targets: PlannedTarget[], diff: boolean): Promise<CheckedFile[][]> {
  const compared = await comparePlannedFiles(outDir, targets.map((t) => t.files));
  return compared.map((files) =>
    files.map((file) => {
      const text = diff ? diffComparison(file) : undefined;
      const { before, after, ...checked } = file;
      return text === undefined ? checked : { ...checked, diff: text };
    }),
  );
}

export async function convert(opts: ConvertOptions): Promise<ConvertResult> {
  const outDir = opts.out ?? '.';
  const { targets: planned, ...conversion } = await planConversion(opts);
  if (opts.dryRun) {
    const previews = await compareTargets(outDir, planned, false);
    return { ...conversion, targets: planned.map((target, i) => ({ ...target, preview: previews[i] })) };
  }
  const targets: ConvertTargetResult[] = [];
  for (const target of planned) {
    targets.push({ ...target, write: await writePlannedFiles(outDir, target.files, { force: opts.force === true }) });
  }
  return { ...conversion, targets };
}

/**
 * Compare what `convert` (with `force`) would write with the output tree.
 * Writes nothing.  Several targets are applied in order, as `convert` does, so
 * a shared path is compared with what the last target would leave there.
 */
export async function check(opts: CheckOptions): Promise<CheckResult> {
  const { targets: planned, ...conversion } = await planConversion(opts);
  const files = await compareTargets(opts.out ?? '.', planned, opts.diff === true);
  return {
    ...conversion,
    targets: planned.map(({ files: _planned, ...target }, i) => ({ ...target, files: files[i] ?? [] })),
    inSync: files.flat().every((file) => file.status === 'in-sync'),
  };
}

export { listAdapters };
