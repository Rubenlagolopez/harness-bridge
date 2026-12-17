#!/usr/bin/env node
/**
 * Host-runnable converter-only verification for the sentinel fixture.
 *
 * For every harness-bridge adapter (all 14):
 *   1. convert source-claude-code -> adapter with --json --report and assert
 *      exit 0, parseable JSON, no error diagnostics, planned files written;
 *   2. convert the result back -> claude-code (round-trip) with --json and
 *      assert the same basics.
 *
 * Usage:
 *   HB_CLI_BIN=./dist/bin/harness-bridge-linux-x64 node sandbox/tests/convert-matrix.test.mjs
 *   HARNESS_BRIDGE=harness-bridge node sandbox/tests/convert-matrix.test.mjs
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX = path.resolve(HERE, '..');
const FIXTURE = path.join(SANDBOX, 'fixtures', 'source-claude-code');
const ADAPTERS = [
  'claude-code',
  'opencode',
  'codex',
  'gemini-cli',
  'copilot',
  'cursor',
  'grok',
  'windsurf',
  'cline',
  'kiro',
  'roo-code',
  'zed',
  'aider',
  'agents-md',
];

function resolveCli() {
  const explicit = process.env.HB_CLI_BIN || process.env.HARNESS_BRIDGE;
  if (explicit) return explicit;
  for (const [cmd, args] of [
    ['harness-bridge', []],
    ['node', [path.resolve(SANDBOX, '..', 'dist', 'cli.js')]],
  ]) {
    const probe = spawnSync(cmd, [...args, '--version'], { encoding: 'utf8' });
    if (probe.status === 0) return { cmd, args };
  }
  throw new Error('No harness-bridge CLI found. Set HB_CLI_BIN or HARNESS_BRIDGE.');
}
const resolved = resolveCli();
const CLI = typeof resolved === 'string' ? { cmd: resolved, args: [] } : resolved;

function runCli(args) {
  return spawnSync(CLI.cmd, [...CLI.args, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-convert-matrix-'));
let failures = 0;

function fail(msg) {
  failures += 1;
  console.log(`not ok - ${msg}`);
}
function ok(msg) {
  console.log(`ok - ${msg}`);
}

function runOne(from, to, src, out, reportPath) {
  const res = runCli([
    'convert', '--from', from, '--to', to, '--src', src, '--out', out,
    '--json', '--report', reportPath,
  ]);
  const label = `${from} -> ${to}`;
  if (res.status !== 0) {
    fail(`${label}: exit ${res.status}; stderr=${(res.stderr || '').trim().slice(0, 400)}`);
    return null;
  }
  let json;
  try {
    json = JSON.parse(res.stdout);
  } catch (err) {
    fail(`${label}: stdout is not valid JSON (${err.message})`);
    return null;
  }
  const target = json.targets?.[0];
  if (!target || target.id !== to) {
    fail(`${label}: missing target '${to}' in JSON output`);
    return null;
  }
  if (!Array.isArray(target.diagnostics) || !Array.isArray(target.files)) {
    fail(`${label}: diagnostics/files missing from JSON output`);
    return null;
  }
  const errors = target.diagnostics.filter((d) => d.level === 'error');
  if (errors.length > 0) {
    fail(`${label}: ${errors.length} error-level diagnostic(s): ${errors.map((d) => d.message).join(' | ').slice(0, 400)}`);
  }
  if (!fs.existsSync(reportPath) || !fs.readFileSync(reportPath, 'utf8').includes('# harness-bridge conversion report')) {
    fail(`${label}: --report did not produce a Markdown report`);
  }
  for (const f of target.files) {
    const abs = path.join(out, f.path);
    if (!fs.existsSync(abs)) fail(`${label}: planned file missing on disk: ${f.path}`);
  }
  if (target.write && (target.write.conflicts?.length || target.write.errors?.length)) {
    fail(`${label}: write reported conflicts/errors`);
  }
  ok(`${label}: exit 0, ${target.files.length} file(s), ${target.diagnostics.length} diagnostic(s), report ok`);
  return json;
}

for (const adapter of ADAPTERS) {
  const out = path.join(tmpRoot, 'fwd', adapter);
  const report = path.join(tmpRoot, 'fwd', `${adapter}.report.md`);
  const json = runOne('claude-code', adapter, FIXTURE, out, report);
  if (!json) continue;
  const rtOut = path.join(tmpRoot, 'rt', adapter);
  const rtReport = path.join(tmpRoot, 'rt', `${adapter}.report.md`);
  runOne(adapter, 'claude-code', out, rtOut, rtReport);
}

// Source fixture sanity: instructions/skill/command/agent tokens must be in source.
const sentinels = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'fixtures', 'sentinels.json'), 'utf8')).sentinels;
function readTree(dir) {
  let text = '';
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) text += '\n' + fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return text;
}
const mcpText = fs.readFileSync(path.join(SANDBOX, 'fixtures', 'mcp-stub', 'server.mjs'), 'utf8');
const sourceText = readTree(FIXTURE) + mcpText;
for (const [key, s] of Object.entries(sentinels)) {
  if (s.token && !sourceText.includes(s.token)) fail(`source fixture missing ${key} token ${s.token}`);
}
ok(`source fixture contains all ${Object.values(sentinels).filter((s) => s.token).length} sentinel tokens`);

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(failures === 0 ? 'PASS: converter matrix (14 adapters forward + round-trip)' : `FAIL: ${failures} problem(s)`);
process.exit(failures === 0 ? 0 : 1);
