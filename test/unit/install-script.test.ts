import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT, makeTempDir, removeDir } from '../helpers.js';

interface InstallResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runInstallScript(args: string[], env: Record<string, string> = {}): InstallResult {
  const res = spawnSync('sh', ['scripts/install.sh', ...args], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      // Neutralize host/env overrides so tests are deterministic.
      HB_INSTALL_DIR: '',
      HB_REPO: '',
      HB_API_URL: '',
      HB_DOWNLOAD_BASE: '',
      HB_UNAME_S: '',
      HB_UNAME_M: '',
      ...env,
    },
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

describe('install.sh', () => {
  it('--help exits 0 and prints usage', () => {
    const r = runInstallScript(['--help']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Usage:');
    expect(r.stdout).toContain('install.sh');
    for (const flag of ['--version', '--dir', '--dry-run', '--help']) {
      expect(r.stdout).toContain(flag);
    }
  });

  describe('platform detection (dry run)', () => {
    const cases: Array<[string, string, string]> = [
      ['Linux', 'x86_64', 'harness-bridge-linux-x64'],
      ['Linux', 'aarch64', 'harness-bridge-linux-arm64'],
      ['Linux', 'arm64', 'harness-bridge-linux-arm64'],
      ['Darwin', 'arm64', 'harness-bridge-darwin-arm64'],
      ['Darwin', 'x86_64', 'harness-bridge-darwin-x64'],
    ];

    for (const [os, arch, asset] of cases) {
      it(`${os}/${arch} resolves ${asset}`, () => {
        const r = runInstallScript(['--dry-run'], { HB_UNAME_S: os, HB_UNAME_M: arch });
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toContain(asset);
        expect(r.stdout).toContain('https://github.com/harness-bridge/harness-bridge/releases/download/');
        expect(r.stdout).toContain(`/${asset}`);
        expect(r.stderr).toBe('');
      });
    }
  });

  it('--dry-run does not touch the network', () => {
    const r = runInstallScript(['--dry-run'], {
      HB_UNAME_S: 'Linux',
      HB_UNAME_M: 'x86_64',
      HB_API_URL: 'http://127.0.0.1:1/releases/latest',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('harness-bridge-linux-x64');
    expect(r.stdout).toContain('/releases/download/');
  });

  it('--version v1.2.3 --dry-run uses that tag in the release URL', () => {
    const r = runInstallScript(['--version', 'v1.2.3', '--dry-run'], {
      HB_UNAME_S: 'Linux',
      HB_UNAME_M: 'x86_64',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      'https://github.com/harness-bridge/harness-bridge/releases/download/v1.2.3/harness-bridge-linux-x64',
    );
    expect(r.stdout).toContain(
      'https://github.com/harness-bridge/harness-bridge/releases/download/v1.2.3/SHA256SUMS',
    );
  });

  it('--dir prints the target install path without creating it', async () => {
    const tmp = await makeTempDir('hb-install-dry-');
    const installDir = path.join(tmp, 'bin');
    try {
      const r = runInstallScript(['--dir', installDir, '--dry-run'], {
        HB_UNAME_S: 'Linux',
        HB_UNAME_M: 'x86_64',
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(installDir);
      expect(r.stdout).toContain(path.join(installDir, 'harness-bridge'));
      await expect(fs.access(installDir)).rejects.toThrow();
    } finally {
      await removeDir(tmp);
    }
  });

  it('rejects unsupported platforms with a clear error', () => {
    const r = runInstallScript(['--dry-run'], { HB_UNAME_S: 'Linux', HB_UNAME_M: 's390x' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('unsupported platform');
    expect(r.stderr).toContain('Linux/s390x');
    expect(r.stderr).toContain('x86_64');
    expect(r.stderr).toContain('arm64');
  });

  it('points Windows/MINGW users to the .exe download', () => {
    const r = runInstallScript(['--dry-run'], {
      HB_UNAME_S: 'MINGW64_NT-10.0',
      HB_UNAME_M: 'x86_64',
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('harness-bridge-windows-x64.exe');
    expect(r.stderr).toContain('/releases/latest');
  });

  it('rejects unknown options', () => {
    const r = runInstallScript(['--bogus']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('unknown option');
  });
});
