import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HARNESS_IDS,
  getAdapter,
  listAdapters,
  writePlannedFiles,
  type HarnessId,
} from '../../src/index.js';
import { ALL, fixtureDir, listFilesRel, makeTempDir, removeDir } from '../helpers.js';

async function writeRel(root: string, rel: string, content: string | Uint8Array): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

const BAD_FRONTMATTER = '---\ndescription: [unclosed\n---\nBody\n';
const BAD_JSON = '{ "broken": ';
const BAD_TOML = 'key = [unclosed\n';
const BAD_YAML = 'customModes: [unclosed\n';

async function prepareMalformedTree(root: string): Promise<void> {
  const files: Record<string, string> = {
    // Shared / JSON
    '.mcp.json': BAD_JSON,
    '.claude/settings.json': BAD_JSON,
    'opencode.json': BAD_JSON,
    '.gemini/settings.json': BAD_JSON,
    '.github/hooks/broken.json': BAD_JSON,
    '.cursor/mcp.json': BAD_JSON,
    '.cursor/hooks.json': BAD_JSON,
    '.devin/mcp_config.json': BAD_JSON,
    '.devin/config.json': BAD_JSON,
    '.devin/hooks.v1.json': BAD_JSON,
    '.kiro/settings/mcp.json': BAD_JSON,
    '.kiro/hooks/broken.json': BAD_JSON,
    '.roo/mcp.json': BAD_JSON,
    '.zed/settings.json': BAD_JSON,
    '.grok/hooks/broken.json': BAD_JSON,
    // TOML
    '.codex/config.toml': BAD_TOML,
    '.codex/agents/broken.toml': BAD_TOML,
    '.gemini/commands/broken.toml': BAD_TOML,
    '.grok/config.toml': BAD_TOML,
    // YAML
    '.roomodes': BAD_YAML,
    '.aider.conf.yml': BAD_YAML,
    // Malformed frontmatter markdown across paths
    '.claude/rules/broken.md': BAD_FRONTMATTER,
    '.claude/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.claude/agents/broken.md': BAD_FRONTMATTER,
    '.claude/commands/broken.md': BAD_FRONTMATTER,
    '.opencode/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.opencode/commands/broken.md': BAD_FRONTMATTER,
    '.opencode/agents/broken.md': BAD_FRONTMATTER,
    '.agents/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.codex/prompts/broken.md': BAD_FRONTMATTER,
    '.gemini/agents/broken.md': BAD_FRONTMATTER,
    '.gemini/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.github/instructions/broken.instructions.md': BAD_FRONTMATTER,
    '.github/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.github/agents/broken.agent.md': BAD_FRONTMATTER,
    '.github/prompts/broken.prompt.md': BAD_FRONTMATTER,
    '.cursor/rules/broken.mdc': BAD_FRONTMATTER,
    '.cursor/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.cursor/agents/broken.md': BAD_FRONTMATTER,
    '.grok/rules/broken.md': BAD_FRONTMATTER,
    '.grok/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.grok/agents/broken.md': BAD_FRONTMATTER,
    '.devin/rules/broken.md': BAD_FRONTMATTER,
    '.devin/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.devin/agents/broken.md': BAD_FRONTMATTER,
    '.cline/rules/broken.md': BAD_FRONTMATTER,
    '.cline/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.cline/workflows/broken.md': BAD_FRONTMATTER,
    '.kiro/steering/broken.md': BAD_FRONTMATTER,
    '.kiro/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.kiro/agents/broken.md': BAD_FRONTMATTER,
    '.kiro/prompts/broken.md': BAD_FRONTMATTER,
    '.roo/rules/broken.md': BAD_FRONTMATTER,
    '.roo/skills/broken/SKILL.md': BAD_FRONTMATTER,
    '.roo/commands/broken.md': BAD_FRONTMATTER,
  };
  for (const [rel, content] of Object.entries(files)) {
    await writeRel(root, rel, content);
  }
}

async function prepareEmptyTree(root: string): Promise<void> {
  const paths = [
    '.mcp.json',
    '.claude/settings.json',
    'opencode.json',
    '.codex/config.toml',
    '.codex/hooks.json',
    '.gemini/settings.json',
    '.github/copilot-instructions.md',
    '.github/hooks/hooks.json',
    '.github/instructions/empty.instructions.md',
    '.github/skills/empty/SKILL.md',
    '.github/agents/empty.agent.md',
    '.github/prompts/empty.prompt.md',
    '.cursor/mcp.json',
    '.cursor/hooks.json',
    '.cursor/rules/empty.mdc',
    '.grok/config.toml',
    '.devin/mcp_config.json',
    '.devin/config.json',
    '.devin/skills/empty/SKILL.md',
    '.cline/rules/empty.md',
    '.cline/skills/empty/SKILL.md',
    '.kiro/settings/mcp.json',
    '.kiro/skills/empty/SKILL.md',
    '.roo/mcp.json',
    '.roomodes',
    '.zed/settings.json',
    '.agents/skills/empty/SKILL.md',
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    'CONVENTIONS.md',
    '.aider.conf.yml',
  ];
  for (const rel of paths) await writeRel(root, rel, '');
}

