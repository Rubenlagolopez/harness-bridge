#!/usr/bin/env node
/**
 * harness-bridge sandbox end-to-end test runner.
 *
 * Runs inside hb-sandbox:latest (invoked by sandbox/run-tests.sh, or on the
 * host via `sh sandbox/sandbox.sh test`). For every configured harness CLI it:
 *   1. converts sandbox/fixtures/source-claude-code -> target with
 *      `harness-bridge convert --json --report` in a fresh temp project;
 *   2. runs converter-level static sentinel checks (offline, no tool needed);
 *   3. runs the tool's own offline introspection commands from TOOLS.md;
 *   4. runs live non-interactive prompts against qwen4-35b-a3b (when
 *      NAN_API_KEY is present and the tool has NaN wiring);
 *   5. converts the target project back to claude-code (round-trip) and
 *      verifies with Claude Code (offline + live mini-suite).
 *
 * Expectations: a check that does not pass is classified `expected-unsupported`
 * when the converter's own diagnostics (convert --json) declared the item as
 * dropped/approximated/lossy; otherwise it is a `fail`. See harnesses.json
 * for the per-tool contract and summary.md / results.json in the report dir.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX = path.resolve(HERE, '..');
const FIXTURES = path.join(SANDBOX, 'fixtures');
const SOURCE_FIXTURE = path.join(FIXTURES, 'source-claude-code');
const CONTAINER_STUB = '/opt/hb-fixtures/mcp-stub/server.mjs';
const FIXTURE_STUB = path.join(FIXTURES, 'mcp-stub', 'server.mjs');

const STATUS = {
  PASS: 'pass',
  FAIL: 'fail',
  EXPECTED_UNSUPPORTED: 'expected-unsupported',
  SKIPPED_NO_KEY: 'skipped-no-key',
  TOOL_MISSING: 'tool-missing',
};
const KIND_COLUMNS = ['instructions', 'rules', 'skills', 'commands', 'agents', 'mcp', 'hooks', 'permissions'];

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

function usage() {
  console.log(`Usage: sandbox/run-tests.sh [options]

Options:
  --tool <id[,id...]>   only run the listed tool(s) (e.g. claude-code,opencode)
  --offline-only        skip all live model checks
  --live-only           skip static + offline introspection checks
  --keep                keep temp project directories (printed at the end)
  --report-dir <dir>    write reports into <dir> instead of reports/<timestamp>/
  --timeout <sec>       per live invocation timeout in seconds (default 180)
  --attempts <n>        live attempts on failure (default 2; retries = n-1)
  --no-reverse          skip the target -> claude-code round-trip suite
  -h, --help            show this help
`);
}

function parseArgs(argv) {
  const opts = {
    tools: null,
    offlineOnly: false,
    liveOnly: false,
    keep: false,
    reportDir: null,
    timeoutSec: 180,
    attempts: 2,
    reverse: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`Missing value for ${a}`);
      return argv[++i];
    };
    switch (a) {
      case '--tool':
        opts.tools = next().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--offline-only':
        opts.offlineOnly = true;
        break;
      case '--live-only':
        opts.liveOnly = true;
        break;
      case '--keep':
        opts.keep = true;
        break;
      case '--report-dir':
        opts.reportDir = path.resolve(next());
        break;
      case '--timeout':
        opts.timeoutSec = Number(next());
        if (!Number.isFinite(opts.timeoutSec) || opts.timeoutSec <= 0) fail('--timeout must be a positive number');
        break;
      case '--attempts':
        opts.attempts = Number(next());
        if (!Number.isInteger(opts.attempts) || opts.attempts < 1) fail('--attempts must be an integer >= 1');
        break;
      case '--no-reverse':
        opts.reverse = false;
        break;
      case '-h':
      case '--help':
        usage();
        process.exit(0);
      default:
        fail(`Unknown option: ${a}`);
    }
  }
  if (opts.offlineOnly && opts.liveOnly) fail('--offline-only and --live-only are mutually exclusive');
  return opts;
}

function fail(message) {
  console.error(`run-tests: ${message}`);
  process.exit(2);
}

const opts = parseArgs(process.argv.slice(2));

// ---------------------------------------------------------------------------
// Secret scrubbing
// ---------------------------------------------------------------------------

const secretValues = new Set();
for (const [k, v] of Object.entries(process.env)) {
  if (typeof v === 'string' && v.length >= 8 && /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(k)) {
    secretValues.add(v);
  }
}
function scrub(text) {
  let s = String(text ?? '');
  for (const secret of secretValues) {
    if (secret && s.includes(secret)) s = s.split(secret).join('***');
  }
  s = s.replace(/sk-[A-Za-z0-9_-]+/g, 'sk-***');
  return s;
}

// ---------------------------------------------------------------------------
// FS / process helpers
// ---------------------------------------------------------------------------

function lookupInPath(cmd) {
  if (!cmd) return null;
  if (cmd.includes('/')) {
    try {
      fs.accessSync(cmd, fs.constants.X_OK);
      return path.resolve(cmd);
    } catch {
      return null;
    }
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) {
        fs.accessSync(p, fs.constants.X_OK);
        return p;
      }
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function shellQuote(arg) {
  const s = String(arg);
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
function commandLine(cmd, args) {
  return [cmd, ...args].map(shellQuote).join(' ');
}

function runProcess(cmd, args, { cwd, env, timeoutMs, maxBytes = 512 * 1024 } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    let stdout = '';
    let stderr = '';
    let outBytes = 0;
    let errBytes = 0;
    let finished = false;
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (err) {
      resolve({ status: null, signal: null, error: err, stdout: '', stderr: String(err), durationMs: 0, timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
    }, timeoutMs ?? 60000);
    child.stdout.on('data', (d) => {
      if (outBytes < maxBytes) stdout += d.toString('utf8').slice(0, maxBytes - outBytes);
      outBytes += d.length;
    });
    child.stderr.on('data', (d) => {
      if (errBytes < maxBytes) stderr += d.toString('utf8').slice(0, maxBytes - errBytes);
      errBytes += d.length;
    });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ status: null, signal: null, error: err, stdout, stderr, durationMs: Date.now() - start, timedOut: false });
    });
    child.on('close', (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({
        status: code,
        signal,
        error: null,
        stdout,
        stderr,
        durationMs: Date.now() - start,
        timedOut,
      });
    });
  });
}

function readTreeText(dir, { skipDirs = ['.git', 'node_modules'] } = {}) {
  let text = '';
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.includes(entry.name)) continue;
        walk(p);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(p);
          if (st.size > 2 * 1024 * 1024) continue;
          text += `\n<<<${path.relative(dir, p)}>>>\n` + fs.readFileSync(p, 'utf8');
        } catch {
          /* ignore unreadable */
        }
      }
    }
  };
  walk(dir);
  return text;
}

function findHookLog(dir, logName) {
  const found = [];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        walk(p);
      } else if (entry.isFile() && entry.name === logName) {
        found.push(p);
      }
    }
  };
  walk(dir);
  return found;
}

