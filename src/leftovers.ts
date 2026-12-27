/**
 * What a conversion leaves behind in the output tree: things that are switched
 * off in the source but on in a file of the target, and files that the source
 * reads as well when both are in one folder.  Nothing is deleted, only reported.
 */

import * as path from 'node:path';
import { getAdapter, textsOf } from './adapters/registry.js';
import { readDisabledServers } from './adapters/claude-code.js';
import { mergeConfigObjects } from './adapters/opencode.js';
import { switchedOffIn } from './adapters/common.js';
import type { AdapterOptions, ArtifactKind, Bundle, Diagnostic, HarnessId, PlannedFile } from './ir/types.js';
import { makeDiagnostic } from './util/diagnostics.js';
import { locateMergeTarget, readTextIfExists, resolveOutputPath, writePlannedFiles } from './util/fs.js';
import { mergeConfigText, parseConfig } from './util/merge.js';
import { SERVER_MAPS } from './util/secret-values.js';
import { withTempTree } from './util/temp-tree.js';

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Evaluate the config the real plan leaves behind, including switches it writes itself. */
function enabledServers(file: PlannedFile, text: string, planned?: PlannedFile, lower?: string): Set<string> {
  if (!file.merge || file.merge === 'append-md') return new Set();
  if (planned) {
    const merged = mergeConfigText(file.merge, text, String(planned.content));
    if (merged.status === 'merged') text = merged.text;
  }
  let config = parseConfig(file.merge, text).value;
  if (!config) return new Set();
  if (lower !== undefined) config = mergeConfigObjects(parseConfig('json', lower).value ?? {}, config);
  const mcp = isObject(config.mcp) ? config.mcp : {};
  const excluded = Array.isArray(mcp.excluded) ? mcp.excluded : [];
  const servers = new Map(SERVER_MAPS.flatMap((key) => (isObject(config[key]) ? Object.entries(config[key]) : [])));
  // OpenCode's reader gives V2 entries precedence over V1 entries with the same name.
  if (isObject(mcp.servers)) {
    servers.delete('servers');
    for (const [name, entry] of Object.entries(mcp.servers)) servers.set(name, entry);
  }
  return new Set([...servers].filter(([name, entry]) => isObject(entry) && entry.disabled !== true && entry.enabled !== false && !excluded.includes(name)).map(([name]) => name));
}

/**
 * MCP servers and hooks that are switched off in the source are not written to
 * a target without a switch for them.  An earlier conversion may have written
 * them, and there they still run.  Find that by planning them as if they were on.
 */
export async function stillEnabled(source: Bundle, target: HarnessId, kinds: ArtifactKind[], options: AdapterOptions | undefined, outDir: string, files: PlannedFile[]): Promise<Diagnostic[]> {
  if (source.source === target && target !== 'opencode') return [];
  const servers = kinds.includes('mcp') ? source.mcpServers.filter((server) => server.enabled === false) : [];
  const hooks = kinds.includes('hooks') ? source.hooks.filter((hook) => switchedOffIn(source, hook) !== undefined) : [];
  if (servers.length + hooks.length === 0) return [];
  const found: Diagnostic[] = [];
  const withoutSwitches: Bundle = {
    source: source.source, instructions: [], rules: [], skills: [], commands: [], agents: [], diagnostics: [],
    mcpServers: servers.map((server) => ({ ...server, enabled: undefined })),
    hooks: hooks.map((hook) => ({ ...hook, extra: undefined })),
  };
  const plan = getAdapter(target).plan(withoutSwitches, { kinds: ['mcp', 'hooks'], options });
  const disabled = target === 'claude-code' && servers.length ? await readDisabledServers(outDir) : new Set<string>();
  const paths = new Set(files.map((file) => resolveOutputPath(outDir, file.path)));
  for (const file of plan.files) {
    const actual = await locateMergeTarget(outDir, file, paths);
    const text = await readTextIfExists(actual.target);
    if (text === undefined) continue;
    const lower = actual.path !== file.path ? await readTextIfExists(resolveOutputPath(outDir, file.path)) : undefined;
    const enabled = enabledServers(file, text, files.find((item) => item.path === file.path), lower);
    const report = (kind: ArtifactKind, what: string, item: string): void => {
      found.push(makeDiagnostic('warn', 'lossy', kind, `${what} is switched off in the source, but ${actual.path} still has it switched on; remove it there`, item, 'enabled'));
    };
    for (const { name } of servers) if (!disabled.has(name) && enabled.has(name)) report('mcp', `MCP server '${name}'`, name);
    for (const hook of hooks) {
      const command = hook.command ?? hook.url;
      if (command && text.includes(JSON.stringify(command).slice(1, -1))) report('hooks', `A hook for '${hook.event}'`, hook.event);
    }
  }
  return found;
}

const TEXT_KINDS = ['instructions', 'rules', 'skills', 'commands', 'agents'] as const;

/** In place, say which of the new files the source harness reads as well: it gets their content twice. */
export async function alsoReadBySource(source: Bundle, files: PlannedFile[], outDir: string): Promise<Diagnostic[]> {
  const own = new Map([...textsOf(source)].map(([file, text]) => [path.resolve(file), text]));
  const added = files.filter((file) => file.merge === undefined && !own.has(resolveOutputPath(outDir, file.path)));
  if (added.length === 0) return [];
  const read = await withTempTree(async (dir) => {
    // With its own files, because some are only read when others are missing.
    const present = [...own].map(([file, content]) => ({ path: path.relative(path.resolve(outDir), file).split(path.sep).join('/'), content }));
    await writePlannedFiles(dir, [...present.filter((file) => !file.path.startsWith('..') && !path.isAbsolute(file.path)), ...added]);
    return getAdapter(source.source).read(dir, { scope: source.scope ?? 'project', kinds: [...TEXT_KINDS] });
  });
  const paths = new Set(added.map((file) => file.path));
  return TEXT_KINDS.flatMap((kind) => {
    const twice = [...new Set(read[kind].map((item) => item.sourcePath ?? '').filter((file) => paths.has(file)))];
    if (twice.length === 0) return [];
    const list = twice.length > 3 ? `${twice.slice(0, 3).join(', ')} and ${twice.length - 3} more` : twice.join(', ');
    return [makeDiagnostic('warn', 'approximated', kind, `${source.source} also reads ${list}, so it gets this content twice; use another --out to keep the source as it is`, twice[0])];
  });
}
