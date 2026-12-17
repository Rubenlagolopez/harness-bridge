/**
 * Factory for placeholder adapters that are registered so the CLI works end
 * to end, but do not implement any artifact kinds yet.
 *
 * `read` emits an error-level `unsupported-kind` diagnostic and returns an
 * empty bundle; `plan` emits an error-level `unsupported-kind` diagnostic for
 * every requested artifact that would have been converted.  Other developers
 * replace each stub file with a real adapter (see docs/ADAPTER_GUIDE.md).
 */

import * as path from 'node:path';
import { ALL_KINDS, createBundle, diag, hookItemName, wantKind } from './common.js';
import { pathExists } from '../util/fs.js';
import type { Adapter, ArtifactKind, Bundle, Diagnostic, HarnessId, PlannedFile } from '../ir/types.js';

export interface StubConfig {
  id: HarnessId;
  displayName: string;
  /** project-relative paths checked by detect() */
  detectPaths?: string[];
}

function emptySupports(): Record<ArtifactKind, 'none'> {
  return {
    instructions: 'none',
    rules: 'none',
    skills: 'none',
    commands: 'none',
    agents: 'none',
    mcp: 'none',
    hooks: 'none',
    permissions: 'none',
  };
}

export function createStubAdapter(config: StubConfig): Adapter {
  const { id, displayName } = config;
  const detectPaths = config.detectPaths ?? [];
  return {
    id,
    displayName,
    status: 'active',
    supports: emptySupports(),
    async detect(root: string): Promise<boolean> {
      for (const p of detectPaths) {
        if (await pathExists(path.join(root, p))) return true;
      }
      return false;
    },
    async read(_root: string, opts: { scope: Bundle['instructions'][number]['scope']; kinds: ArtifactKind[] }): Promise<Bundle> {
      const bundle = createBundle(id);
      const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
      bundle.diagnostics.push(
        diag(
          'error',
          'unsupported-kind',
          kinds[0] ?? 'instructions',
          `Adapter '${id}' (${displayName}) is a stub and does not implement any artifact kinds yet`,
          id,
        ),
      );
      return bundle;
    },
    plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
      const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
      const diagnostics: Diagnostic[] = [];
      let itemsSeen = 0;
      if (wantKind(kinds, 'instructions')) {
        for (const item of bundle.instructions) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'instructions', `Adapter '${id}' is a stub and cannot convert instructions (${item.name})`, item.name));
        }
      }
      if (wantKind(kinds, 'rules')) {
        for (const item of bundle.rules) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'rules', `Adapter '${id}' is a stub and cannot convert rules (${item.name})`, item.name));
        }
      }
      if (wantKind(kinds, 'skills')) {
        for (const item of bundle.skills) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'skills', `Adapter '${id}' is a stub and cannot convert skills (${item.name})`, item.name));
        }
      }
      if (wantKind(kinds, 'commands')) {
        for (const item of bundle.commands) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'commands', `Adapter '${id}' is a stub and cannot convert commands (${item.name})`, item.name));
        }
      }
      if (wantKind(kinds, 'agents')) {
        for (const item of bundle.agents) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'agents', `Adapter '${id}' is a stub and cannot convert agents (${item.name})`, item.name));
        }
      }
      if (wantKind(kinds, 'mcp')) {
        for (const item of bundle.mcpServers) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'mcp', `Adapter '${id}' is a stub and cannot convert MCP servers (${item.name})`, item.name));
        }
      }
      if (wantKind(kinds, 'hooks')) {
        for (const item of bundle.hooks) {
          itemsSeen += 1;
          diagnostics.push(diag('error', 'unsupported-kind', 'hooks', `Adapter '${id}' is a stub and cannot convert hooks (${hookItemName(item)})`, hookItemName(item)));
        }
      }
      if (wantKind(kinds, 'permissions') && bundle.permissions) {
        for (const effect of ['allow', 'ask', 'deny'] as const) {
          for (const rule of bundle.permissions[effect]) {
            itemsSeen += 1;
            diagnostics.push(diag('error', 'unsupported-kind', 'permissions', `Adapter '${id}' is a stub and cannot convert permission rules (${effect}: ${rule})`, rule));
          }
        }
      }
      if (itemsSeen === 0) {
        diagnostics.push(
          diag(
            'error',
            'unsupported-kind',
            kinds[0] ?? 'instructions',
            `Adapter '${id}' (${displayName}) is a stub and does not implement any artifact kinds yet`,
            id,
          ),
        );
      }
      return { files: [], diagnostics };
    },
  };
}