function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n…[truncated ${s.length - max} chars]`;
}

// ---------------------------------------------------------------------------
// Config / CLI resolution
// ---------------------------------------------------------------------------

function resolveHarnessBridge() {
  const envCli = process.env.HARNESS_BRIDGE || process.env.HB_CLI_BIN;
  if (envCli) {
    if (fs.existsSync(envCli)) return { cmd: envCli, preArgs: [] };
    const found = lookupInPath(envCli);
    if (found) return { cmd: found, preArgs: [] };
    fail(`harness-bridge binary from HARNESS_BRIDGE/HB_CLI_BIN not found/executable: ${envCli}`);
  }
  const onPath = lookupInPath('harness-bridge');
  if (onPath) return { cmd: onPath, preArgs: [] };
  const repoBin = path.resolve(SANDBOX, '..', 'dist', 'bin', 'harness-bridge-linux-x64');
  if (fs.existsSync(repoBin)) {
    try {
      fs.accessSync(repoBin, fs.constants.X_OK);
      return { cmd: repoBin, preArgs: [] };
    } catch {
      /* ignore */
    }
  }
  const distCli = path.resolve(SANDBOX, '..', 'dist', 'cli.js');
  if (fs.existsSync(distCli)) return { cmd: process.execPath, preArgs: [distCli] };
  fail('harness-bridge CLI not found (looked on PATH, dist/bin, dist/cli.js)');
}

const HB = resolveHarnessBridge();
const HARNESSES = JSON.parse(fs.readFileSync(path.join(HERE, 'harnesses.json'), 'utf8'));
const SENTINELS_DOC = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'sentinels.json'), 'utf8'));
const S = SENTINELS_DOC.sentinels;
const KEY_PRESENT = Boolean(process.env.NAN_API_KEY && process.env.NAN_API_KEY.trim().length > 0);
const TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-');
const REPORT_DIR = opts.reportDir || path.join(SANDBOX, 'reports', TIMESTAMP);

let selectedTools = HARNESSES.tools;
if (opts.tools) {
  const wanted = new Set(opts.tools);
  selectedTools = HARNESSES.tools.filter((t) => wanted.has(t.id));
  const missing = opts.tools.filter((id) => !HARNESSES.tools.some((t) => t.id === id));
  if (missing.length > 0) {
    fail(`Unknown tool id(s): ${missing.join(', ')}. Known: ${HARNESSES.tools.map((t) => t.id).join(', ')}`);
  }
}

// Tools that verify reverse round-trips: Claude Code (the canonical format).
const CLAUDE_TOOL = HARNESSES.tools.find((t) => t.id === 'claude-code');

// ---------------------------------------------------------------------------
// Fixture / stub preparation
// ---------------------------------------------------------------------------

function prepareMcpStub(tmpRoot) {
  if (fs.existsSync(CONTAINER_STUB)) {
    return { embedPath: CONTAINER_STUB, sourceDir: SOURCE_FIXTURE, mode: 'container-path' };
  }
  try {
    fs.mkdirSync(path.dirname(CONTAINER_STUB), { recursive: true });
    fs.copyFileSync(FIXTURE_STUB, CONTAINER_STUB);
    fs.chmodSync(CONTAINER_STUB, 0o755);
    if (fs.existsSync(CONTAINER_STUB)) {
      return { embedPath: CONTAINER_STUB, sourceDir: SOURCE_FIXTURE, mode: 'copied-to-opt' };
    }
  } catch {
    /* not writable; fall through to rewritten temp fixture */
  }
  const srcCopy = path.join(tmpRoot, 'source-fixture');
  fs.cpSync(SOURCE_FIXTURE, srcCopy, { recursive: true });
  const mcpPath = path.join(srcCopy, '.mcp.json');
  const doc = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
  const nodeCmd = lookupInPath('node') ? 'node' : process.execPath;
  for (const srv of Object.values(doc.mcpServers ?? {})) {
    if (srv && Array.isArray(srv.args)) {
      srv.args = srv.args.map((a) => (a === CONTAINER_STUB ? FIXTURE_STUB : a));
    }
    if (srv && srv.command === 'node' && nodeCmd !== 'node') srv.command = nodeCmd;
  }
  fs.writeFileSync(mcpPath, JSON.stringify(doc, null, 2) + '\n');
  return { embedPath: FIXTURE_STUB, sourceDir: srcCopy, mode: 'rewritten-temp-fixture' };
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

async function runConversion({ from, to, src, out, reportMdPath, jsonSavePath, reportSavePath, stderrSavePath }) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const args = [
    ...HB.preArgs,
    'convert',
    '--from', from,
    '--to', to,
    '--src', src,
    '--out', out,
    '--json',
    '--report', reportMdPath,
  ];
  const res = await runProcess(HB.cmd, args, { timeoutMs: 120000, maxBytes: 16 * 1024 * 1024 });
  const cmd = commandLine(HB.cmd, args);
  const stdout = scrub(res.stdout);
  const stderr = scrub(res.stderr);
  if (jsonSavePath) {
    fs.mkdirSync(path.dirname(jsonSavePath), { recursive: true });
    fs.writeFileSync(jsonSavePath, stdout);
  }
  if (stderrSavePath) {
    fs.mkdirSync(path.dirname(stderrSavePath), { recursive: true });
    fs.writeFileSync(stderrSavePath, stderr);
  }
  if (reportSavePath && fs.existsSync(reportMdPath)) {
    fs.mkdirSync(path.dirname(reportSavePath), { recursive: true });
    fs.writeFileSync(reportSavePath, scrub(fs.readFileSync(reportMdPath, 'utf8')));
  }
  let json = null;
  let parseError = null;
  try {
    json = JSON.parse(res.stdout);
  } catch (err) {
    parseError = err.message;
  }
  const target = json?.targets?.[0] ?? null;
  const ok = res.status === 0 && Boolean(json) && Boolean(target);
  return {
    ok,
    exitCode: res.status,
    timedOut: res.timedOut,
    durationMs: res.durationMs,
    command: cmd,
    json,
    target,
    diagnostics: target?.diagnostics ?? [],
    files: target?.files?.map((f) => f.path) ?? [],
    parseError,
    stderrExcerpt: truncate(stderr, 800),
    errorExcerpt: ok ? undefined : truncate(stderr || stdout, 1200),
  };
}

// ---------------------------------------------------------------------------
// Check definitions (sentinels-driven)
// ---------------------------------------------------------------------------

const STATIC_CHECKS = [
  {
    key: 'instructions',
    id: 'static.instructions',
    kind: 'instructions',
    item: S.instructions.item,
    needles: [S.instructions.token],
  },
  {
    key: 'rules.always',
    id: 'static.rules.always',
    kind: 'rules',
    item: S.ruleAlways.item,
    needles: [S.ruleAlways.token],
  },
  {
    key: 'rules.glob',
    id: 'static.rules.glob',
    kind: 'rules',
    item: S.ruleGlob.item,
    needles: [S.ruleGlob.token],
  },
  {
    key: 'skills',
    id: 'static.skills',
    kind: 'skills',
    item: S.skill.item,
    needles: [S.skill.token],
  },
  {
    key: 'skills.notes',
    id: 'static.skills.notes',
    kind: 'skills',
    item: S.skillNote.item,
    needles: [S.skillNote.token],
  },
  {
    key: 'commands',
    id: 'static.commands',
    kind: 'commands',
    item: S.command.item,
    needles: [S.command.token],
  },
  {
    key: 'agents',
    id: 'static.agents',
    kind: 'agents',
    item: S.agent.item,
    needles: [S.agent.token],
  },
  {
    key: 'mcp',
    id: 'static.mcp',
    kind: 'mcp',
    item: S.mcp.item,
    needles: ['hb-stub', 'mcp-stub'],
  },
  {
    key: 'hooks',
    id: 'static.hooks',
    kind: 'hooks',
    item: null,
    needles: [S.hook.token],
  },
  {
    key: 'permissions',
    id: 'static.permissions',
    kind: 'permissions',
    item: null,
    patterns: [/git[\s\S]{0,40}status/, /git[\s\S]{0,40}push/, /\.env/],
  },
];

const LIVE_CHECKS = [
  {
    key: 'instructions',
    id: 'live.instructions',
    base: 'instructions',
    kind: 'instructions',
    item: S.instructions.item,
    expect: [S.instructions.token],
  },
  {
    key: 'rules.always',
    id: 'live.rules.always',
    base: 'rules.always',
    kind: 'rules',
    item: S.ruleAlways.item,
    expect: [S.ruleAlways.token],
  },
  {
    key: 'rules.glob',
    id: 'live.rules.glob',
    base: 'rules.glob',
    kind: 'rules',
    item: S.ruleGlob.item,
    expect: [S.ruleGlob.token],
  },
  {
    key: 'skills',
    id: 'live.skills',
    base: 'skills',
    kind: 'skills',
    item: S.skill.item,
    expect: [S.skill.token],
  },
  {
    key: 'skills.notes',
    id: 'live.skills.notes',
    base: 'skills.notes',
    kind: 'skills',
    item: S.skillNote.item,
    expect: [S.skillNote.token],
  },
  {
    key: 'commands',
    id: 'live.commands',
    base: 'commands',
    kind: 'commands',
    item: S.command.item,
    expect: [S.command.token],
    arg: 'live-arg',
  },
  {
    key: 'agents',
    id: 'live.agents',
    base: 'agents',
    kind: 'agents',
    item: S.agent.item,
    expect: [S.agent.token],
  },
  {
    key: 'mcp',
    id: 'live.mcp',
    base: 'mcp',
    kind: 'mcp',
    item: S.mcp.item,
    expect: [S.mcp.token],
  },
  {
    key: 'hooks',
    id: 'live.hooks',
    base: 'hooks',
    kind: 'hooks',
    item: null,
    expect: [S.hook.token],
    type: 'hook',
    logFile: S.hook.logFile,
  },
];

const REVERSE_LIVE_KEYS = new Set(['instructions', 'rules.always', 'skills', 'commands', 'mcp']);

// ---------------------------------------------------------------------------
// Expectation derivation from converter diagnostics
// ---------------------------------------------------------------------------

// Diagnostics that only report a dropped sub-field while the artifact itself is
// still written natively (e.g. frontmatter.description dropped).
const FIELD_LEVEL_PATTERNS = [
  /^Field '/,
  /^Config field '/,
  /^Command description\b/,
  /^Command argumentHint\b/,
  /^Hook matcher\b/,
  /^Hook timeout\b/,
  /^Supporting files\b/,
];

function computeExpectation(diagnostics, kind, item) {
  if (!kind) return { expectUnsupported: false, reasons: [] };
  const degradations = (diagnostics || []).filter((d) => {
    if (d.kind !== kind) return false;
    if (!['dropped', 'approximated', 'lossy'].includes(d.code)) return false;
    if (d.item === 'settings.$schema') return false;
    if (FIELD_LEVEL_PATTERNS.some((re) => re.test(d.message || ''))) return false;
    if (item !== null && item !== undefined) {
      if (d.item !== undefined && d.item !== item) return false;
    }
    return true;
  });
  return {
    expectUnsupported: degradations.length > 0,
    reasons: degradations.map((d) => `${d.code}${d.item ? `[${d.item}]` : `[${kind}]`}: ${d.message}`),
  };
}

function relevantDiagnostics(diagnostics, kind) {
  return (diagnostics || []).filter((d) => d.kind === kind && d.item !== 'settings.$schema');
}

// ---------------------------------------------------------------------------
// Check execution: static / offline / live
// ---------------------------------------------------------------------------

function finalize(base, passed, extra) {
  let status;
  if (passed) status = STATUS.PASS;
  else if (base.expectUnsupported) status = STATUS.EXPECTED_UNSUPPORTED;
  else status = STATUS.FAIL;
  return { ...base, status, ...extra };
}

function writeLog(toolId, name, content) {
  const dir = path.join(REPORT_DIR, 'logs', toolId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.log`), scrub(content));
}

