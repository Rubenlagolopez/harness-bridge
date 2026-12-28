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
import { getAdapter, detectHarnesses, listAdapters, isHarnessId, textsOf } from './adapters/registry.js';
import { claudeCodeAdapter as claudeCode } from './adapters/claude-code.js';
import { opencodeAdapter as opencode } from './adapters/opencode.js';
import { agentsMdAdapter as agentsMd } from './adapters/agents-md.js';
import { assertChain, convertVia, withStage, type Plan } from './chain.js';
import { applySourceOverrides, ConfigError, ignorePatternsFor, type SourceOverrides } from './config.js';
import { readHookScripts } from './hook-scripts.js';
import { rewriteSecrets, unwrittenSecrets, writtenRewrite, type SecretMode, type SecretVariable } from './secrets.js';
import { reserveReport } from './util/report-path.js';
import { sourceTree } from './util/source-tree.js';
import { diffComparison } from './util/diff.js';
import { comparePlannedFiles, writePlannedFiles, type FileComparison, type PlanInspector, type WriteResult } from './util/fs.js';
import { makeDiagnostic } from './util/diagnostics.js';
import { withoutSourceText } from './util/mask.js';
import { expandInstructionImports } from './util/imports.js';
import { alsoReadBySource, stillEnabled } from './leftovers.js';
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
export { SECRET_MODES, type SecretMode, type SecretVariable } from './secrets.js';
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

// Keep the direct planners, but give public adapter reads the same source checks as readHarness.
export const claudeCodeAdapter: Adapter = { ...claudeCode, read: getAdapter('claude-code').read };
export const opencodeAdapter: Adapter = { ...opencode, read: getAdapter('opencode').read };
export const agentsMdAdapter: Adapter = { ...agentsMd, read: getAdapter('agents-md').read };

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
  const { inspect } = validator(_id, plan.diagnostics, false);
  if (opts.dryRun) {
    await comparePlannedFiles(opts.out ?? '.', [plan.files], [inspect]);
    return plan;
  }
  return { ...plan, write: await writePlannedFiles(opts.out ?? '.', plan.files, { force: opts.force === true, inspect }) };
}

/** What to convert; shared by `convert` and `check`. */
export interface ConversionOptions extends SourceOverrides {
  /** Paths reserved by the CLI. Check for collisions before writing any target. */
  reservedReport?: { path: string; config?: string };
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
  /**
   * Harnesses to pass through on the way to every target: `from -> via -> to`.
   * Losses add up, and each diagnostic has the `stage` it comes from.
   */
  via?: HarnessId[];
}

export interface ConvertOptions extends ConversionOptions {
  force?: boolean;
  dryRun?: boolean;
  /**
   * `false`: do not check the files against the documented format of the target
   * before writing them.  Not a config file key: a repository must not be able
   * to switch the check off for whoever converts it.
   */
  validate?: boolean;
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
  /** Set when the files were not checked (`validate: false`), so that no `validation` does not mean "valid". */
  validationSkipped?: true;
}

export interface CheckOptions extends ConversionOptions {
  diff?: boolean;
}

export interface CheckTargetResult {
  id: HarnessId;
  files: CheckedFile[];
  diagnostics: Diagnostic[];
  variables?: SecretVariable[];
  /** What the files convert would write have wrong. */
  validation?: ValidationIssue[];
  /** Something that is switched off in the source is still on in the output tree, see `diagnostics`. */
  isLeftEnabled?: true;
}

export interface CheckResult {
  from: HarnessId;
  via?: HarnessId[];
  source: Bundle;
  targets: CheckTargetResult[];
  warnings?: string[];
  /** True when convert would change nothing, and nothing that is switched off in the source is still on in the target. */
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

interface PlannedTarget extends Plan {
  id: HarnessId;
  variables?: SecretVariable[];
  /** Something that is switched off in the source is still on in the output tree. */
  isLeftEnabled?: true;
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
    diagnostics: [...plan.diagnostics, ...diagnostics, ...unwrittenSecrets(source, mode, plan.files)],
    ...(variables.length > 0 ? { variables } : {}),
  };
}

/**
 * In place, an instruction file such as AGENTS.md can be source and target.
 * What the conversion adds to it, such as rules, is part of the source in the
 * next run: leave the file alone when it already holds that.
 */
