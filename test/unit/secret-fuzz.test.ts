/**
 * Random configurations of every harness with a different secret in every place
 * that can hold one, converted to every target in every mode, in place and next
 * to files the user already has.  What must hold:
 *
 *  (a) no secret is ever printed;
 *  (b) with `env` and `strip` a secret is only written from the places the
 *      README names (command lines, addresses, commands, text), and reported;
 *  (c) without `--force` no secret disappears from the disk, unless the same
 *      field of the same server takes the value of the source, which is reported.
 *
 * The seed is fixed; `HB_FUZZ=500 HB_FUZZ_SEED=2` looks further.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify as stringifyToml } from 'smol-toml';
import { stringify as stringifyYaml } from 'yaml';
import { HARNESS_IDS, type HarnessId } from '../../src/index.js';
import { listFilesRel, makeTempDir, removeDir } from '../helpers.js';

const ROUNDS = Number(process.env.HB_FUZZ ?? 10);
const SEED = Number(process.env.HB_FUZZ_SEED ?? 1);

let state = 0;
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (p: number): boolean => random() < p;
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;

/** `field`: has a name of its own, so a mode can rewrite it.  `text`: inside a command, an address or prose. */
type Kind = 'field' | 'text' | 'comment';
interface Secret {
  value: string;
  place: string;
  kind: Kind;
}
let secrets: Secret[] = [];
const secret = (place: string, kind: Kind = 'field'): string => {
  const value = `snt${secrets.length}k${Math.floor(random() * 1e8).toString(36)}q7Zx9${secrets.length}w`;
  secrets.push({ value, place, kind });
  return value;
};

const SCHEMES = ['https', 'postgres', 'mongodb+srv', 'postgresql+psycopg', 'redis-sentinel', 'svn+ssh', 'h2.tcp'];
const addressWithPassword = (place: string): string => `${pick(SCHEMES)}://user:${secret(`${place}: password in an address`, 'text')}@db.example/x`;
const shell = (place: string): string =>
  pick([
    () => `curl -H "Authorization: Bearer ${secret(`${place}: Bearer`, 'text')}" https://x.example`,
    () => `API_TOKEN=${secret(`${place}: assignment`, 'text')} ./run.sh`,
    () => `./run.sh --api-key ${secret(`${place}: option`, 'text')}`,
    () => `./run.sh --password=${secret(`${place}: option with =`, 'text')}`,
    () => `psql ${addressWithPassword(place)}`,
    () => `curl 'https://x.example/hook?token=${secret(`${place}: parameter`, 'text')}'`,
  ])();
const prose = (place: string): string => pick(['Be nice.', `Call it with \`${shell(place)}\`.`, `The database is ${addressWithPassword(place)}.`]);

