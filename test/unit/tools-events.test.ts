import { describe, expect, it } from 'vitest';
import {
  fromCanonicalEvent,
  fromCanonicalMatcher,
  fromCanonicalRule,
  fromCanonicalTool,
  getEventMap,
  toCanonicalEvent,
  toCanonicalMatcher,
  toCanonicalRule,
  toCanonicalTool,
} from '../../src/index.js';

describe('tool maps', () => {
  it('maps Claude Code tools both ways', () => {
    expect(toCanonicalTool('claude-code', 'Read')).toMatchObject({ name: 'read', known: true });
    expect(toCanonicalTool('claude-code', 'Bash')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('claude-code', 'Agent')).toMatchObject({ name: 'task', known: true });
    expect(toCanonicalTool('claude-code', 'TodoWrite')).toMatchObject({ name: 'todo', known: true });
    expect(toCanonicalTool('claude-code', 'Skill')).toMatchObject({ name: 'skill', known: true });
    expect(fromCanonicalTool('claude-code', 'task')).toMatchObject({ name: 'Agent', known: true });
    expect(fromCanonicalTool('claude-code', 'skill')).toMatchObject({ name: 'Skill', known: true });
    expect(fromCanonicalTool('claude-code', 'list').known).toBe(false);
  });

  it('passes unknown tools through with known=false and a note', () => {
    const r = toCanonicalTool('claude-code', 'MysteryTool');
    expect(r.name).toBe('MysteryTool');
    expect(r.known).toBe(false);
    expect(r.notes.length).toBeGreaterThan(0);
    const r2 = fromCanonicalTool('claude-code', 'mystery');
    expect(r2.name).toBe('mystery');
    expect(r2.known).toBe(false);
  });

  it('maps Claude MCP tool naming mcp__server__tool <-> mcp:server:tool', () => {
    expect(toCanonicalTool('claude-code', 'mcp__github__get_issue')).toMatchObject({
      name: 'mcp:github:get_issue',
      known: true,
    });
    expect(toCanonicalTool('claude-code', 'mcp__api-server__*')).toMatchObject({
      name: 'mcp:api-server:*',
      known: true,
    });
    expect(fromCanonicalTool('claude-code', 'mcp:github:get_issue')).toMatchObject({
      name: 'mcp__github__get_issue',
      known: true,
    });
    expect(fromCanonicalTool('claude-code', 'mcp:my.server:tool')).toMatchObject({
      name: 'mcp__my_server__tool',
      known: true,
    });
  });

  it('maps OpenCode tools both ways', () => {
    expect(toCanonicalTool('opencode', 'shell')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('opencode', 'subagent')).toMatchObject({ name: 'task', known: true });
    expect(toCanonicalTool('opencode', 'patch')).toMatchObject({ name: 'edit', known: true });
    expect(toCanonicalTool('opencode', 'read')).toMatchObject({ name: 'read', known: true });
    expect(fromCanonicalTool('opencode', 'bash')).toMatchObject({ name: 'shell', known: true });
    expect(fromCanonicalTool('opencode', 'task')).toMatchObject({ name: 'subagent', known: true });
    expect(fromCanonicalTool('opencode', 'todo').known).toBe(false);
  });

  it('maps OpenCode MCP action names using the configured server list', () => {
    const ctx = { mcpServers: ['api-server', 'context7'] };
    expect(toCanonicalTool('opencode', 'api-server_get_issue', ctx)).toMatchObject({
      name: 'mcp:api-server:get_issue',
      known: true,
    });
    expect(toCanonicalTool('opencode', 'context7_*', ctx)).toMatchObject({ name: 'mcp:context7:*', known: true });
    expect(toCanonicalTool('opencode', 'unknown_tool', ctx).known).toBe(false);
    expect(fromCanonicalTool('opencode', 'mcp:api-server:get_issue', ctx)).toMatchObject({
      name: 'api-server_get_issue',
      known: true,
    });
  });

  it('maps agents-md allowed-tools notation', () => {
    expect(toCanonicalTool('agents-md', 'Read')).toMatchObject({ name: 'read', known: true });
    expect(toCanonicalTool('agents-md', 'Bash')).toMatchObject({ name: 'bash', known: true });
    expect(fromCanonicalTool('agents-md', 'bash')).toMatchObject({ name: 'Bash', known: true });
    expect(fromCanonicalTool('agents-md', 'task').known).toBe(false);
  });
});