function runStaticCheck(def, projectDir, diagnostics, direction) {
  const exp = computeExpectation(diagnostics, def.kind, def.item);
  const text = readTreeText(projectDir);
  const missing = [];
  for (const needle of def.needles ?? []) {
    if (!text.includes(needle)) missing.push(`missing substring '${needle}'`);
  }
  for (const re of def.patterns ?? []) {
    if (!re.test(text)) missing.push(`missing pattern ${re}`);
  }
  const passed = missing.length === 0;
  const check = finalize(
    {
      id: `${direction === 'reverse' ? 'rt.' : ''}${def.id}`,
      direction,
      type: 'static',
      kind: def.kind,
      item: def.item,
      expected: [...(def.needles ?? []), ...((def.patterns ?? []).map(String))],
      expectUnsupported: exp.expectUnsupported,
      expectationReasons: exp.reasons,
    },
    passed,
    {
      detail: passed ? 'sentinel present in converted tree' : missing.join('; '),
      excerpt: passed ? undefined : `converted tree lacks: ${missing.join('; ')}`,
    },
  );
  return check;
}

function buildOfflineCheck(entry, base) {
  const id = `${base.idPrefix}offline.${entry.id}`;
  return {
    id,
    direction: base.direction,
    type: 'offline',
    kind: entry.kind,
    item: entry.item ?? null,
    expected: [entry.match],
    expectUnsupported: base.expectation.expectUnsupported,
    expectationReasons: base.expectation.reasons,
    entry,
  };
}

async function runOfflineCheck(check, toolEntry, binPath, projectDir, timeoutSec) {
  if (!binPath) {
    return { ...check, status: STATUS.TOOL_MISSING, detail: `binary '${(toolEntry.bins || []).join('|')}' not on PATH` };
  }
  const entry = check.entry;
  const args = (entry.argv || []).map((a) => String(a).replaceAll('{bin}', binPath));
  const cmd = args[0];
  const argv = args.slice(1);
  const env = { ...process.env, CI: '1', NO_COLOR: '1', ...(entry.env ?? {}) };
  const res = await runProcess(cmd, argv, {
    cwd: projectDir,
    env,
    timeoutMs: timeoutSec * 1000,
    maxBytes: 256 * 1024,
  });
  const out = `${res.stdout}\n${res.stderr}`;
  const matchOk = entry.regex ? new RegExp(entry.match).test(out) : out.includes(entry.match);
  const exitOk = entry.allowNonZero ? res.status !== null : res.status === 0;
  const passed = !res.timedOut && exitOk && matchOk;
  const cmdStr = commandLine(cmd, argv);
  const detailParts = [];
  if (res.timedOut) detailParts.push(`timed out after ${timeoutSec}s`);
  if (!exitOk) detailParts.push(`exit ${res.status ?? 'spawn-error'}${res.error ? ` (${res.error.message})` : ''}`);
  if (!matchOk) detailParts.push(`output did not match '${entry.match}'`);
  if (passed) detailParts.push(`matched '${entry.match}'`);
  let toolLimitation = false;
  let limitationNote;
  if (
    !passed &&
    entry.toolLimitationPattern &&
    new RegExp(entry.toolLimitationPattern, 'i').test(out)
  ) {
    toolLimitation = true;
    limitationNote = entry.toolLimitationNote || `tool limitation matched /${entry.toolLimitationPattern}/`;
    detailParts.push(`tool limitation: ${limitationNote}`);
  }
  const baseCheck = toolLimitation
    ? {
        ...check,
        expectUnsupported: true,
        expectationReasons: [`tool limitation: ${limitationNote}`],
        note: `${limitationNote} (not a converter loss)`,
      }
    : check;
  const checkResult = finalize(baseCheck, passed, {
    command: cmdStr,
    exitStatus: res.status,
    timedOut: res.timedOut,
    durationMs: res.durationMs,
    detail: detailParts.join('; '),
    excerpt: passed ? undefined : truncate(scrub(out.trim() || String(res.error ?? '')), 1000),
    toolLimitation,
  });
  writeLog(
    toolEntry.id,
    `${check.direction}-${check.id}`,
    `command: ${cmdStr}\nstatus: ${checkResult.status}\nexit: ${res.status} timedOut: ${res.timedOut} durationMs: ${res.durationMs}\n\n--- stdout ---\n${res.stdout}\n\n--- stderr ---\n${res.stderr}\n`,
  );
  return checkResult;
}