interface Names {
  env: string;
  headers: string;
  /** Field with a secret name that no harness documents. */
  extra?: boolean;
  /** `command` holds the arguments too (OpenCode). */
  joined?: boolean;
  type?: (remote: boolean) => object;
}
const values = (place: string): Record<string, string> => ({
  ...(chance(0.7) ? { API_KEY: secret(`${place}.API_KEY`) } : {}),
  ...(chance(0.5) ? { DB_PW: secret(`${place}.DB_PW`) } : {}),
  ...(chance(0.3) ? { DATABASE: `mongodb+srv://u:${secret(`${place}.DATABASE`)}@h.example/x` } : {}),
  ...(chance(0.3) ? { REF: '${API_KEY}' } : {}),
  DEBUG: '1',
});
const server = (place: string, names: Names): Record<string, unknown> => {
  const remote = chance(0.4);
  const args = [
    ...(chance(0.3) ? ['--token', secret(`${place}.args: option`, 'text')] : []),
    ...(chance(0.2) ? [`--api-key=${secret(`${place}.args: option with =`, 'text')}`] : []),
    ...(chance(0.3) ? [addressWithPassword(`${place}.args`)] : []),
    ...(chance(0.2) ? ['${API_KEY}'] : []),
  ];
  const extra = names.extra !== false && chance(0.3) ? { 'api-key': secret(`${place}.api-key`) } : {};
  if (remote) {
    const url = pick(['https://x.example/mcp', `https://x.example/mcp?api_key=${secret(`${place}.url: parameter`, 'text')}`, `https://u:${secret(`${place}.url: password`, 'text')}@x.example/mcp`]);
    return { ...names.type?.(true), url, [names.headers]: { ...(chance(0.7) ? { Authorization: `Bearer ${secret(`${place}.Authorization`)}` } : {}), ...(chance(0.4) ? { 'X-Mine': secret(`${place}.X-Mine`) } : {}) }, ...extra };
  }
  const command = pick(['node', 'npx', 'uvx']);
  return { ...names.type?.(false), ...(names.joined ? { command: [command, ...args] } : { command, args }), [names.env]: values(`${place}.${names.env}`), ...extra };
};
const servers = (place: string, names: Names): Record<string, unknown> =>
  Object.fromEntries(['alpha', 'beta', 'gamma'].filter(() => chance(0.6)).map((name) => [name, server(`${place}.${name}`, names)]));

const json = (value: unknown, comments = true): string => {
  let text = JSON.stringify(value, null, 2);
  if (comments && chance(0.4)) text = text.replace('{\n', `{\n  // ${pick([`"DB_PW": "${secret('a comment', 'comment')}"`, `old: ${addressWithPassword('a comment')}`, `TOKEN=${secret('a comment', 'comment')}`])}\n`);
  return text + '\n';
};
const hashComment = (): string => (chance(0.4) ? `# ${pick([`token = "${secret('a comment', 'comment')}"`, `old: ${addressWithPassword('a comment')}`])}\n` : '');
const markdown = (place: string, data: object): string => `---\n${stringifyYaml(data)}---\n${prose(place)}\n`;
const ENV = { env: 'env', headers: 'headers' };

const claudeHooks = (place: string): object => ({
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: shell(`${place} hook`) }] }],
  ...(chance(0.5) ? { Stop: [{ hooks: [{ type: 'http', url: `https://x.example/?token=${secret(`${place} hook url`, 'text')}`, headers: { Authorization: `Bearer ${secret(`${place} hook header`)}` } }] }] } : {}),
});

