#!/usr/bin/env node
/**
 * Cheap static consistency test for the sandbox fixture + harness contract.
 * No tools, no network, no harness-bridge binary required.
 * Usage: node sandbox/tests/contract.test.mjs
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX = path.resolve(HERE, '..');
const FIXTURES = path.join(SANDBOX, 'fixtures');
const SOURCE = path.join(FIXTURES, 'source-claude-code');

const ADAPTER_IDS = new Set([
  'claude-code', 'opencode', 'codex', 'gemini-cli', 'copilot', 'cursor', 'grok',
  'windsurf', 'cline', 'kiro', 'roo-code', 'zed', 'aider', 'agents-md',
]);

let failures = 0;
let checks = 0;
function check(name, cond, detail = '') {
  checks += 1;
  if (cond) console.log(`ok - ${name}`);
  else {
    failures += 1;
    console.log(`not ok - ${name}${detail ? ` (${detail})` : ''}`);
  }
}

const doc = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'sentinels.json'), 'utf8'));
const S = doc.sentinels;

// 1. Sentinel format + uniqueness
const tokens = Object.entries(S).filter(([, v]) => v.token);
const tokenValues = tokens.map(([, v]) => v.token);
check('sentinel tokens are unique', new Set(tokenValues).size === tokenValues.length);
for (const [key, v] of tokens) {
  check(`sentinel ${key} format HB-...-<8 hex>`, /^HB-[A-Z-]+-[0-9a-f]{8}$/.test(v.token), v.token);
}

// 2. Every sentinel token lives in its source file inside the fixture (MCP token in stub).
for (const [key, v] of tokens) {
  let text;
  if (key === 'mcp') {
    text = fs.readFileSync(path.join(FIXTURES, 'mcp-stub', 'server.mjs'), 'utf8');
  } else if (key === 'hook') {
    text = fs.readFileSync(path.join(SOURCE, v.source), 'utf8');
  } else {
    text = fs.readFileSync(path.join(SOURCE, v.source), 'utf8');
  }
  check(`source contains ${key} token`, text.includes(v.token), `${v.source} missing ${v.token}`);
}

// 3. Fixture shape required by the task
check('CLAUDE.md exists', fs.existsSync(path.join(SOURCE, 'CLAUDE.md')));
check('always rule exists', fs.existsSync(path.join(SOURCE, '.claude/rules/sentinel-always.md')));
check('glob rule exists', fs.existsSync(path.join(SOURCE, '.claude/rules/sentinel-glob.md')));
check('src/app.py exists', fs.existsSync(path.join(SOURCE, 'src/app.py')));
check('sentinel skill exists', fs.existsSync(path.join(SOURCE, '.claude/skills/hb-sentinel-skill/SKILL.md')));
check('sentinel skill supporting file exists', fs.existsSync(path.join(SOURCE, '.claude/skills/hb-sentinel-skill/references/notes.md')));
check('command hb-echo exists', fs.existsSync(path.join(SOURCE, '.claude/commands/hb-echo.md')));
check('agent hb-auditor exists', fs.existsSync(path.join(SOURCE, '.claude/agents/hb-auditor.md')));
check('MCP stub server exists', fs.existsSync(path.join(FIXTURES, 'mcp-stub/server.mjs')));
check('MCP stub reference path matches sentinels.json', (() => {
  const mcp = JSON.parse(fs.readFileSync(path.join(SOURCE, '.mcp.json'), 'utf8'));
  const srv = mcp.mcpServers?.['hb-stub'];
  return srv && srv.args?.[0] === doc.mcpStub.inContainerScript;
})());

const skillText = fs.readFileSync(path.join(SOURCE, '.claude/skills/hb-sentinel-skill/SKILL.md'), 'utf8');
check('skill description mentions "sentinel skill"', /description:.*sentinel skill/i.test(skillText));
const cmdText = fs.readFileSync(path.join(SOURCE, '.claude/commands/hb-echo.md'), 'utf8');
check('command uses $ARGUMENTS', cmdText.includes('$ARGUMENTS'));
const globRule = fs.readFileSync(path.join(SOURCE, '.claude/rules/sentinel-glob.md'), 'utf8');
check('glob rule paths includes src/**/*.py', /paths:\s*\n\s*-\s*["']?src\/\*\*\/\*\.py/.test(globRule));
const settings = JSON.parse(fs.readFileSync(path.join(SOURCE, '.claude/settings.json'), 'utf8'));
check('settings has PreToolUse hook', Array.isArray(settings.hooks?.PreToolUse));
check('settings hook command appends hook sentinel log', JSON.stringify(settings.hooks.PreToolUse).includes(S.hook.token));
const perms = settings.permissions ?? {};
check('settings has allow/ask/deny permission rules', perms.allow?.length > 0 && perms.ask?.length > 0 && perms.deny?.length > 0);

// 4. harnesses.json contract
const cfg = JSON.parse(fs.readFileSync(path.join(HERE, 'harnesses.json'), 'utf8'));
const seen = new Set();
for (const tool of cfg.tools) {
  check(`tool ${tool.id} is a known harness-bridge adapter id`, ADAPTER_IDS.has(tool.id));
  check(`tool ${tool.id} id unique`, !seen.has(tool.id));
  seen.add(tool.id);
  check(`tool ${tool.id} has bins`, Array.isArray(tool.bins) && tool.bins.length > 0);
  check(`tool ${tool.id} liveSupported boolean`, typeof tool.liveSupported === 'boolean');
  if (tool.liveSupported) {
    const argv = tool.live?.argv ?? [];
    check(`tool ${tool.id} live argv contains {bin}`, argv.includes('{bin}'));
    check(`tool ${tool.id} live argv contains {prompt}`, argv.some((a) => String(a).includes('{prompt}')));
  } else {
    check(`tool ${tool.id} offline-only has reason`, typeof tool.liveUnsupportedReason === 'string' && tool.liveUnsupportedReason.length > 0);
  }
  for (const o of tool.offline ?? []) {
    check(`tool ${tool.id} offline ${o.id} uses {bin}`, (o.argv ?? []).includes('{bin}'));
    check(`tool ${tool.id} offline ${o.id} has match`, typeof o.match === 'string' && o.match.length > 0);
    check(`tool ${tool.id} offline ${o.id} kind valid`, ['instructions','rules','skills','commands','agents','mcp','hooks','permissions'].includes(o.kind));
    check(`tool ${tool.id} offline ${o.id} item defined`, typeof o.item === 'string' && o.item.length > 0);
  }
}
const liveIds = cfg.tools.filter((t) => t.liveSupported).map((t) => t.id);
for (const id of ['claude-code', 'opencode', 'codex', 'copilot', 'cline', 'grok', 'aider']) {
  check(`live-capable tool ${id} configured`, liveIds.includes(id));
}
check('prompts cover all live check keys', ['instructions','rules.always','rules.glob','skills','skills.notes','commands','agents','mcp','hooks'].every((k) => typeof cfg.defaults.prompts[k] === 'string'));

// 5. MCP stub is dependency-free (only node: imports / no bare imports)
const stub = fs.readFileSync(path.join(FIXTURES, 'mcp-stub/server.mjs'), 'utf8');
const imports = [...stub.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
check('MCP stub has only node: builtin imports', imports.every((i) => i.startsWith('node:')), imports.join(','));

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: contract test (${checks} assertions, ${failures} failure(s))`);
process.exit(failures === 0 ? 0 : 1);
