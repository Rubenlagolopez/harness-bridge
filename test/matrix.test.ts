import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import {
  getAdapter,
  implementedAdapters,
  parseFrontmatter,
  parseJsonc,
  type ArtifactKind,
  type Bundle,
  type Diagnostic,
  type HarnessId,
  type Hook,
  type Rule,
} from '../src/index.js';
import {
  ALL,
  fixtureDir,
  fixtureExists,
  makeTempDir,
  removeDir,
  stripForCompare,
  writePlan,
} from './helpers.js';

function diagCovers(diags: Diagnostic[], kind: ArtifactKind, item: string): boolean {
  return diags.some((d) => d.kind === kind && (d.item === item || d.message.includes(item)));
}

function hookMatchesFor(hook: Hook): (h: Hook) => boolean {
  return (h: Hook): boolean =>
    h.event === hook.event &&
    h.type === hook.type &&
    h.command === hook.command &&
    h.url === hook.url &&
    h.prompt === hook.prompt;
}

/** Assert no source item is silently missing: present in target IR or covered by a diagnostic. */
function assertNoSilentLoss(source: Bundle, target: Bundle, planDiags: Diagnostic[]): void {
  const missing: string[] = [];

  for (const ins of source.instructions) {
    const body = ins.body.trim();
    const present =
      target.instructions.some((t) => t.name === ins.name) ||
      (body.length > 0 && target.instructions.some((t) => t.body.includes(body))) ||
      (body.length === 0 && target.instructions.some((t) => t.name === ins.name || t.body === '')) ||
      diagCovers(planDiags, 'instructions', ins.name);
    if (!present) missing.push(`instructions:${ins.name}`);
  }

  for (const rule of source.rules) {
    const body = rule.body.trim();
    const present =
      target.rules.some((r) => r.name === rule.name) ||
      (body.length > 0 && target.instructions.some((t) => t.body.includes(body))) ||
      diagCovers(planDiags, 'rules', rule.name);
    if (!present) missing.push(`rules:${rule.name}`);
  }

  for (const skill of source.skills) {
    const present = target.skills.some((s) => s.name === skill.name) || diagCovers(planDiags, 'skills', skill.name);
    if (!present) missing.push(`skills:${skill.name}`);
  }

  for (const cmd of source.commands) {
    const present =
      target.commands.some((c) => c.name === cmd.name) ||
      target.skills.some((s) => s.name === cmd.name) ||
      diagCovers(planDiags, 'commands', cmd.name);
    if (!present) missing.push(`commands:${cmd.name}`);
  }

  for (const agent of source.agents) {
    const present = target.agents.some((a) => a.name === agent.name) || diagCovers(planDiags, 'agents', agent.name);
    if (!present) missing.push(`agents:${agent.name}`);
  }

  for (const server of source.mcpServers) {
    const present = target.mcpServers.some((m) => m.name === server.name) || diagCovers(planDiags, 'mcp', server.name);
    if (!present) missing.push(`mcp:${server.name}`);
  }

  for (const hook of source.hooks) {
    const hookMatches = (h: Hook): boolean =>
      h.event === hook.event &&
      h.type === hook.type &&
      h.command === hook.command &&
      h.url === hook.url &&
      h.prompt === hook.prompt;
    const present = target.hooks.some(hookMatches);
    if (!present) {
      // Each lost hook must be accounted for by a diagnostic naming its event
      // (or event:matcher); when several hooks share an event we require one
      // diagnostic per lost hook, not a single shared mention.
      const event = hook.event;
      const allDiagsForEvent = planDiags.filter(
        (d) =>
          d.kind === 'hooks' &&
          (d.item === event ||
            d.item?.startsWith(`${event}:`) ||
            d.message.includes(`'${event}'`)),
      );
      const missingForEvent = source.hooks.filter(
        (h) => h.event === event && !target.hooks.some(hookMatchesFor(h)),
      ).length;
      if (allDiagsForEvent.length < missingForEvent) {
        missing.push(`hooks:${event}`);
      }
    }
  }

  if (source.permissions) {
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      for (const rule of source.permissions[effect]) {
        const present =
          (target.permissions?.[effect] ?? []).includes(rule) ||
          planDiags.some((d) => d.kind === 'permissions' && (d.item === rule || d.message.includes(rule))) ||
          diagCovers(planDiags, 'permissions', rule);
        if (!present) missing.push(`permissions:${effect}:${rule}`);
      }
    }
  }

  expect(missing, `silently lost items: ${missing.join(', ')}`).toEqual([]);
}

