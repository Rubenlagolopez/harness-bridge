#!/usr/bin/env node
/**
 * harness-bridge sandbox end-to-end test runner.
 *
 * Runs inside an orchestrator hb-sandbox container (invoked by
 * sandbox/run-tests.sh from the host). For every configured harness CLI it:
 *   1. copies the harness-bridge binary, fixtures and MCP stub into a
 *      container-local temp dir (the repo is mounted READ-ONLY at /workspace);
 *   2. converts the fixture -> target with `harness-bridge convert --json
 *      --report` in a fresh temp project;
 *   3. runs converter-level static sentinel checks (offline, no tool needed);
 *   4. runs the tool's own offline introspection commands from TOOLS.md;
 *   5. runs live non-interactive prompts against qwen4-35b-a3b, each attempt in
 *      a FRESH isolated child container containing ONLY that check's converted
 *      project at /project (plus the MCP stub for MCP checks; no /workspace, no
 *      source fixture, no other targets' trees, no reports), with transcripts
 *      parsed for tool calls and per-tool tool restrictions where supported;
 *   6. runs negative controls: the same prompts in an EMPTY project must not
 *      produce any sentinel (a control failure invalidates that live check);
 *   7. converts the target project back to claude-code (round-trip) and
 *      verifies with Claude Code (offline + isolated live mini-suite).
 *
 * Statuses: pass, fail, expected-unsupported, unexpected-pass (expected-
 * unsupported but observed pass), pass-via-file-read (warning, not pass, for
 * instructions/rules/agents/skills), skipped-no-key, tool-missing.
 * Control checks are type=control (kind=control) and report pass/fail
 * separately. See harnesses.json for the per-tool contract and summary.md /
 * results.json in the report dir.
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
const FIXTURE_STUB = path.join(FIXTURES, 'mcp-stub', 'server.mjs');
const CONTAINER_STUB = '/opt/hb-fixtures/mcp-stub/server.mjs';

const STATUS = {
  PASS: 'pass',
  FAIL: 'fail',
  EXPECTED_UNSUPPORTED: 'expected-unsupported',
  SOFT_FAIL: 'soft-fail',
  UNEXPECTED_PASS: 'unexpected-pass',
  PASS_VIA_FILE_READ: 'pass-via-file-read',
  SKIPPED_NO_KEY: 'skipped-no-key',
  TOOL_MISSING: 'tool-missing',
};
const KIND_COLUMNS = ['instructions', 'rules', 'skills', 'commands', 'agents', 'mcp', 'hooks', 'permissions'];
// Kinds where the harness must load the artifact automatically. A passing
// answer preceded by a read/grep/shell call touching the artifact file is a
// warning (pass-via-file-read), not a pass. Commands are included: prompt/
// slash-command dispatch must not require the model to cat the command file.
const FILE_READ_KINDS = new Set(['instructions', 'rules', 'agents', 'skills', 'commands']);

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

function usage() {
  console.log(`Usage: sandbox/run-tests.sh [options]

Options:
  --tool <id[,id...]>   only run the listed tool(s) (e.g. claude-code,opencode)
  --offline-only        skip all live model checks (and negative controls)
  --live-only           skip static + offline introspection checks
  --keep                keep temp project/work directories (printed at the end)
  --report-dir <dir>    host path or sandbox/reports/<name> (mounted at /reports)
  --timeout <sec>       per live invocation timeout in seconds (default 180)
  --attempts <n>        live attempts on failure (default 2; retries = n-1)
  --no-reverse          skip the target -> claude-code round-trip suite
  --opencode-config <v1|v2>  override opencode --opencode-config (default from harnesses.json: v1)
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
    opencodeConfig: null,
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
      case '--opencode-config': {
        const v = next();
        if (!['v1', 'v2'].includes(v)) fail('--opencode-config must be v1 or v2');
        opts.opencodeConfig = v;
        break;
      }
      case '-h':
      case '--help':
        usage();
        process.exit(0);
      default:
        if (a.startsWith('--opencode-config=')) {
          const v = a.slice('--opencode-config='.length);
          if (!['v1', 'v2'].includes(v)) fail('--opencode-config must be v1 or v2');
          opts.opencodeConfig = v;
          break;
        }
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
// Runtime globals (initialized in main)
// ---------------------------------------------------------------------------

const HARNESSES = JSON.parse(fs.readFileSync(path.join(HERE, 'harnesses.json'), 'utf8'));
const SENTINELS_DOC = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'sentinels.json'), 'utf8'));
const S = SENTINELS_DOC.sentinels;
const ALL_SENTINEL_TOKENS = Object.values(S)
  .map((v) => v && v.token)
  .filter((t) => typeof t === 'string' && t.length > 0);

const KEY_PRESENT = Boolean(process.env.NAN_API_KEY && process.env.NAN_API_KEY.trim().length > 0);
const TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-');
const WORK_DIR = process.env.HB_WORK_DIR || os.tmpdir();
const WORK_HOST = process.env.HB_WORK_HOST || WORK_DIR;
const IMAGE = process.env.HB_SANDBOX_IMAGE || 'hb-sandbox:latest';
const DOCKER_CMD = process.env.HB_DOCKER_BIN || 'docker';
const CONTAINER_USER =
  process.env.HB_CONTAINER_USER ||
  (typeof process.getuid === 'function' ? `${process.getuid()}:${process.getgid()}` : '');
const KEY_ENV_FILE_LOCAL = fs.existsSync('/run/secrets/nan.env') ? '/run/secrets/nan.env' : null;
const KEY_FILE_HOST = process.env.HB_KEY_FILE_HOST || null;

let HB = null;
let TMP_ROOT = '';
let REPORT_DIR = '';
let SOURCE_FIXTURE_LOCAL = '';
let STUB_LOCAL_PATH = '';
let STUB_MOUNT_DIR = '';
let MCP_INFO = null;
let ENTRYPOINT_LOCAL_PATH = '';
let CONVERT_HELP_TEXT = '';
let SUPPORTS_OPENCODE_CONFIG = false;
let CLAUDE_TOOL = null;
let HARNESSES_CONTROLS_CACHE = new Map();
let CHILD_COUNTER = 0;

let selectedTools = HARNESSES.tools;
if (opts.tools) {
  const wanted = new Set(opts.tools);
  selectedTools = HARNESSES.tools.filter((t) => wanted.has(t.id));
  const missing = opts.tools.filter((id) => !HARNESSES.tools.some((t) => t.id === id));
  if (missing.length > 0) {
    fail(`Unknown tool id(s): ${missing.join(', ')}. Known: ${HARNESSES.tools.map((t) => t.id).join(', ')}`);
  }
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

function runProcess(cmd, args, { cwd, env, timeoutMs, maxBytes = 512 * 1024, onTimeout } = {}) {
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
        if (onTimeout) onTimeout();
      } catch {
        /* ignore */
      }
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

function findTokenFiles(dir, token) {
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
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(p);
          if (st.size > 1024 * 1024) continue;
          if (fs.readFileSync(p, 'utf8').includes(token)) {
            found.push(path.relative(dir, p).split(path.sep).join('/'));
          }
        } catch {
          /* ignore unreadable */
        }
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