/** Files of a harness; `strict`: files that cannot have comments. */
const FILES: Record<HarnessId, () => Record<string, string>> = {
  'claude-code': () => ({
    '.mcp.json': json({ mcpServers: servers('claude .mcp.json', { ...ENV, type: (remote) => ({ type: remote ? 'http' : 'stdio' }) }) }, false),
    '.claude/settings.json': json(
      { env: values('claude settings.env'), statusLine: { type: 'command', command: shell('claude statusLine') }, permissions: { allow: ['Read', `Bash(${shell('claude permission').replace(/[()]/g, '')})`], deny: [`Bash(${shell('claude deny rule').replace(/[()]/g, '')} *)`] }, hooks: claudeHooks('claude') },
      false,
    ),
    'CLAUDE.md': `${prose('CLAUDE.md')}\n`,
    '.claude/agents/a.md': markdown('claude agent', { name: 'a', description: 'd', mcpServers: servers('claude agent', ENV) }),
    '.claude/commands/c.md': `${prose('claude command')}\n!\`${shell('claude command')}\`\n`,
    '.claude/skills/s/SKILL.md': markdown('claude skill', { name: 's', description: 'd' }),
    '.claude/skills/s/run.sh': `#!/bin/sh\nexport API_TOKEN=${secret('a script of a skill', 'text')}\n`,
  }),
  opencode: () => ({
    'opencode.jsonc': json({
      mcp: servers('opencode mcp', { env: 'environment', headers: 'headers', joined: true, extra: false, type: (remote) => ({ type: remote ? 'remote' : 'local' }) }),
      provider: { x: { options: { apiKey: secret('opencode provider apiKey') } } },
      permission: { bash: { [`${shell('opencode permission')} *`]: 'deny' } },
    }),
    'AGENTS.md': `${prose('AGENTS.md')}\n`,
  }),
  codex: () => ({
    '.codex/config.toml':
      hashComment() +
      stringifyToml({
        model: 'x',
        mcp_servers: Object.fromEntries(Object.entries(servers('codex', { env: 'env', headers: 'http_headers' })).map(([name, value]) => [name, { ...(value as object), ...('url' in (value as object) && chance(0.4) ? { env_http_headers: { 'X-From-Env': 'NAME_OF_A_VARIABLE' } } : {}) }])),
      }),
    '.codex/hooks.json': json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: shell('codex hook') }] }] } }, false),
    'AGENTS.md': `${prose('AGENTS.md')}\n`,
  }),
  'gemini-cli': () => ({
    '.gemini/settings.json': json({ mcpServers: servers('gemini', ENV), telemetry: { apiKey: secret('gemini settings apiKey') }, hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: shell('gemini hook') }] }] } }),
    'GEMINI.md': `${prose('GEMINI.md')}\n`,
    '.gemini/commands/c.toml': `prompt = ${JSON.stringify(prose('gemini command'))}\n`,
  }),
  copilot: () => ({
    '.mcp.json': json({ mcpServers: servers('copilot .mcp.json', { ...ENV, type: (remote) => ({ type: remote ? 'http' : 'stdio', tools: ['*'] }) }) }),
    '.github/hooks/h.json': json({ version: 1, hooks: { sessionStart: [{ type: 'command', bash: shell('copilot hook'), env: values('copilot hook.env') }, { type: 'command', exec: 'node', args: ['x.js', '--token', secret('copilot exec hook', 'text')] }] } }),
    '.github/agents/a.agent.md': markdown('copilot agent', { name: 'a', description: 'd', 'mcp-servers': servers('copilot agent', { ...ENV, type: (remote) => ({ type: remote ? 'http' : 'stdio', tools: ['*'] }) }) }),
    '.github/copilot-instructions.md': `${prose('copilot instructions')}\n`,
  }),
  cursor: () => ({
    '.cursor/mcp.json': json({ mcpServers: servers('cursor', ENV) }),
    '.cursor/hooks.json': json({ version: 1, hooks: { stop: [{ type: 'command', command: shell('cursor hook') }] } }),
    '.cursor/rules/r.mdc': markdown('cursor rule', { alwaysApply: true }),
    '.cursor/permissions.json': json({ terminalAllowlist: ['git', shell('cursor allow list')] }),
  }),
  grok: () => ({
    '.grok/config.toml': hashComment() + stringifyToml({ mcp_servers: servers('grok', ENV), permission: { deny: [`Bash(${shell('grok permission').replace(/[()]/g, '')} *)`] } }),
    '.grok/hooks/h.json': json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: shell('grok hook') }] }] } }),
  }),
  windsurf: () => ({
    '.devin/mcp_config.json': json({ mcpServers: servers('devin', ENV) }),
    '.devin/config.json': json({ permissions: { deny: [`Exec(${shell('devin permission').replace(/[()]/g, '')})`] } }),
    '.devin/hooks.v1.json': json({ Stop: [{ hooks: [{ type: 'command', command: shell('devin hook') }] }] }),
  }),
  cline: () => ({ '.cline/rules/r.md': `${prose('cline rule')}\n`, '.cline/hooks/PreToolUse': `#!/bin/sh\n${shell('cline hook')}\n`, '.cline/skills/s/SKILL.md': markdown('cline skill', { name: 's', description: 'd', 'api-key': secret('cline skill api-key') }) }),
  kiro: () => ({
    '.kiro/settings/mcp.json': json({ mcpServers: servers('kiro', ENV) }),
    '.kiro/hooks/h.json': json({ version: 'v1', hooks: [{ name: 'n', trigger: 'PreToolUse', action: { type: 'command', command: shell('kiro hook') } }] }),
    '.kiro/agents/a.json': json({ name: 'a', description: 'd', prompt: prose('kiro agent'), mcpServers: servers('kiro agent', ENV) }),
  }),
  'roo-code': () => ({ '.roo/mcp.json': json({ mcpServers: servers('roo', ENV) }), '.roomodes': hashComment() + stringifyYaml({ customModes: [{ slug: 'm', name: 'M', roleDefinition: prose('roo mode'), groups: ['read'], 'api-key': secret('roo mode api-key') }] }) }),
  zed: () => ({
    '.zed/settings.json': json({ context_servers: { ...servers('zed', ENV), ext: { settings: { api_token: secret('zed extension api_token') } } }, language_models: { x: { api_key: secret('zed language model api_key') } }, agent: { tool_permissions: { tools: { terminal: { always_deny: [{ pattern: 'rm -rf' }] } } } } }),
  }),
  aider: () => ({ '.aider.conf.yml': hashComment() + stringifyYaml({ 'openai-api-key': secret('aider openai-api-key'), 'api-key': [`x=${secret('aider api-key')}`], 'set-env': [`MY_TOKEN=${secret('aider set-env', 'text')}`], read: ['CONVENTIONS.md'] }), 'CONVENTIONS.md': `${prose('aider conventions')}\n` }),
  'agents-md': () => ({ 'AGENTS.md': `${prose('AGENTS.md')}\n` }),
};

