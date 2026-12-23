/** Adapter fixtures with sentinel secrets, shared by the secret-handling tests. */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { expect } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { parseFrontmatter, parseJsonc, serializeFrontmatter, type HarnessId } from '../src/index.js';
import { PROJECT_ROOT, fixtureDir, makeTempDir } from './helpers.js';

export const SENTINEL_ENV = 'hb-sentinel-env-9f3a7c';
export const SENTINEL_HEADER = 'hb-sentinel-header-7c2d4e';
export const SENTINEL_CFG = 'hb-sentinel-config-4b1e8d';
export const SENTINELS = [SENTINEL_ENV, SENTINEL_HEADER, SENTINEL_CFG];

async function editJson(root: string, rel: string, fn: (value: any) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const text = await fs.readFile(file, 'utf8');
  const parsed = parseJsonc(text);
  expect(parsed.errors, `fixture ${rel} must parse as JSONC`).toEqual([]);
  const value = parsed.value as any;
  fn(value);
  await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function editToml(root: string, rel: string, fn: (value: any) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const value = parseToml(await fs.readFile(file, 'utf8')) as any;
  fn(value);
  await fs.writeFile(file, stringifyToml(value) + '\n', 'utf8');
}

async function editYaml(root: string, rel: string, fn: (value: any) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const value = parseYaml(await fs.readFile(file, 'utf8')) as any;
  fn(value);
  await fs.writeFile(file, stringifyYaml(value, { lineWidth: 0 }), 'utf8');
}

async function editFrontmatter(root: string, rel: string, fn: (data: Record<string, unknown>) => void): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  const parsed = parseFrontmatter(await fs.readFile(file, 'utf8'));
  expect(parsed.hasFrontmatter, `fixture ${rel} must have frontmatter`).toBe(true);
  fn(parsed.data);
  await fs.writeFile(file, serializeFrontmatter(parsed.data, parsed.body), 'utf8');
}

/**
 * Copy an adapter fixture into a temp dir and inject sentinel secret values in
 * the adapter's native config/artifact format (MCP env + headers + secret-named
 * config fields, YAML config, or skill frontmatter for MCP-less adapters).
 */
export async function prepareSecretFixture(id: HarnessId): Promise<string> {
  const dir = await makeTempDir(`hb-secret-${id}-`);
  await fs.cp(fixtureDir(id), dir, { recursive: true });
  switch (id) {
    case 'claude-code':
      await editJson(dir, '.mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['api-server'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'opencode':
      await editJson(dir, 'opencode.jsonc', (v) => {
        v.mcp.servers['local-tools'].environment.API_KEY = SENTINEL_ENV;
        v.mcp.servers['context7'].headers.CONTEXT7_API_KEY = SENTINEL_HEADER;
        v.mcp.servers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'codex':
      await editToml(dir, '.codex/config.toml', (v) => {
        v.mcp_servers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcp_servers['docs-http'].http_headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcp_servers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'gemini-cli':
      await editJson(dir, '.gemini/settings.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['docs-http'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'copilot':
      await editJson(dir, '.mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['context7'].headers.CONTEXT7_API_KEY = SENTINEL_HEADER;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'cursor':
      await editJson(dir, '.cursor/mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['docs'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'grok':
      await editToml(dir, '.grok/config.toml', (v) => {
        v.mcp_servers['filesystem'].env.API_KEY = SENTINEL_ENV;
        v.mcp_servers['linear'].headers['x-mcp-session-id'] = SENTINEL_HEADER;
        v.mcp_servers['filesystem']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'windsurf':
      await editJson(dir, '.devin/mcp_config.json', (v) => {
        v.mcpServers['server-name'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['notion'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['server-name']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'cline':
      // Cline project artifacts have no MCP config; inject into a skill's
      // frontmatter extra field (preserved by the adapter) as well as a
      // user-scope MCP config read in a dedicated test below.
      await editFrontmatter(dir, '.cline/skills/my-skill/SKILL.md', (d) => {
        d['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'kiro':
      await editJson(dir, '.kiro/settings/mcp.json', (v) => {
        v.mcpServers['web-search'].env.BRAVE_API_KEY = SENTINEL_ENV;
        v.mcpServers['api-server'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['web-search']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'roo-code':
      await editJson(dir, '.roo/mcp.json', (v) => {
        v.mcpServers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.mcpServers['remote-http'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.mcpServers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      await editYaml(dir, '.roomodes', (v) => {
        v.customModes[0]['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'zed':
      await editJson(dir, '.zed/settings.json', (v) => {
        v.context_servers['local-tools'].env.API_KEY = SENTINEL_ENV;
        v.context_servers['remote-server'].headers.Authorization = `Bearer ${SENTINEL_HEADER}`;
        v.context_servers['local-tools']['api-key'] = SENTINEL_CFG;
      });
      break;
    case 'aider':
      await editYaml(dir, '.aider.conf.yml', (v) => {
        v['api-key'] = SENTINEL_CFG;
        v['openai-api-key'] = SENTINEL_ENV;
        v.token = SENTINEL_HEADER;
      });
      break;
    case 'agents-md':
      await editFrontmatter(dir, '.agents/skills/code-review/SKILL.md', (d) => {
        d['api-key'] = SENTINEL_CFG;
      });
      break;
  }
  return dir;
}

export interface AsyncCliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function runCliAsync(args: string[]): Promise<AsyncCliResult> {
  return new Promise((resolve) => {
    const tsxBin = path.join(PROJECT_ROOT, 'node_modules', '.bin', 'tsx');
    const cliPath = path.join(PROJECT_ROOT, 'src', 'cli.ts');
    const child = spawn(tsxBin, [cliPath, ...args], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}