function appendOnce(source: Bundle, files: PlannedFile[]): Diagnostic[] {
  const normalized = (text: string): string => text.replaceAll('\r\n', '\n').trim();
  return files.flatMap((file) => {
    const instruction = source.instructions.find((item) => item.sourcePath === file.path);
    if (!instruction || file.merge || typeof file.content !== 'string') return [];
    const [own, planned] = [normalized(instruction.body), normalized(file.content)];
    const at = planned.indexOf(own);
    if (own === '' || own === planned || at < 0) return [];
    if ([planned.slice(0, at), planned.slice(at + own.length)].every((added) => own.includes(added.trim()))) {
      file.content = instruction.body;
      return [];
    }
    const message = `${source.source} also reads ${file.path}: what is added to it here, it gets twice; use another --out to keep the source as it is`;
    return [makeDiagnostic('warn', 'approximated', 'instructions', message, file.path)];
  });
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
  const realSrc = await fs.realpath(src);
  const realOut = await fs.realpath(opts.out ?? '.').catch(() => undefined);
  const rel = realOut && path.relative(realSrc, realOut);
  const nestedOutput = rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? realOut : undefined;
  const inputs = opts.reservedReport ? new Set<string>() : undefined;
  const plan = await sourceTree.run({ nestedOutput, inputs }, () => planFromSource(opts, src, scope, kinds, toList, via, rel === ''));
  if (opts.reservedReport && inputs) {
    if (opts.reservedReport.config) inputs.add(opts.reservedReport.config);
    await reserveReport(opts.reservedReport.path, inputs, opts.out ?? '.', plan.targets.map((target) => target.files));
  }
  return plan;
}

async function planFromSource(
  opts: ConversionOptions, src: string, scope: Scope, kinds: ArtifactKind[], toList: HarnessId[], via: HarnessId[], sameTree: boolean,
) {
  const from = await resolveSourceHarness(opts.from, src);
  if (via.length > 0) assertChain(from, via, toList);
  if (via.length > 0 && opts.copyHookScripts) {
    throw new ConfigError("hook scripts cannot be copied in a chain; use either 'via' or 'copyHookScripts' (--no-copy-hook-scripts)");
  }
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
  type StepOptions = Pick<ConversionOptions, 'options' | 'modelMap' | 'secrets'>;
  const planStep = async (bundle: Bundle, id: HarnessId, stepKinds: ArtifactKind[], stepOpts: StepOptions, step: { isFirst: boolean; isLast: boolean }): Promise<PlannedTarget> => {
    // The scripts are in the source tree, so later steps have nothing to add.
    const scripts = step.isFirst ? planScripts(id, sameTree) : undefined;
    // Scripts are never copied in a chain, so there the hooks are not rewritten either.
    const own = scripts && via.length === 0 ? scripts.bundle : bundle;
    const expanded = opts.expandImports ? await expandInstructionImports(own, src, id) : undefined;
    const planned = planTarget(getAdapter(id), expanded?.bundle ?? own, stepKinds, stepOpts);
    // The steps in between write to a temporary tree.
    if (step.isLast) {
      const outDir = opts.out ?? '.';
      if (sameTree) planned.diagnostics.push(...appendOnce(source, planned.files), ...(await alsoReadBySource(source, planned.files, outDir)));
      const left = await stillEnabled(source, id, kinds, opts.options, outDir, planned.files);
      planned.diagnostics.push(...left);
      if (left.length > 0) planned.isLeftEnabled = true;
    }
    if (expanded) planned.diagnostics.push(...expanded.diagnostics);
    scripts?.finish(planned);
    return planned;
  };

  const targets: PlannedTarget[] = [];
  if (via.length === 0) {
    for (const id of toList) targets.push(await planStep(source, id, kinds, opts, { isFirst: true, isLast: true }));
  } else {
    source.diagnostics = withStage(source.diagnostics, `read ${from}`);
    // Literal secrets travel through the private temporary tree; only the last step decides what becomes of them.
    const chain = await convertVia(source, via, scope, (bundle, id, step) =>
      planStep(bundle, id, step === 0 ? kinds : [...ALL_KINDS], { options: opts.options, modelMap: ownModels(opts.modelMap, id) }, { isFirst: step === 0, isLast: false }));
    for (const id of toList) {
      const planned = await planStep(chain.bundle, id, [...ALL_KINDS], opts, { isFirst: false, isLast: true });
      targets.push({ ...planned, diagnostics: [...chain.diagnostics, ...withStage(planned.diagnostics, `${chain.bundle.source} -> ${id}`)] });
    }
  }
  // A pattern that only matched a script did match something.
  const unmatched = warnings.filter((warning) => !ignoredScripts.has(warning));
  return { from, ...(via.length > 0 ? { via } : {}), source, targets, ...(unmatched.length > 0 ? { warnings: unmatched } : {}) };
}

