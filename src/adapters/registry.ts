/**
 * Adapter registry.  Importing an adapter module also registers its tool and
 * event maps (module top-level `registerToolMap` / `registerEventMap` calls),
 * so importing this registry is enough to initialise every map.
 */

import { HARNESS_IDS, type Adapter, type ArtifactKind, type Bundle, type Diagnostic, type HarnessId } from '../ir/types.js';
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
import { diag, hookItemName, wantKind } from './common.js';
import { harnessVariableDiagnostics } from './harness-variables.js';
import { DOCUMENTED_EVENTS } from '../ir/events.js';

const registry = new Map<HarnessId, Adapter>();

/**
 * Take out the hooks on events that only the source harness has.  Adapters
 * write `other:<name>` back as `<name>`, which in another harness would be a
 * hook that never runs, without a word about it.
 */
function withoutForeignEvents(
  target: Adapter,
  bundle: Bundle,
  kinds: ArtifactKind[],
): { bundle: Bundle; diagnostics: Diagnostic[] } {
  const documented = DOCUMENTED_EVENTS[target.id];
  if (!documented || bundle.source === target.id || !wantKind(kinds, 'hooks')) return { bundle, diagnostics: [] };
  const diagnostics: Diagnostic[] = [];
  const hooks = bundle.hooks.filter((hook) => {
    const name = /^other:(.*)$/s.exec(hook.event)?.[1];
    if (name === undefined || documented.includes(name)) return true;
    const similar = documented.find((event) => event.toLowerCase() === name.toLowerCase());
    const hint = similar === undefined ? '' : ` (its '${similar}' event may be what you want)`;
    const message = `${target.displayName} has no '${name}' event, so the hook would never run; dropped${hint}`;
    diagnostics.push(diag('warn', 'dropped', 'hooks', message, hookItemName(hook)));
    return false;
  });
  return { bundle: diagnostics.length > 0 ? { ...bundle, hooks } : bundle, diagnostics };
}

/** Register an adapter together with the plan checks that are the same for every target. */
function register(adapter: Adapter): void {
  registry.set(adapter.id, {
    ...adapter,
    plan(source, opts) {
      const { bundle, diagnostics } = withoutForeignEvents(adapter, source, opts.kinds);
      const plan = adapter.plan(bundle, opts);
      plan.diagnostics.push(...diagnostics, ...harnessVariableDiagnostics(adapter.id, bundle, opts.kinds, plan));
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
