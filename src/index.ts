/**
 * harness-bridge public API.
 *
 *   readHarness(id, opts)  -> canonical IR Bundle
 *   writeHarness(id, ...)  -> plan + safe write under --out
 *   convert(opts)          -> read source, plan/write each target, loss report data
 */

import * as os from 'node:os';
import { ARTIFACT_KINDS } from './ir/types.js';
import { getAdapter, detectHarnesses, listAdapters, isHarnessId } from './adapters/registry.js';
import { writePlannedFiles, type WriteResult } from './util/fs.js';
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
  const bundle = await adapter.read(src, { scope, kinds: normalizeKinds(opts.kinds) });
  return { adapter, root: src, bundle };
}

export interface WriteHarnessOptions {
  out?: string;
  kinds?: ArtifactKind[];
  force?: boolean;
  dryRun?: boolean;
  options?: AdapterOptions;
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
  const plan = adapter.plan(bundle, { kinds, options: opts.options });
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
  const from = await resolveSourceHarness(opts.from, src);
  const sourceAdapter = getAdapter(from);
  const bundle = await sourceAdapter.read(src, { scope, kinds });
  const targets: ConvertTargetResult[] = [];
  for (const targetId of toList) {
    const target = getAdapter(targetId);
    const plan = target.plan(bundle, { kinds, options: opts.options });
    let write: WriteResult | undefined;
    if (!opts.dryRun) {
      write = await writePlannedFiles(outDir, plan.files, { force: opts.force === true });
    }
    targets.push({ id: targetId, files: plan.files, diagnostics: plan.diagnostics, write });
  }
  return { from, source: bundle, targets };
}

export { listAdapters };
