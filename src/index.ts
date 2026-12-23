/**
 * harness-bridge public API.
 *
 *   readHarness(id, opts)  -> canonical IR Bundle
 *   writeHarness(id, ...)  -> plan + safe write under --out
 *   convert(opts)          -> read source, plan/write each target, loss report data
 *   check(opts)            -> compare what convert would write with disk, writing nothing
 *   explain(opts)          -> preview of what a conversion keeps and loses, without a source tree
 *   validateDirectory(id, dir) -> check the files of a harness against its documented format
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ARTIFACT_KINDS } from './ir/types.js';
import { getAdapter, detectHarnesses, listAdapters, isHarnessId } from './adapters/registry.js';
import { assertChain, convertVia, withStage, type Plan } from './chain.js';
import { applySourceOverrides, type SourceOverrides } from './config.js';
import { diffComparison } from './util/diff.js';
import { comparePlannedFiles, writePlannedFiles, type FileComparison, type PlanInspector, type WriteResult } from './util/fs.js';
import { withoutSourceText } from './util/mask.js';
import { expandInstructionImports } from './util/imports.js';
import { validateChange, type ValidationIssue } from './validate/index.js';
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
export {
  explain,
  type ExplainedChange,
  type ExplainedKind,
  type ExplainedTarget,
  type ExplainOptions,
  type ExplainResult,
  type Explanation,
} from './explain.js';
export { validateContent, validateDirectory, type DirectoryValidation, type ValidationIssue } from './validate/index.js';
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
   * Harnesses to pass through on the way to every target: `from -> via -> to`.
   * Losses add up, and each diagnostic has the `stage` it comes from.
   */
  via?: HarnessId[];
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
  write?: WriteResult;
  /** Dry run only: where each entry of `files` would really go. */
  preview?: CheckedFile[];
  /** What the written files would have wrong; an error means that nothing was written. */
  validation?: ValidationIssue[];
}

export interface ConvertResult {
  from: HarnessId;
  via?: HarnessId[];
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
  /** What the files convert would write have wrong. */
  validation?: ValidationIssue[];
}

