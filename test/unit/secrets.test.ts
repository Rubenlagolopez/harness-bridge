import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HARNESS_IDS,
  formatLossReport,
  formatLossReportMarkdown,
  getAdapter,
  listAdapters,
  maskBundleSecrets,
  maskPlannedContent,
} from '../../src/index.js';
import { ALL, listFilesRel, makeTempDir, removeDir } from '../helpers.js';
import {
  prepareSecretFixture,
  runCliAsync,
  SENTINEL_CFG,
  SENTINEL_ENV,
  SENTINEL_HEADER,
  SENTINELS,
} from '../secret-fixtures.js';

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
