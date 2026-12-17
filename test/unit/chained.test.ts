import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import {
  getAdapter,
  implementedAdapters,
  parseFrontmatter,
  parseJsonc,
  writePlannedFiles,
  type Bundle,
} from '../../src/index.js';
import { ALL, fixtureDir, makeTempDir, removeDir } from '../helpers.js';

async function readAndPlanWrite(
  source: Bundle,
  targetId: string,
  out: string,
): Promise<{ bundle: Bundle; diagnostics: Bundle['diagnostics'] }> {
  const target = getAdapter(targetId);
  const plan = target.plan(source, { kinds: ALL });
  expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  // Validate planned files parse before writing (JSON/TOML/YAML/frontmatter).
  for (const f of plan.files) {
    if (typeof f.content !== 'string') continue;
    if (f.path.endsWith('.json') || f.path.endsWith('.jsonc') || f.path.endsWith('.mcp.json')) {
      expect(parseJsonc(f.content).errors, `${targetId} ${f.path}`).toEqual([]);
    } else if (f.path.endsWith('.toml')) {
      expect(() => parseToml(f.content), `${targetId} ${f.path}`).not.toThrow();
    } else if (f.path.endsWith('.md') || f.path.endsWith('.mdc')) {
      expect(parseFrontmatter(f.content).error, `${targetId} ${f.path}`).toBeUndefined();
    } else if (
      f.path.endsWith('.yml') ||
      f.path.endsWith('.yaml') ||
      path.posix.basename(f.path) === '.roomodes'
    ) {
      expect(() => parseYaml(f.content), `${targetId} ${f.path}`).not.toThrow();
    }
  }
  const res = await writePlannedFiles(out, plan.files, { force: true });
  expect(res.conflicts).toEqual([]);
  expect(res.errors).toEqual([]);
  const bundle = await target.read(out, { scope: 'project', kinds: ALL });
  const bad = bundle.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
  expect(bad, `${targetId} re-read diagnostics: ${JSON.stringify(bad)}`).toEqual([]);
  return { bundle, diagnostics: plan.diagnostics };
}

describe('chained conversions A -> B -> C', () => {
  it('never crashes for every intermediate x final target pair from claude-code', async () => {
    const adapters = implementedAdapters();
    const source = await getAdapter('claude-code').read(fixtureDir('claude-code'), {
      scope: 'project',
      kinds: ALL,
    });
    for (const mid of adapters) {
      const midDir = await makeTempDir(`hb-chain-mid-${mid.id}-`);
      try {
        const midResult = await readAndPlanWrite(source, mid.id, midDir);
        for (const final of adapters) {
          const finalDir = await makeTempDir(`hb-chain-final-${mid.id}-${final.id}-`);
          try {
            await readAndPlanWrite(midResult.bundle, final.id, finalDir);
          } finally {
            await removeDir(finalDir);
          }
        }
      } finally {
        await removeDir(midDir);
      }
    }
  }, 120_000);

  it('documents and verifies loss compounding: claude -> aider -> opencode vs claude -> opencode', async () => {
    const source = await getAdapter('claude-code').read(fixtureDir('claude-code'), {
      scope: 'project',
      kinds: ALL,
    });
    const chainMid = await makeTempDir('hb-chain-diff-mid-');
    const chainOut = await makeTempDir('hb-chain-diff-out-');
    const directOut = await makeTempDir('hb-chain-diff-direct-');
    try {
      const mid = await readAndPlanWrite(source, 'aider', chainMid);
      // Intermediate diagnostics name the source items Aider could not represent.
      expect(mid.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'mcp' && d.item === 'api-server')).toBe(true);
      expect(mid.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'agents' && d.item === 'code-reviewer')).toBe(true);
      expect(mid.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'skills' && d.item === 'deploy')).toBe(true);
      expect(mid.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions')).toBe(true);

      const chainFinal = await readAndPlanWrite(mid.bundle, 'opencode', chainOut);
      const direct = await readAndPlanWrite(source, 'opencode', directOut);

      // Direct claude -> opencode preserves structured skills/commands/agents/MCP.
      expect(direct.bundle.skills.length).toBeGreaterThan(0);
      expect(direct.bundle.commands.length).toBeGreaterThan(0);
      expect(direct.bundle.agents.length).toBeGreaterThan(0);
      expect(direct.bundle.mcpServers.length).toBeGreaterThan(0);

      // Going through Aider flattens everything into CONVENTIONS.md instructions, so the
      // final OpenCode bundle only has instructions and cannot recover the structured items.
      expect(chainFinal.bundle.skills).toEqual([]);
      expect(chainFinal.bundle.commands).toEqual([]);
      expect(chainFinal.bundle.agents).toEqual([]);
      expect(chainFinal.bundle.mcpServers).toEqual([]);
      expect(chainFinal.bundle.instructions.length).toBeGreaterThan(0);
      expect(chainFinal.bundle.instructions.map((i) => i.body).join('\n')).toContain('Deploy');
    } finally {
      await removeDir(chainMid);
      await removeDir(chainOut);
      await removeDir(directOut);
    }
  });
});
