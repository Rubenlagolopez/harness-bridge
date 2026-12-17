import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  HARNESS_IDS,
  formatLossReport,
  formatLossReportMarkdown,
  getAdapter,
  listAdapters,
  maskBundleSecrets,
  maskPlannedContent,
  parseFrontmatter,
  parseJsonc,
  serializeFrontmatter,
  type HarnessId,
} from '../../src/index.js';
import { ALL, PROJECT_ROOT, fixtureDir, listFilesRel, makeTempDir, removeDir } from '../helpers.js';

const SENTINEL_ENV = 'hb-sentinel-env-9f3a7c';
const SENTINEL_HEADER = 'hb-sentinel-header-7c2d4e';
const SENTINEL_CFG = 'hb-sentinel-config-4b1e8d';
const SENTINELS = [SENTINEL_ENV, SENTINEL_HEADER, SENTINEL_CFG];

async function editJson(root: string, rel: string, fn: (value: any) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const text = await fs.readFile(file, 'utf8');
  const parsed = parseJsonc(text);
  expect(parsed.errors, `fixture ${rel} must parse as JSONC`).toEqual([]);
  const value = parsed.value as any;
  fn(value);
  await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function editToml(root: string, rel: string, fn: (value: any) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const value = parseToml(await fs.readFile(file, 'utf8')) as any;
  fn(value);
  await fs.writeFile(file, stringifyToml(value) + '\n', 'utf8');
}

async function editYaml(root: string, rel: string, fn: (value: any) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const value = parseYaml(await fs.readFile(file, 'utf8')) as any;
  fn(value);
  await fs.writeFile(file, stringifyYaml(value, { lineWidth: 0 }), 'utf8');
}

async function editFrontmatter(root: string, rel: string, fn: (data: Record<string, unknown>) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const parsed = parseFrontmatter(await fs.readFile(file, 'utf8'));
  expect(parsed.hasFrontmatter, `fixture ${rel} must have frontmatter`).toBe(true);
  fn(parsed.data);
  await fs.writeFile(file, serializeFrontmatter(parsed.data, parsed.body), 'utf8');
}

/**
 * Copy an adapter fixture into a temp dir and inject sentinel secret values in
 * the adapter's native config/artifact format (MCP env + headers + secret-named
 * config fields, YAML config, or skill frontmatter for MCP-less adapters).
 */
async function prepareSecretFixture(id: HarnessId): Promise<string> {
  const dir = await makeTempDir(`hb-secret-${id}-`);
  await fs.cp(fixtureDir(id), dir, { recursive: true });
  switch (id) {
    case 'claude-code':
      await editJson(dir, '.mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['api-server'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'opencode':
      await editJson(dir, 'opencode.jsonc', (v) => {
        v.mcp.servers['local-tools'].environment.API_KEY = SENTINEL_ENV;
        v.mcp.servers['context7'].headers.CONTEXT7_API_KEY = SENTINEL_HEADER;
        v.mcp.servers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'codex':
      await editToml(dir, '.codex/config.toml', (v) => {
        v.mcp_servers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcp_servers['docs-http'].http_headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcp_servers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'gemini-cli':
      await editJson(dir, '.gemini/settings.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['docs-http'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'copilot':
      await editJson(dir, '.mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['context7'].headers.CONTEXT7_API_KEY = SENTINEL_HEADER;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'cursor':
      await editJson(dir, '.cursor/mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['docs'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'grok':
      await editToml(dir, '.grok/config.toml', (v) => {
        v.mcp_servers['filesystem'].env.API_KEY = SENTINEL_ENV;
        v.mcp_servers['linear'].headers['x-mcp-session-id'] = SENTINEL_HEADER;
        v.mcp_servers['filesystem']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'windsurf':
      await editJson(dir, '.devin/mcp_config.json', (v) => {
        v.mcpServers['server-name'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['notion'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['server-name']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'cline':
      // Cline project artifacts have no MCP config; inject into a skill's
      // frontmatter extra field (preserved by the adapter) as well as a
      // user-scope MCP config read in a dedicated test below.
      await editFrontmatter(dir, '.cline/skills/my-skill/SKILL.md', (d) => {
        d['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'kiro':
      await editJson(dir, '.kiro/settings/mcp.json', (v) => {
        v.mcpServers['web-search'].env.BRAVE_API_KEY = SENTINEL_ENV;
        v.mcpServers['api-server'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['web-search']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'roo-code':
      await editJson(dir, '.roo/mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['remote-http'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      await editYaml(dir, '.roomodes', (v) => {
        v.customModes[0]['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'zed':
      await editJson(dir, '.zed/settings.json', (v) => {
        v.context_servers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.context_servers['remote-server'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.context_servers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'aider':
      await editYaml(dir, '.aider.conf.yml', (v) => {
        v['api-key'] = SENTINEL_CFG;
        v['openai-api-key'] = SENTINEL_ENV;
        v.token = SENTINEL_HEADER;
      });
      break;
    case 'agents-md':
      await editFrontmatter(dir, '.agents/skills/code-review/SKILL.md', (d) => {
        d['api-key'] = SENTINEL_CFG;
      });
      break;
  }
  return dir;
}

interface AsyncCliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCliAsync(args: string[]): Promise<AsyncCliResult> {
  return new Promise((resolve) => {
    const tsxBin = path.join(PROJECT_ROOT, 'node_modules', '.bin', 'tsx');
    const cliPath = path.join(PROJECT_ROOT, 'src', 'cli.ts');
    const child = spawn(tsxBin, [cliPath, ...args], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

describe('secret sanitization across all adapters', () => {
  it('masks secret sentinel values in inspect and every planned-file preview for every adapter pair', async () => {
    const adapters = listAdapters();
    for (const sourceAdapter of adapters) {
      const dir = await prepareSecretFixture(sourceAdapter.id);
      try {
        const bundle = await sourceAdapter.read(dir, { scope: 'project', kinds: ALL });
        const rawBundle = JSON.stringify(bundle);
        const expectEnvHeader =
          sourceAdapter.id !== 'cline' && sourceAdapter.supports.mcp !== 'none';
        if (expectEnvHeader) {
          expect(rawBundle, `${sourceAdapter.id} fixture injection missing env`).toContain(SENTINEL_ENV);
          expect(rawBundle, `${sourceAdapter.id} fixture injection missing header`).toContain(SENTINEL_HEADER);
        } else {
          expect(rawBundle, `${sourceAdapter.id} fixture injection missing secret`).toContain(SENTINEL_CFG);
        }
        // The injected secret must survive the adapter's read (raw copy is real).
        expect(JSON.stringify(maskBundleSecrets(bundle))).not.toMatch(
          new RegExp(SENTINELS.join('|')),
        );
        expect(JSON.stringify(bundle.diagnostics)).not.toMatch(new RegExp(SENTINELS.join('|')));

        for (const targetAdapter of adapters) {
          const plan = targetAdapter.plan(bundle, { kinds: ALL });
          const diagText = [
            JSON.stringify(plan.diagnostics),
            formatLossReport([...bundle.diagnostics, ...plan.diagnostics]),
            formatLossReportMarkdown([...bundle.diagnostics, ...plan.diagnostics]),
          ].join('\n');
          for (const secret of SENTINELS) {
            expect(
              diagText,
              `${sourceAdapter.id} -> ${targetAdapter.id} leaks ${secret} in diagnostics`,
            ).not.toContain(secret);
          }
          let rawContainsSecret = false;
          for (const file of plan.files) {
            if (typeof file.content !== 'string') continue;
            if (SENTINELS.some((s) => file.content.includes(s))) rawContainsSecret = true;
            const masked = maskPlannedContent(file.content) as string;
            for (const secret of SENTINELS) {
              expect(
                masked,
                `${sourceAdapter.id} -> ${targetAdapter.id} leaks ${secret} in masked preview of ${file.path}`,
              ).not.toContain(secret);
            }
          }
          if (targetAdapter.id === sourceAdapter.id) {
            expect(
              rawContainsSecret,
              `${sourceAdapter.id} same-harness plan should preserve injected secret`,
            ).toBe(true);
          }
        }
      } finally {
        await removeDir(dir);
      }
    }
  });

  it('never leaks sentinel secrets through CLI inspect, dry-run, --json or --report for any adapter', async () => {
    for (const id of HARNESS_IDS) {
      const dir = await prepareSecretFixture(id);
      const tmp = await makeTempDir(`hb-secret-cli-${id}-`);
      try {
        const report = path.join(tmp, 'report.md');
        const outDry = path.join(tmp, 'out-dry');
        const outJson = path.join(tmp, 'out-json');
        const [inspectJson, inspectHuman, dryHuman, dryJson] = await Promise.all([
          runCliAsync(['inspect', '--from', id, '--src', dir, '--json']),
          runCliAsync(['inspect', '--from', id, '--src', dir]),
          runCliAsync([
            'convert',
            '--from',
            id,
            '--to',
            id,
            '--src',
            dir,
            '--out',
            outDry,
            '--dry-run',
            '--report',
            report,
          ]),
          runCliAsync([
            'convert',
            '--from',
            id,
            '--to',
            id,
            '--src',
            dir,
            '--out',
            outJson,
            '--dry-run',
            '--json',
          ]),
        ]);
        expect(inspectJson.status, `${id} inspect --json: ${inspectJson.stderr}`).toBe(0);
        expect(inspectHuman.status, `${id} inspect: ${inspectHuman.stderr}`).toBe(0);
        expect(dryHuman.status, `${id} dry-run: ${dryHuman.stderr}\n${dryHuman.stdout}`).toBe(0);
        expect(dryJson.status, `${id} dry-run --json: ${dryJson.stderr}`).toBe(0);
        expect(JSON.parse(inspectJson.stdout).source).toBe(id);
        expect(JSON.parse(dryJson.stdout).from).toBe(id);

        const reportText = await fs.readFile(report, 'utf8');
        expect(reportText).toContain('# harness-bridge conversion report');
        expect(reportText).toContain(`## Target: ${id}`);
        expect(reportText).toContain('### File plan');

        const allOutput = [
          inspectJson.stdout,
          inspectHuman.stdout,
          inspectHuman.stderr,
          dryHuman.stdout,
          dryHuman.stderr,
          dryJson.stdout,
          dryJson.stderr,
          reportText,
        ].join('\n');
        for (const secret of SENTINELS) {
          expect(allOutput, `${id} CLI output leaked ${secret}`).not.toContain(secret);
        }
        // dry-run must not write anything.
        await expect(fs.access(outDry)).rejects.toThrow();
        await expect(fs.access(outJson)).rejects.toThrow();
      } finally {
        await removeDir(tmp);
        await removeDir(dir);
      }
    }
  }, 60_000);

  it('masks cline user-scope MCP secret values while preserving them in planned snippet JSON', async () => {
    const home = await makeTempDir('hb-secret-cline-home-');
    try {
      const rel = '.cline/data/settings/cline_mcp_settings.json';
      await fs.mkdir(path.dirname(path.join(home, ...rel.split('/'))), { recursive: true });
      await fs.writeFile(
        path.join(home, ...rel.split('/')),
        JSON.stringify(
          {
            apiKey: SENTINEL_CFG,
            mcpServers: {
              local: {
                command: 'node',
                args: ['srv.js'],
                env: { API_KEY: SENTINEL_ENV },
              },
              remote: {
                url: 'https://example.com/mcp',
                type: 'streamableHttp',
                headers: { Authorization: `Bearer ${SENTINEL_HEADER}` },
              },
            },
          },
          null,
          2,
        ),
      );
      const adapter = getAdapter('cline');
      const bundle = await adapter.read(home, { scope: 'user', kinds: ALL });
      expect(JSON.stringify(bundle)).toContain(SENTINEL_ENV);
      expect(JSON.stringify(bundle)).toContain(SENTINEL_HEADER);
      const masked = JSON.stringify(maskBundleSecrets(bundle));
      for (const secret of SENTINELS) expect(masked).not.toContain(secret);

      const plan = adapter.plan(bundle, { kinds: ['mcp'] });
      const snippet = plan.files.find((f) => f.path.endsWith('cline_mcp_settings.snippet.json'));
      expect(snippet).toBeDefined();
      const raw = snippet!.content as string;
      expect(raw).toContain(SENTINEL_ENV);
      expect(raw).toContain(SENTINEL_HEADER);
      const preview = maskPlannedContent(raw) as string;
      for (const secret of SENTINELS) expect(preview).not.toContain(secret);
    } finally {
      await removeDir(home);
    }
  });

  it('writes real secrets verbatim to YAML/MCP config files while CLI output stays masked', async () => {
    const dir = await prepareSecretFixture('aider');
    const out = await makeTempDir('hb-secret-aider-out-');
    try {
      const r = await runCliAsync([
        'convert',
        '--from',
        'aider',
        '--to',
        'aider',
        '--src',
        dir,
        '--out',
        out,
      ]);
      expect(r.status, r.stderr).toBe(0);
      for (const secret of SENTINELS) expect(r.stdout + r.stderr).not.toContain(secret);
      const files = await listFilesRel(out);
      expect(files).toContain('.aider.conf.yml');
      const onDisk = await fs.readFile(path.join(out, '.aider.conf.yml'), 'utf8');
      expect(onDisk).toContain(SENTINEL_CFG);
      expect(onDisk).toContain(SENTINEL_ENV);
      expect(onDisk).toContain(SENTINEL_HEADER);
    } finally {
      await removeDir(dir);
      await removeDir(out);
    }
  });
});