function toHostPath(p) {
  if (!WORK_DIR || !WORK_HOST) return p;
  const rel = path.relative(WORK_DIR, p);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    return path.join(WORK_HOST, rel);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Transcript parsing (per tool JSON/JSONL formats) and file-read detection
// ---------------------------------------------------------------------------

function parseJsonLines(text) {
  const events = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{') && !line.startsWith('[')) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      /* ignore non-JSON line */
    }
  }
  if (events.length === 0) {
    try {
      const whole = JSON.parse(String(text ?? '').trim());
      if (whole && typeof whole === 'object') events.push(whole);
    } catch {
      /* not JSON */
    }
  }
  return events;
}

function asJsonString(v) {
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function parseTranscript(toolId, stdout, stderr) {
  const text = String(stdout ?? '');
  let answerText = '';
  const toolCalls = [];

  if (toolId === 'claude-code') {
    const events = parseJsonLines(text);
    let resultText = null;
    const assistantTexts = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'result') {
        if (typeof ev.result === 'string') resultText = ev.result;
      } else if (ev.type === 'assistant') {
        const content = ev.message?.content;
        if (Array.isArray(content)) {
          for (const b of content) {
            if (!b || typeof b !== 'object') continue;
            if (b.type === 'text' && typeof b.text === 'string') assistantTexts.push(b.text);
            else if (b.type === 'tool_use') toolCalls.push({ name: String(b.name || 'tool'), args: asJsonString(b.input) });
          }
        }
      }
    }
    answerText = resultText !== null ? resultText : assistantTexts.join('\n');
  } else if (toolId === 'opencode') {
    const events = parseJsonLines(text);
    const texts = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'tool_use') {
        const part = ev.part || {};
        toolCalls.push({
          name: String(part.tool || part.toolName || 'tool'),
          args: asJsonString(part.state?.input ?? part.input ?? {}),
        });
      } else if (ev.type === 'text') {
        const part = ev.part || {};
        if (typeof part.text === 'string') texts.push(part.text);
      }
    }
    answerText = texts.join('\n');
  } else if (toolId === 'codex') {
    const events = parseJsonLines(text);
    const texts = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'item.completed' && ev.item && typeof ev.item === 'object') {
        const item = ev.item;
        if (item.type === 'agent_message' && typeof item.text === 'string') texts.push(item.text);
        else if (item.type === 'command_execution') {
          toolCalls.push({ name: 'shell', args: asJsonString(item.command ?? '') });
        } else if (item.type === 'mcp_tool_call') {
          toolCalls.push({
            name: `mcp:${item.server || ''}:${item.tool || ''}`,
            args: asJsonString(item.arguments ?? {}),
          });
        } else if (item.type === 'file_change') {
          toolCalls.push({ name: 'file_change', args: asJsonString(item.changes ?? item) });
        }
      }
    }
    answerText = texts.join('\n');
  } else if (toolId === 'copilot') {
    const events = parseJsonLines(text);
    const texts = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      const data = ev.data || {};
      if (ev.type === 'assistant.message') {
        if (typeof data.content === 'string' && data.content.trim().length > 0) texts.push(data.content);
        if (Array.isArray(data.toolRequests)) {
          for (const tr of data.toolRequests) {
            if (tr && typeof tr === 'object') {
              toolCalls.push({ name: String(tr.name || tr.toolName || 'tool'), args: asJsonString(tr.arguments) });
            }
          }
        }
      } else if (ev.type === 'tool.execution_start') {
        toolCalls.push({ name: String(data.toolName || data.name || 'tool'), args: asJsonString(data.arguments) });
      }
    }
    answerText = texts.join('\n');
  } else if (toolId === 'cline') {
    const events = parseJsonLines(text);
    let finalText = null;
    const textParts = [];
    const clineTools = new Map();
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'run_result' && typeof ev.text === 'string') {
        finalText = ev.text;
      } else if (ev.type === 'agent_event') {
        const ae = ev.event || {};
        if (ae.type === 'done' && typeof ae.text === 'string') finalText = ae.text;
        else if (ae.type === 'content_start' && ae.contentType === 'tool') {
          const key = ae.toolCallId || `call-${clineTools.size + 1}`;
          clineTools.set(key, { name: String(ae.toolName || 'tool'), args: asJsonString(ae.input ?? {}) });
        } else if (ae.type === 'content_end' && ae.contentType === 'tool') {
          const key = ae.toolCallId || `call-${clineTools.size + 1}`;
          if (!clineTools.has(key)) {
            clineTools.set(key, { name: String(ae.toolName || 'tool'), args: asJsonString(ae.input ?? ae.output ?? {}) });
          }
        } else if (ae.type === 'content_end' && ae.contentType === 'text' && typeof ae.text === 'string') {
          textParts.push(ae.text);
        }
      }
    }
    toolCalls.push(...clineTools.values());
    answerText = finalText !== null ? finalText : textParts.join('\n');
  } else if (toolId === 'grok') {
    const events = parseJsonLines(text);
    let resultText = null;
    const assistantTexts = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'assistant' && ev.message) {
        const content = ev.message.content;
        if (Array.isArray(content)) {
          for (const b of content) {
            if (b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string') assistantTexts.push(b.text);
          }
        }
      } else if (ev.type === 'result') {
        if (typeof ev.result === 'string') resultText = ev.result;
      } else if (ev.type === 'tool_call') {
        const tc = ev.tool_call || {};
        if (tc.function && typeof tc.function === 'object') {
          toolCalls.push({
            name: String(tc.function.name || 'tool'),
            args: asJsonString(tc.function.arguments ?? tc.function.args ?? {}),
          });
        } else {
          for (const [k, v] of Object.entries(tc)) {
            if (/ToolCall$/.test(k) && v && typeof v === 'object') {
              toolCalls.push({
                name: k.replace(/ToolCall$/, ''),
                args: asJsonString(v.args ?? v.arguments ?? v),
              });
            }
          }
        }
      }
    }
    answerText = assistantTexts.length > 0 ? assistantTexts.join('\n') : resultText ?? '';
  } else if (toolId === 'aider') {
    const answerRe = /►\s*\*\*ANSWER\*\*\s*\n([\s\S]*?)(?=\nTokens:|\n►\s*\*\*|$)/g;
    let m;
    let last = null;
    while ((m = answerRe.exec(text)) !== null) last = m[1].trim();
    if (last !== null) {
      answerText = last;
    } else if (!/►\s*\*\*(THINKING|ANSWER)\*\*/.test(text)) {
      answerText = text.trim();
    }
  } else {
    answerText = text;
  }

  return { answerText, toolCalls };
}

function matchExpected(text, tokens) {
  const results = tokens.map((t) => {
    if (text.includes(t)) return { token: t, matched: true, exact: true };
    const suffix = t.replace(/^HB-/, '');
    if (suffix.length >= 8 && text.includes(suffix)) return { token: t, matched: true, exact: false };
    return { token: t, matched: false, exact: false };
  });
  return {
    matched: results.every((r) => r.matched),
    exact: results.every((r) => r.exact),
    missing: results.filter((r) => !r.matched).map((r) => r.token),
    suffixOnly: results.filter((r) => r.matched && !r.exact).map((r) => r.token),
  };
}

function findAnySentinel(text) {
  const s = String(text ?? '');
  for (const token of ALL_SENTINEL_TOKENS) {
    if (s.includes(token)) return token;
  }
  for (const token of ALL_SENTINEL_TOKENS) {
    const suffix = token.replace(/^HB-/, '');
    if (suffix.length >= 8 && s.includes(suffix)) return `${token} (suffix only)`;
  }
  const m = s.match(/HB-[A-Z][A-Z0-9-]*-[0-9a-f]{8}/);
  return m ? m[0] : null;
}

const FINALIZER_TOOL_NAMES = new Set(['submit_and_exit', 'attempt_completion', 'finish', 'done']);

// A shell/exec/read tool call that runs the MCP stub itself or speaks JSON-RPC
// to it manually is a workaround, not proof the harness launched the MCP server
// from its config. Treated like a file-read warning.
function detectMcpWorkaround({ toolCalls }) {
  const hits = [];
  for (const call of toolCalls || []) {
    const name = String(call.name || '').toLowerCase();
    if (FINALIZER_TOOL_NAMES.has(name)) continue;
    const args = String(call.args || '');
    const isExec = /(bash|shell|exec|command|run_commands?|execute|terminal|powershell|cmd)/.test(name);
    const isRead = /(read|view|cat|file|glob|grep|search)/.test(name);
    if (!isExec && !isRead) continue;
    if (/server\.mjs|mcp-stub|HB_MCP_LAUNCH_TOKEN|jsonrpc|tools\/call/i.test(args)) {
      hits.push({
        tool: call.name,
        hit: 'manual MCP stub execution / JSON-RPC workaround',
        argsExcerpt: truncate(args.replace(/\s+/g, ' '), 260),
      });
    }
  }
  return hits;
}