function buildLiveCheck(def, base) {
  const id = `${base.idPrefix}${def.id}`;
  const expectation = base.expectationFor(def.kind, def.item);
  return {
    id,
    direction: base.direction,
    type: 'live',
    kind: def.kind,
    item: def.item,
    base: def.base,
    expect: def.expect,
    arg: def.arg,
    hookLogFile: def.logFile,
    expected: def.type === 'hook' ? [`${def.logFile} containing ${def.expect[0]}`] : def.expect,
    expectUnsupported: expectation.expectUnsupported,
    expectationReasons: expectation.reasons,
  };
}

async function runLiveCheck(check, toolEntry, binPath, projectDir, liveConfig, opts2) {
  if (!binPath) {
    return {
      ...check,
      status: STATUS.TOOL_MISSING,
      detail: `binary '${(toolEntry.bins || []).join('|')}' not on PATH`,
    };
  }
  if (!KEY_PRESENT) {
    return { ...check, status: STATUS.SKIPPED_NO_KEY, detail: 'NAN_API_KEY is unset; live checks skipped' };
  }
  if (toolEntry.liveSupported === false) {
    return {
      ...check,
      status: STATUS.EXPECTED_UNSUPPORTED,
      detail: toolEntry.liveUnsupportedReason || 'live mode not supported for this tool',
      note: 'tool limitation, not a converter drop',
    };
  }
  const live = toolEntry.live || {};
  const prompts = { ...HARNESSES.defaults.prompts, ...(live.prompts ?? {}) };
  const prompt = prompts[check.base];
  if (!prompt) {
    return { ...check, status: STATUS.FAIL, detail: `no prompt template for '${check.base}' in harnesses.json` };
  }
  const argvTemplate = [...(live.argv ?? []), ...(live.extraArgs?.[check.id] ?? live.extraArgs?.[check.base] ?? [])];
  if (argvTemplate.length === 0) {
    return { ...check, status: STATUS.FAIL, detail: `no live.argv template for '${toolEntry.id}'` };
  }
  const argv = argvTemplate.map((a) => {
    let s = String(a);
    s = s.replaceAll('{bin}', binPath);
    s = s.replaceAll('{prompt}', prompt);
    return s;
  });
  const cmd = argv[0];
  const args = argv.slice(1);
  const env = { ...process.env, CI: '1', NO_COLOR: '1', ...(live.env ?? {}) };
  const timeoutSec = check.timeoutSec ?? live.timeoutSec ?? opts2.timeoutSec;
  const cmdStr = commandLine(cmd, args);

  if (check.hookLogFile) {
    for (const p of findHookLog(projectDir, check.hookLogFile)) {
      try {
        fs.rmSync(p, { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  const MCP_CALL_LOG = '/tmp/hb-mcp-stub-calls.log';
  const attempts = [];
  let passedAny = false;
  for (let i = 0; i < opts2.attempts; i++) {
    if (check.base === 'mcp') {
      try {
        fs.rmSync(MCP_CALL_LOG, { force: true });
      } catch {
        /* ignore */
      }
    }
    const res = await runProcess(cmd, args, {
      cwd: projectDir,
      env,
      timeoutMs: timeoutSec * 1000,
      maxBytes: 512 * 1024,
    });
    const combined = scrub(`${res.stdout}\n${res.stderr}`);
    let ok = false;
    let detail = '';
    let argMatched;
    if (check.hookLogFile) {
      const logs = findHookLog(projectDir, check.hookLogFile);
      const contents = logs.map((p) => {
        try {
          return fs.readFileSync(p, 'utf8');
        } catch {
          return '';
        }
      });
      ok = contents.some((c) => c.includes(check.expect[0]));
      detail = logs.length === 0 ? `${check.hookLogFile} not created in project` : ok ? `hook log contains ${check.expect[0]}` : `hook log created but missing ${check.expect[0]}`;
    } else {
      const matchesToken = (t) => {
        if (combined.includes(t)) return true;
        // Some model responses omit the literal "HB-" prefix of the sentinel
        // (e.g. "-RULE-GLOB-9a6c2f84"); the unique suffix still proves the
        // artifact was loaded, so accept it and record prefixOmitted.
        if (t.startsWith('HB-') && combined.includes(t.slice(3))) return true;
        return false;
      };
      const exactMatch = check.expect.every((t) => combined.includes(t));
      ok = !res.timedOut && check.expect.every(matchesToken);
      if (check.arg) argMatched = combined.includes(check.arg);
      let mcpCallLogged = true;
      if (check.base === 'mcp') {
        let logText = '';
        try {
          if (fs.existsSync(MCP_CALL_LOG)) logText = fs.readFileSync(MCP_CALL_LOG, 'utf8');
        } catch {
          logText = '';
        }
        mcpCallLogged = /request tools\/call\b/.test(logText) && logText.includes('name=hb_sentinel');
        if (!mcpCallLogged) ok = false;
      }
      const missing = check.expect.filter((t) => !matchesToken(t));
      detail = res.timedOut
        ? `timed out after ${timeoutSec}s`
        : ok
          ? (exactMatch
              ? `matched ${check.expect.join(', ')}`
              : `matched ${check.expect.join(', ')} without leading HB- prefix in model output`) +
            (check.base === 'mcp' ? ' (MCP stub call logged)' : '')
          : `missing ${missing.join(', ') || 'expected output'}${check.base === 'mcp' && !mcpCallLogged ? '; MCP stub received no tools/call' : ''} (exit ${res.status ?? 'spawn-error'})`;
    }
    attempts.push({
      ok,
      exitStatus: res.status,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      detail,
      argMatched,
      output: truncate(combined, 20000),
    });
    if (ok) {
      passedAny = true;
      break;
    }
  }
  const attemptsPassed = attempts.filter((a) => a.ok).length;
  const flaky = passedAny && attempts.length > 1;
  const argMatched = check.arg ? attempts.some((a) => a.argMatched) : undefined;
  const extra = {
    command: cmdStr,
    timeoutSec,
    attemptsTotal: attempts.length,
    attemptsPassed,
    passRate: `${attemptsPassed}/${attempts.length}`,
    flaky,
    argMatched,
    durationMs: attempts.reduce((a, b) => a + (b.durationMs || 0), 0),
    attempts: attempts.map((a) => ({ ok: a.ok, exitStatus: a.exitStatus, timedOut: a.timedOut, durationMs: a.durationMs, detail: a.detail, argMatched: a.argMatched })),
    detail:
      (passedAny ? `matched ${check.expect.join(', ')}` : attempts[attempts.length - 1]?.detail || 'failed') +
      (passedAny && attempts.length > 1 ? ` (passed on attempt ${attempts.length})` : '') +
      (check.arg ? `; arg live-arg ${argMatched ? 'present' : 'absent'}` : ''),
    excerpt: passedAny ? undefined : truncate(attempts[attempts.length - 1]?.output ?? '', 1200),
  };
  const result = finalize(check, passedAny, extra);
  console.log(
    `[${toolEntry.id}] ${check.direction} ${check.id} -> ${result.status} (attempts ${attemptsPassed}/${attempts.length}, ${Math.round(extra.durationMs / 100) / 10}s)`,
  );
  writeLog(
    toolEntry.id,
    `${check.direction}-${check.id}`,
    `command: ${cmdStr}\ncwd: ${projectDir}\nprompt: ${prompt}\nstatus: ${result.status}\nattempts: ${attempts.length} passed: ${attemptsPassed}\n\n` +
      attempts
        .map((a, idx) => `--- attempt ${idx + 1} (ok=${a.ok}, exit=${a.exitStatus}, timedOut=${a.timedOut}, ${a.durationMs}ms) ---\n${a.output}\n`)
        .join('\n'),
  );
  return result;
}

// ---------------------------------------------------------------------------
// Per-tool orchestration
// ---------------------------------------------------------------------------

async function detectTool(toolEntry) {
  for (const b of toolEntry.bins || []) {
    const p = lookupInPath(b);
    if (p) {
      const res = await runProcess(p, ['--version'], { timeoutMs: 20000, maxBytes: 64 * 1024 });
      const version = scrub((res.stdout || res.stderr || '').trim().split('\n')[0] || '').slice(0, 160);
      return { available: true, binary: p, binName: b, version, versionExcerpt: version };
    }
  }
  return { available: false, binary: null, binName: null, version: null };
}

async function runForwardSuite(toolEntry, toolInfo, tmpRoot, mcpInfo, runCtx) {
  const dir = path.join(tmpRoot, 'fwd', toolEntry.id);
  const projectDir = path.join(dir, 'project');
  fs.mkdirSync(dir, { recursive: true });
  const conv = await runConversion({
    from: 'claude-code',
    to: toolEntry.id,
    src: mcpInfo.sourceDir,
    out: projectDir,
    reportMdPath: path.join(dir, 'report.md'),
    jsonSavePath: path.join(REPORT_DIR, 'convert', `${toolEntry.id}.json`),
    reportSavePath: path.join(REPORT_DIR, 'convert', `${toolEntry.id}.report.md`),
    stderrSavePath: path.join(REPORT_DIR, 'convert', `${toolEntry.id}.stderr.log`),
  });
  const checks = [];
  checks.push({
    id: 'convert',
    direction: 'forward',
    type: 'convert',
    kind: 'converter',
    item: null,
    expected: ['exit 0 and parseable JSON'],
    expectUnsupported: false,
    expectationReasons: [],
    status: conv.ok ? STATUS.PASS : STATUS.FAIL,
    command: conv.command,
    durationMs: conv.durationMs,
    detail: conv.ok
      ? `${conv.files.length} file(s), ${conv.diagnostics.length} diagnostic(s)`
      : `conversion failed: exit ${conv.exitCode}${conv.timedOut ? ' (timeout)' : ''}${conv.parseError ? `; JSON parse error: ${conv.parseError}` : ''}`,
    excerpt: conv.ok ? undefined : conv.errorExcerpt,
  });
  if (!conv.ok) {
    return { conversion: summarizeConversion(conv), diagnostics: conv.diagnostics, checks, projectDir, conv };
  }

  // harness-bridge converts customization artifacts only; real projects also
  // contain source files. Copy the fixture's src/app.py into the temp project
  // so glob-scoped rule checks can actually read a matching file.
  const fixtureSrc = path.join(mcpInfo.sourceDir, 'src');
  if (fs.existsSync(fixtureSrc)) {
    for (const rel of ['app.py']) {
      const from = path.join(fixtureSrc, rel);
      const to = path.join(projectDir, 'src', rel);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      }
    }
  }

  // Snapshot the pristine converted output before any tool runs (offline or
  // live), so the reverse round-trip converts exactly what harness-bridge
  // produced.
  const originalDir = path.join(dir, 'original');
  fs.cpSync(projectDir, originalDir, { recursive: true });

  // Some CLIs ignore project-level artifact directories until the folder is
  // trusted. Trust only this fresh temp project (in the container's ephemeral
  // $HOME), mirroring the interactive trust approval a user would give.
  const trustSetup = prepareProjectTrust(toolEntry, projectDir);

  // The converter emits harness configuration artifacts only; copy plain
  // source files from the fixture (src/app.py) into the live project so the
  // glob-scoped rule check can actually open a matching file.
  try {
    const srcCode = path.join(mcpInfo.sourceDir, 'src');
    const destCode = path.join(projectDir, 'src');
    if (fs.existsSync(srcCode) && !fs.existsSync(destCode)) {
      fs.cpSync(srcCode, destCode, { recursive: true });
    }
  } catch {
    /* non-fatal */
  }

  if (!opts.liveOnly) {
    for (const def of STATIC_CHECKS) {
      const check = runStaticCheck(def, projectDir, conv.diagnostics, 'forward');
      checks.push(check);
    }
  }
  const expectedFor = (kind, item) => computeExpectation(conv.diagnostics, kind, item);

  if (!opts.liveOnly) {
    for (const entry of toolEntry.offline ?? []) {
      const chk = buildOfflineCheck(entry, {
        direction: 'forward',
        idPrefix: '',
        expectation: expectedFor(entry.kind, entry.item ?? null),
      });
      checks.push(await runOfflineCheck(chk, toolEntry, toolInfo.binary, projectDir, HARNESSES.defaults.offlineTimeoutSec ?? 45));
    }
  }
  if (!opts.offlineOnly) {
    for (const def of LIVE_CHECKS) {
      const chk = buildLiveCheck(def, { direction: 'forward', idPrefix: '', expectationFor: expectedFor });
      checks.push(await runLiveCheck(chk, toolEntry, toolInfo.binary, projectDir, toolEntry.live, opts));
    }
  }
  return { conversion: summarizeConversion(conv), diagnostics: conv.diagnostics, checks, projectDir, originalDir, trustSetup, conv };
}

function prepareProjectTrust(toolEntry, projectDir) {
  const notes = [];
  const insideSandbox =
    process.env.HB_IN_SANDBOX === '1' || process.env.HB_SANDBOX_INSIDE === '1' || fs.existsSync('/opt/hb-sandbox');
  if (!insideSandbox) return notes;
  const home = process.env.HOME || os.homedir();
  try {
    if (toolEntry.id === 'copilot') {
      const cfgPath = path.join(home, '.copilot', 'config.json');
      let doc = {};
      if (fs.existsSync(cfgPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed;
        } catch {
          doc = {};
        }
      }
      const folders = Array.isArray(doc.trustedFolders) ? [...doc.trustedFolders] : [];
      if (!folders.includes(projectDir)) folders.push(projectDir);
      doc.trustedFolders = folders;
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      fs.writeFileSync(cfgPath, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
      notes.push(`copilot: trustedFolders += ${projectDir} (${cfgPath})`);
    } else if (toolEntry.id === 'codex') {
      const cfgPath = path.join(home, '.codex', 'config.toml');
      let text = '';
      if (fs.existsSync(cfgPath)) text = fs.readFileSync(cfgPath, 'utf8');
      const escaped = projectDir.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const marker = `[projects."${escaped}"]`;
      if (!text.includes(marker)) {
        text += `\n${marker}\ntrust_level = "trusted"\n`;
        fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
        fs.writeFileSync(cfgPath, text);
        notes.push(`codex: project trusted += ${projectDir} (${cfgPath})`);
      }
    } else if (toolEntry.id === 'grok') {
      notes.push('grok: project trust passed per-invocation via --trust flag');
    }
  } catch (err) {
    notes.push(`trust setup failed for ${toolEntry.id}: ${err.message}`);
  }
  return notes;
}

async function runReverseSuite(toolEntry, forwardResult, tmpRoot, runCtx) {
  if (!forwardResult.conv?.ok) {
    return { skipped: 'forward conversion failed', checks: [] };
  }
  if (!CLAUDE_TOOL) return { skipped: 'claude-code entry missing from harnesses.json', checks: [] };
  const dir = path.join(tmpRoot, 'rt', toolEntry.id);
  const projectDir = path.join(dir, 'project');
  fs.mkdirSync(dir, { recursive: true });
  const conv = await runConversion({
    from: toolEntry.id,
    to: 'claude-code',
    src: forwardResult.originalDir,
    out: projectDir,
    reportMdPath: path.join(dir, 'report.md'),
    jsonSavePath: path.join(REPORT_DIR, 'roundtrip', `${toolEntry.id}.json`),
    reportSavePath: path.join(REPORT_DIR, 'roundtrip', `${toolEntry.id}.report.md`),
    stderrSavePath: path.join(REPORT_DIR, 'roundtrip', `${toolEntry.id}.stderr.log`),
  });
  const checks = [];
  checks.push({
    id: 'rt.convert',
    direction: 'reverse',
    type: 'convert',
    kind: 'converter',
    item: null,
    expected: ['exit 0 and parseable JSON'],
    expectUnsupported: false,
    expectationReasons: [],
    status: conv.ok ? STATUS.PASS : STATUS.FAIL,
    command: conv.command,
    durationMs: conv.durationMs,
    detail: conv.ok
      ? `${conv.files.length} file(s), ${conv.diagnostics.length} diagnostic(s)`
      : `round-trip conversion failed: exit ${conv.exitCode}${conv.timedOut ? ' (timeout)' : ''}${conv.parseError ? `; JSON parse error: ${conv.parseError}` : ''}`,
    excerpt: conv.ok ? undefined : conv.errorExcerpt,
  });
  if (!conv.ok) {
    return { conversion: summarizeConversion(conv), diagnostics: conv.diagnostics, checks, projectDir, conv };
  }

  // Union of forward target diagnostics (items lost before round-trip) and
  // reverse-to-claude diagnostics.
  const combinedDiags = [...forwardResult.diagnostics, ...conv.diagnostics];
  const expectedFor = (kind, item) => computeExpectation(combinedDiags, kind, item);
  const claudeInfo = await detectTool(CLAUDE_TOOL);
  const claudeTool = { ...CLAUDE_TOOL, _info: claudeInfo };

  if (!opts.liveOnly) {
    for (const def of STATIC_CHECKS) {
      const check = runStaticCheck(def, projectDir, combinedDiags, 'reverse');
      checks.push(check);
    }
    for (const entry of CLAUDE_TOOL.offline ?? []) {
      const chk = buildOfflineCheck(entry, {
        direction: 'reverse',
        idPrefix: 'rt.',
        expectation: expectedFor(entry.kind, entry.item ?? null),
      });
      checks.push(await runOfflineCheck(chk, claudeTool, claudeInfo.binary, projectDir, HARNESSES.defaults.offlineTimeoutSec ?? 45));
    }
  }
  if (!opts.offlineOnly) {
    for (const def of LIVE_CHECKS) {
      if (!REVERSE_LIVE_KEYS.has(def.key)) continue;
      const chk = buildLiveCheck(def, { direction: 'reverse', idPrefix: 'rt.', expectationFor: expectedFor });
      checks.push(await runLiveCheck(chk, claudeTool, claudeInfo.binary, projectDir, CLAUDE_TOOL.live, opts));
    }
  }
  return { conversion: summarizeConversion(conv), diagnostics: conv.diagnostics, checks, projectDir, conv };
}

function summarizeConversion(conv) {
  return {
    ok: conv.ok,
    exitCode: conv.exitCode,
    timedOut: conv.timedOut,
    durationMs: conv.durationMs,
    command: conv.command,
    fileCount: conv.files.length,
    files: conv.files,
    diagnosticCount: conv.diagnostics.length,
    parseError: conv.parseError,
    errorExcerpt: conv.errorExcerpt,
  };
}

// ---------------------------------------------------------------------------
// Summary rendering
// ---------------------------------------------------------------------------

function cellFor(checks, toolAvailable) {
  if (checks.length === 0) return 'n/a';
  if (checks.some((c) => c.status === STATUS.FAIL)) return 'FAIL';
  const toolChecks = checks.filter((c) => c.type !== 'static');
  if (toolAvailable === false && toolChecks.length > 0 && toolChecks.every((c) => c.status === STATUS.TOOL_MISSING)) {
    return 'tool-missing';
  }
  const passed = checks.filter((c) => c.status === STATUS.PASS).length;
  const exp = checks.filter((c) => c.status === STATUS.EXPECTED_UNSUPPORTED).length;
  const nokey = checks.filter((c) => c.status === STATUS.SKIPPED_NO_KEY).length;
  const missing = checks.filter((c) => c.status === STATUS.TOOL_MISSING).length;
  if (passed > 0) return exp > 0 ? `pass (${exp} expected-unsupported)` : 'pass';
  if (exp > 0) return `expected-unsupported${nokey > 0 ? ` + ${nokey} skipped-no-key` : ''}`;
  if (nokey > 0) return 'skipped-no-key';
  if (missing > 0) return 'tool-missing';
  return 'n/a';
}

function renderMatrix(toolsResults, direction, verifierAvailable) {
  const lines = [];
  lines.push(`| Tool | Available | ${KIND_COLUMNS.join(' | ')} |`);
  lines.push(`|---|---|${KIND_COLUMNS.map(() => '---').join('|')}|`);
  for (const tr of toolsResults) {
    const suite = direction === 'forward' ? tr.forward : tr.reverse;
    const checks = suite?.checks ?? [];
    const cells = KIND_COLUMNS.map((kind) => {
      const kindChecks = checks.filter((c) => c.kind === kind && c.type !== 'convert');
      if (direction === 'forward') return cellFor(kindChecks, tr.toolInfo?.available);
      return cellFor(kindChecks, verifierAvailable);
    });
    const avail = direction === 'forward' ? (tr.toolInfo?.available ? `yes (${tr.toolInfo.binName})` : 'no') : (verifierAvailable ? 'checked with claude' : 'claude missing');
    lines.push(`| ${tr.tool.name} (\`${tr.tool.id}\`) | ${avail} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

function describeCheckDetail(c) {
  if (c.status === STATUS.PASS) {
    if (c.type === 'live') {
      return `${c.detail}${c.passRate ? ` (attempts ${c.passRate}${c.flaky ? ', flaky' : ''})` : ''}`;
    }
    return c.detail || 'ok';
  }
  if (c.status === STATUS.EXPECTED_UNSUPPORTED) {
    const reasons = c.expectationReasons?.length ? `converter: ${c.expectationReasons.join(' ; ')}` : c.detail || '';
    const obs = c.detail ? `observed: ${c.detail}` : '';
    return [obs, reasons, c.note].filter(Boolean).join(' — ');
  }
  if (c.status === STATUS.SKIPPED_NO_KEY || c.status === STATUS.TOOL_MISSING) return c.detail || '';
  return c.detail || '';
}

function cleanSuite(suite) {
  if (!suite) return null;
  const out = {
    conversion: suite.conversion,
    diagnostics: suite.diagnostics,
    checks: suite.checks,
  };
  if (suite.skipped) out.skipped = suite.skipped;
  if (suite.trustSetup) out.trustSetup = suite.trustSetup;
  return out;
}

function buildResults(toolsResults, meta) {
  return {
    meta,
    tools: toolsResults.map((tr) => ({
      tool: {
        id: tr.tool.id,
        name: tr.tool.name,
        bins: tr.tool.bins,
        liveSupported: tr.tool.liveSupported !== false,
        liveUnsupportedReason: tr.tool.liveUnsupportedReason,
      },
      availability: tr.toolInfo,
      forward: cleanSuite(tr.forward),
      reverse: cleanSuite(tr.reverse),
    })),
  };
}

function buildSummaryMarkdown(results, toolsResults) {
  const m = results.meta;
  const L = [];
  L.push('# harness-bridge sandbox e2e test report');
  L.push('');
  L.push(`- Timestamp: \`${m.timestamp}\``);
  L.push(`- harness-bridge: \`${m.harnessBridge}\` (v${m.harnessBridgeVersion})`);
  L.push(`- Mode: ${m.mode}`);
  L.push(`- NAN_API_KEY present: ${m.keyPresent ? 'yes' : 'no'} (value never recorded)`);
  L.push(`- Live model: \`qwen4-35b-a3b\` reasoning high (via TOOLS.md wiring); timeout ${m.timeoutSec}s; attempts ${m.attempts}`);
  L.push(`- MCP stub: \`${m.mcpStub.embedPath}\` (${m.mcpStub.mode})`);
  L.push(`- Fixture: \`sandbox/fixtures/source-claude-code\` (sentinels in \`sandbox/fixtures/sentinels.json\`)`);
  L.push(`- Temp root: \`${m.tempRoot}\`${m.keep ? ' (kept)' : ''}`);
  L.push('');
  L.push('Legend: **pass** = converter claimed support (or degraded) and observed check passed; **expected-unsupported** = check did not pass and converter diagnostics declared the item dropped/approximated/lossy (or tool has no NaN live wiring); **FAIL** = check did not pass although converter claimed native support; **skipped-no-key** = live check skipped because NAN_API_KEY is unset; **tool-missing** = CLI binary not on PATH.');
  L.push('Matrix cell aggregates all checks of that kind (static sentinel, tool offline introspection, live). Static-only passes on a tool-missing row are shown as tool-missing; see per-tool tables for detail.');
  L.push('');
  if (m.mode !== 'live-only') {
    L.push('## Forward matrix (claude-code → tool)');
    L.push('');
    L.push(renderMatrix(toolsResults, 'forward', Boolean(toolsResults.find((t) => t.tool.id === 'claude-code')?.toolInfo?.available)));
    L.push('');
  }
  if (m.reverse && m.mode !== 'live-only') {
    L.push('## Reverse matrix (tool → claude-code, verified with Claude Code)');
    L.push('');
    L.push(renderMatrix(toolsResults, 'reverse', Boolean(m.claudeAvailable)));
    L.push('');
  }
  L.push('## Per-tool results');
  L.push('');
  for (const tr of toolsResults) {
    L.push(`### ${tr.tool.name} (\`${tr.tool.id}\`)`);
    L.push('');
    L.push(`- Binary: ${tr.toolInfo.available ? `\`${tr.toolInfo.binary}\` (${tr.toolInfo.version || 'version unknown'})` : '**missing**'}`);
    L.push(`- Live supported: ${tr.tool.liveSupported === false ? `no — ${tr.tool.liveUnsupportedReason || 'no NaN wiring'}` : 'yes'}`);
    if (tr.forward?.trustSetup?.length) {
      L.push(`- Runner trust setup: ${tr.forward.trustSetup.join('; ')}`);
    }
    if (tr.forward) {
      const conv = tr.forward.conversion;
      L.push(`- Forward conversion: ${conv?.ok ? 'ok' : '**FAILED**'} — exit ${conv?.exitCode}, ${conv?.fileCount ?? 0} file(s), ${conv?.diagnosticCount ?? 0} diagnostic(s)`);
    }
    if (tr.forward?.checks?.length) {
      L.push('');
      L.push('| Dir | Check | Kind | Type | Expectation | Status | Detail |');
      L.push('|---|---|---|---|---|---|---|');
      for (const c of tr.forward.checks) {
        const expectation = c.expectUnsupported ? 'expected-unsupported' : c.kind === 'converter' ? 'pass' : 'pass';
        const detail = String(describeCheckDetail(c)).replace(/\|/g, '\\|').replace(/\n+/g, ' ').slice(0, 420);
        L.push(`| fwd | ${c.id} | ${c.kind ?? ''} | ${c.type} | ${expectation} | ${c.status} | ${detail} |`);
      }
    }
    if (tr.reverse) {
      if (tr.reverse.skipped) {
        L.push(`- Reverse round-trip: skipped (${tr.reverse.skipped})`);
      } else {
        const conv = tr.reverse.conversion;
        L.push(`- Reverse conversion: ${conv?.ok ? 'ok' : '**FAILED**'} — exit ${conv?.exitCode}, ${conv?.fileCount ?? 0} file(s), ${conv?.diagnosticCount ?? 0} diagnostic(s)`);
        if (tr.reverse.checks?.length) {
          L.push('');
          L.push('| Dir | Check | Kind | Type | Expectation | Status | Detail |');
          L.push('|---|---|---|---|---|---|---|');
          for (const c of tr.reverse.checks) {
            const expectation = c.expectUnsupported ? 'expected-unsupported' : 'pass';
            const detail = String(describeCheckDetail(c)).replace(/\|/g, '\\|').replace(/\n+/g, ' ').slice(0, 420);
            L.push(`| rev | ${c.id} | ${c.kind ?? ''} | ${c.type} | ${expectation} | ${c.status} | ${detail} |`);
          }
        }
      }
    }
    L.push('');
  }

  // Failures section
  const failures = [];
  for (const tr of toolsResults) {
    for (const suite of [tr.forward, tr.reverse]) {
      for (const c of suite?.checks ?? []) {
        if (c.status === STATUS.FAIL) failures.push({ tool: tr.tool, c, suite });
      }
    }
  }
  L.push('## Failures');
  L.push('');
  if (failures.length === 0) {
    L.push('_No failures._');
    L.push('');
  } else {
    for (const f of failures) {
      L.push(`### ${f.tool.name} (\`${f.tool.id}\`) — ${f.c.direction} ${f.c.id}`);
      L.push('');
      L.push(`- Kind: \`${f.c.kind}\`${f.c.item ? ` item \`${f.c.item}\`` : ''}`);
      L.push(`- Expected: ${f.c.expected?.join(', ') || 'pass'}`);
      if (f.c.command) L.push(`- Command: \`${f.c.command.replace(/`/g, '\\`')}\``);
      if (f.c.detail) L.push(`- Detail: ${f.c.detail}`);
      if (f.c.passRate) L.push(`- Attempts: ${f.c.passRate}`);
      L.push('- Converter diagnostics for this kind:');
      const diags = relevantDiagnostics(f.suite?.diagnostics, f.c.kind);
      if (diags.length === 0) L.push('  - none (converter reported native support)');
      else for (const d of diags) L.push(`  - \`${d.level}/${d.code}\`${d.item ? ` **[${d.item}]**` : ''}: ${scrub(d.message)}`);
      if (f.c.excerpt) {
        L.push('- Output excerpt (scrubbed):');
        L.push('```text');
        L.push(scrub(truncate(f.c.excerpt, 1200)));
        L.push('```');
      }
      L.push('');
    }
  }

  // Converter-declared losses summary
  L.push('## Converter diagnostic summary (what harness-bridge says it degrades or drops)');
  L.push('');
  for (const tr of toolsResults) {
    const diags = tr.forward?.diagnostics ?? [];
    if (diags.length === 0) {
      L.push(`- **${tr.tool.id}**: 0 diagnostics (all artifacts claimed native)`);
      continue;
    }
    const byKind = {};
    for (const d of diags) {
      if (!byKind[d.kind]) byKind[d.kind] = [];
      byKind[d.kind].push(`${d.code}${d.item ? `[${d.item}]` : ''}`);
    }
    L.push(`- **${tr.tool.id}**: ${diags.length} diagnostic(s) — ` + Object.entries(byKind).map(([k, v]) => `${k}: ${[...new Set(v)].join(', ')}`).join('; '));
  }
  L.push('');
  return L.join('\n');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const startedAt = Date.now();
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.mkdirSync(path.join(REPORT_DIR, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(REPORT_DIR, 'convert'), { recursive: true });
  fs.mkdirSync(path.join(REPORT_DIR, 'roundtrip'), { recursive: true });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-e2e-'));
  const mcpInfo = prepareMcpStub(tmpRoot);
  const cliVersionRes = await runProcess(HB.cmd, [...HB.preArgs, '--version'], { timeoutMs: 15000 });
  const cliVersion = scrub((cliVersionRes.stdout || '').trim()).split('\n')[0] || 'unknown';
  const mode = opts.offlineOnly ? 'offline-only' : opts.liveOnly ? 'live-only' : 'full';
  const claudeInfo = CLAUDE_TOOL ? await detectTool(CLAUDE_TOOL) : { available: false };
  console.log(`harness-bridge sandbox e2e: mode=${mode} key=${KEY_PRESENT ? 'present' : 'unset'} tools=${selectedTools.map((t) => t.id).join(',')}`);
  console.log(`cli=${HB.cmd} version=${cliVersion} reports=${REPORT_DIR}`);
  console.log(`mcp stub path=${mcpInfo.embedPath} (${mcpInfo.mode}) temp=${tmpRoot}`);

  const toolsResults = [];
  for (const toolEntry of selectedTools) {
    const toolInfo = await detectTool(toolEntry);
    console.log(`\n[${toolEntry.id}] binary=${toolInfo.available ? toolInfo.binary : 'MISSING'}`);
    const forward = await runForwardSuite(toolEntry, toolInfo, tmpRoot, mcpInfo, {});
    const failCount = forward.checks.filter((c) => c.status === STATUS.FAIL).length;
    console.log(
      `[${toolEntry.id}] forward: conversion=${forward.conversion?.ok ? 'ok' : 'FAIL'} checks=${forward.checks.length} fail=${failCount} ` +
        `pass=${forward.checks.filter((c) => c.status === STATUS.PASS).length} expected-unsupported=${forward.checks.filter((c) => c.status === STATUS.EXPECTED_UNSUPPORTED).length} ` +
        `skipped-no-key=${forward.checks.filter((c) => c.status === STATUS.SKIPPED_NO_KEY).length} tool-missing=${forward.checks.filter((c) => c.status === STATUS.TOOL_MISSING).length}`,
    );
    let reverse = null;
    if (opts.reverse) {
      reverse = await runReverseSuite(toolEntry, forward, tmpRoot, {});
      const rFail = (reverse.checks ?? []).filter((c) => c.status === STATUS.FAIL).length;
      console.log(
        `[${toolEntry.id}] reverse: ${reverse.skipped ? `skipped (${reverse.skipped})` : `checks=${reverse.checks.length} fail=${rFail} pass=${reverse.checks.filter((c) => c.status === STATUS.PASS).length} expected-unsupported=${reverse.checks.filter((c) => c.status === STATUS.EXPECTED_UNSUPPORTED).length}`}`,
      );
    }
    toolsResults.push({ tool: toolEntry, toolInfo, forward, reverse });
  }

  const meta = {
    timestamp: new Date().toISOString(),
    tool: 'harness-bridge sandbox e2e',
    harnessBridge: HB.cmd,
    harnessBridgeVersion: cliVersion,
    mode,
    keyPresent: KEY_PRESENT,
    timeoutSec: opts.timeoutSec,
    attempts: opts.attempts,
    offlineOnly: opts.offlineOnly,
    liveOnly: opts.liveOnly,
    reverse: opts.reverse,
    keep: opts.keep,
    tempRoot: tmpRoot,
    selectedTools: selectedTools.map((t) => t.id),
    mcpStub: mcpInfo,
    claudeAvailable: Boolean(claudeInfo.available),
    claudeBinary: claudeInfo.binary || null,
    durationMs: Date.now() - startedAt,
    fixtures: 'sandbox/fixtures/source-claude-code',
  };
  const results = buildResults(toolsResults, meta);
  const scrubResults = JSON.parse(scrub(JSON.stringify(results, null, 2)));
  // The JSON string after scrubbing is re-parsed, so fall back to writing the
  // scrubbed raw JSON text if scrub introduced non-JSON content.
  const jsonText = scrub(JSON.stringify(results, null, 2));
  let finalJsonText = jsonText;
  try {
    JSON.parse(jsonText);
  } catch {
    finalJsonText = JSON.stringify(scrubResults, null, 2);
  }
  fs.writeFileSync(path.join(REPORT_DIR, 'results.json'), finalJsonText);

  const resultsForSummary = JSON.parse(finalJsonText);
  const summary = scrub(buildSummaryMarkdown(resultsForSummary, toolsResults));
  fs.writeFileSync(path.join(REPORT_DIR, 'summary.md'), summary);

  // Console summary
  const allChecks = toolsResults.flatMap((tr) => [...(tr.forward?.checks ?? []), ...(tr.reverse?.checks ?? [])]);
  const totals = {};
  for (const c of allChecks) totals[c.status] = (totals[c.status] || 0) + 1;
  console.log('\n=== Summary ===');
  console.log(`checks: ${allChecks.length} total — ` + Object.entries(totals).map(([k, v]) => `${k}=${v}`).join(' '));
  console.log(summary.split('\n').slice(0, 40).join('\n'));
  console.log(`\nReport: ${path.join(REPORT_DIR, 'summary.md')}`);
  console.log(`Results: ${path.join(REPORT_DIR, 'results.json')}`);
  if (opts.keep) console.log(`Temp dirs kept: ${tmpRoot}`);
  else {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  const anyFail = allChecks.some((c) => c.status === STATUS.FAIL);
  process.exit(anyFail ? 1 : 0);
}

main().catch((err) => {
  console.error('run-tests: fatal:', scrub(err?.stack || err?.message || String(err)));
  process.exit(1);
});