/** Validate each file right before it would be written, and collect the issues. */
function validator(id: HarnessId, diagnostics: Diagnostic[], validate = true): { issues: ValidationIssue[]; inspect?: PlanInspector } {
  const issues: ValidationIssue[] = [];
  const inspect: PlanInspector = (file) => {
    if (file.permissionRisk) {
      const message = `${file.path}: existing restrictions in ${file.permissionRisk} are protected without --force. With --force this change may remove or weaken them`;
      diagnostics.push(makeDiagnostic('warn', 'lossy', 'permissions', message, file.path, file.permissionRisk));
    }
    if (!validate) return undefined;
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

/** Whether a secret is in a file of the source that this run does not write to. */
async function keptInSource(source: Bundle, targets: PlannedTarget[], outDir: string): Promise<(secret: string) => boolean> {
  // Real paths, because the output folder can be a link to the source.
  const same = async (file: string): Promise<string> => (await fs.realpath(file).catch(() => path.resolve(file))).replace(/\.jsonc$/, '.json');
  const written = new Set(await Promise.all(targets.flatMap(({ files }) => files.map((file) => same(path.join(outDir, file.path))))));
  const texts = await Promise.all([...textsOf(source)].map(async ([file, text]) => [await same(file), text] as const));
  const kept = texts.filter(([file]) => !written.has(file)).map(([, text]) => text);
  return (secret) => kept.some((text) => text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1)));
}

/** Compare every planned target with the output tree, and validate what would be written. */
async function compareTargets(
  outDir: string,
  targets: PlannedTarget[],
  opts: { source: Bundle; diff?: boolean; validate?: boolean; isPreview?: boolean },
): Promise<{ files: CheckedFile[]; validation?: ValidationIssue[] }[]> {
  const validators = targets.map((t) => validator(t.id, t.diagnostics, opts.validate));
  const compared = await comparePlannedFiles(outDir, targets.map((t) => t.files), validators.map((v) => v.inspect), await keptInSource(opts.source, targets, outDir));
  return compared.map((files, i) => ({
    files: files.map((file) => {
      const text = opts.diff ? diffComparison(file) : undefined;
      const { before, after, needsForce, ...checked } = file;
      return { ...checked, ...(text === undefined ? {} : { diff: text }), ...(opts.isPreview && needsForce !== undefined ? { needsForce } : {}) };
    }),
    ...validationOf(validators[i]?.issues ?? []),
  }));
}

export async function convert(opts: ConvertOptions): Promise<ConvertResult> {
  const outDir = opts.out ?? '.';
  const { targets: planned, ...rest } = await planConversion(opts);
  const conversion = { ...rest, ...(opts.validate === false ? { validationSkipped: true as const } : {}) };
  if (opts.dryRun) {
    const previews = await compareTargets(outDir, planned, { source: rest.source, validate: opts.validate, isPreview: true });
    return {
      ...conversion,
      targets: planned.map((target, i) => ({ ...target, preview: previews[i]?.files, ...validationOf(previews[i]?.validation ?? []) })),
    };
  }
  const targets: ConvertTargetResult[] = [];
  const isKept = await keptInSource(rest.source, planned, outDir);
  for (const target of planned) {
    const { issues, inspect } = validator(target.id, target.diagnostics, opts.validate);
    const write = await writePlannedFiles(outDir, target.files, { force: opts.force === true, inspect, isKept });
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
  const compared = await compareTargets(opts.out ?? '.', planned, { source: conversion.source, diff: opts.diff });
  return {
    ...conversion,
    targets: planned.map(({ files: _planned, ...target }, i) => ({ ...target, files: [], ...compared[i] })),
    inSync: compared.every(({ files }) => files.every((file) => file.status === 'in-sync')) && !planned.some((target) => target.isLeftEnabled),
  };
}

export { listAdapters };
