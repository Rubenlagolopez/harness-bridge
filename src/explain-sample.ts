/**
 * The made-up project behind `explain`: it uses every field of the IR, every
 * hook event and type, every transport and every placeholder.
 * `test/unit/explain.test.ts` fails when the IR gets a field that is not here.
 *
 * Item names describe what they show, because they end up in the output.
 */

import { CANONICAL_EVENTS } from './ir/events.js';
import type { Agent, Base, Bundle, Command, HarnessId, Hook, Instruction, McpOAuth, McpServer, Rule, Skill } from './ir/types.js';

/** An item without the fields that adapters fill in themselves. */
type Sample<T> = Omit<T, 'scope' | 'sourcePath' | 'extra'>;
const project = <T extends Pick<Base, 'scope'>>(items: Sample<T>[]): T[] => items.map((item) => ({ ...item, scope: 'project' }) as T);

const instructions: Sample<Instruction>[] = [
  { name: 'project-instructions', dir: '', body: 'Use two spaces.\n' },
  { name: 'nested-instructions', dir: 'packages/api', body: 'Validate every request.\n' },
];

const rules: Sample<Rule>[] = [
  { name: 'always', activation: 'always', body: 'Write tests.' },
  { name: 'by-path', description: 'TypeScript style', activation: 'glob', globs: ['src/**/*.ts', 'lib/**/*.ts'], body: 'Avoid any.' },
  { name: 'by-description', description: 'Use for API design', activation: 'model', body: 'Use nouns.' },
  { name: 'by-hand', activation: 'manual', body: 'Release steps.' },
];

const skills: Sample<Skill>[] = [
  {
    name: 'full-skill',
    description: 'Prepare a release',
    body: 'Release {{ARGNAME:version}} on {{ARG:2}} for {{ARGS}}.\n\n{{SHELL:git log -5}}\n\nSee {{FILE:docs/release.md}} and {{INPUT:notes}}.',
    files: [{ path: 'scripts/check.sh', content: Buffer.from('#!/bin/sh\nexit 0\n'), executable: true }],
    paths: ['docs/**'],
    allowedTools: ['read', 'bash(git log *)'],
    arguments: ['version', 'channel'],
    disableModelInvocation: true,
    license: 'MIT',
    compatibility: 'Needs git',
    metadata: { author: 'team' },
  },
];

const commands: Sample<Command>[] = [
  {
    name: 'full-command',
    description: 'Fix an issue',
    argumentHint: '[issue] [branch]',
    body: 'Fix {{ARGNAME:issue}} on {{ARG:2}}: {{ARGS}}.\n\n{{SHELL:git diff}}\n\nSee {{FILE:docs/fix.md}} and {{INPUT:notes}}.',
    arguments: ['issue', 'branch'],
    model: 'example-model',
    agent: 'full-agent',
    allowedTools: ['read', 'bash(git diff *)'],
  },
];

const agents: Sample<Agent>[] = [
  {
    name: 'full-agent',
    description: 'Reviews code',
    body: 'You review code.',
    tools: ['read', 'grep', 'bash'],
    disallowedTools: ['write'],
    model: 'example-model',
    mode: 'subagent',
  },
];

const oauth: McpOAuth = {
  clientId: 'example-client',
  clientSecret: 'example-value',
  scopes: ['read', 'write'],
  callbackPort: 8765,
  redirectUri: 'http://localhost:8765/callback',
  authServerMetadataUrl: 'https://example.com/.well-known/oauth-authorization-server',
  resource: 'https://example.com',
};
const limits = { timeoutMs: 30_000, startupTimeoutMs: 20_000, includeTools: ['search'], excludeTools: ['delete'], autoApproveTools: ['search'] };
const mcpServers: Sample<McpServer>[] = [
  { name: 'stdio-server', transport: 'stdio', command: 'node', args: ['server.js'], env: { MODE: 'example' }, cwd: 'tools', ...limits },
  {
    name: 'http-server', transport: 'http', url: 'https://example.com/mcp', headers: { 'X-Mode': 'example' },
    headersHelper: './headers.sh', oauth, ...limits,
  },
  { name: 'sse-server', transport: 'sse', url: 'https://example.com/sse', headers: { 'X-Mode': 'example' } },
  // On its own: some targets leave a disabled server out, which says nothing about its other fields.
  { name: 'disabled-server', transport: 'stdio', command: 'node', args: ['other.js'], enabled: false },
];

const hooks: Omit<Hook, 'scope'>[] = [
  ...CANONICAL_EVENTS.map((event): Omit<Hook, 'scope'> => ({ event, type: 'command', command: `echo ${event}`, timeoutMs: 10_000 })),
  { event: 'preToolUse', matcher: 'bash', type: 'command', command: 'echo matcher' },
  { event: 'preToolUse', type: 'http', url: 'https://example.com/hook' },
  { event: 'sessionStart', type: 'prompt', prompt: 'Greet the user' },
  { event: 'postToolUse', type: 'mcp_tool', server: 'stdio-server', tool: 'scan', input: { path: '${tool_input.path}' } },
];

export function sampleBundle(source: HarnessId): Bundle {
  return {
    source,
    instructions: project(instructions),
    rules: project(rules),
    skills: project(skills),
    commands: project(commands),
    agents: project(agents),
    mcpServers: project(mcpServers),
    hooks: hooks.map((hook) => ({ ...hook, scope: 'project' })),
    permissions: {
      allow: ['read(src/**)', 'bash(npm run *)', 'mcp:stdio-server:search'],
      ask: ['bash(git push *)', 'webfetch(domain:example.com)'],
      deny: ['read(.env)', 'edit(secrets/**)'],
    },
    diagnostics: [],
  };
}
