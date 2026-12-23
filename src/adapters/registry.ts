/**
 * Adapter registry.  Importing an adapter module also registers its tool and
 * event maps (module top-level `registerToolMap` / `registerEventMap` calls),
 * so importing this registry is enough to initialise every map.
 */

import { HARNESS_IDS, type Adapter, type HarnessId } from '../ir/types.js';
import { claudeCodeAdapter } from './claude-code.js';
import { opencodeAdapter } from './opencode.js';
import { agentsMdAdapter } from './agents-md.js';
import { codexAdapter } from './codex.js';
import { geminiCliAdapter } from './gemini-cli.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';
import { grokAdapter } from './grok.js';
import { windsurfAdapter } from './windsurf.js';
import { clineAdapter } from './cline.js';
import { kiroAdapter } from './kiro.js';
import { rooCodeAdapter } from './roo-code.js';
import { zedAdapter } from './zed.js';
import { aiderAdapter } from './aider.js';
import { harnessVariableDiagnostics } from './harness-variables.js';

const registry = new Map<HarnessId, Adapter>();

/** Register an adapter together with the plan checks that are the same for every target. */
function register(adapter: Adapter): void {
  registry.set(adapter.id, {
    ...adapter,
    plan(bundle, opts) {
      const plan = adapter.plan(bundle, opts);
      plan.diagnostics.push(...harnessVariableDiagnostics(adapter.id, bundle, opts.kinds, plan));
      return plan;
    },
  });
}

register(claudeCodeAdapter);
register(opencodeAdapter);
register(codexAdapter);
register(geminiCliAdapter);
register(copilotAdapter);
register(cursorAdapter);
register(grokAdapter);
register(windsurfAdapter);
register(clineAdapter);
register(kiroAdapter);
register(rooCodeAdapter);
register(zedAdapter);
register(aiderAdapter);
register(agentsMdAdapter);

export function isHarnessId(value: string): value is HarnessId {
  return (HARNESS_IDS as readonly string[]).includes(value);
}

export function getAdapter(id: string): Adapter {
  if (!isHarnessId(id)) {
    throw new Error(`Unknown harness id '${id}'. Valid ids: ${HARNESS_IDS.join(', ')}`);
  }
  const adapter = registry.get(id);
  if (!adapter) throw new Error(`No adapter registered for '${id}'`);
  return adapter;
}

export function listAdapters(): Adapter[] {
  return HARNESS_IDS.map((id) => getAdapter(id));
}

export function adaptersMap(): ReadonlyMap<HarnessId, Adapter> {
  return registry;
}

/** Every adapter with at least one supported artifact kind. */
export function implementedAdapters(): Adapter[] {
  return listAdapters().filter((a) => Object.values(a.supports).some((s) => s !== 'none'));
}

export async function detectHarnesses(root: string): Promise<HarnessId[]> {
  const detected: HarnessId[] = [];
  for (const adapter of listAdapters()) {
    if (await adapter.detect(root)) detected.push(adapter.id);
  }
  return detected;
}
