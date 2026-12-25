import * as fs from 'node:fs/promises';
import * as os from 'node:os';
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
      // Default dialect is V1: direct mcp.<name> entries and a permission object.
      expect(config.mcp['local-tools'].environment.API_KEY).toBe('super-secret-env-value');
      expect(config.mcp['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
      expect(config.mcp.servers).toBeUndefined();
      expect(config.permissions).toBeUndefined();
      expect(config.permission).toBeDefined();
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
      expect(Object.keys(merged.permission).length).toBeGreaterThan(0);
      expect(merged.permissions).toBeUndefined();
    } finally {
      await removeDir(out);
    }
  });

  it('convert --json returns masked machine-readable output', () => {
    const out = path.join(os.tmpdir(), `hb-cli-json-${Date.now()}`);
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
    expect(JSON.parse(cfgFile.content).mcp['api-server'].headers.Authorization).toBe('***');
  });

  it('--opencode-config selects the OpenCode config dialect (v1 default, v2 opt-in)', () => {
    const base = ['convert', '--from', 'claude-code', '--to', 'opencode', '--src', fixtureDir('claude-code'), '--dry-run', '--json'];
    const rV1 = runCli(base);
    expect(rV1.status).toBe(0);
    const cfgV1 = JSON.parse(JSON.parse(rV1.stdout).targets[0].files.find((f: any) => f.path === 'opencode.json').content);
    expect(cfgV1.permission).toBeDefined();
    expect(cfgV1.permissions).toBeUndefined();
    expect(cfgV1.mcp.servers).toBeUndefined();
    expect(cfgV1.mcp['local-tools']).toBeDefined();

    const rV2 = runCli([...base, '--opencode-config', 'v2']);
    expect(rV2.status).toBe(0);
    const cfgV2 = JSON.parse(JSON.parse(rV2.stdout).targets[0].files.find((f: any) => f.path === 'opencode.json').content);
    expect(Array.isArray(cfgV2.permissions)).toBe(true);
    expect(cfgV2.permission).toBeUndefined();
    expect(cfgV2.mcp.servers['local-tools']).toBeDefined();

    const rBad = runCli([...base, '--opencode-config', 'v9']);
    expect(rBad.status).toBe(2);
    expect(rBad.stderr + rBad.stdout).toContain("Invalid --opencode-config 'v9'");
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
    const out = path.join(os.tmpdir(), `hb-cli-auto-${Date.now()}`);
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

  it('convert with an unsupported kind (hooks -> aider) emits dropped diagnostics and exits 0', async () => {
    const out = await makeTempDir('hb-cli-no-kind-');
    try {
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'aider',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        out,
        '--kinds',
        'hooks',
      ]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('warn/dropped');
      expect(r.stdout).toContain('hooks:');
      expect(r.stdout).not.toContain('unsupported-kind');
      expect(r.stdout).toContain('(no files planned)');
      expect(await fs.readdir(out)).toEqual([]);
    } finally {
      await removeDir(out);
    }
  });

  it('convert to copilot emits skills by default and legacy prompt files with --legacy-prompts', async () => {
    const outDefault = await makeTempDir('hb-cli-copilot-default-');
    const outLegacy = await makeTempDir('hb-cli-copilot-legacy-');
    try {
      const base = ['convert', '--from', 'claude-code', '--to', 'copilot', '--src', fixtureDir('claude-code'), '--kinds', 'commands'];
      const rDefault = runCli([...base, '--out', outDefault]);
      expect(rDefault.status).toBe(0);
      expect(await listFilesRel(outDefault)).toEqual([
        '.github/skills/frontend-component/SKILL.md',
        '.github/skills/review/SKILL.md',
      ]);
      const skill = await fs.readFile(path.join(outDefault, '.github', 'skills', 'review', 'SKILL.md'), 'utf8');
      expect(skill).toContain('disable-model-invocation: true');

      const rLegacy = runCli([...base, '--out', outLegacy, '--legacy-prompts']);
      expect(rLegacy.status).toBe(0);
      expect(await listFilesRel(outLegacy)).toEqual([
        '.github/prompts/frontend-component.prompt.md',
        '.github/prompts/review.prompt.md',
      ]);
    } finally {
      await removeDir(outDefault);
      await removeDir(outLegacy);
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

  it('--from auto errors clearly (exit 1) when no or multiple harnesses are present', async () => {
    const empty = await makeTempDir('hb-cli-auto-empty-');
    const mixed = await makeTempDir('hb-cli-auto-mixed-');
    try {
      const rEmpty = runCli(['convert', '--from', 'auto', '--to', 'opencode', '--src', empty, '--out', empty, '--dry-run']);
      expect(rEmpty.status).toBe(1);
      expect(rEmpty.stderr).toContain('No harness configuration detected');

      await fs.writeFile(path.join(mixed, 'CLAUDE.md'), 'Claude instructions\n');
      await fs.writeFile(path.join(mixed, 'AGENTS.md'), 'Agents instructions\n');
      const rMixed = runCli(['convert', '--from', 'auto', '--to', 'opencode', '--src', mixed, '--out', mixed, '--dry-run']);
      expect(rMixed.status).toBe(1);
      expect(rMixed.stderr).toContain('Multiple harnesses detected');
      expect(rMixed.stderr).toContain('claude-code');
      expect(rMixed.stderr).toContain('agents-md');
      expect(rMixed.stdout).not.toContain('Converting');
    } finally {
      await removeDir(empty);
      await removeDir(mixed);
    }
  });

  it('--scope user uses a fake HOME when --src is omitted (inspect and convert)', async () => {
    const home = await makeTempDir('hb-cli-fakehome-');
    try {
      await fs.mkdir(path.join(home, '.claude'), { recursive: true });
      await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'Fake HOME instructions\n');
      const env = { HOME: home, USERPROFILE: home }; // Windows only looks at the second
      const inspect = runCli(['inspect', '--from', 'claude-code', '--scope', 'user', '--json'], { env });
      expect(inspect.status, inspect.stderr).toBe(0);
      const bundle = JSON.parse(inspect.stdout);
      expect(bundle.instructions[0].body).toContain('Fake HOME instructions');

      const out = path.join(home, 'converted');
      const r = runCli(
        ['convert', '--from', 'claude-code', '--to', 'opencode', '--scope', 'user', '--out', out, '--dry-run'],
        { env },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('.config/opencode/AGENTS.md');
      expect(r.stdout).toContain('Fake HOME instructions');
    } finally {
      await removeDir(home);
    }
  });

  it('--kinds filters multiple kinds and only writes those artifacts', async () => {
    const out = await makeTempDir('hb-cli-kinds-multi-');
    try {
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'copilot',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        out,
        '--kinds',
        'skills,mcp',
      ]);
      expect(r.status, r.stderr).toBe(0);
      const files = await listFilesRel(out);
      expect(files).toContain('.mcp.json');
      expect(files.some((f) => f.startsWith('.github/skills/'))).toBe(true);
      expect(files.some((f) => f.startsWith('.opencode/'))).toBe(false);
      expect(files.some((f) => f.includes('copilot-instructions'))).toBe(false);
      expect(files.some((f) => f.startsWith('.github/instructions/'))).toBe(false);
      expect(files.some((f) => f.startsWith('.github/commands/'))).toBe(false);
      expect(files.some((f) => f.startsWith('.github/agents/'))).toBe(false);
      expect(files.some((f) => f.startsWith('.github/hooks/'))).toBe(false);
    } finally {
      await removeDir(out);
    }
  });

  it('--report writes the markdown loss report with file plan, diagnostics and no secrets', async () => {
    const tmp = await makeTempDir('hb-cli-report-');
    try {
      const report = path.join(tmp, 'aider-report.md');
      const out = path.join(tmp, 'never-written');
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'aider',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        out,
        '--dry-run',
        '--report',
        report,
      ]);
      expect(r.status, r.stderr).toBe(0);
      const text = await fs.readFile(report, 'utf8');
      expect(text).toContain('# harness-bridge conversion report');
      expect(text).toContain('- From: `claude-code`');
      expect(text).toContain('- To: `aider`');
      expect(text).toContain('- Mode: dry-run (nothing written)');
      expect(text).toContain('### File plan');
      expect(text).toContain('`CONVENTIONS.md`');
      expect(text).toContain('`.aider.conf.yml` (merge: yaml)');
      expect(text).toContain('## Loss report by kind');
      expect(text).toContain('`warn/dropped`');
      expect(text).toContain('api-server');
      expect(text).not.toContain('super-secret-header-token');
      expect(text).not.toContain('super-secret-env-value');
      await expect(fs.access(out)).rejects.toThrow();
    } finally {
      await removeDir(tmp);
    }
  });

  it('shows diagnostic field names in human, JSON and markdown loss reports', async () => {
    const tmp = await makeTempDir('hb-cli-field-');
    try {
      const base = [
        'convert',
        '--from',
        'claude-code',
        '--to',
        'cursor',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        path.join(tmp, 'out'),
        '--kinds',
        'skills',
        '--dry-run',
      ];
      const human = runCli(base);
      expect(human.status, human.stderr).toBe(0);
      expect(human.stdout).toContain('warn/lossy [deploy · allowedTools]');
      expect(human.stdout).not.toContain('warn/dropped [deploy]');

      const json = runCli([...base, '--json']);
      expect(json.status, json.stderr).toBe(0);
      const parsed = JSON.parse(json.stdout) as {
        targets: { diagnostics: { kind: string; item?: string; field?: string; code: string }[] }[];
      };
      expect(
        parsed.targets[0]!.diagnostics.some(
          (d) => d.kind === 'skills' && d.item === 'deploy' && d.field === 'allowedTools' && d.code === 'lossy',
        ),
      ).toBe(true);

      const report = path.join(tmp, 'report.md');
      const md = runCli([...base, '--report', report]);
      expect(md.status, md.stderr).toBe(0);
      const text = await fs.readFile(report, 'utf8');
      expect(text).toContain('`warn/lossy` **[deploy · allowedTools]**');
    } finally {
      await removeDir(tmp);
    }
  });

  it('exits 1 on runtime IO errors (--out points at a file)', async () => {
    const tmp = await makeTempDir('hb-cli-ioerr-');
    try {
      const outFile = path.join(tmp, 'not-a-dir');
      await fs.writeFile(outFile, 'blocking file\n');
      const r = runCli([
        'convert',
        '--from',
        'claude-code',
        '--to',
        'opencode',
        '--src',
        fixtureDir('claude-code'),
        '--out',
        outFile,
      ]);
      expect(r.status).toBe(1);
      expect(r.stdout).toContain('ERROR');
      expect(await fs.readFile(outFile, 'utf8')).toBe('blocking file\n');
    } finally {
      await removeDir(tmp);
    }
  });
});