export interface CheckResult {
  from: HarnessId;
  via?: HarnessId[];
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

interface PlannedTarget extends Plan {
  id: HarnessId;
}

/** `<id>:<model>` entries for one harness; the plain ones wait for the last step, or they would apply twice. */
function ownModels(modelMap: Record<string, string> | undefined, id: HarnessId): Record<string, string> {
  return Object.fromEntries(Object.entries(modelMap ?? {}).filter(([name]) => name.startsWith(`${id}:`)));
}

/** Read the source and plan every target. Writes nothing to the output tree. */
async function planConversion(
  opts: ConversionOptions,
): Promise<{ from: HarnessId; via?: HarnessId[]; source: Bundle; targets: PlannedTarget[]; warnings?: string[] }> {
  const scope: Scope = opts.scope ?? 'project';
  const src = opts.src ?? (scope === 'user' ? os.homedir() : '.');
  const kinds = normalizeKinds(opts.kinds);
  const toList = Array.isArray(opts.to) ? opts.to : [opts.to];
  const via = opts.via ?? [];
  if (toList.length === 0) throw new Error('No target harness specified');
  for (const id of toList) {
    if (!isHarnessId(id)) throw new Error(`Unknown target harness id '${id}'`);
  }
  for (const id of via) {
    if (!isHarnessId(id)) throw new Error(`Unknown harness id '${id}' in 'via'`);
  }
  const srcStat = await fs.stat(src).catch(() => undefined);
  if (!srcStat || !srcStat.isDirectory()) {
    throw new Error(`Source directory '${src}' does not exist or is not a directory`);
  }
  const from = await resolveSourceHarness(opts.from, src);
  if (via.length > 0) assertChain(from, via, toList);
  const source = await readBundle(getAdapter(from), src, scope, kinds);
  const warnings = applySourceOverrides(source, opts, kinds);
  const scriptDiags = await hookScriptDiagnostics(source, src);

  const planTarget = async (bundle: Bundle, id: HarnessId, planKinds: ArtifactKind[], modelMap = opts.modelMap): Promise<Plan> => {
    const expanded = opts.expandImports ? await expandInstructionImports(bundle, src, id) : undefined;
    const plan = getAdapter(id).plan(expanded?.bundle ?? bundle, { kinds: planKinds, options: opts.options, modelMap });
    if (expanded) plan.diagnostics.push(...expanded.diagnostics);
    // The scripts are in the source tree, so later steps have nothing to add.
    if (bundle.source === from && id !== from) plan.diagnostics.push(...scriptDiags.map((d) => ({ ...d })));
    return plan;
  };

  const targets: PlannedTarget[] = [];
  if (via.length === 0) {
    for (const id of toList) targets.push({ id, ...(await planTarget(source, id, kinds)) });
  } else {
    source.diagnostics = withStage(source.diagnostics, `read ${from}`);
    const chain = await convertVia(source, via, scope, (bundle, id, step) =>
      planTarget(bundle, id, step === 0 ? kinds : [...ALL_KINDS], ownModels(opts.modelMap, id)));
    for (const id of toList) {
      const { files, diagnostics } = await planTarget(chain.bundle, id, [...ALL_KINDS]);
      targets.push({ id, files, diagnostics: [...chain.diagnostics, ...withStage(diagnostics, `${chain.bundle.source} -> ${id}`)] });
    }
  }
  return { from, ...(via.length > 0 ? { via } : {}), source, targets, ...(warnings.length > 0 ? { warnings } : {}) };
}

/** Validate each file right before it would be written, and collect the issues. */
function validator(id: HarnessId): { issues: ValidationIssue[]; inspect: PlanInspector } {
  const issues: ValidationIssue[] = [];
  const inspect: PlanInspector = (file) => {
    const found = validateChange(id, file);
    issues.push(...found);
    const errors = found.filter((issue) => issue.level === 'error');
    if (errors.length === 0) return undefined;
    return `not valid for ${id}: ${errors.map((e) => (e.key === '' ? e.message : `${e.key} ${e.message}`)).join('; ')}`;
  };
  return { issues, inspect };
}

const validationOf = (issues: ValidationIssue[]): { validation?: ValidationIssue[] } =>
  issues.length > 0 ? { validation: issues } : {};

/** Compare every planned target with the output tree, and validate what would be written. */
async function compareTargets(
  outDir: string,
  targets: PlannedTarget[],
  diff: boolean,
): Promise<{ files: CheckedFile[]; validation?: ValidationIssue[] }[]> {
  const validators = targets.map((t) => validator(t.id));
  const compared = await comparePlannedFiles(outDir, targets.map((t) => t.files), validators.map((v) => v.inspect));
  return compared.map((files, i) => ({
    files: files.map((file) => {
      const text = diff ? diffComparison(file) : undefined;
      const { before, after, ...checked } = file;
      return text === undefined ? checked : { ...checked, diff: text };
    }),
    ...validationOf(validators[i]?.issues ?? []),
  }));
}

export async function convert(opts: ConvertOptions): Promise<ConvertResult> {
  const outDir = opts.out ?? '.';
  const { targets: planned, ...conversion } = await planConversion(opts);
  if (opts.dryRun) {
    const previews = await compareTargets(outDir, planned, false);
    return {
      ...conversion,
      targets: planned.map((target, i) => ({ ...target, preview: previews[i]?.files, ...validationOf(previews[i]?.validation ?? []) })),
    };
  }
  const targets: ConvertTargetResult[] = [];
  for (const target of planned) {
    const { issues, inspect } = validator(target.id);
    const write = await writePlannedFiles(outDir, target.files, { force: opts.force === true, inspect });
    targets.push({ ...target, write, ...validationOf(issues) });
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
  const compared = await compareTargets(opts.out ?? '.', planned, opts.diff === true);
  return {
    ...conversion,
    targets: planned.map(({ id, diagnostics }, i) => ({ id, diagnostics, files: [], ...compared[i] })),
    inSync: compared.every(({ files }) => files.every((file) => file.status === 'in-sync')),
  };
}

export { listAdapters };
