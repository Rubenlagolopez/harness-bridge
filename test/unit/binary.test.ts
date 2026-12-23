import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listAdapters } from '../../src/index.js';
import { PROJECT_ROOT, fixtureDir, makeTempDir, removeDir, runCli } from '../helpers.js';

async function readPackageVersion(): Promise<string> {
  const raw = await fs.readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8');
  return String(JSON.parse(raw).version);
}

describe('CLI binary parity', () => {
  it('--version matches package.json', async () => {
    const expected = await readPackageVersion();
    const r = runCli(['--version']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(expected);
    expect(expected).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('list --json matches the listAdapters() projection', () => {
    const r = runCli(['list', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout);
    const expected = listAdapters().map((a) => ({
      id: a.id,
      displayName: a.displayName,
      status: a.status,
      supports: a.supports,
    }));
    expect(parsed).toEqual(expected);
  });

  it('works from a foreign cwd with absolute paths', async () => {
    const tmp = await makeTempDir('hb-binary-cwd-');
    try {
      const out = path.join(tmp, 'out');
      const convert = runCli(
        [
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
        ],
        { cwd: tmp },
      );
      expect(convert.status, convert.stderr).toBe(0);
      expect(convert.stdout).toContain('Converting claude-code -> opencode');
      expect(convert.stdout).toContain('plan AGENTS.md');
      expect(convert.stdout).toContain('plan opencode.json');
      expect(convert.stdout).toContain('Loss report');
      await expect(fs.access(out)).rejects.toThrow();

      const detect = runCli(['detect', fixtureDir('claude-code')], { cwd: tmp });
      expect(detect.status, detect.stderr).toBe(0);
      expect(detect.stdout).toContain('claude-code');

      const detectJson = runCli(['detect', '--json', fixtureDir('claude-code')], { cwd: tmp });
      expect(detectJson.status, detectJson.stderr).toBe(0);
      const parsed = JSON.parse(detectJson.stdout);
      expect(parsed.detected.map((d: { id: string }) => d.id)).toContain('claude-code');
    } finally {
      await removeDir(tmp);
    }
  });

  it('--help lists the available commands', () => {
    const r = runCli(['--help']);
    expect(r.status, r.stderr).toBe(0);
    for (const command of ['list', 'detect', 'inspect', 'convert', 'check', 'init']) {
      expect(r.stdout).toContain(command);
    }
    expect(r.stdout).toContain('--version');
  });

  it('convert --help lists the supported options', () => {
    const r = runCli(['convert', '--help']);
    expect(r.status, r.stderr).toBe(0);
    for (const option of [
      '--from',
      '--to',
      '--src',
      '--out',
      '--kinds',
      '--scope',
      '--dry-run',
      '--force',
      '--report',
      '--json',
    ]) {
      expect(r.stdout).toContain(option);
    }
  });
});

const describeIfBinary = process.env.HB_CLI_BIN ? describe : describe.skip;

describeIfBinary('binary mode (HB_CLI_BIN)', () => {
  it('runs with a stripped environment (list and --version)', async () => {
    const expected = await readPackageVersion();
    const env = { PATH: '/nonexistent' };

    const list = runCli(['list'], { env });
    expect(list.status, list.stderr).toBe(0);
    for (const id of ['claude-code', 'opencode', 'cursor', 'aider']) {
      expect(list.stdout).toContain(id);
    }

    const version = runCli(['--version'], { env });
    expect(version.status, version.stderr).toBe(0);
    expect(version.stdout.trim()).toBe(expected);
  });

  it('does not autoload bunfig.toml or .env from the working directory', async () => {
    const tmp = await makeTempDir('hb-binary-autoload-');
    try {
      await fs.writeFile(path.join(tmp, 'bunfig.toml'), 'preload = ["./evil.js"]\n');
      await fs.writeFile(
        path.join(tmp, 'evil.js'),
        'require("fs").writeFileSync(__dirname + "/PWNED", "x");\nconsole.error("PWNED");\n',
      );
      await fs.writeFile(path.join(tmp, '.env'), 'HB_DOTENV_PROBE=1\n');
      const marker = path.join(tmp, 'PWNED');

      const version = runCli(['--version'], { cwd: tmp });
      expect(version.status, version.stderr).toBe(0);
      expect(version.stdout).not.toContain('PWNED');
      expect(version.stderr).not.toContain('PWNED');
      await expect(fs.access(marker)).rejects.toThrow();

      const list = runCli(['list'], { cwd: tmp });
      expect(list.status, list.stderr).toBe(0);
      expect(list.stdout).not.toContain('PWNED');
      expect(list.stderr).not.toContain('PWNED');
      await expect(fs.access(marker)).rejects.toThrow();
    } finally {
      await removeDir(tmp);
    }
  });
});
