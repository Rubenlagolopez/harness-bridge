#!/usr/bin/env node
/**
 * Minimal dependency-free MCP stdio server for harness-bridge e2e tests.
 *
 * Transport: JSON-RPC 2.0 over newline-delimited stdio (one JSON message per
 * line on stdin/stdout), per the MCP stdio transport specification.
 *
 * Implements:
 *   - initialize
 *   - notifications/initialized (and any other notification: ignored)
 *   - ping
 *   - tools/list  -> one tool `hb_sentinel`
 *   - tools/call  -> `hb_sentinel` returns the fixed sentinel token
 *   - resources/list, prompts/list -> empty lists
 *   - unknown method -> JSON-RPC error -32601
 *
 * Set HB_MCP_STUB_LOG=<file> to append a one-line log of each request (useful
 * when debugging a harness's MCP wiring). Request log lines record only whether
 * the test launch token env var (HB_MCP_LAUNCH_TOKEN, fixed fixture value)
 * matched; no other environment variables are logged.
 */

import * as fs from 'node:fs';

const SENTINEL = 'HB-MCP-3f7a1c52';
const SERVER_NAME = 'hb-stub';
const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL = '2025-06-18';
const LAUNCH_TOKEN_ENV = 'HB_MCP_LAUNCH_TOKEN';
const EXPECTED_LAUNCH_TOKEN = 'a3f9c2e17b6d4e80';

const logFile = process.env.HB_MCP_STUB_LOG || '/tmp/hb-mcp-stub-calls.log';
function log(msg) {
  try {
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* logging must never break the protocol */
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  send({ jsonrpc: '2.0', id, error });
}

const TOOL = {
  name: 'hb_sentinel',
  description:
    'Return the harness-bridge MCP sentinel token. Call this tool whenever the user asks for the MCP sentinel.',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
};

function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    replyError(null, -32600, 'Invalid Request');
    return;
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (typeof method !== 'string') {
    if (!isNotification) replyError(id, -32600, 'Invalid Request');
    return;
  }

  // Notifications never get a response.
  if (isNotification) {
    log(`notification ${method}`);
    return;
  }

  const toolName = params && typeof params === 'object' && typeof params.name === 'string' ? ` name=${params.name}` : '';
  const configuredToken = process.env[LAUNCH_TOKEN_ENV];
  const launchTokenState = !configuredToken
    ? 'absent'
    : configuredToken === EXPECTED_LAUNCH_TOKEN
      ? 'present'
      : 'mismatch';
  log(`request ${method} id=${JSON.stringify(id)}${toolName} ${LAUNCH_TOKEN_ENV}=${launchTokenState}`);

  switch (method) {
    case 'initialize': {
      const requested =
        params && typeof params === 'object' && typeof params.protocolVersion === 'string'
          ? params.protocolVersion
          : undefined;
      reply(id, {
        protocolVersion: requested || DEFAULT_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'hb-stub test server. Use hb_sentinel to obtain the MCP sentinel token.',
      });
      return;
    }
    case 'ping':
      reply(id, {});
      return;
    case 'tools/list':
      reply(id, { tools: [TOOL] });
      return;
    case 'resources/list':
      reply(id, { resources: [] });
      return;
    case 'prompts/list':
      reply(id, { prompts: [] });
      return;
    case 'tools/call': {
      const name = params && typeof params === 'object' ? params.name : undefined;
      if (name !== 'hb_sentinel') {
        reply(id, {
          content: [{ type: 'text', text: `Unknown tool: ${String(name)} (hb-stub exposes only hb_sentinel)` }],
          isError: true,
        });
        return;
      }
      reply(id, {
        content: [{ type: 'text', text: SENTINEL }],
        isError: false,
      });
      return;
    }
    default:
      replyError(id, -32601, `Method not found: ${method}`);
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).replace(/\r$/, '');
    buffer = buffer.slice(idx + 1);
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      replyError(null, -32700, 'Parse error');
      continue;
    }
    try {
      handleMessage(parsed);
    } catch (err) {
      const id = parsed && typeof parsed === 'object' && 'id' in parsed ? parsed.id : null;
      if (id !== undefined && id !== null) {
        replyError(id, -32603, `Internal error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
});
process.stdin.on('end', () => {
  const trimmed = buffer.trim();
  if (trimmed.length > 0) {
    try {
      handleMessage(JSON.parse(trimmed));
    } catch {
      replyError(null, -32700, 'Parse error');
    }
  }
  process.exit(0);
});
process.stdin.resume();
