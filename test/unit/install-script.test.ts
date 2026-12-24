import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT, makeTempDir, removeDir } from '../helpers.js';

interface InstallResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function baseEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // Neutralize host/env overrides so tests are deterministic.
    HB_INSTALL_DIR: '',
    HB_REPO: '',
    HB_API_URL: '',
    HB_DOWNLOAD_BASE: '',
    HB_UNAME_S: '',
    HB_UNAME_M: '',
    ...env,
  };
}

function runInstallScript(args: string[], env: Record<string, string> = {}): InstallResult {
  const res = spawnSync('sh', ['scripts/install.sh', ...args], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: baseEnv(env),
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function runInstallScriptAsync(args: string[], env: Record<string, string> = {}): Promise<InstallResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['scripts/install.sh', ...args], {
      cwd: PROJECT_ROOT,
      env: baseEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const FAKE_BINARY = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "9.9.9-test"
else
  echo "fake harness-bridge $*"
fi
`;

const RELEASE_TAG = 'v1.2.3';
const LINUX_ARCHIVE = 'harness-bridge-linux-x64.tar.gz';

interface FakeRelease {
  root: string;
  releaseDir: string;
  archiveName: string;
  archivePath: string;
  sha256: string;
}

async function sha256File(filePath: string): Promise<string> {
  const data = await fs.readFile(filePath);
  return createHash('sha256').update(data).digest('hex');
}

/** Create <root>/releases/download/v1.2.3/<archive> + SHA256SUMS with a fake binary. */
async function createFakeRelease(): Promise<FakeRelease> {
  const root = await makeTempDir('hb-install-server-');
  const releaseDir = path.join(root, 'releases', 'download', RELEASE_TAG);
  await fs.mkdir(releaseDir, { recursive: true });
  const archivePath = path.join(releaseDir, LINUX_ARCHIVE);

  const staging = await makeTempDir('hb-install-stage-');
  try {
    const binaryPath = path.join(staging, 'harness-bridge');
    await fs.writeFile(binaryPath, FAKE_BINARY, { mode: 0o755 });
    const tar = spawnSync('tar', ['-czf', archivePath, '-C', staging, 'harness-bridge'], {
      encoding: 'utf8',
    });
    if (tar.status !== 0) {
      throw new Error(`failed to create test archive: ${tar.stderr}`);
    }
  } finally {
    await removeDir(staging);
  }

  const sha256 = await sha256File(archivePath);
  await fs.writeFile(path.join(releaseDir, 'SHA256SUMS'), `${sha256}  ${LINUX_ARCHIVE}\n`);

  return { root, releaseDir, archiveName: LINUX_ARCHIVE, archivePath, sha256 };
}

/** Minimal static file server for the fake release directory. */
async function startServer(rootDir: string): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const rootResolved = path.resolve(rootDir);
  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
        const filePath = path.resolve(rootResolved, pathname.replace(/^\/+/, ''));
        if (filePath !== rootResolved && !filePath.startsWith(`${rootResolved}${path.sep}`)) {
          res.writeHead(403);
          res.end('forbidden');
          return;
        }
        const body = await fs.readFile(filePath);
        res.writeHead(200, { 'content-length': String(body.length) });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('failed to determine fake release server port');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// The script is for Linux and macOS.
describe.skipIf(process.platform === 'win32')('install.sh', () => {
  it('--help exits 0 and prints usage with the published repository slug', () => {
    const r = runInstallScript(['--help']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Usage:');
    expect(r.stdout).toContain('install.sh');
    for (const flag of ['--version', '--dir', '--dry-run', '--help']) {
      expect(r.stdout).toContain(flag);
    }
    expect(r.stdout).toContain('Rubenlagolopez/harness-bridge');
    expect(r.stdout).toContain('harness-bridge-linux-x64.tar.gz');
  });

  describe('platform detection (dry run)', () => {
    const cases: Array<[string, string, string]> = [
      ['Linux', 'x86_64', 'harness-bridge-linux-x64.tar.gz'],
      ['Linux', 'aarch64', 'harness-bridge-linux-arm64.tar.gz'],
      ['Linux', 'arm64', 'harness-bridge-linux-arm64.tar.gz'],
      ['Darwin', 'arm64', 'harness-bridge-darwin-arm64.tar.gz'],
      ['Darwin', 'x86_64', 'harness-bridge-darwin-x64.tar.gz'],
    ];

    for (const [os, arch, asset] of cases) {
      it(`${os}/${arch} resolves ${asset}`, () => {
        const r = runInstallScript(['--dry-run'], { HB_UNAME_S: os, HB_UNAME_M: arch });
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toContain(asset);
        expect(r.stdout).toContain('https://github.com/Rubenlagolopez/harness-bridge/releases/download/');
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
    expect(r.stdout).toContain('harness-bridge-linux-x64.tar.gz');
    expect(r.stdout).toContain('/releases/download/');
  });

  it('--version v1.2.3 --dry-run uses that tag in the release URL', () => {
    const r = runInstallScript(['--version', 'v1.2.3', '--dry-run'], {
      HB_UNAME_S: 'Linux',
      HB_UNAME_M: 'x86_64',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      'https://github.com/Rubenlagolopez/harness-bridge/releases/download/v1.2.3/harness-bridge-linux-x64.tar.gz',
    );
    expect(r.stdout).toContain(
      'https://github.com/Rubenlagolopez/harness-bridge/releases/download/v1.2.3/SHA256SUMS',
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

  it('points Windows/MINGW users to the .zip download', () => {
    const r = runInstallScript(['--dry-run'], {
      HB_UNAME_S: 'MINGW64_NT-10.0',
      HB_UNAME_M: 'x86_64',
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('harness-bridge-windows-x64.zip');
    expect(r.stderr).toContain('harness-bridge.exe');
    expect(r.stderr).toContain('https://github.com/Rubenlagolopez/harness-bridge/releases/latest');
  });

  it('rejects unknown options', () => {
    const r = runInstallScript(['--bogus']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('unknown option');
  });

  describe('end-to-end against a fake release server', () => {
    it('downloads the archive, verifies SHA256SUMS, extracts and installs', async () => {
      const release = await createFakeRelease();
      const server = await startServer(release.root);
      const installDir = path.join(release.root, 'bin');
      try {
        const r = await runInstallScriptAsync(['--version', RELEASE_TAG, '--dir', installDir], {
          HB_UNAME_S: 'Linux',
          HB_UNAME_M: 'x86_64',
          HB_DOWNLOAD_BASE: `${server.baseUrl}/releases/download`,
        });
        expect(r.stderr).toBe('');
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toContain('Downloading harness-bridge v1.2.3 (harness-bridge-linux-x64.tar.gz)');
        expect(r.stdout).toContain('Installed harness-bridge 9.9.9-test');
        const dest = path.join(installDir, 'harness-bridge');
        expect(await fs.readFile(dest, 'utf8')).toBe(FAKE_BINARY);
        await expect(fs.access(dest, fsConstants.X_OK)).resolves.toBeUndefined();
      } finally {
        await server.close();
        await removeDir(release.root);
      }
    });

    it('resolves the latest tag from HB_API_URL and installs the matching archive', async () => {
      const release = await createFakeRelease();
      await fs.writeFile(path.join(release.root, 'latest.json'), JSON.stringify({ tag_name: RELEASE_TAG }));
      const server = await startServer(release.root);
      const installDir = path.join(release.root, 'bin');
      try {
        const r = await runInstallScriptAsync(['--dir', `${installDir}/`], {
          PATH: `${process.env.PATH}:${installDir}`,
          HB_UNAME_S: 'Linux',
          HB_UNAME_M: 'x86_64',
          HB_API_URL: `${server.baseUrl}/latest.json`,
          HB_DOWNLOAD_BASE: `${server.baseUrl}/releases/download`,
        });
        expect(r.stderr).toBe('');
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toContain('Installed harness-bridge 9.9.9-test');
        expect(r.stdout).not.toContain('is not on your PATH'); // also with the `/` at the end
        await expect(fs.access(path.join(installDir, 'harness-bridge'), fsConstants.X_OK)).resolves.toBeUndefined();
      } finally {
        await server.close();
        await removeDir(release.root);
      }
    });

    it('rejects a tampered archive and installs nothing', async () => {
      const release = await createFakeRelease();
      // Corrupt the served archive after SHA256SUMS was generated.
      const original = await fs.readFile(release.archivePath);
      await fs.writeFile(release.archivePath, Buffer.concat([original, Buffer.from('tampered')]));
      const server = await startServer(release.root);
      const installDir = path.join(release.root, 'bin');
      try {
        const r = await runInstallScriptAsync(['--version', RELEASE_TAG, '--dir', installDir], {
          HB_UNAME_S: 'Linux',
          HB_UNAME_M: 'x86_64',
          HB_DOWNLOAD_BASE: `${server.baseUrl}/releases/download`,
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('SHA-256 checksum verification failed');
        await expect(fs.access(installDir)).rejects.toThrow();
        await expect(fs.access(path.join(installDir, 'harness-bridge'))).rejects.toThrow();
      } finally {
        await server.close();
        await removeDir(release.root);
      }
    });

    it('fails when SHA256SUMS has no entry for the archive', async () => {
      const release = await createFakeRelease();
      await fs.writeFile(path.join(release.releaseDir, 'SHA256SUMS'), '');
      const server = await startServer(release.root);
      const installDir = path.join(release.root, 'bin');
      try {
        const r = await runInstallScriptAsync(['--version', RELEASE_TAG, '--dir', installDir], {
          HB_UNAME_S: 'Linux',
          HB_UNAME_M: 'x86_64',
          HB_DOWNLOAD_BASE: `${server.baseUrl}/releases/download`,
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('no checksum entry');
        await expect(fs.access(installDir)).rejects.toThrow();
      } finally {
        await server.close();
        await removeDir(release.root);
      }
    });
  });
});
