/**
 * What a conversion leaves behind in the output tree: things that are switched
 * off in the source but on in a file of the target, and files that the source
 * reads as well when both are in one folder.  Nothing is deleted, only reported.
 */

import * as path from 'node:path';
import { getAdapter, textsOf } from './adapters/registry.js';
import { switchedOffIn } from './adapters/common.js';
import type { AdapterOptions, ArtifactKind, Bundle, Diagnostic, HarnessId, PlannedFile } from './ir/types.js';
import { makeDiagnostic } from './util/diagnostics.js';
import { readTextIfExists, resolveOutputPath, writePlannedFiles } from './util/fs.js';
import { parseConfig } from './util/merge.js';
import { SERVER_MAPS } from './util/secret-values.js';
import { withTempTree } from './util/temp-tree.js';

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The names of the servers in a config file that are not switched off there. */
function enabledServers(file: PlannedFile, text: string): Set<string> {
  if (!file.merge || file.merge === 'append-md') return new Set();
  const config = parseConfig(file.merge, text).value;
  if (!isObject(config)) return new Set();
  const excluded = isObject(config.mcp) && Array.isArray(config.mcp.excluded) ? (config.mcp.excluded as unknown[]) : [];
  const servers = SERVER_MAPS.flatMap((key) => (isObject(config[key]) ? Object.entries(config[key]) : []));
  return new Set(servers.filter(([name, entry]) => isObject(entry) && entry.disabled !== true && entry.enabled !== false && !excluded.includes(name)).map(([name]) => name));
}

/**
 * MCP servers and hooks that are switched off in the source are not written to
 * a target without a switch for them.  An earlier conversion may have written
 * them, and there they still run.  Find that by planning them as if they were on.
 */
export async function stillEnabled(source: Bundle, target: HarnessId, kinds: ArtifactKind[], options: AdapterOptions | undefined, outDir: string): Promise<Diagnostic[]> {
  if (source.source === target) return [];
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
  for (const file of plan.files) {
    const text = await readTextIfExists(resolveOutputPath(outDir, file.path));
    if (text === undefined) continue;
    const enabled = enabledServers(file, text);
    const report = (kind: ArtifactKind, what: string, item: string): void => {
      found.push(makeDiagnostic('warn', 'lossy', kind, `${what} is switched off in the source, but ${file.path} still has it switched on; remove it there`, item, 'enabled'));
    };
    for (const { name } of servers) if (enabled.has(name)) report('mcp', `MCP server '${name}'`, name);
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