describe('permission rules and matchers', () => {
  it('converts Claude permission rules to canonical tool(pattern)', () => {
    expect(toCanonicalRule('claude-code', 'Bash(git push *)').rule).toBe('bash(git push *)');
    expect(toCanonicalRule('claude-code', 'Read(./.env)').rule).toBe('read(./.env)');
    expect(toCanonicalRule('claude-code', 'Bash').rule).toBe('bash');
    expect(toCanonicalRule('claude-code', 'mcp__api-server__*').rule).toBe('mcp:api-server:*');
  });

  it('converts canonical rules back to Claude', () => {
    const r = fromCanonicalRule('claude-code', 'bash(git push *)');
    expect(r.rule).toBe('Bash(git push *)');
    expect(r.known).toBe(true);
    expect(fromCanonicalRule('claude-code', 'mcp:api-server:*').rule).toBe('mcp__api-server__*');
    expect(fromCanonicalRule('claude-code', 'task(Explore)').rule).toBe('Agent(Explore)');
  });

  it('maps simple Claude hook matchers and leaves regexes alone', () => {
    expect(toCanonicalMatcher('claude-code', 'Edit|Write')).toBe('edit|write');
    expect(toCanonicalMatcher('claude-code', 'Bash')).toBe('bash');
    expect(toCanonicalMatcher('claude-code', 'mcp__memory__.*')).toBe('mcp:memory:.*');
    expect(toCanonicalMatcher('claude-code', '^Edit.*')).toBe('^Edit.*');
    expect(fromCanonicalMatcher('claude-code', 'edit|write')).toBe('Edit|Write');
    expect(fromCanonicalMatcher('claude-code', 'mcp:memory:.*')).toBe('mcp__memory__.*');
    expect(fromCanonicalMatcher('claude-code', '^Edit.*')).toBe('^Edit.*');
  });
});

describe('event maps', () => {
  it('maps Claude events to canonical names and back', () => {
    expect(toCanonicalEvent('claude-code', 'SessionStart')).toBe('sessionStart');
    expect(toCanonicalEvent('claude-code', 'PreToolUse')).toBe('preToolUse');
    expect(toCanonicalEvent('claude-code', 'PostToolUse')).toBe('postToolUse');
    expect(toCanonicalEvent('claude-code', 'SubagentStop')).toBe('subagentStop');
    expect(toCanonicalEvent('claude-code', 'PreCompact')).toBe('preCompact');
    expect(toCanonicalEvent('claude-code', 'FileChanged')).toBe('fileSave');
    expect(fromCanonicalEvent('claude-code', 'postToolUse')).toBe('PostToolUse');
    expect(fromCanonicalEvent('claude-code', 'fileSave')).toBe('FileChanged');
  });

  it('keeps harness-specific events as other:<name> and round-trips them', () => {
    expect(toCanonicalEvent('claude-code', 'PostToolUseFailure')).toBe('other:PostToolUseFailure');
    expect(fromCanonicalEvent('claude-code', 'other:PostToolUseFailure')).toBe('PostToolUseFailure');
    expect(toCanonicalEvent('claude-code', 'WorktreeCreate')).toBe('other:WorktreeCreate');
  });

  it('returns undefined for canonical events when a harness has no declarative hook map', () => {
    expect(getEventMap('opencode')).toBeUndefined();
    expect(fromCanonicalEvent('opencode', 'preToolUse')).toBeUndefined();
    expect(fromCanonicalEvent('opencode', 'other:Custom')).toBe('Custom');
  });
});