const SKILL_DIR_BY_ADAPTER: Partial<Record<HarnessId, string>> = {
  'claude-code': '.claude/skills/deploy',
  opencode: '.opencode/skills/git-release',
  codex: '.agents/skills/release',
  'gemini-cli': '.gemini/skills/deploy',
  copilot: '.github/skills/deploy',
  cursor: '.cursor/skills/release-checklist',
  grok: '.grok/skills/code-review',
  windsurf: '.devin/skills/deploy-to-production',
  cline: '.cline/skills/my-skill',
  kiro: '.kiro/skills/pr-review',
  'roo-code': '.roo/skills/pdf-processing',
  zed: '.agents/skills/deploy',
  'agents-md': '.agents/skills/pdf-processing',
};

const BINARY_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x01, 0x02, 0x00, 0x80]);

describe('malformed inputs and edge encodings', () => {
  it('malformed YAML/JSON/TOML/frontmatter yields parse-error warnings, no crashes, no error diagnostics', async () => {
    const dir = await makeTempDir('hb-malformed-');
    try {
      await prepareMalformedTree(dir);
      for (const adapter of listAdapters()) {
        const bundle = await adapter.read(dir, { scope: 'project', kinds: ALL });
        expect(bundle.source).toBe(adapter.id);
        expect(
          bundle.diagnostics.filter((d) => d.level === 'error'),
          `${adapter.id} produced error diagnostics: ${JSON.stringify(bundle.diagnostics)}`,
        ).toEqual([]);
        expect(
          bundle.diagnostics.some((d) => d.code === 'parse-error'),
          `${adapter.id} did not report any parse-error diagnostics`,
        ).toBe(true);
      }
    } finally {
      await removeDir(dir);
    }
  });

  it('malformed user-scope configs do not crash any adapter', async () => {
    const home = await makeTempDir('hb-malformed-home-');
    try {
      await writeRel(home, '.cline/data/settings/cline_mcp_settings.json', BAD_JSON);
      await writeRel(home, '.copilot/mcp-config.json', BAD_JSON);
      await writeRel(home, '.copilot/hooks/bad.json', BAD_JSON);
      await writeRel(home, 'opencode.json', BAD_JSON);
      await writeRel(home, '.aider.conf.yml', BAD_YAML);
      for (const adapter of listAdapters()) {
        const bundle = await adapter.read(home, { scope: 'user', kinds: ALL });
        expect(bundle.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      }
      const cline = await getAdapter('cline').read(home, { scope: 'user', kinds: ALL });
      expect(cline.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
    } finally {
      await removeDir(home);
    }
  });

  it('empty files do not crash any adapter', async () => {
    const dir = await makeTempDir('hb-empty-files-');
    try {
      await prepareEmptyTree(dir);
      for (const adapter of listAdapters()) {
        const bundle = await adapter.read(dir, { scope: 'project', kinds: ALL });
        expect(bundle.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      }
    } finally {
      await removeDir(dir);
    }
  });

  it('BOM-prefixed valid files are parsed cleanly by every adapter', async () => {
    for (const id of HARNESS_IDS) {
      const dir = await makeTempDir(`hb-bom-${id}-`);
      try {
        await fs.cp(fixtureDir(id), dir, { recursive: true });
        // Prepend UTF-8 BOM to every text-like config/markdown file in the fixture.
        const files = await listFilesRel(dir);
        const BOM = '\uFEFF';
        for (const rel of files) {
          const base = path.posix.basename(rel);
          const textLike =
            /\.(md|json|jsonc|toml|ya?ml|txt)$/i.test(rel) ||
            ['.roomodes', '.rules', '.clinerules', '.cursorrules', '.windsurfrules', '.roorules-architect'].includes(
              base,
            );
          if (!textLike) continue;
          const abs = path.join(dir, ...rel.split('/'));
          const text = await fs.readFile(abs, 'utf8');
          await fs.writeFile(abs, BOM + text, 'utf8');
        }
        const bundle = await getAdapter(id).read(dir, { scope: 'project', kinds: ALL });
        const bad = bundle.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
        expect(bad, `${id} BOM read diagnostics: ${JSON.stringify(bad)}`).toEqual([]);
      } finally {
        await removeDir(dir);
      }
    }
  });

  it('CRLF line endings parse cleanly for every adapter', async () => {
    for (const id of HARNESS_IDS) {
      const dir = await makeTempDir(`hb-crlf-${id}-`);
      try {
        await fs.cp(fixtureDir(id), dir, { recursive: true });
        const files = await listFilesRel(dir);
        for (const rel of files) {
          if (!/\.(md|json|jsonc|toml|ya?ml)$/i.test(rel)) continue;
          const abs = path.join(dir, ...rel.split('/'));
          const text = await fs.readFile(abs, 'utf8');
          await fs.writeFile(abs, text.replace(/\r?\n/g, '\r\n'), 'utf8');
        }
        const bundle = await getAdapter(id).read(dir, { scope: 'project', kinds: ALL });
        const bad = bundle.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
        expect(bad, `${id} CRLF read diagnostics: ${JSON.stringify(bad)}`).toEqual([]);
      } finally {
        await removeDir(dir);
      }
    }
  });

  it('missing frontmatter is handled gracefully without errors', async () => {
    const dir = await makeTempDir('hb-nofm-');
    try {
      const noFm = 'Plain Markdown body with $ARGUMENTS and no frontmatter.\n';
      const paths = [
        '.claude/skills/nofm/SKILL.md',
        '.claude/commands/nofm.md',
        '.claude/agents/nofm.md',
        '.agents/skills/nofm/SKILL.md',
        '.github/skills/nofm/SKILL.md',
        '.github/agents/nofm.agent.md',
        '.github/prompts/nofm.prompt.md',
        '.github/instructions/nofm.instructions.md',
        '.cursor/rules/nofm.mdc',
        '.cursor/agents/nofm.md',
        '.kiro/agents/nofm.md',
        '.kiro/steering/nofm.md',
        '.devin/rules/nofm.md',
        '.devin/agents/nofm.md',
        '.cline/rules/nofm.md',
        '.roo/commands/nofm.md',
      ];
      for (const rel of paths) await writeRel(dir, rel, noFm);
      for (const adapter of listAdapters()) {
        const bundle = await adapter.read(dir, { scope: 'project', kinds: ALL });
        expect(
          bundle.diagnostics.filter((d) => d.level === 'error'),
          `${adapter.id}: ${JSON.stringify(bundle.diagnostics)}`,
        ).toEqual([]);
      }
      const copilot = await getAdapter('copilot').read(dir, { scope: 'project', kinds: ALL });
      expect(copilot.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'agents')).toBe(true);
      const claude = await getAdapter('claude-code').read(dir, { scope: 'project', kinds: ALL });
      // Claude Code treats agent markdown without a name as documentation (skipped).
      expect(claude.agents.some((a) => a.name === 'nofm')).toBe(false);
      expect(claude.commands.some((c) => c.name === 'nofm')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('binary supporting files in skill directories are read and copied byte-exact', async () => {
    for (const adapter of listAdapters()) {
      const skillDir = SKILL_DIR_BY_ADAPTER[adapter.id];
      if (!skillDir) continue;
      if (adapter.supports.skills === 'none') continue;
      const dir = await makeTempDir(`hb-bin-${adapter.id}-`);
      const out = await makeTempDir(`hb-bin-out-${adapter.id}-`);
      try {
        await fs.cp(fixtureDir(adapter.id), dir, { recursive: true });
        await writeRel(dir, `${skillDir}/assets/blob.bin`, BINARY_BYTES);
        const bundle = await adapter.read(dir, { scope: 'project', kinds: ALL });
        const bad = bundle.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
        expect(bad, `${adapter.id}: ${JSON.stringify(bad)}`).toEqual([]);
        const found = bundle.skills
          .flatMap((s) => s.files)
          .find((f) => f.path === 'assets/blob.bin');
        expect(found, `${adapter.id} did not read binary supporting file`).toBeDefined();
        expect([...found!.content]).toEqual([...BINARY_BYTES]);

        const plan = adapter.plan(bundle, { kinds: ALL });
        const planned = plan.files.find((f) => f.path.endsWith('/assets/blob.bin'));
        expect(planned, `${adapter.id} did not plan binary supporting file`).toBeDefined();
        expect(planned!.content).toBeInstanceOf(Uint8Array);
        expect([...(planned!.content as Uint8Array)]).toEqual([...BINARY_BYTES]);
        const res = await writePlannedFiles(out, plan.files, { force: true });
        expect(res.errors).toEqual([]);
        const onDisk = await fs.readFile(path.join(out, ...planned!.path.split('/')));
        expect([...onDisk]).toEqual([...BINARY_BYTES]);
      } finally {
        await removeDir(dir);
        await removeDir(out);
      }
    }
  });
});
