import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureDir, listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

const SECRETS = ['super-secret-header-token', 'super-secret-env-value', 'sse-secret-key', 'hook-secret-token'];

describe('CLI', () => {
  it('list prints the harness support matrix', () => {
    const r = runCli(['list']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('claude-code');
    expect(r.stdout).toContain('opencode');
    expect(r.stdout).toContain('agents-md');
    expect(r.stdout).toContain('codex');
    expect(r.stdout).toMatch(/id\s+displayName\s+status\s+instructions/);
    const rj = runCli(['list', '--json']);
    expect(rj.status).toBe(0);
    const list = JSON.parse(rj.stdout);
    expect(list).toHaveLength(14);
    expect(list.find((a: any) => a.id === 'claude-code').supports.rules).toBe('full');
  });

  it('detect reports harness configs present in a directory', async () => {
    const r = runCli(['detect', fixtureDir('claude-code')]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('claude-code');
    expect(r.stdout).not.toContain('opencode');
    const r2 = runCli(['detect', fixtureDir('opencode')]);
    expect(r2.status).toBe(0);
    expect(r2.stdout).toContain('opencode');
    const empty = await makeTempDir('hb-detect-empty-');
    try {
      const r3 = runCli(['detect', empty]);
      expect(r3.status).toBe(0);
      expect(r3.stdout).toContain('(none)');
    } finally {
      await removeDir(empty);
    }
  });

  it('inspect dumps the IR with MCP env/header values masked', async () => {
    const r = runCli(['inspect', '--from', 'claude-code', '--src', fixtureDir('claude-code'), '--json']);
    expect(r.status).toBe(0);
    const bundle = JSON.parse(r.stdout);
    expect(bundle.source).toBe('claude-code');
    expect(bundle.mcpServers).toHaveLength(4);
    for (const secret of SECRETS) expect(r.stdout).not.toContain(secret);
    expect(r.stdout).toContain('***');
    expect(bundle.mcpServers.find((m: any) => m.name === 'local-tools').env.API_KEY).toBe('***');

    const human = runCli(['inspect', '--from', 'claude-code', '--src', fixtureDir('claude-code')]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('Harness: claude-code');
    for (const secret of SECRETS) expect(human.stdout).not.toContain(secret);
  });

  it('convert --dry-run prints the plan + diagnostics without writing, with secrets masked', async () => {
    const out = path.join(await makeTempDir('hb-cli-dry-'), 'should-not-exist');
    const tmpRoot = path.dirname(out);
    const report = path.join(tmpRoot, 'report.md');
    try {
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'opencode',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        out,
        '--dry-run',
        '--report',
        report,
      ]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Converting claude-code -> opencode');
      expect(r.stdout).toContain('--- AGENTS.md ---');
      expect(r.stdout).toContain('Loss report');
      expect(r.stdout).toContain('mcp:');
      for (const secret of SECRETS) expect(r.stdout).not.toContain(secret);
      await expect(fs.access(out)).rejects.toThrow();
      const reportText = await fs.readFile(report, 'utf8');
      expect(reportText).toContain('# harness-bridge conversion report');
      expect(reportText).toContain('.opencode/skills/deploy/SKILL.md');
      for (const secret of SECRETS) expect(reportText).not.toContain(secret);
    } finally {
      await removeDir(tmpRoot);
    }
  });

  it('convert writes files for real, copies secrets to target config, enforces --force', async () => {
    const out = await makeTempDir('hb-cli-write-');
    try {
      const args = ['convert', '--from', 'claude-code', '--to', 'opencode', '--src', fixtureDir('claude-code'), '--out', out];
      const r = runCli(args);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('wrote AGENTS.md (created)');
      expect(r.stdout).toContain('wrote opencode.json (created)');
      expect(r.stdout).toContain('Loss report');
      for (const secret of SECRETS) expect(r.stdout).not.toContain(secret);

      const config = JSON.parse(await fs.readFile(path.join(out, 'opencode.json'), 'utf8'));
      // Secrets are copied to the target config as-is.
      expect(config.mcp.servers['local-tools'].environment.API_KEY).toBe('super-secret-env-value');
      expect(config.mcp.servers['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
      expect(await fs.readFile(path.join(out, 'AGENTS.md'), 'utf8')).toContain('@AGENTS.md');

      // Second run without --force conflicts and changes nothing.
      const before = await fs.readFile(path.join(out, 'AGENTS.md'), 'utf8');
      const r2 = runCli([...args, '--json']);
      expect(r2.status).toBe(1);
      const j2 = JSON.parse(r2.stdout);
      expect(j2.targets[0].write.conflicts.length).toBeGreaterThan(0);
      expect(await fs.readFile(path.join(out, 'AGENTS.md'), 'utf8')).toBe(before);

      // Existing unrelated keys in opencode.json are preserved by deep merge; force overwrites md files.
      await fs.writeFile(
        path.join(out, 'opencode.json'),
        JSON.stringify({ ...config, customKey: 'preserve-me' }, null, 2),
      );
      const r3 = runCli([...args, '--force']);
      expect(r3.status).toBe(0);
      expect(r3.stdout).toContain('wrote AGENTS.md (overwritten)');
      expect(r3.stdout).toContain('wrote opencode.json (merged)');
      const merged = JSON.parse(await fs.readFile(path.join(out, 'opencode.json'), 'utf8'));
      expect(merged.customKey).toBe('preserve-me');
      expect(merged.permissions.length).toBeGreaterThan(0);
    } finally {
      await removeDir(out);
    }
  });

  it('convert --json returns masked machine-readable output', () => {
    const out = path.join('/tmp', `hb-cli-json-${Date.now()}`);
    const r = runCli([
      'convert',
      '--from',
      'claude-code',
      '--to',
      'opencode',
      '--src',
      fixtureDir('claude-code'),
      '--out',
      out,
      '--dry-run',
      '--json',
    ]);
    expect(r.status).toBe(0);
    for (const secret of SECRETS) expect(r.stdout).not.toContain(secret);
    const data = JSON.parse(r.stdout);
    expect(data.from).toBe('claude-code');
    expect(data.dryRun).toBe(true);
    expect(data.source.source).toBe('claude-code');
    expect(data.targets[0].id).toBe('opencode');
    const cfgFile = data.targets[0].files.find((f: any) => f.path === 'opencode.json');
    expect(cfgFile.content).toContain('***');
    expect(JSON.parse(cfgFile.content).mcp.servers['api-server'].headers.Authorization).toBe('***');
  });

  it('convert --kinds limits the artifacts converted', async () => {
    const out = await makeTempDir('hb-cli-kinds-');
    try {
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'opencode',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        out,
        '--kinds',
        'instructions',
      ]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('wrote AGENTS.md');
      expect(r.stdout).not.toContain('wrote .opencode/');
      expect(await listFilesRel(out)).toEqual(['AGENTS.md', 'packages/api/AGENTS.md']);
    } finally {
      await removeDir(out);
    }
  });

  it('convert --from auto resolves the detected source harness', () => {
    const out = path.join('/tmp', `hb-cli-auto-${Date.now()}`);
    const r = runCli([
      'convert',
      '--from',
      'auto',
      '--to',
      'agents-md',
      '--src',
      fixtureDir('claude-code'),
      '--out',
      out,
      '--dry-run',
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Converting claude-code -> agents-md');
    expect(r.stdout).toContain('plan AGENTS.md');
  });

  it('convert to a stub emits unsupported-kind diagnostics and exits 1', async () => {
    const out = await makeTempDir('hb-cli-stub-');
    try {
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'codex',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        out,
      ]);
      expect(r.status).toBe(1);
      expect(r.stdout).toContain('unsupported-kind');
      expect(await fs.readdir(out)).toEqual([]);
    } finally {
      await removeDir(out);
    }
  });

  it('convert --scope user reads from the supplied home directory and writes under --out', async () => {
    const home = await makeTempDir('hb-cli-home-');
    try {
      await fs.mkdir(path.join(home, '.claude'), { recursive: true });
      await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'User global instructions\n');
      const out = path.join(home, 'out');
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'opencode',
        '--scope',
        'user',
        '--src',
        home,
        '--out',
        out,
        '--dry-run',
      ]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('.config/opencode/AGENTS.md');
      expect(r.stdout).toContain('User global instructions');
    } finally {
      await removeDir(home);
    }
  });

  it('exits 2 on bad usage and unknown ids/kinds', () => {
    expect(runCli(['convert', '--from', 'claude-code']).status).toBe(2);
    expect(runCli(['convert', '--from', 'nope', '--to', 'opencode']).status).toBe(2);
    expect(runCli(['convert', '--from', 'claude-code', '--to', 'nope']).status).toBe(2);
    expect(runCli(['convert', '--from', 'claude-code', '--to', 'opencode', '--kinds', 'bogus']).status).toBe(2);
    expect(runCli(['inspect', '--from', 'nope']).status).toBe(2);
    expect(runCli(['inspect', '--from', 'claude-code', '--scope', 'weird']).status).toBe(2);
    expect(runCli(['unknown-command']).status).toBe(2);
  });
});