let root: string;
beforeEach(async () => {
  root = await makeTempDir('hb-secret-fuzz-');
});
afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await removeDir(root);
});

const disturb = (text: string): string => {
  let result = text;
  if (chance(0.15)) result = result.replaceAll('\n', '\r\n');
  if (chance(0.25)) result = `\uFEFF${result}`;
  return result;
};
async function write(dir: string, files: Record<string, string>, malformed: boolean): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, ...name.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    const isScript = /\.sh$|hooks\/PreToolUse$/.test(name);
    let content = isScript ? text : disturb(text);
    if (malformed && /\.(json|jsonc|toml|yml)$|roomodes$/.test(name) && chance(0.5)) content = content.trimEnd().slice(0, -2) + pick(['', '\n= [', ' "x']);
    await fs.writeFile(file, content);
  }
}
async function contents(dir: string): Promise<Map<string, string>> {
  const files = await listFilesRel(dir);
  return new Map(await Promise.all(files.map(async (file) => [file, await fs.readFile(path.join(dir, file), 'utf8')] as const)));
}

/** Run the CLI in this process. */
async function cli(...args: string[]): Promise<{ code: unknown; text: string }> {
  const lines: string[] = [];
  const spies = (['log', 'error', 'warn'] as const).map((name) => vi.spyOn(console, name).mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' '))));
  const argv = process.argv;
  process.argv = ['node', 'harness-bridge', ...args];
  process.exitCode = undefined;
  try {
    vi.resetModules();
    await ((await import('../../src/cli.js')) as { finished: Promise<void> }).finished;
    return { code: process.exitCode, text: lines.join('\n') };
  } finally {
    process.argv = argv;
    process.exitCode = undefined;
    for (const spy of spies) spy.mockRestore();
  }
}

/** Bytes are printed as base64; look inside. */
const readable = (text: string): string => `${text}\n${[...text.matchAll(/[A-Za-z0-9+/]{40,}={0,2}/g)].map(([part]) => Buffer.from(part, 'base64').toString('latin1')).join('\n')}`;

