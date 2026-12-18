#!/usr/bin/env bash
# Scripted JSON-RPC exchange against the dependency-free MCP stdio stub.
# Usage: sandbox/tests/mcp-stub.test.sh [path/to/server.mjs]
# Exits 0 when every assertion passes, non-zero otherwise.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER="${1:-$HERE/../fixtures/mcp-stub/server.mjs}"
SENTINEL="HB-MCP-3f7a1c52"

if [ ! -f "$SERVER" ]; then
  echo "FAIL: MCP stub server not found at $SERVER" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "FAIL: node is required to run the MCP stdio stub" >&2
  exit 1
fi

HB_MCP_STUB="$SERVER" HB_MCP_SENTINEL="$SENTINEL" node --input-type=module <<'EOF'
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const server = process.env.HB_MCP_STUB;
const SENTINEL = process.env.HB_MCP_SENTINEL;
const sentinels = JSON.parse(fs.readFileSync(path.join(path.dirname(server), '..', 'sentinels.json'), 'utf8'));
const launchToken = sentinels.mcpStub.launchToken;
const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-mcp-stub-test-')), 'server.log');

const child = spawn(process.execPath, [server], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, HB_MCP_STUB_LOG: logFile, HB_MCP_LAUNCH_TOKEN: launchToken },
});
let stderr = '';
child.stderr.on('data', (d) => { stderr += d.toString(); });
child.on('error', (err) => { console.error('spawn error:', err.message); process.exit(1); });

let buf = '';
const pending = new Map();
let nextId = 1;
const notifications = [];

child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) {
      console.error('FAIL: server wrote non-JSON line:', line);
      process.exit(1);
    }
    const key = msg.id === undefined ? undefined : msg.id;
    if (key !== undefined && pending.has(key)) {
      pending.get(key)(msg);
      pending.delete(key);
    } else {
      notifications.push(msg);
    }
  }
});

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`ok - ${name}`);
  } else {
    failures += 1;
    console.log(`not ok - ${name}${detail ? ` (${detail})` : ''}`);
  }
}

function request(method, params, id = nextId++) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 5000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    const msg = { jsonrpc: '2.0', id, method };
    if (params !== undefined) msg.params = params;
    child.stdin.write(JSON.stringify(msg) + '\n');
  });
}

function notify(method, params) {
  const msg = { jsonrpc: '2.0', method };
  if (params !== undefined) msg.params = params;
  child.stdin.write(JSON.stringify(msg) + '\n');
}

try {
  // 1. initialize
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'hb-mcp-stub-test', version: '1.0.0' },
  });
  check('initialize returns 2025-06-18 protocol', init.result?.protocolVersion === '2025-06-18', JSON.stringify(init));
  check('serverInfo.name is hb-stub', init.result?.serverInfo?.name === 'hb-stub', JSON.stringify(init));
  check('capabilities.tools advertised', Boolean(init.result?.capabilities?.tools), JSON.stringify(init));

  // 2. initialized notification must not produce a response
  notify('notifications/initialized', {});
  await new Promise((r) => setTimeout(r, 100));
  check('notification produces no response', notifications.length === 0 && pending.size === 0, JSON.stringify(notifications));

  // 3. ping
  const ping = await request('ping');
  check('ping returns empty result', ping.result && typeof ping.result === 'object', JSON.stringify(ping));

  // 4. tools/list
  const list = await request('tools/list');
  const tools = list.result?.tools ?? [];
  const tool = tools.find((t) => t.name === 'hb_sentinel');
  check('tools/list exposes hb_sentinel', Boolean(tool), JSON.stringify(list));
  check('hb_sentinel has inputSchema object', tool?.inputSchema?.type === 'object', JSON.stringify(tool));
  check('hb_sentinel description mentions MCP sentinel', /sentinel/i.test(tool?.description ?? ''), JSON.stringify(tool));

  // 5. tools/call hb_sentinel
  const call = await request('tools/call', { name: 'hb_sentinel', arguments: {} });
  const textBlocks = (call.result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text);
  check('tools/call hb_sentinel returns sentinel', textBlocks.some((t) => t.includes(SENTINEL)), JSON.stringify(call));
  check('tools/call hb_sentinel isError=false', call.result?.isError === false, JSON.stringify(call));

  // 6. unknown tool -> isError content (not protocol error)
  const badTool = await request('tools/call', { name: 'does_not_exist', arguments: {} });
  check('unknown tool sets isError=true', badTool.result?.isError === true, JSON.stringify(badTool));

  // 7. unknown method -> -32601
  const badMethod = await request('no/such/method');
  check('unknown method returns -32601', badMethod.error?.code === -32601, JSON.stringify(badMethod));

  // 8. malformed JSON -> -32700
  const parseErrPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for parse error')), 5000);
    pending.set(null, (msg) => { clearTimeout(timer); resolve(msg); });
  });
  child.stdin.write('{not json\n');
  const parseErr = await parseErrPromise;
  check('malformed JSON returns -32700', parseErr.error?.code === -32700, JSON.stringify(parseErr));

  // 9. server logged requests when HB_MCP_STUB_LOG is set
  await new Promise((r) => setTimeout(r, 50));
  const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  check('HB_MCP_STUB_LOG recorded tools/list', logText.includes('tools/list'), logText);
  const callLines = logText.split('\n').filter((l) => /request tools\/call\b/.test(l) && l.includes('name=hb_sentinel'));
  check(
    'HB_MCP_STUB_LOG tools/call records launch token present',
    callLines.some((l) => l.includes('HB_MCP_LAUNCH_TOKEN=present')),
    logText,
  );
} catch (err) {
  failures += 1;
  console.log(`not ok - exception: ${err.message}`);
  if (stderr.trim()) console.log('server stderr:', stderr.trim());
} finally {
  try { child.stdin.end(); } catch {}
  await new Promise((r) => setTimeout(r, 100));
  if (!child.killed) child.kill('SIGKILL');
}

console.log(failures === 0 ? 'PASS: mcp-stub protocol exchange' : `FAIL: ${failures} assertion(s) failed`);
process.exit(failures === 0 ? 0 : 1);
EOF