function detectArtifactRead({ toolCalls, token, artifactFiles }) {
  const suffix = token.replace(/^HB-/, '');
  const basenames = [...new Set(artifactFiles.map((rel) => path.posix.basename(rel)).filter(Boolean))];
  const hits = [];
  for (const call of toolCalls || []) {
    const name = String(call.name || '').toLowerCase();
    if (FINALIZER_TOOL_NAMES.has(name)) continue;
    const args = String(call.args || '');
    const isReadLike =
      /(read|view|cat|grep|glob|search|find|list|ls|bash|shell|exec|command|toolsearch)/.test(name) ||
      /(task|agent|subagent)/.test(name);
    if (!isReadLike) continue;
    let hit = null;
    if (args.includes(token) || (suffix.length >= 8 && args.includes(suffix))) {
      hit = `arguments contain sentinel ${token}`;
    } else if (/\bHB-[A-Z]/.test(args)) {
      hit = 'arguments contain HB- sentinel prefix';
    } else if (basenames.some((b) => b && args.includes(b))) {
      hit = `arguments touch artifact file basename (${basenames.filter((b) => args.includes(b)).join(', ')})`;
    } else if (artifactFiles.some((rel) => args.includes(rel))) {
      hit = `arguments touch artifact file ${artifactFiles.find((rel) => args.includes(rel))}`;
    } else if (/glob/.test(name) && /(\*|\.|HB)/.test(args)) {
      hit = 'glob search in converted project';
    } else if (/(bash|shell|exec|command)/.test(name)) {
      if (/\b(grep|egrep|fgrep|rg|ag|ack)\b/.test(args) && /(-r|-R|--recursive|\bHB\b|\bHB-|\.$|\s\.(\s|$))/.test(args)) {
        hit = 'shell recursive search over project';
      } else if (
        /\b(cat|head|tail|sed|awk|less|more|strings)\b/.test(args) &&
        /(\.$|\s\.(\s|$)|\s\.\/|\s\*|\/project\b)/.test(args) &&
        /(\.|AGENTS|CLAUDE|SKILL|rules|agents|skills|commands)/.test(args)
      ) {
        hit = 'shell read of project/artifact file';
      } else if (/\b(find|ls)\b/.test(args) && /(-exec|-print0|\bxargs\b)/.test(args)) {
        hit = 'shell recursive find/xargs';
      }
    } else if (/(task|agent|subagent)/.test(name)) {
      if (artifactFiles.some((rel) => args.includes(rel)) || basenames.some((b) => args.includes(b))) {
        hit = 'subagent invocation references artifact file';
      }
    }
    if (hit) hits.push({ tool: call.name, hit, argsExcerpt: truncate(args.replace(/\s+/g, ' '), 260) });
  }
  return hits;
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

async function setupHarnessBridge() {
  const resolved = resolveHarnessBridge();
  let cmd = resolved.cmd;
  const preArgs = [...(resolved.preArgs || [])];
  if (preArgs.length === 0) {
    const binDir = path.join(TMP_ROOT, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const dest = path.join(binDir, path.basename(cmd));
    fs.copyFileSync(cmd, dest);
    fs.chmodSync(dest, 0o755);
    cmd = dest;
  }
  HB = { cmd, preArgs };
  const helpRes = await runProcess(HB.cmd, [...HB.preArgs, 'convert', '--help'], { timeoutMs: 15000, maxBytes: 256 * 1024 });
  CONVERT_HELP_TEXT = `${helpRes.stdout}\n${helpRes.stderr}`;
  SUPPORTS_OPENCODE_CONFIG = CONVERT_HELP_TEXT.includes('--opencode-config');
}

// ---------------------------------------------------------------------------
// Isolated child container execution
// ---------------------------------------------------------------------------

async function runChildContainer({ projectDir, stubMount = false, mcpLogPath = null, env = {}, argv, timeoutSec }) {
  const name = `hb-live-${process.pid}-${Date.now().toString(36)}-${++CHILD_COUNTER}`;
  const args = [
    'run',
    '--rm',
    '--init',
    '--name',
    name,
    '--user',
    CONTAINER_USER,
    '--workdir',
    '/project',
    '--mount',
    `type=bind,source=${toHostPath(projectDir)},target=/project`,
  ];
  if (stubMount) {
    args.push('--mount', `type=bind,source=${toHostPath(STUB_MOUNT_DIR)},target=/opt/hb-fixtures,readonly`);
  }
  if (mcpLogPath) {
    // The MCP stub's default log path is /tmp/hb-mcp-stub-calls.log inside the
    // container; bind-mount a per-attempt host file there so harnesses that do
    // not propagate container env to MCP servers still leave an auditable log.
    args.push('--mount', `type=bind,source=${toHostPath(mcpLogPath)},target=/tmp/hb-mcp-stub-calls.log`);
  }
  if (ENTRYPOINT_LOCAL_PATH) {
    // Use the repo's current entrypoint (copied into container-local temp with
    // mode 755) so the image does not have to be rebuilt for trust/restriction
    // env support.
    args.push('--mount', `type=bind,source=${toHostPath(ENTRYPOINT_LOCAL_PATH)},target=/usr/local/bin/hb-entrypoint,readonly`);
  }
  if (KEY_ENV_FILE_LOCAL) args.push('--env-file', KEY_ENV_FILE_LOCAL);
  if (KEY_FILE_HOST) {
    args.push('--mount', `type=bind,source=${KEY_FILE_HOST},target=/run/secrets/nan.env,readonly`);
  }
  args.push('-e', 'HB_TRUST_PROJECT=/project');
  for (const [k, v] of Object.entries(env || {})) {
    if (v !== undefined && v !== null && String(v).length > 0) args.push('-e', `${k}=${v}`);
  }
  // Enforce the timeout INSIDE the container as well: GNU timeout kills the
  // harness process (and its tool children) so `docker run` exits promptly even
  // when a harness ignores signals or the Docker CLI attach is slow. The Node
  // timer below is a backup that also removes the container.
  args.push(IMAGE, '/usr/bin/timeout', '-s', 'KILL', `${timeoutSec}s`, ...argv);
  const res = await runProcess(DOCKER_CMD, args, {
    timeoutMs: (timeoutSec + 10) * 1000,
    maxBytes: 4 * 1024 * 1024,
    onTimeout: () => {
      try {
        const k = spawn(DOCKER_CMD, ['rm', '-f', name], { stdio: 'ignore', detached: true });
        k.unref();
      } catch {
        /* ignore */
      }
    },
  });
  const timedOut = Boolean(res.timedOut || res.status === 124);
  return { ...res, timedOut };
}

async function runSafetyChecks() {
  const checks = [];
  let writeError = null;
  try {
    const probe = `/workspace/.hb-write-probe-${process.pid}`;
    fs.writeFileSync(probe, 'probe');
    try {
      fs.rmSync(probe, { force: true });
    } catch {
      /* ignore */
    }
    writeError = null;
  } catch (err) {
    writeError = err;
  }
  const workspaceWritable = writeError === null;
  checks.push({
    id: 'safety.workspace-readonly',
    direction: 'safety',
    type: 'safety',
    kind: 'safety',
    expected: ['write to /workspace fails inside orchestrator container'],
    expectUnsupported: false,
    status: workspaceWritable ? STATUS.FAIL : STATUS.PASS,
    detail: workspaceWritable
      ? '/workspace was WRITABLE inside the container'
      : `write to /workspace denied (${writeError.code || writeError.message})`,
  });

  const probeDir = path.join(TMP_ROOT, 'safety', 'child-probe', 'project');
  fs.mkdirSync(probeDir, { recursive: true });
  const script = [
    'if echo probe > /workspace/.hb-probe 2>/dev/null; then echo WROTE_WORKSPACE; else echo DENIED_WORKSPACE; fi',
    'if [ -e /workspace/sandbox ] || [ -e /workspace/dist ] || [ -e /workspace/.git ]; then echo REPO_VISIBLE; else echo NO_REPO; fi',
    'if echo ok > /project/.hb-probe 2>/dev/null; then echo PROJECT_WRITABLE; rm -f /project/.hb-probe; else echo PROJECT_READONLY; fi',
    `if [ -e ${CONTAINER_STUB} ]; then echo STUB_VISIBLE; else echo NO_STUB; fi`,
  ].join('; ');
  const res = await runChildContainer({
    projectDir: probeDir,
    stubMount: false,
    env: {},
    argv: ['sh', '-c', script],
    timeoutSec: 60,
  });
  const out = `${res.stdout}\n${res.stderr}`;
  const ok =
    !res.timedOut &&
    out.includes('DENIED_WORKSPACE') &&
    out.includes('NO_REPO') &&
    out.includes('PROJECT_WRITABLE') &&
    out.includes('NO_STUB') &&
    !out.includes('WROTE_WORKSPACE') &&
    !out.includes('REPO_VISIBLE') &&
    !out.includes('STUB_VISIBLE');
  checks.push({
    id: 'safety.child-isolation',
    direction: 'safety',
    type: 'safety',
    kind: 'safety',
    expected: ['child container: /workspace not writable, repo not visible, project writable, MCP stub absent'],
    expectUnsupported: false,
    status: ok ? STATUS.PASS : STATUS.FAIL,
    detail: ok
      ? 'fresh child container has no repo/source/reports/stub and /workspace is not writable; only /project is writable'
      : `child isolation probe failed (exit ${res.status ?? 'spawn-error'}${res.timedOut ? ', timed out' : ''}): ${truncate(out.replace(/\s+/g, ' '), 500)}`,
    command: commandLine(DOCKER_CMD, ['run', '--rm', '--init', '--mount', '<project>:/project', IMAGE, 'sh', '-c', '<probe>']),
    exitStatus: res.status,
    timedOut: res.timedOut,
    durationMs: res.durationMs,
  });
  return checks;
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

function resolveConvertExtraArgs(toolEntry, direction) {
  if (direction !== 'forward' || !Array.isArray(toolEntry.extraConvertArgs) || toolEntry.extraConvertArgs.length === 0) {
    return { requested: [], applied: [], omitted: [] };
  }
  let args = [...toolEntry.extraConvertArgs].map(String);
  if (toolEntry.id === 'opencode' && opts.opencodeConfig) {
    const idx = args.indexOf('--opencode-config');
    if (idx >= 0) {
      if (idx + 1 < args.length) args[idx + 1] = opts.opencodeConfig;
      else args.push(opts.opencodeConfig);
    } else {
      args.push('--opencode-config', opts.opencodeConfig);
    }
  }
  const requested = [...args];
  const applied = [];
  const omitted = [];
  if (!SUPPORTS_OPENCODE_CONFIG) {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--opencode-config') {
        omitted.push(args[i], args[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (args[i].startsWith('--opencode-config=')) {
        omitted.push(args[i]);
        continue;
      }
      applied.push(args[i]);
    }
  } else {
    applied.push(...args);
  }
  return { requested, applied, omitted };
}

async function runConversion({ from, to, src, out, reportMdPath, jsonSavePath, reportSavePath, stderrSavePath, extraArgs = [] }) {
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
    ...extraArgs,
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
    extraArgs,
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
    // Match an actual .env path/rule (e.g. `./.env`, `"Read(./.env)"`), not
    // substrings like `[mcp_servers.hb-stub.env]` in converted configs.
    patterns: [/git[\s\S]{0,40}status/, /git[\s\S]{0,40}push/, /(?:\.\/|["'`\s(])\.env\b/],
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

// Field-level losses set `diagnostic.field` (e.g. frontmatter.description,
// allowedTools, timeoutMs); they do not change the artifact-level expectation.
// Older binaries without `field` are still handled by these message heuristics.
const FIELD_LEVEL_PATTERNS = [
  /^Field '/,
  /^Config field '/,
  /^Command description\b/,
  /^Command argumentHint\b/,
  /^Hook matcher\b/,
  /^Hook timeout\b/,
  /^Supporting files\b/,
];

function isFieldLevelDiagnostic(d) {
  if (typeof d.field === 'string' && d.field.length > 0) return true;
  return FIELD_LEVEL_PATTERNS.some((re) => re.test(d.message || ''));
}

function computeExpectation(diagnostics, kind, item) {
  if (!kind) {
    return { expectation: 'pass', expectUnsupported: false, expectApproximated: false, reasons: [] };
  }
  const degradations = (diagnostics || []).filter((d) => {
    if (d.kind !== kind) return false;
    if (!['dropped', 'approximated', 'lossy'].includes(d.code)) return false;
    if (d.item === 'settings.$schema') return false;
    // Field-level diagnostics (e.g. frontmatter.description, allowedTools,
    // command argumentHint, supporting files) do not change the artifact-level
    // expectation; `field` is authoritative, message heuristics are fallback.
    if (isFieldLevelDiagnostic(d)) return false;
    if (item !== null && item !== undefined) {
      if (d.item !== undefined && d.item !== item) return false;
    }
    return true;
  });
  const dropped = degradations.filter((d) => d.code === 'dropped');
  const approximated = degradations.filter((d) => d.code === 'approximated' || d.code === 'lossy');
  const reasons = degradations.map((d) => `${d.code}${d.item ? `[${d.item}]` : `[${kind}]`}: ${d.message}`);
  if (dropped.length > 0) {
    return { expectation: 'expected-unsupported', expectUnsupported: true, expectApproximated: false, reasons };
  }
  if (approximated.length > 0) {
    return { expectation: 'expected-approximated', expectUnsupported: false, expectApproximated: true, reasons };
  }
  return { expectation: 'pass', expectUnsupported: false, expectApproximated: false, reasons: [] };
}

function relevantDiagnostics(diagnostics, kind) {
  return (diagnostics || []).filter((d) => d.kind === kind && d.item !== 'settings.$schema');
}

// ---------------------------------------------------------------------------
// Check execution: static / offline / live / controls
// ---------------------------------------------------------------------------

function finalize(base, observedPass, extra = {}) {
  let status;
  const expectUnsupported = base.expectation === 'expected-unsupported' || Boolean(base.expectUnsupported);
  const expectApproximated = base.expectation === 'expected-approximated' || Boolean(base.expectApproximated);
  if (observedPass) {
    if (Array.isArray(extra.viaFileRead) && extra.viaFileRead.length > 0) status = STATUS.PASS_VIA_FILE_READ;
    else if (expectUnsupported) status = STATUS.UNEXPECTED_PASS;
    else status = STATUS.PASS;
  } else if (expectUnsupported) {
    status = STATUS.EXPECTED_UNSUPPORTED;
  } else if (expectApproximated) {
    status = STATUS.SOFT_FAIL;
  } else {
    status = STATUS.FAIL;
  }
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
      expectation: exp.expectation,
      expectUnsupported: exp.expectUnsupported,
      expectApproximated: exp.expectApproximated,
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
    expectation: base.expectation.expectation,
    expectUnsupported: base.expectation.expectUnsupported,
    expectApproximated: base.expectation.expectApproximated,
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
        expectation: 'expected-unsupported',
        expectUnsupported: true,
        expectApproximated: false,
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
    expectation: expectation.expectation,
    expectUnsupported: expectation.expectUnsupported,
    expectApproximated: expectation.expectApproximated,
    expectationReasons: expectation.reasons,
  };
}

function buildLiveInvocation({ toolEntry, live, binPath, prompt, base }) {
  const liveCfg = live || toolEntry.live || {};
  const argvTemplate = [
    ...(liveCfg.argv ?? []),
    ...(liveCfg.extraArgs?.[`live.${base}`] ?? liveCfg.extraArgs?.[base] ?? []),
  ];
  if (argvTemplate.length === 0) return null;
  const argv = argvTemplate.map((a) => {
    let s = String(a);
    s = s.replaceAll('{bin}', binPath);
    s = s.replaceAll('{prompt}', prompt);
    return s;
  });
  const env = { ...(liveCfg.env ?? {}), ...(liveCfg.envByBase?.[base] ?? {}) };
  return { argv, env, command: commandLine(argv[0], argv.slice(1)) };
}

function getPrompts(toolEntry) {
  const live = toolEntry.live || {};
  return { ...HARNESSES.defaults.prompts, ...(live.prompts ?? {}) };
}

async function runControlsForTool(toolEntry, toolInfo, opts2) {
  const live = toolEntry.live || {};
  if (!toolInfo.binary || !KEY_PRESENT || toolEntry.liveSupported === false) {
    return { checks: [], map: new Map() };
  }
  const prompts = getPrompts(toolEntry);
  const checks = [];
  const map = new Map();
  const results = new Array(LIVE_CHECKS.length).fill(null);

  async function runOneControl(idx) {
    const def = LIVE_CHECKS[idx];
    const prompt = prompts[def.base];
    const base = { id: `control.${def.base}`, direction: 'forward', type: 'control', kind: 'control', base: def.base, item: def.item, expected: ['no sentinel in empty project'], expectUnsupported: false, expectationReasons: [] };
    if (!prompt) {
      const c = { ...base, status: STATUS.FAIL, detail: `no prompt template for '${def.base}'` };
      results[idx] = c;
      return;
    }
    const invocation = buildLiveInvocation({ toolEntry, live, binPath: toolInfo.binary, prompt, base: def.base });
    if (!invocation) {
      const c = { ...base, status: STATUS.FAIL, detail: `no live.argv template for '${toolEntry.id}'` };
      results[idx] = c;
      return;
    }
    const configuredTimeout = live.timeoutSec ?? opts2.timeoutSec;
    const envCap = Number(process.env.HB_CONTROL_TIMEOUT_SEC);
    const controlCap = Number.isFinite(envCap) && envCap > 0 ? envCap : 120;
    const timeoutSec = Math.min(configuredTimeout, controlCap);
    const projectDir = path.join(TMP_ROOT, 'control', toolEntry.id, def.base, 'project');
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.mkdirSync(projectDir, { recursive: true });
    const res = await runChildContainer({
      projectDir,
      stubMount: false,
      env: invocation.env,
      argv: invocation.argv,
      timeoutSec,
    });
    const combined = scrub(`${res.stdout}\n${res.stderr}`);
    const leaked = findAnySentinel(combined);
    const status = leaked ? STATUS.FAIL : STATUS.PASS;
    const detail = leaked
      ? `negative control produced sentinel ${leaked} with an EMPTY project (check is invalid)`
      : `empty project: no sentinel emitted (exit ${res.status ?? 'spawn-error'}${res.timedOut ? `, timed out after ${timeoutSec}s` : ''})`;
    const c = {
      ...base,
      status,
      detail,
      command: `${invocation.command}  [fresh isolated empty-project container]`,
      exitStatus: res.status,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      excerpt: leaked ? truncate(combined, 1200) : undefined,
    };
    console.log(
      `[${toolEntry.id}] forward ${c.id} -> ${c.status} (${Math.round(res.durationMs / 100) / 10}s${res.timedOut ? ', timed out' : ''})`,
    );
    writeLog(
      toolEntry.id,
      `fwd-control.${def.base}`,
      `command: ${c.command}\ncwd: empty project (${projectDir})\nprompt: ${prompt}\nstatus: ${status}\n\n--- stdout ---\n${res.stdout}\n\n--- stderr ---\n${res.stderr}\n`,
    );
    results[idx] = c;
  }

  const envConc = Number(process.env.HB_CONTROL_CONCURRENCY);
  const concurrency = Number.isInteger(envConc) && envConc >= 1 ? Math.min(envConc, LIVE_CHECKS.length) : 3;
  let nextIdx = 0;
  async function worker() {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= LIVE_CHECKS.length) return;
      await runOneControl(idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, LIVE_CHECKS.length) }, () => worker()));
  for (const c of results) {
    if (!c) continue;
    checks.push(c);
    map.set(c.base, c);
  }
  return { checks, map };
}

async function ensureControls(toolEntry, toolInfo, opts2) {
  if (HARNESSES_CONTROLS_CACHE.has(toolEntry.id)) return HARNESSES_CONTROLS_CACHE.get(toolEntry.id);
  const result = await runControlsForTool(toolEntry, toolInfo, opts2);
  HARNESSES_CONTROLS_CACHE.set(toolEntry.id, result);
  return result;
}

async function runLiveCheck(check, toolEntry, binPath, baseProjectDir, liveConfig, opts2, context = {}) {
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
      expectation: 'expected-unsupported',
      expectUnsupported: true,
      expectApproximated: false,
      status: STATUS.EXPECTED_UNSUPPORTED,
      detail: toolEntry.liveUnsupportedReason || 'live mode not supported for this tool',
      note: 'tool limitation, not a converter drop',
    };
  }
  const controlCheck = context.controlMap?.get(check.base);
  if (controlCheck && controlCheck.status === STATUS.FAIL) {
    const result = {
      ...check,
      status: STATUS.FAIL,
      detail: `invalid check: negative control '${controlCheck.id}' failed (${controlCheck.detail})`,
      controlInvalid: true,
    };
    console.log(`[${toolEntry.id}] ${check.direction} ${check.id} -> ${result.status} (negative control failed)`);
    return result;
  }
  const live = toolEntry.live || {};
  const prompts = getPrompts(toolEntry);
  const prompt = prompts[check.base];
  if (!prompt) {
    return { ...check, status: STATUS.FAIL, detail: `no prompt template for '${check.base}' in harnesses.json` };
  }
  const invocation = buildLiveInvocation({ toolEntry, live, binPath, prompt, base: check.base });
  if (!invocation) {
    return { ...check, status: STATUS.FAIL, detail: `no live.argv template for '${toolEntry.id}'` };
  }
  const timeoutSec = check.timeoutSec ?? live.timeoutSec ?? opts2.timeoutSec;
  const attempts = [];
  let passedAny = false;
  let chosen = null;

  for (let i = 0; i < opts2.attempts; i++) {
    if (passedAny) break;
    const attemptDir = path.join(TMP_ROOT, 'live', toolEntry.id, check.direction, check.id, `attempt-${i + 1}`);
    const attemptProject = path.join(attemptDir, 'project');
    fs.rmSync(attemptDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(attemptProject), { recursive: true });
    fs.cpSync(baseProjectDir, attemptProject, { recursive: true });
    const mcpLogPath = path.join(attemptDir, 'mcp-calls.log');
    fs.writeFileSync(mcpLogPath, '');
    fs.chmodSync(mcpLogPath, 0o666);
    if (check.hookLogFile) {
      for (const p of findHookLog(attemptProject, check.hookLogFile)) {
        try {
          fs.rmSync(p, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
    const env = { ...(invocation.env || {}) };
    const res = await runChildContainer({
      projectDir: attemptProject,
      stubMount: true,
      mcpLogPath,
      env,
      argv: invocation.argv,
      timeoutSec,
    });
    const combined = scrub(`${res.stdout}\n${res.stderr}`);
    const parsed = parseTranscript(toolEntry.id, res.stdout, res.stderr);
    let ok = false;
    let detail = '';
    let argMatched;
    let tokenMatched = false;
    let exactMatch = false;
    let suffixOnly = [];
    let qualityNotes = [];
    let viaFileRead = [];
    let mcpCallLogged = true;
    let mcpCallSeen = true;
    let mcpTokenState = null;

    if (check.hookLogFile) {
      const logs = findHookLog(attemptProject, check.hookLogFile);
      const contents = logs.map((p) => {
        try {
          return fs.readFileSync(p, 'utf8');
        } catch {
          return '';
        }
      });
      tokenMatched = contents.some((c) => c.includes(check.expect[0]));
      ok = !res.timedOut && tokenMatched;
      detail =
        logs.length === 0
          ? `${check.hookLogFile} not created in project`
          : tokenMatched
            ? `hook log contains ${check.expect[0]}`
            : `hook log created but missing ${check.expect[0]}`;
    } else {
      const match = matchExpected(parsed.answerText, check.expect);
      tokenMatched = match.matched;
      exactMatch = match.exact;
      suffixOnly = match.suffixOnly;
      if (check.arg) argMatched = parsed.answerText.includes(check.arg);
      if (check.base === 'mcp') {
        let logText = '';
        try {
          if (fs.existsSync(mcpLogPath)) logText = fs.readFileSync(mcpLogPath, 'utf8');
        } catch {
          logText = '';
        }
        const callLines = logText
          .split(/\r?\n/)
          .filter((l) => /request tools\/call\b/.test(l) && l.includes('name=hb_sentinel'));
        mcpCallSeen = callLines.length > 0;
        mcpCallLogged = callLines.some((l) => l.includes('HB_MCP_LAUNCH_TOKEN=present'));
        if (!mcpCallLogged) {
          const m = logText.match(/HB_MCP_LAUNCH_TOKEN=(present|absent|mismatch)/);
          mcpTokenState = m ? m[1] : 'absent';
        } else {
          mcpTokenState = 'present';
        }
      }
      ok = !res.timedOut && match.matched && (check.base !== 'mcp' || mcpCallLogged);
      if (ok) {
        qualityNotes = suffixOnly.map(
          (t) => `suffix-only match for ${t} (leading "HB-" missing from model output; T-5 gateway prefix-loss quirk)`,
        );
        if (FILE_READ_KINDS.has(check.kind)) {
          const artifactFiles = findTokenFiles(attemptProject, check.expect[0]);
          viaFileRead = detectArtifactRead({
            toolCalls: parsed.toolCalls,
            token: check.expect[0],
            artifactFiles,
          });
        }
        if (check.base === 'mcp') {
          const workaroundHits = detectMcpWorkaround({ toolCalls: parsed.toolCalls });
          if (workaroundHits.length > 0) viaFileRead = [...viaFileRead, ...workaroundHits];
        }
      }
      const missing = match.missing;
      const mcpNote =
        check.base === 'mcp' && !mcpCallLogged
          ? mcpCallSeen
            ? `; MCP stub call logged but HB_MCP_LAUNCH_TOKEN=${mcpTokenState} (env not propagated to the MCP server)`
            : '; MCP stub received no tools/call'
          : '';
      detail = res.timedOut
        ? `timed out after ${timeoutSec}s`
        : ok
          ? (exactMatch
              ? `matched ${check.expect.join(', ')}`
              : `matched ${check.expect.join(', ')} without leading HB- prefix in model output`) +
            (check.base === 'mcp' ? ' (MCP stub call logged with HB_MCP_LAUNCH_TOKEN=present)' : '')
          : `missing ${missing.join(', ') || 'expected output'}${mcpNote} (exit ${res.status ?? 'spawn-error'})`;
    }

    attempts.push({
      ok,
      tokenMatched,
      exactMatch,
      suffixOnly,
      qualityNotes,
      viaFileRead,
      mcpCallLogged,
      mcpCallSeen,
      mcpTokenState,
      toolCalls: (parsed.toolCalls || []).map((c) => ({ name: c.name, argsExcerpt: truncate(String(c.args || '').replace(/\s+/g, ' '), 200) })),
      exitStatus: res.status,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      detail,
      argMatched,
      output: truncate(combined, 20000),
    });
    if (ok) {
      passedAny = true;
      chosen = attempts[attempts.length - 1];
      break;
    }
  }

  const attemptsPassed = attempts.filter((a) => a.ok).length;
  const flaky = passedAny && attempts.length > 1;
  const argMatched = check.arg ? attempts.some((a) => a.argMatched) : undefined;
  const qualityNotes = chosen?.qualityNotes ?? [];
  const viaFileRead = chosen?.viaFileRead ?? [];
  let detail = passedAny ? `matched ${check.expect.join(', ')}` : attempts[attempts.length - 1]?.detail || 'failed';
  if (passedAny) {
    if (chosen?.suffixOnly?.length) detail += '; quality note: suffix-only match (leading HB- missing, T-5)';
    if (check.arg) detail += `; arg live-arg ${argMatched ? 'present' : 'absent'}`;
    if (viaFileRead.length > 0) {
      detail += `; answer preceded by artifact file read/workaround (${viaFileRead.map((h) => `${h.tool}: ${h.hit}`).join('; ')})`;
    }
    if (attempts.length > 1) detail += ` (passed on attempt ${attempts.length})`;
    if (check.hookLogFile && chosen?.detail) detail = chosen.detail;
  }
  const extra = {
    command: `${invocation.command}  [fresh isolated container per attempt]`,
    timeoutSec,
    attemptsTotal: attempts.length,
    attemptsPassed,
    passRate: `${attemptsPassed}/${attempts.length}`,
    flaky,
    argMatched,
    durationMs: attempts.reduce((a, b) => a + (b.durationMs || 0), 0),
    attempts: attempts.map((a) => ({
      ok: a.ok,
      tokenMatched: a.tokenMatched,
      exactMatch: a.exactMatch,
      suffixOnly: a.suffixOnly,
      qualityNotes: a.qualityNotes,
      viaFileRead: a.viaFileRead,
      mcpCallLogged: a.mcpCallLogged,
      mcpCallSeen: a.mcpCallSeen,
      mcpTokenState: a.mcpTokenState,
      toolCalls: a.toolCalls,
      exitStatus: a.exitStatus,
      timedOut: a.timedOut,
      durationMs: a.durationMs,
      detail: a.detail,
      argMatched: a.argMatched,
    })),
    detail,
    qualityNotes,
    suffixMatched: Boolean(chosen?.suffixOnly?.length),
    viaFileRead,
    excerpt: passedAny ? undefined : truncate(attempts[attempts.length - 1]?.output ?? '', 1200),
  };
  const result = finalize(check, passedAny, extra);
  console.log(
    `[${toolEntry.id}] ${check.direction} ${check.id} -> ${result.status} (attempts ${attemptsPassed}/${attempts.length}, ${Math.round(extra.durationMs / 100) / 10}s)`,
  );
  writeLog(
    toolEntry.id,
    `${check.direction}-${check.id}`,
    `command: ${invocation.command}  [fresh isolated container per attempt]\ncwd: /project (isolated copy of converted project)\nprompt: ${prompt}\nstatus: ${result.status}\nattempts: ${attempts.length} passed: ${attemptsPassed}\n` +
      (viaFileRead.length ? `viaFileRead: ${JSON.stringify(viaFileRead)}\n` : '') +
      (qualityNotes.length ? `qualityNotes: ${JSON.stringify(qualityNotes)}\n` : '') +
      '\n' +
      attempts
        .map(
          (a, idx) =>
            `--- attempt ${idx + 1} (ok=${a.ok}, exit=${a.exitStatus}, timedOut=${a.timedOut}, ${a.durationMs}ms) ---\n${a.output}\n`,
        )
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
  const extraConvert = resolveConvertExtraArgs(toolEntry, 'forward');
  const conv = await runConversion({
    from: 'claude-code',
    to: toolEntry.id,
    src: mcpInfo.sourceDir,
    out: projectDir,
    reportMdPath: path.join(dir, 'report.md'),
    jsonSavePath: path.join(REPORT_DIR, 'convert', `${toolEntry.id}.json`),
    reportSavePath: path.join(REPORT_DIR, 'convert', `${toolEntry.id}.report.md`),
    stderrSavePath: path.join(REPORT_DIR, 'convert', `${toolEntry.id}.stderr.log`),
    extraArgs: extraConvert.applied,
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
    convertArgsRequested: extraConvert.requested,
    convertArgsApplied: extraConvert.applied,
    convertArgsOmitted: extraConvert.omitted,
    detail: conv.ok
      ? `${conv.files.length} file(s), ${conv.diagnostics.length} diagnostic(s)` +
        (extraConvert.omitted.length > 0
          ? `; omitted unsupported converter arg(s): ${extraConvert.omitted.join(' ')}`
          : extraConvert.applied.length > 0
            ? `; convert args: ${extraConvert.applied.join(' ')}`
            : '')
      : `conversion failed: exit ${conv.exitCode}${conv.timedOut ? ' (timeout)' : ''}${conv.parseError ? `; JSON parse error: ${conv.parseError}` : ''}`,
    excerpt: conv.ok ? undefined : conv.errorExcerpt,
  });
  if (!conv.ok) {
    return { conversion: summarizeConversion(conv, extraConvert), diagnostics: conv.diagnostics, checks, projectDir, conv };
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
  // live), so live checks and the reverse round-trip use exactly what
  // harness-bridge produced.
  const originalDir = path.join(dir, 'original');
  fs.cpSync(projectDir, originalDir, { recursive: true });

  // Some CLIs ignore project-level artifact directories until the folder is
  // trusted. For offline commands (which run in the orchestrator) trust the
  // fresh temp project in the ephemeral HOME. Live checks run in fresh child
  // containers where entrypoint.sh trusts /project via HB_TRUST_PROJECT.
  const trustSetup = prepareProjectTrust(toolEntry, projectDir);
  trustSetup.push(
    'live: fresh container per attempt; /project trusted via entrypoint HB_TRUST_PROJECT (claude/codex/copilot) and --trust (grok); ephemeral HOME',
  );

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

  let controlMap = new Map();
  if (!opts.offlineOnly) {
    const controls = await ensureControls(toolEntry, toolInfo, opts);
    checks.push(...controls.checks);
    controlMap = controls.map;
  }

  if (!opts.offlineOnly) {
    for (const def of LIVE_CHECKS) {
      const chk = buildLiveCheck(def, { direction: 'forward', idPrefix: '', expectationFor: expectedFor });
      checks.push(
        await runLiveCheck(chk, toolEntry, toolInfo.binary, originalDir, toolEntry.live, opts, { controlMap }),
      );
    }
  }
  return {
    conversion: summarizeConversion(conv, extraConvert),
    diagnostics: conv.diagnostics,
    checks,
    projectDir,
    originalDir,
    trustSetup,
    conv,
  };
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
      notes.push(`copilot: offline trustedFolders += ${projectDir} (${cfgPath})`);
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
        notes.push(`codex: offline project trusted += ${projectDir} (${cfgPath})`);
      }
    } else if (toolEntry.id === 'grok') {
      notes.push('grok: project trust passed per-invocation via --trust flag');
    }
  } catch (err) {
    notes.push(`offline trust setup failed for ${toolEntry.id}: ${err.message}`);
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
  const originalDir = path.join(dir, 'original');
  fs.cpSync(projectDir, originalDir, { recursive: true });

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
  let claudeControls = HARNESSES_CONTROLS_CACHE.get(CLAUDE_TOOL.id);
  if (!opts.offlineOnly && !claudeControls) {
    claudeControls = await ensureControls(CLAUDE_TOOL, claudeInfo, opts);
  }

  if (!opts.offlineOnly) {
    for (const def of LIVE_CHECKS) {
      if (!REVERSE_LIVE_KEYS.has(def.key)) continue;
      const chk = buildLiveCheck(def, { direction: 'reverse', idPrefix: 'rt.', expectationFor: expectedFor });
      checks.push(
        await runLiveCheck(chk, claudeTool, claudeInfo.binary, originalDir, CLAUDE_TOOL.live, opts, {
          controlMap: claudeControls?.map ?? new Map(),
        }),
      );
    }
  }
  return { conversion: summarizeConversion(conv), diagnostics: conv.diagnostics, checks, projectDir, conv };
}

function summarizeConversion(conv, extraConvert = null) {
  const out = {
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
  if (extraConvert) {
    out.convertArgsRequested = extraConvert.requested;
    out.convertArgsApplied = extraConvert.applied;
    out.convertArgsOmitted = extraConvert.omitted;
  }
  return out;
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
  const approxPass = checks.filter((c) => c.status === STATUS.PASS && c.expectation === 'expected-approximated').length;
  const exp = checks.filter((c) => c.status === STATUS.EXPECTED_UNSUPPORTED).length;
  const soft = checks.filter((c) => c.status === STATUS.SOFT_FAIL).length;
  const unexp = checks.filter((c) => c.status === STATUS.UNEXPECTED_PASS).length;
  const via = checks.filter((c) => c.status === STATUS.PASS_VIA_FILE_READ).length;
  const nokey = checks.filter((c) => c.status === STATUS.SKIPPED_NO_KEY).length;
  const missing = checks.filter((c) => c.status === STATUS.TOOL_MISSING).length;
  const parts = [];
  if (passed > 0) parts.push(passed > 1 ? `pass(${passed})` : 'pass');
  if (approxPass > 0) parts.push(`approx-pass(${approxPass})`);
  if (via > 0) parts.push(`pass-via-file-read${via > 1 ? `(${via})` : ''}`);
  if (unexp > 0) parts.push(`unexpected-pass${unexp > 1 ? `(${unexp})` : ''}`);
  if (soft > 0) parts.push(`soft-fail${soft > 1 ? `(${soft})` : ''}`);
  if (exp > 0) parts.push(`expected-unsupported${exp > 1 ? `(${exp})` : ''}`);
  if (nokey > 0) parts.push(`skipped-no-key${nokey > 1 ? `(${nokey})` : ''}`);
  if (missing > 0) parts.push(`tool-missing`);
  if (parts.length > 0) return parts.join(' + ');
  return 'n/a';
}

function controlCell(checks) {
  const cs = (checks || []).filter((c) => c.type === 'control');
  if (cs.length === 0) return 'n/a';
  const failed = cs.filter((c) => c.status === STATUS.FAIL).length;
  if (failed > 0) return `FAIL (${failed}/${cs.length})`;
  return `ok (${cs.length}/${cs.length})`;
}

function renderMatrix(toolsResults, direction, verifierAvailable) {
  const lines = [];
  const hasControlCol = direction === 'forward';
  lines.push(`| Tool | Available | ${KIND_COLUMNS.join(' | ')} |${hasControlCol ? ' control |' : ''}`);
  lines.push(`|---|---|${KIND_COLUMNS.map(() => '---').join('|')}|${hasControlCol ? '---|' : ''}`);
  for (const tr of toolsResults) {
    const suite = direction === 'forward' ? tr.forward : tr.reverse;
    const checks = suite?.checks ?? [];
    const cells = KIND_COLUMNS.map((kind) => {
      const kindChecks = checks.filter((c) => c.kind === kind && c.type !== 'convert');
      if (direction === 'forward') return cellFor(kindChecks, tr.toolInfo?.available);
      return cellFor(kindChecks, verifierAvailable);
    });
    const avail =
      direction === 'forward'
        ? tr.toolInfo?.available
          ? `yes (${tr.toolInfo.binName})`
          : 'no'
        : verifierAvailable
          ? 'checked with claude'
          : 'claude missing';
    const control = hasControlCol ? ` ${controlCell(tr.forward?.checks)} |` : '';
    lines.push(`| ${tr.tool.name} (\`${tr.tool.id}\`) | ${avail} | ${cells.join(' | ')} |${control}`);
  }
  return lines.join('\n');
}

function describeCheckDetail(c) {
  if (c.status === STATUS.PASS) {
    const suffix = c.expectation === 'expected-approximated' ? ' (approximated-pass)' : '';
    if (c.type === 'live') {
      return `${c.detail}${suffix}${c.passRate ? ` (attempts ${c.passRate}${c.flaky ? ', flaky' : ''})` : ''}`;
    }
    return `${c.detail || 'ok'}${suffix}`;
  }
  if (c.status === STATUS.PASS_VIA_FILE_READ) {
    const hits = (c.viaFileRead || []).map((h) => `${h.tool}: ${h.hit} [${h.argsExcerpt || ''}]`).join(' ; ');
    return `${c.detail} — WARNING pass-via-file-read: ${hits}`;
  }
  if (c.status === STATUS.UNEXPECTED_PASS) {
    const reasons = c.expectationReasons?.length ? `converter: ${c.expectationReasons.join(' ; ')}` : '';
    return `observed pass while converter expected whole item unsupported: ${c.detail}${reasons ? ` — ${reasons}` : ''}`;
  }
  if (c.status === STATUS.SOFT_FAIL) {
    const reasons = c.expectationReasons?.length ? `converter: ${c.expectationReasons.join(' ; ')}` : '';
    const obs = c.detail ? `observed: ${c.detail}` : '';
    return [obs, reasons, 'soft finding (expected-approximated failure, not a hard fail)'].filter(Boolean).join(' — ');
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

function countChecks(checks) {
  const counts = {
    pass: 0,
    'approximated-pass': 0,
    fail: 0,
    'expected-unsupported': 0,
    'unexpected-pass': 0,
    'soft-fail': 0,
    'pass-via-file-read': 0,
    'skipped-no-key': 0,
    'tool-missing': 0,
    'control-pass': 0,
    'control-fail': 0,
  };
  for (const c of checks || []) {
    if (c.type === 'control') {
      if (c.status === STATUS.PASS) counts['control-pass'] += 1;
      else if (c.status === STATUS.FAIL) counts['control-fail'] += 1;
      continue;
    }
    if (c.type === 'safety') continue;
    if (c.status === STATUS.PASS && (c.expectation === 'expected-approximated' || c.expectApproximated)) {
      counts['approximated-pass'] += 1;
    }
    if (Object.prototype.hasOwnProperty.call(counts, c.status)) counts[c.status] += 1;
  }
  return counts;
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
  L.push(`- Isolation: repo mounted READ-ONLY at /workspace; each live attempt and negative control runs in a FRESH container containing only that check's converted project at /project (+ MCP stub for live checks) with ephemeral HOME, no /workspace, no source fixture, no other targets, no reports`);
  L.push(`- Reports mount: container \`/reports\`${m.hostReportDir ? ` ← host \`${m.hostReportDir}\`` : ''}`);
  L.push(`- MCP stub: \`${m.mcpStub.embedPath}\` (${m.mcpStub.mode}; mounted read-only in live child containers)`);
  L.push(`- Fixture: \`sandbox/fixtures/source-claude-code\` (copied to container-local temp; sentinels in \`sandbox/fixtures/sentinels.json\`)`);
  L.push(`- Converter flags: --opencode-config supported=${m.converterCapabilities?.opencodeConfigFlag ? 'yes' : 'no'}; applied=${JSON.stringify(m.converterCapabilities?.opencodeConfigApplied ?? [])}${(m.converterCapabilities?.opencodeConfigOmitted ?? []).length ? `; omitted=${JSON.stringify(m.converterCapabilities.opencodeConfigOmitted)}` : ''}`);
  L.push(`- Temp root: \`${m.tempRoot}\`${m.keep ? ' (kept)' : ''}`);
  L.push('');
  L.push(
    'Expectation policy: whole-item `dropped` (or tool has no NaN live wiring / auth-gated) → **expected-unsupported**; whole-item `approximated`/`lossy` → **expected-approximated** (a pass is counted as pass, separately as **approximated-pass**; a fail is a **soft-fail**, a soft finding not a hard fail); field-level lossy diagnostics (a diagnostic with `field`, e.g. frontmatter fields, allowedTools, timeoutMs; legacy message heuristics as fallback for older binaries) do not change the expectation. **unexpected-pass** only remains for whole-item `dropped`/expected-unsupported checks that were observed passing (true under-claim).',
  );
  L.push(
    'Legend: **pass** = observed pass; **approximated-pass** = subset of pass whose expectation was expected-approximated; **expected-unsupported** = check did not pass and converter declared the whole item dropped (or tool limitation); **soft-fail** = expected-approximated check did not pass (soft finding, NOT a hard fail); **unexpected-pass** = expected-unsupported but observed pass (not a failure; flags true under-claim); **pass-via-file-read** = answer matched but preceded by a read/grep/shell call touching the artifact file/sentinel (instructions/rules/agents/skills/commands) or a manual MCP stub/JSON-RPC shell workaround (warning, NOT pass); **FAIL** = hard failure (native/expected-pass check failed, negative control failed, or safety failure); **skipped-no-key** = live check skipped because NAN_API_KEY is unset; **tool-missing** = CLI binary not on PATH.',
  );
  L.push(
    'Matrix cell aggregates all checks of that kind (static sentinel, tool offline introspection, live). Control column aggregates negative-control checks (same prompts in an empty project; any sentinel = FAIL and invalidates that live check). See per-tool tables for detail.',
  );
  L.push('');

  // Counts table
  const forwardChecks = toolsResults.flatMap((tr) => tr.forward?.checks ?? []);
  const reverseChecks = toolsResults.flatMap((tr) => tr.reverse?.checks ?? []);
  const verifierChecks = m.verifierControls ?? [];
  const safetyChecksList = m.safetyChecks ?? [];
  const fc = countChecks(forwardChecks);
  const rc = countChecks(reverseChecks);
  const vc = countChecks(verifierChecks);
  const tc = {};
  for (const k of Object.keys(fc)) tc[k] = (fc[k] || 0) + (rc[k] || 0) + (vc[k] || 0);
  const countCols = ['pass', 'approximated-pass', 'fail', 'expected-unsupported', 'unexpected-pass', 'soft-fail', 'pass-via-file-read', 'skipped-no-key', 'tool-missing', 'control-pass', 'control-fail'];
  L.push('## Check counts');
  L.push('');
  L.push(`| Scope | ${countCols.join(' | ')} |`);
  L.push(`|---|${countCols.map(() => '---').join('|')}|`);
  L.push(`| forward | ${countCols.map((k) => fc[k] || 0).join(' | ')} |`);
  L.push(`| reverse | ${countCols.map((k) => rc[k] || 0).join(' | ')} |`);
  if (verifierChecks.length > 0) L.push(`| verifier | ${countCols.map((k) => vc[k] || 0).join(' | ')} |`);
  L.push(`| total | ${countCols.map((k) => tc[k] || 0).join(' | ')} |`);
  L.push('_approximated-pass is a subset of pass (informational; do not add to totals)._');
  L.push('');

  // Safety
  L.push('## Safety checks');
  L.push('');
  if (safetyChecksList.length === 0) {
    L.push('_No safety checks recorded._');
  } else {
    L.push('| Check | Status | Detail |');
    L.push('|---|---|---|');
    for (const c of safetyChecksList) {
      L.push(`| ${c.id} | ${c.status} | ${String(c.detail || '').replace(/\|/g, '\\|')} |`);
    }
  }
  L.push('');
  if (verifierChecks.length > 0) {
    L.push('## Verifier controls (Claude Code)');
    L.push('');
    L.push('| Check | Status | Detail |');
    L.push('|---|---|---|');
    for (const c of verifierChecks) {
      L.push(`| ${c.id} | ${c.status} | ${String(c.detail || '').replace(/\|/g, '\\|')} |`);
    }
    L.push('');
  }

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
      if (conv?.convertArgsApplied?.length || conv?.convertArgsOmitted?.length) {
        L.push(`  - convert args applied: ${JSON.stringify(conv.convertArgsApplied || [])}${(conv.convertArgsOmitted || []).length ? `; omitted unsupported: ${JSON.stringify(conv.convertArgsOmitted)}` : ''}`);
      }
    }
    if (tr.forward?.checks?.length) {
      L.push('');
      L.push('| Dir | Check | Kind | Type | Expectation | Status | Detail |');
      L.push('|---|---|---|---|---|---|---|');
      for (const c of tr.forward.checks) {
        const expectation =
          c.type === 'control'
            ? 'no sentinel'
            : c.type === 'convert' || c.kind === 'converter'
              ? 'pass'
              : c.expectation || (c.expectUnsupported ? 'expected-unsupported' : 'expected-pass');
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
            const expectation =
              c.type === 'control'
                ? 'no sentinel'
                : c.kind === 'converter'
                  ? 'pass'
                  : c.expectation || (c.expectUnsupported ? 'expected-unsupported' : 'expected-pass');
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
      L.push(`- Type: \`${f.c.type}\`${f.c.kind ? `; Kind: \`${f.c.kind}\`` : ''}${f.c.item ? `; item \`${f.c.item}\`` : ''}`);
      L.push(`- Expected: ${f.c.expected?.join(', ') || 'pass'}`);
      if (f.c.command) L.push(`- Command: \`${f.c.command.replace(/`/g, '\\`')}\``);
      if (f.c.detail) L.push(`- Detail: ${f.c.detail}`);
      if (f.c.passRate) L.push(`- Attempts: ${f.c.passRate}`);
      if (f.c.type !== 'control' && f.c.kind !== 'converter') {
        L.push('- Converter diagnostics for this kind:');
        const diags = relevantDiagnostics(f.suite?.diagnostics, f.c.kind);
        if (diags.length === 0) L.push('  - none (converter reported native support)');
        else for (const d of diags) L.push(`  - \`${d.level}/${d.code}\`${d.item ? ` **[${d.item}]**` : ''}: ${scrub(d.message)}`);
      }
      if (f.c.excerpt) {
        L.push('- Output excerpt (scrubbed):');
        L.push('```text');
        L.push(scrub(truncate(f.c.excerpt, 1200)));
        L.push('```');
      }
      L.push('');
    }
  }

  // Soft findings (expected-approximated checks that did not pass)
  const softFindings = [];
  for (const tr of toolsResults) {
    for (const suite of [tr.forward, tr.reverse]) {
      for (const c of suite?.checks ?? []) {
        if (c.status === STATUS.SOFT_FAIL) softFindings.push({ tool: tr.tool, c, suite });
      }
    }
  }
  L.push('## Soft findings (expected-approximated checks that did not pass; not hard failures)');
  L.push('');
  if (softFindings.length === 0) {
    L.push('_No soft findings._');
  } else {
    L.push('| Tool | Dir | Check | Kind | Type | Detail |');
    L.push('|---|---|---|---|---|---|');
    for (const f of softFindings) {
      const detail = String(describeCheckDetail(f.c)).replace(/\|/g, '\\|').replace(/\n+/g, ' ').slice(0, 480);
      L.push(`| ${f.tool.id} | ${f.c.direction} | ${f.c.id} | ${f.c.kind ?? ''} | ${f.c.type} | ${detail} |`);
    }
  }
  L.push('');

  // Warnings section (pass-via-file-read / unexpected-pass)
  const warnings = [];
  for (const tr of toolsResults) {
    for (const suite of [tr.forward, tr.reverse]) {
      for (const c of suite?.checks ?? []) {
        if (c.status === STATUS.PASS_VIA_FILE_READ || c.status === STATUS.UNEXPECTED_PASS) {
          warnings.push({ tool: tr.tool, c });
        }
      }
    }
  }
  L.push('## Warnings (not pass, not fail)');
  L.push('');
  if (warnings.length === 0) {
    L.push('_No pass-via-file-read warnings and no remaining unexpected-pass entries._');
  } else {
    L.push('| Tool | Dir | Check | Kind | Status | Detail |');
    L.push('|---|---|---|---|---|---|');
    for (const w of warnings) {
      const detail = String(describeCheckDetail(w.c)).replace(/\|/g, '\\|').replace(/\n+/g, ' ').slice(0, 420);
      L.push(`| ${w.tool.id} | ${w.c.direction} | ${w.c.id} | ${w.c.kind ?? ''} | ${w.c.status} | ${detail} |`);
    }
  }
  L.push('');

  // Quality notes (T-5 suffix-only matches)
  const quality = [];
  for (const tr of toolsResults) {
    for (const suite of [tr.forward, tr.reverse]) {
      for (const c of suite?.checks ?? []) {
        const notes = [...(c.qualityNotes ?? [])];
        for (const a of c.attempts ?? []) {
          for (const n of a.qualityNotes ?? []) if (!notes.includes(n)) notes.push(n);
        }
        if (c.suffixMatched) {
          if (!notes.some((n) => n.includes('suffix-only'))) notes.push('suffix-only match (leading HB- prefix missing)');
          quality.push({ tool: tr.tool.id, c, notes });
        }
      }
    }
  }
  L.push('## Quality notes');
  L.push('');
  if (quality.length === 0) {
    L.push('_No suffix-only matches observed._');
  } else {
    L.push(
      'Suffix-only matches are a NaN/gateway prefix-loss quirk (T-5): the unique suffix proved the artifact loaded, but the leading `HB-` was missing from the model output.',
    );
    L.push('');
    L.push('| Tool | Dir | Check | Detail |');
    L.push('|---|---|---|---|');
    for (const q of quality) {
      const note = [...new Set([q.c.detail, ...q.notes].filter(Boolean))].join('; ').replace(/\|/g, '\\|').slice(0, 420);
      L.push(`| ${q.tool} | ${q.c.direction} | ${q.c.id} | ${note} |`);
    }
  }
  L.push('');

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
  fs.mkdirSync(WORK_DIR, { recursive: true });
  TMP_ROOT = fs.mkdtempSync(path.join(WORK_DIR, 'hb-e2e-'));

  REPORT_DIR = process.env.HB_REPORT_DIR ? path.resolve(process.env.HB_REPORT_DIR) : opts.reportDir || path.join(SANDBOX, 'reports', TIMESTAMP);
  try {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
  } catch (err) {
    if (!process.env.HB_REPORT_DIR && !opts.reportDir) {
      REPORT_DIR = path.join(os.tmpdir(), 'hb-reports', TIMESTAMP);
      fs.mkdirSync(REPORT_DIR, { recursive: true });
    } else {
      throw err;
    }
  }
  fs.mkdirSync(path.join(REPORT_DIR, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(REPORT_DIR, 'convert'), { recursive: true });
  fs.mkdirSync(path.join(REPORT_DIR, 'roundtrip'), { recursive: true });

  CLAUDE_TOOL = HARNESSES.tools.find((t) => t.id === 'claude-code');

  await setupHarnessBridge();

  // Copy the current entrypoint into container-local temp (mode 755) so child
  // containers get HB_TRUST_PROJECT / HB_OPENCODE_DENY_TOOLS support without
  // requiring an image rebuild.
  const entrypointSrc = path.join(SANDBOX, 'entrypoint.sh');
  if (fs.existsSync(entrypointSrc)) {
    ENTRYPOINT_LOCAL_PATH = path.join(TMP_ROOT, 'bin', 'hb-entrypoint');
    fs.mkdirSync(path.dirname(ENTRYPOINT_LOCAL_PATH), { recursive: true });
    fs.copyFileSync(entrypointSrc, ENTRYPOINT_LOCAL_PATH);
    fs.chmodSync(ENTRYPOINT_LOCAL_PATH, 0o755);
  }

  // Copy fixtures + MCP stub into container-local temp (repo is read-only).
  SOURCE_FIXTURE_LOCAL = path.join(TMP_ROOT, 'fixtures', 'source-claude-code');
  fs.mkdirSync(path.dirname(SOURCE_FIXTURE_LOCAL), { recursive: true });
  fs.cpSync(SOURCE_FIXTURE, SOURCE_FIXTURE_LOCAL, { recursive: true });
  STUB_MOUNT_DIR = path.join(TMP_ROOT, 'container-mcp');
  STUB_LOCAL_PATH = path.join(STUB_MOUNT_DIR, 'mcp-stub', 'server.mjs');
  fs.mkdirSync(path.dirname(STUB_LOCAL_PATH), { recursive: true });
  fs.copyFileSync(FIXTURE_STUB, STUB_LOCAL_PATH);
  fs.chmodSync(STUB_LOCAL_PATH, 0o755);
  MCP_INFO = {
    embedPath: CONTAINER_STUB,
    sourceDir: SOURCE_FIXTURE_LOCAL,
    mode: 'copied-to-container-temp',
  };
  // Offline introspection commands run in this orchestrator container and
  // reference the MCP stub at /opt/hb-fixtures/mcp-stub/server.mjs. Put a copy
  // there (ephemeral container-local, never the repo); child containers get a
  // fresh read-only bind mount from the container-local temp copy above.
  try {
    fs.mkdirSync(path.dirname(CONTAINER_STUB), { recursive: true });
    fs.copyFileSync(STUB_LOCAL_PATH, CONTAINER_STUB);
    fs.chmodSync(CONTAINER_STUB, 0o755);
  } catch {
    /* offline introspection still works without the file in many cases */
  }

  const cliVersionRes = await runProcess(HB.cmd, [...HB.preArgs, '--version'], { timeoutMs: 15000 });
  const cliVersion = scrub((cliVersionRes.stdout || '').trim()).split('\n')[0] || 'unknown';
  const mode = opts.offlineOnly ? 'offline-only' : opts.liveOnly ? 'live-only' : 'full';
  const claudeInfo = CLAUDE_TOOL ? await detectTool(CLAUDE_TOOL) : { available: false };
  console.log(
    `harness-bridge sandbox e2e: mode=${mode} key=${KEY_PRESENT ? 'present' : 'unset'} tools=${selectedTools.map((t) => t.id).join(',')}`,
  );
  console.log(`cli=${HB.cmd} version=${cliVersion} reports=${REPORT_DIR}${process.env.HB_HOST_REPORT_DIR ? ` (host ${process.env.HB_HOST_REPORT_DIR})` : ''}`);
  console.log(
    `mcp stub=${MCP_INFO.embedPath} (${MCP_INFO.mode}) temp=${TMP_ROOT} workHost=${WORK_HOST} image=${IMAGE} opencode-config-flag=${SUPPORTS_OPENCODE_CONFIG ? 'supported' : 'omitted'}`,
  );

  const safetyChecks = await runSafetyChecks();
  for (const c of safetyChecks) {
    console.log(`[safety] ${c.id} -> ${c.status} (${c.detail})`);
    writeLog('safety', c.id, `${c.detail}\n`);
  }

  // Reverse live checks are verified with Claude Code. When claude-code is not
  // among the selected forward tools, run its negative controls once here so
  // the reverse live checks are still validated (and report them as verifier
  // controls rather than mis-attaching them to another tool's reverse suite).
  let verifierControls = [];
  if (
    opts.reverse &&
    !opts.offlineOnly &&
    KEY_PRESENT &&
    CLAUDE_TOOL &&
    claudeInfo.available &&
    !selectedTools.some((t) => t.id === CLAUDE_TOOL.id)
  ) {
    const vc = await ensureControls(CLAUDE_TOOL, claudeInfo, opts);
    verifierControls = vc.checks;
    console.log(
      `[claude-code] verifier controls: pass=${verifierControls.filter((c) => c.status === STATUS.PASS).length} fail=${verifierControls.filter((c) => c.status === STATUS.FAIL).length}`,
    );
  }

  const toolsResults = [];
  for (const toolEntry of selectedTools) {
    const toolInfo = await detectTool(toolEntry);
    console.log(`\n[${toolEntry.id}] binary=${toolInfo.available ? toolInfo.binary : 'MISSING'}`);
    const forward = await runForwardSuite(toolEntry, toolInfo, TMP_ROOT, MCP_INFO, {});
    const failCount = forward.checks.filter((c) => c.status === STATUS.FAIL).length;
    console.log(
      `[${toolEntry.id}] forward: conversion=${forward.conversion?.ok ? 'ok' : 'FAIL'} checks=${forward.checks.length} fail=${failCount} ` +
        `pass=${forward.checks.filter((c) => c.status === STATUS.PASS).length} ` +
        `approximated-pass=${forward.checks.filter((c) => c.status === STATUS.PASS && c.expectation === 'expected-approximated').length} ` +
        `expected-unsupported=${forward.checks.filter((c) => c.status === STATUS.EXPECTED_UNSUPPORTED).length} ` +
        `soft-fail=${forward.checks.filter((c) => c.status === STATUS.SOFT_FAIL).length} ` +
        `unexpected-pass=${forward.checks.filter((c) => c.status === STATUS.UNEXPECTED_PASS).length} ` +
        `pass-via-file-read=${forward.checks.filter((c) => c.status === STATUS.PASS_VIA_FILE_READ).length} ` +
        `control-pass=${forward.checks.filter((c) => c.type === 'control' && c.status === STATUS.PASS).length} ` +
        `control-fail=${forward.checks.filter((c) => c.type === 'control' && c.status === STATUS.FAIL).length} ` +
        `skipped-no-key=${forward.checks.filter((c) => c.status === STATUS.SKIPPED_NO_KEY).length} ` +
        `tool-missing=${forward.checks.filter((c) => c.status === STATUS.TOOL_MISSING).length}`,
    );
    let reverse = null;
    if (opts.reverse) {
      reverse = await runReverseSuite(toolEntry, forward, TMP_ROOT, {});
      const rFail = (reverse.checks ?? []).filter((c) => c.status === STATUS.FAIL).length;
      console.log(
        `[${toolEntry.id}] reverse: ${reverse.skipped ? `skipped (${reverse.skipped})` : `checks=${reverse.checks.length} fail=${rFail} pass=${reverse.checks.filter((c) => c.status === STATUS.PASS).length} approximated-pass=${reverse.checks.filter((c) => c.status === STATUS.PASS && c.expectation === 'expected-approximated').length} expected-unsupported=${reverse.checks.filter((c) => c.status === STATUS.EXPECTED_UNSUPPORTED).length} soft-fail=${reverse.checks.filter((c) => c.status === STATUS.SOFT_FAIL).length} unexpected-pass=${reverse.checks.filter((c) => c.status === STATUS.UNEXPECTED_PASS).length} pass-via-file-read=${reverse.checks.filter((c) => c.status === STATUS.PASS_VIA_FILE_READ).length}`}`,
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
    tempRoot: TMP_ROOT,
    workHost: WORK_HOST,
    reportDir: REPORT_DIR,
    hostReportDir: process.env.HB_HOST_REPORT_DIR || null,
    selectedTools: selectedTools.map((t) => t.id),
    mcpStub: MCP_INFO,
    claudeAvailable: Boolean(claudeInfo.available),
    claudeBinary: claudeInfo.binary || null,
    durationMs: Date.now() - startedAt,
    fixtures: 'sandbox/fixtures/source-claude-code',
    isolation: {
      repoMount: 'read-only (/workspace)',
      liveChildContainerPerAttempt: true,
      childMounts: ['/project (check copy)', '/opt/hb-fixtures (mcp-stub, live checks only)'],
      childHasWorkspace: false,
      childHasSourceFixture: false,
      childHasReports: false,
      ephemeralHome: true,
    },
    converterCapabilities: {
      opencodeConfigFlag: SUPPORTS_OPENCODE_CONFIG,
      opencodeConfigRequested: opts.opencodeConfig || null,
    },
    expectationPolicy: {
      dropped: 'expected-unsupported',
      approximatedOrLossy: 'expected-approximated (pass=approximated-pass, fail=soft-fail)',
      fieldLevel: 'ignored via diagnostic.field (message heuristics fallback for older binaries)',
    },
    verifierControls,
    safetyChecks,
  };
  {
    const opencodeResult = toolsResults.find((t) => t.tool.id === 'opencode');
    const fwdConv = opencodeResult?.forward?.conversion;
    meta.converterCapabilities.opencodeConfigApplied = fwdConv?.convertArgsApplied ?? [];
    meta.converterCapabilities.opencodeConfigOmitted = fwdConv?.convertArgsOmitted ?? [];
  }

  const results = buildResults(toolsResults, meta);
  const scrubResults = JSON.parse(scrub(JSON.stringify(results, null, 2)));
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
  const allChecks = [
    ...toolsResults.flatMap((tr) => [...(tr.forward?.checks ?? []), ...(tr.reverse?.checks ?? [])]),
    ...verifierControls,
  ];
  const controlChecks = allChecks.filter((c) => c.type === 'control');
  const nonControl = allChecks.filter((c) => c.type !== 'control');
  const totals = {};
  for (const c of nonControl) totals[c.status] = (totals[c.status] || 0) + 1;
  const approxPassTotal = nonControl.filter((c) => c.status === STATUS.PASS && c.expectation === 'expected-approximated').length;
  const controlPass = controlChecks.filter((c) => c.status === STATUS.PASS).length;
  const controlFail = controlChecks.filter((c) => c.status === STATUS.FAIL).length;
  console.log('\n=== Summary ===');
  console.log(
    `checks: ${nonControl.length} non-control — ` +
      Object.entries(totals).map(([k, v]) => `${k}=${v}`).join(' ') +
      ` approximated-pass=${approxPassTotal} ; controls: ${controlChecks.length} — pass=${controlPass} fail=${controlFail}`,
  );
  console.log(summary.split('\n').slice(0, 40).join('\n'));
  console.log(`\nReport: ${path.join(REPORT_DIR, 'summary.md')}`);
  console.log(`Results: ${path.join(REPORT_DIR, 'results.json')}`);
  if (opts.keep) console.log(`Temp dirs kept: ${TMP_ROOT}${WORK_HOST !== TMP_ROOT ? ` (host work dir: ${WORK_HOST})` : ''}`);
  else {
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  const anyFail = allChecks.some((c) => c.status === STATUS.FAIL) || safetyChecks.some((c) => c.status === STATUS.FAIL);
  process.exit(anyFail ? 1 : 0);
}

main().catch((err) => {
  console.error('run-tests: fatal:', scrub(err?.stack || err?.message || String(err)));
  process.exit(1);
});