describe('random configurations with a secret in every place', () => {
  for (const from of HARNESS_IDS) {
    it(`${from}`, async () => {
      state = SEED * 7919 + HARNESS_IDS.indexOf(from);
      const findings = new Map<string, string>();
      const add = (rule: string, found: Secret, details: string): void => {
        const key = `${rule} ${found.place}`;
        if (!findings.has(key)) findings.set(key, details);
      };
      for (let round = 0; round < ROUNDS; round += 1) {
        secrets = [];
        const base = path.join(root, String(round));
        const src = path.join(base, 'src');
        const inPlace = chance(0.4);
        const out = inPlace ? src : path.join(base, 'out');
        const to = pick(HARNESS_IDS);
        const mode = pick(['copy', 'env', 'env', 'strip'] as const);
        await fs.mkdir(out, { recursive: true });
        await write(src, FILES[from](), chance(0.1));
        const own = secrets.length;
        if (!inPlace && chance(0.7)) await write(out, FILES[to](), chance(0.2));
        const before = new Map([...(await contents(src))].map(([file, text]) => [`src/${file}`, text]));
        const outBefore = inPlace ? new Map(before) : new Map([...(await contents(out))].map(([file, text]) => [`out/${file}`, text]));

        const args = ['--from', from, '--to', to, '--src', src, '--out', out, '--secrets', mode, '--no-config'];
        const where = `${from} -> ${to} ${mode}${inPlace ? ' in place' : ''} (round ${round})`;
        const report = path.join(base, 'report.md');
        const runs: [string, string[]][] = [
          ['inspect', ['inspect', '--from', from, '--src', src]], ['inspect --json', ['inspect', '--from', from, '--src', src, '--json']], ['validate', ['validate', '--for', from, src]],
          ['dry run', ['convert', ...args, '--dry-run']], ['dry run --json', ['convert', ...args, '--dry-run', '--json']], ['check --diff', ['check', ...args, '--diff', '--report', report]], ['check --json', ['check', ...args, '--diff', '--json']],
          ['convert', ['convert', ...args, '--json']],
        ];
        let output = '';
        for (const [name, command] of runs) {
          const { text } = await cli(...command);
          if (name === 'convert') output = text;
          const printed = readable(name === 'check --diff' ? `${text}\n${await fs.readFile(report, 'utf8').catch(() => '')}` : text);
          for (const found of secrets) {
            if (!printed.includes(found.value)) continue;
            const line = printed.split('\n').find((l) => l.includes(found.value)) ?? '';
            add(`(a) printed by ${name}:`, found, `${where}: ${line.trim().slice(0, 200)}`);
          }
        }

        const after = new Map([...(await contents(src))].map(([file, text]) => [`src/${file}`, text]));
        if (!inPlace) for (const [file, text] of await contents(out)) after.set(`out/${file}`, text);
        const all = [...after.values()].join('\n');
        const allBefore = [...before.values(), ...outBefore.values()].join('\n');
        for (const [index, found] of secrets.entries()) {
          if (!allBefore.includes(found.value)) continue; // made, but not used
          const updates = [...output.matchAll(/took the value of the source: ([^"]*)/g)].map((match) => match[1]!).join(', ').split(', ');
          const isUpdate = updates.some((where) => found.place.includes(where.split('.').at(-1)!) || (/url|args/.test(found.place) && /\.(?:url|args|command)\b/.test(where)));
          if (!all.includes(found.value) && !isUpdate) add('(c) gone:', found, `${where}: ${[...before, ...outBefore].filter(([, text]) => text.includes(found.value)).map(([file]) => file).join()}`);
          if (mode === 'copy' || index >= own) continue;
          for (const [file, text] of after) {
            const old = before.get(file) ?? outBefore.get(file);
            if (!text.includes(found.value) || old?.includes(found.value)) continue;
            if (found.kind !== 'text') add('(b) written:', found, `${where}: ${file}`);
            else if (!/may hold a secret/.test(output)) add('(b) written without a word:', found, `${where}: ${file}`);
          }
        }
      }
      expect(Object.fromEntries(findings)).toEqual({});
    }, 60_000 + ROUNDS * 5_000);
  }
});