async function validatePlannedFilesParse(
  outDir: string,
  files: { path: string; content: string | Uint8Array }[],
): Promise<void> {
  for (const f of files) {
    const abs = path.join(outDir, ...f.path.split('/'));
    const disk = await fs.readFile(abs);
    const text = typeof f.content === 'string' ? f.content : disk.toString('utf8');
    if (f.path.endsWith('.json') || f.path.endsWith('.jsonc') || f.path.endsWith('.mcp.json')) {
      const parsed = parseJsonc(text);
      expect(parsed.errors, `invalid JSON in ${f.path}: ${parsed.errors.join('; ')}`).toEqual([]);
      expect(() => JSON.parse(text)).not.toThrow();
    } else if (f.path.endsWith('.toml')) {
      expect(() => parseToml(text)).not.toThrow();
    } else if (f.path.endsWith('.md') || f.path.endsWith('.mdc')) {
      const parsed = parseFrontmatter(text);
      expect(parsed.error, `invalid frontmatter in ${f.path}: ${parsed.error}`).toBeUndefined();
    } else if (
      f.path.endsWith('.yml') ||
      f.path.endsWith('.yaml') ||
      path.posix.basename(f.path) === '.roomodes'
    ) {
      expect(() => parseYaml(text), `invalid YAML in ${f.path}`).not.toThrow();
    }
  }
}

const active = implementedAdapters();

/**
 * Matrix: every implemented source x every implemented target.  New adapters
 * with supports != none are included automatically as soon as they have a
 * fixture directory; missing fixtures fail with a clear message.
 */
describe('conversion matrix: every implemented source x every implemented target', () => {
  for (const sourceAdapter of active) {
    for (const targetAdapter of active) {
      it(`${sourceAdapter.id} -> ${targetAdapter.id}`, async () => {
        expect(
          await fixtureExists(sourceAdapter.id),
          `missing fixture directory test/fixtures/${sourceAdapter.id}`,
        ).toBe(true);

        const source = await sourceAdapter.read(fixtureDir(sourceAdapter.id as HarnessId), {
          scope: 'project',
          kinds: ALL,
        });
        expect(source.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

        const plan = targetAdapter.plan(source, { kinds: ALL });
        expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

        const out = await makeTempDir(`hb-matrix-${sourceAdapter.id}-${targetAdapter.id}-`);
        try {
          await writePlan(out, plan.files);
          await validatePlannedFilesParse(out, plan.files);

          const target = await targetAdapter.read(out, { scope: 'project', kinds: ALL });
          const badRead = target.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
          expect(badRead, `target re-read diagnostics: ${JSON.stringify(badRead)}`).toEqual([]);

          assertNoSilentLoss(source, target, plan.diagnostics);

          // Round-trip stability of the target IR: plan/re-read must be parseable JSON-serialisable IR.
          expect(() => JSON.stringify(stripForCompare(target))).not.toThrow();
        } finally {
          await removeDir(out);
        }
      });
    }
  }

  it('discovers every implemented adapter automatically', () => {
    const expected = new Set(active.map((a) => a.id));
    for (const id of ['claude-code', 'opencode', 'agents-md']) {
      // Reference adapters are present; new adapters are covered by the loop above.
      if (expected.has(id)) expect(getAdapter(id).supports).toBeDefined();
    }
    expect(active.length).toBeGreaterThanOrEqual(3);
  });
});
