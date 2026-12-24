/**
 * Chained conversions, `A -> via -> C` (roadmap C-6).
 *
 * The bundle is written as the harness in between and read back from a private
 * temporary directory, so what arrives is what that harness can really hold.
 */

import { getAdapter } from './adapters/registry.js';
import { ConfigError } from './config.js';
import { ARTIFACT_KINDS, type ArtifactKind, type Bundle, type Diagnostic, type HarnessId, type PlannedFile, type Scope } from './ir/types.js';
import { makeDiagnostic } from './util/diagnostics.js';
import { readBack } from './util/temp-tree.js';

export interface Plan {
  files: PlannedFile[];
  diagnostics: Diagnostic[];
}

/** Refuse chains with a step from a harness to itself: it does nothing, so it must be a mistake. */
export function assertChain(from: HarnessId, via: readonly HarnessId[], to: readonly HarnessId[]): void {
  for (const target of to) {
    const chain = [from, ...via, target];
    const repeated = chain.find((id, i) => id === chain[i + 1]);
    if (repeated !== undefined) throw new ConfigError(`'${chain.join(' -> ')}' converts '${repeated}' to itself; check 'via'`);
  }
}

export const withStage = (diagnostics: Diagnostic[], stage: string): Diagnostic[] => diagnostics.map((d) => ({ ...d, stage }));

function countItems(bundle: Bundle, kind: ArtifactKind): number {
  if (kind === 'mcp') return bundle.mcpServers.length;
  if (kind !== 'permissions') return bundle[kind].length;
  const { allow = [], ask = [], deny = [] } = bundle.permissions ?? {};
  return allow.length + ask.length + deny.length;
}

/** Kinds that do not come out of `hop` as what they were; `after` is all that a later step gets to see. */
function flattened(before: Bundle, after: Bundle, hop: HarnessId): Diagnostic[] {
  return ARTIFACT_KINDS.filter((kind) => countItems(before, kind) > 0 && countItems(after, kind) === 0).map((kind) => {
    const message = `None of the ${countItems(before, kind)} ${kind} come out of ${hop} as ${kind}: they were turned into something else or lost, and later steps cannot restore them. Converting without '${hop}' in between may keep them`;
    return makeDiagnostic('warn', 'lossy', kind, message);
  });
}

/** Adapters use other paths, and sometimes no files at all, for user scope; in between only the content matters. */
function inScope(bundle: Bundle, scope: Scope): Bundle {
  const all = <T extends { scope: Scope }>(items: T[]): T[] => items.map((item) => ({ ...item, scope }));
  return {
    ...bundle,
    scope,
    instructions: all(bundle.instructions),
    rules: all(bundle.rules),
    skills: all(bundle.skills),
    commands: all(bundle.commands),
    agents: all(bundle.agents),
    mcpServers: all(bundle.mcpServers),
    hooks: all(bundle.hooks),
  };
}

export interface ChainStep {
  bundle: Bundle;
  /** Everything reported on the way, labelled with its step. */
  diagnostics: Diagnostic[];
}

/** Convert `source` to each harness in `via` in turn, with `plan` doing the planning of one step. */
export async function convertVia(
  source: Bundle,
  via: readonly HarnessId[],
  scope: Scope,
  plan: (bundle: Bundle, id: HarnessId, step: number) => Promise<Plan>,
): Promise<ChainStep> {
  let bundle = source;
  const diagnostics: Diagnostic[] = [];
  for (const [step, id] of via.entries()) {
    const planned = await plan(inScope(bundle, 'project'), id, step);
    // Other kinds than asked for can come back: Aider returns skills as instructions.
    const { diagnostics: found, ...read } = await readBack(getAdapter(id), planned.files, [...ARTIFACT_KINDS]);
    const reported = [...planned.diagnostics, ...found, ...flattened(bundle, { ...read, diagnostics: [] }, id)];
    diagnostics.push(...withStage(reported, `${bundle.source} -> ${id}`));
    bundle = inScope({ ...read, diagnostics: [] }, scope);
  }
  return { bundle, diagnostics };
}
