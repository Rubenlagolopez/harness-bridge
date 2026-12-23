#!/usr/bin/env node
/**
 * harness-bridge CLI (spec section 8).
 *
 * Commands: list, detect [dir], inspect --from <id>, convert --from <id> --to <ids>,
 * check (same options as convert), init [dir].
 * Exit codes: 0 on success (even with warnings), 1 on runtime/IO/error diagnostics
 * and on drift (check), 2 on bad usage or an invalid config file.  MCP env/header
 * values are masked in inspect, dry-run, diff and JSON/report output; `--secrets`
 * decides what the target config files get.
 */

import { Command, CommanderError } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ARTIFACT_KINDS,
  check,
  chooseStarter,
  CONFIG_FILE_NAMES,
  ConfigError,
  convert,
  detectHarnesses,
  findConfigFile,
  formatLossReport,
  formatLossReportMarkdown,
  getAdapter,
  isHarnessId,
  listAdapters,
  loadConfig,
  maskBundleSecrets,
  maskPlannedContent,
  parseModelMap,
  readHarnessDetailed,
  resolveSourceHarness,
  SECRET_MODES,
  starterConfig,
  writePlannedFiles,
  type AdapterOptions,
  type ArtifactKind,
  type Bundle,
  type CheckedFile,
  type CheckResult,
  type ConversionOptions,
  type ConvertResult,
  type ConvertTargetResult,
  type Diagnostic,
  type HarnessId,
  type ProjectConfig,
  type RollbackResult,
  type Scope,
  type SecretMode,
  type SecretVariable,
} from './index.js';
import { VERSION } from './version.js';

class UsageError extends Error {}

const ALL_KINDS: ArtifactKind[] = [...ARTIFACT_KINDS];

function parseKinds(raw: string | undefined): ArtifactKind[] {
  if (raw === undefined) return [...ALL_KINDS];
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) throw new UsageError('--kinds must list at least one kind');
  for (const p of parts) {
    if (!(ARTIFACT_KINDS as readonly string[]).includes(p)) {
      throw new UsageError(`Unknown kind '${p}'. Valid kinds: ${ARTIFACT_KINDS.join(', ')}`);
    }
  }
  return parts as ArtifactKind[];
}

function parseScope(raw: string | undefined): Scope {
  if (raw === undefined || raw === 'project') return 'project';
  if (raw === 'user') return 'user';
  throw new UsageError(`Invalid --scope '${raw}'. Expected 'project' or 'user'`);
}

function parseTargets(raw: string): HarnessId[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) throw new UsageError('--to must list at least one target harness');
  for (const p of parts) {
    if (!isHarnessId(p)) throw new UsageError(`Unknown target harness '${p}'. Valid ids: ${listAdapters().map((a) => a.id).join(', ')}`);
  }
  return parts as HarnessId[];
}

function parseOpencodeConfig(raw: string | undefined): 1 | 2 | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'v1') return 1;
  if (raw === 'v2') return 2;
  throw new UsageError(`Invalid --opencode-config '${raw}'. Expected 'v1' or 'v2'`);
}

function parseModelMapOption(raw: unknown): Record<string, string> | undefined {
  if (!Array.isArray(raw)) return undefined;
  try {
    return parseModelMap(raw.map(String));
  } catch (err) {
    throw new UsageError(`--model-map: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Commander collector for options that may be given more than once. */
function collectOption(value: string, previous: string[] | undefined): string[] {
  return [...(previous ?? []), value];
}

function parseSecrets(raw: string | undefined): SecretMode | undefined {
  if (raw === undefined) return undefined;
  const mode = SECRET_MODES.find((m) => m === raw);
  if (mode === undefined) throw new UsageError(`Invalid --secrets '${raw}'. Expected one of: ${SECRET_MODES.join(', ')}`);
  return mode;
}

function parseFrom(raw: string): HarnessId | 'auto' {
  if (raw === 'auto') return 'auto';
  if (!isHarnessId(raw)) {
    throw new UsageError(`Unknown harness '${raw}'. Valid ids: ${listAdapters().map((a) => a.id).join(', ')}`);
  }
  return raw;
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

function printAdapterTable(): void {
  const adapters = listAdapters();
  const headers = ['id', 'displayName', 'status', ...ARTIFACT_KINDS];
  const rows = adapters.map((a) => [a.id, a.displayName, a.status, ...ARTIFACT_KINDS.map((k) => a.supports[k])]);
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const fmt = (r: string[]): string =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join('  ')
      .trimEnd();
  console.log(fmt(headers));
  console.log(fmt(widths.map((w) => '-'.repeat(w))));
  for (const row of rows) console.log(fmt(row));
}

function printInspectHuman(id: HarnessId, bundle: Bundle): void {
  console.log(`Harness: ${id}`);
  console.log(`Instructions: ${bundle.instructions.length}`);
  for (const i of bundle.instructions) console.log(`  - ${i.name}${i.dir ? ` (dir: ${i.dir})` : ''}`);
  console.log(`Rules: ${bundle.rules.length}`);
  for (const r of bundle.rules) {
    const scope = r.activation === 'glob' && r.globs ? ` [${r.globs.join(', ')}]` : ` [${r.activation}]`;
    console.log(`  - ${r.name}${scope}`);
  }
  console.log(`Skills: ${bundle.skills.length}`);
  for (const s of bundle.skills) {
    console.log(`  - ${s.name}: ${s.description}${s.files.length > 0 ? ` (${s.files.length} supporting file(s))` : ''}`);
  }
  console.log(`Commands: ${bundle.commands.length}`);
  for (const c of bundle.commands) console.log(`  - ${c.name}${c.description ? `: ${c.description}` : ''}`);
  console.log(`Agents: ${bundle.agents.length}`);
  for (const a of bundle.agents) console.log(`  - ${a.name}: ${a.description}`);
  console.log(`MCP servers: ${bundle.mcpServers.length}`);
  for (const m of bundle.mcpServers) {
    console.log(`  - ${m.name} [${m.transport}] (env/headers values masked)`);
  }
  console.log(`Hooks: ${bundle.hooks.length}`);
  for (const h of bundle.hooks) {
    console.log(`  - ${h.event}${h.matcher ? ` (${h.matcher})` : ''} [${h.type}]`);
  }
  if (bundle.permissions) {
    console.log(
      `Permissions: allow=${bundle.permissions.allow.length} ask=${bundle.permissions.ask.length} deny=${bundle.permissions.deny.length}`,
    );
  } else {
    console.log('Permissions: none');
  }
  console.log(`Diagnostics: ${bundle.diagnostics.length}`);
  for (const d of bundle.diagnostics) {
    const subject = [d.item, d.field].filter((v): v is string => v !== undefined && v.length > 0).join(' · ');
    console.log(`  - ${d.level}/${d.code}${subject ? ` [${subject}]` : ''}: ${d.message}`);
  }
}

function displayContent(content: string | Uint8Array): string {
  const masked = maskPlannedContent(content);
  if (typeof masked === 'string') return masked;
  return `<binary ${masked.byteLength} bytes>`;
}

function jsonFileContent(content: string | Uint8Array): string | { encoding: 'base64'; data: string } {
  const masked = maskPlannedContent(content);
  if (typeof masked === 'string') return masked;
  return { encoding: 'base64', data: Buffer.from(masked).toString('base64') };
}

function bytesLength(content: string | Uint8Array): number {
  return typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.byteLength;
}

function allDiagnosticsFor(source: Bundle, target: { diagnostics: Diagnostic[] }): Diagnostic[] {
  return [...source.diagnostics, ...target.diagnostics];
}

function targetHasErrors(source: Bundle, target: ConvertTargetResult): boolean {
  if (allDiagnosticsFor(source, target).some((d) => d.level === 'error')) return true;
  if (target.write && (target.write.conflicts.length > 0 || target.write.errors.length > 0)) return true;
  return false;
}

interface ConvertMeta {
  src: string;
  out: string;
  scope: Scope;
  kinds: ArtifactKind[];
  dryRun: boolean;
  force: boolean;
  secrets: SecretMode;
  /** Config file in use, if any. */
  config?: string;
}

/** Where a planned file really goes; only known up front in a dry run. */
function targetPath(target: ConvertTargetResult, index: number): string {
  return target.preview?.[index]?.path ?? target.files[index]!.path;
}

function printWarnings(warnings: string[] | undefined): void {
  for (const warning of warnings ?? []) console.log(`WARNING config: ${warning}`);
}

/** The variables of all targets as `.env` lines without values, each after a comment that says where it is used. */
function variableLines(targets: { id: HarnessId; variables?: SecretVariable[] }[]): string[] {
  const byName = new Map<string, string[]>();
  for (const { id, variables } of targets) {
    for (const { name, usedBy, note } of variables ?? []) {
      // Names come from the source files: a line break in one must not start a new line here.
      const use = `# ${id}: ${usedBy.join(', ')}${note === undefined ? '' : ` (${note})`}`.replace(/[\r\n]+/g, ' ');
      byName.set(name, [...(byName.get(name) ?? []), use]);
    }
  }
  return [...byName].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([name, uses]) => [...uses, `${name}=`]);
}

function printVariables(targets: { id: HarnessId; variables?: SecretVariable[] }[]): void {
  const lines = variableLines(targets);
  if (lines.length === 0) return;
  console.log('');
  console.log('Environment variables the converted config needs (names only; set the values yourself):');
  for (const line of lines) console.log(line);
}

/** One line on what happened to the already written files after a failed write. */
function rollbackSummary(rollback: RollbackResult): string {
  const counts = `${rollback.restored.length} file(s) restored, ${rollback.removed.length} created file(s) removed`;
  return rollback.ok
    ? `complete: ${counts}; no change from this target was kept`
    : `INCOMPLETE: ${counts}, ${rollback.problems.length} file(s) could not be undone`;
}

function printConvertHuman(result: ConvertResult, meta: ConvertMeta): void {
  const targets = result.targets.map((t) => t.id).join(', ');
  console.log(
    `Converting ${result.from} -> ${targets} (src: ${meta.src}, out: ${meta.out}, scope: ${meta.scope}, kinds: ${meta.kinds.join(',')}${meta.dryRun ? ', dry-run' : ''})`,
  );
  printWarnings(result.warnings);
  for (const target of result.targets) {
    console.log('');
    console.log(`Target ${target.id}:`);
    if (target.files.length === 0) {
      console.log('  (no files planned)');
    }
    for (const [i, f] of target.files.entries()) {
      const mergeInfo = f.merge ? ` [merge ${f.merge}]` : '';
      const file = targetPath(target, i);
      console.log(`  ${meta.dryRun ? 'plan' : 'write'} ${file}${mergeInfo} (${bytesLength(f.content)} bytes)`);
      if (meta.dryRun) {
        for (const note of target.preview?.[i]?.notes ?? []) console.log(`  NOTE ${file}: ${note}`);
        console.log(`--- ${file} ---`);
        const text = displayContent(f.content);
        console.log(text.endsWith('\n') ? text.slice(0, -1) : text);
        console.log(`--- end ${file} ---`);
      }
    }
    if (target.write) {
      for (const w of target.write.written) {
        console.log(`  wrote ${w.path} (${w.action})`);
        for (const note of w.notes ?? []) console.log(`  NOTE ${w.path}: ${note}`);
      }
      for (const c of target.write.conflicts) console.log(`  CONFLICT ${c.path}: ${c.message}`);
      for (const e of target.write.errors) console.log(`  ERROR ${e.path}: ${e.message}`);
      if (target.write.rollback) {
        console.log(`  ROLLBACK ${rollbackSummary(target.write.rollback)}`);
        for (const p of target.write.rollback.problems) console.log(`  ROLLBACK FAILED ${p.path}: ${p.message}`);
      }
    }
    const allDiags = allDiagnosticsFor(result.source, target);
    console.log('');
    console.log(`Loss report (${target.id}):`);
    console.log(formatLossReport(allDiags));
  }
  printVariables(result.targets);
}

function buildJsonOutput(result: ConvertResult, meta: ConvertMeta): unknown {
  return {
    from: result.from,
    to: result.targets.map((t) => t.id),
    scope: meta.scope,
    src: meta.src,
    out: meta.out,
    dryRun: meta.dryRun,
    ...(meta.config !== undefined ? { config: meta.config } : {}),
    ...(result.warnings ? { warnings: result.warnings } : {}),
    source: maskBundleSecrets(result.source),
    targets: result.targets.map((t) => ({
      id: t.id,
      files: t.files.map((f, i) => ({
        path: targetPath(t, i),
        ...(targetPath(t, i) !== f.path ? { plannedPath: f.path } : {}),
        merge: f.merge,
        content: jsonFileContent(f.content),
      })),
      diagnostics: t.diagnostics,
      ...(t.variables ? { variables: t.variables } : {}),
      write: t.write,
    })),
  };
}

/** Title and settings, common to the convert and check reports. */
function reportHeader(result: ConvertResult | CheckResult, meta: ConvertMeta, mode: string): string[] {
  const lines: string[] = [];
  lines.push('# harness-bridge conversion report');
  lines.push('');
  lines.push(`- From: \`${result.from}\``);
  lines.push(`- To: ${result.targets.map((t) => `\`${t.id}\``).join(', ')}`);
  lines.push(`- Source: \`${meta.src}\``);
  lines.push(`- Output: \`${meta.out}\``);
  lines.push(`- Scope: \`${meta.scope}\``);
  lines.push(`- Kinds: ${meta.kinds.map((k) => `\`${k}\``).join(', ')}`);
  if (meta.config !== undefined) lines.push(`- Config: \`${meta.config}\``);
  lines.push(`- Mode: ${mode}`);
  lines.push('');
  const handling: Record<SecretMode, string> = {
    copy: 'they are copied as-is into target config files',
    env: 'literal ones are replaced by references to environment variables, or left out',
    strip: 'literal ones are left out of target config files',
  };
  lines.push(`_MCP env/header values are never included in this report; ${handling[meta.secrets]}._`);
  lines.push('');
  const variables = variableLines(result.targets);
  if (variables.length > 0) lines.push('## Environment variables to set', '', '```sh', ...variables, '```', '');
  if (result.warnings) lines.push(...result.warnings.map((w) => `- WARNING config: ${w}`), '');
  return lines;
}

function reportLosses(source: Bundle, target: { diagnostics: Diagnostic[] }): string {
  return formatLossReportMarkdown(allDiagnosticsFor(source, target)).replace(/^# harness-bridge conversion report\n+/, '');
}

function buildMarkdownReport(result: ConvertResult, meta: ConvertMeta): string {
  const mode = meta.dryRun ? 'dry-run (nothing written)' : `write${meta.force ? ' (force)' : ''}`;
  const lines = reportHeader(result, meta, mode);
  for (const target of result.targets) {
    lines.push(`## Target: ${target.id}`);
    lines.push('');
    lines.push('### File plan');
    lines.push('');
    if (target.files.length === 0) {
      lines.push('_No files planned._');
    } else {
      for (const [i, f] of target.files.entries()) {
        lines.push(`- \`${targetPath(target, i)}\`${f.merge ? ` (merge: ${f.merge})` : ''} — ${bytesLength(f.content)} bytes`);
      }
    }
    lines.push('');
    if (target.write) {
      lines.push('### Write results');
      lines.push('');
      if (target.write.written.length === 0 && target.write.conflicts.length === 0 && target.write.errors.length === 0) {
        lines.push('_Nothing written._');
      }
      for (const w of target.write.written) {
        lines.push(`- wrote \`${w.path}\` (${w.action})`);
        for (const note of w.notes ?? []) lines.push(`  - NOTE: ${note}`);
      }
      for (const c of target.write.conflicts) lines.push(`- CONFLICT \`${c.path}\`: ${c.message}`);
      for (const e of target.write.errors) lines.push(`- ERROR \`${e.path}\`: ${e.message}`);
      if (target.write.rollback) {
        lines.push(`- ROLLBACK ${rollbackSummary(target.write.rollback)}`);
        for (const p of target.write.rollback.problems) lines.push(`- ROLLBACK FAILED \`${p.path}\`: ${p.message}`);
      }
      lines.push('');
    }
    lines.push(reportLosses(result.source, target));
    lines.push('');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Check output
// ---------------------------------------------------------------------------

const STATUS_LABELS: Record<CheckedFile['status'], string> = {
  'in-sync': 'ok     ',
  missing: 'MISSING',
  changed: 'CHANGED',
  blocked: 'BLOCKED',
};

function checkSummary(result: CheckResult): string {
  const files = result.targets.flatMap((t) => t.files);
  const drifted = files.filter((f) => f.status !== 'in-sync').length;
  return drifted === 0 ? `in sync: ${files.length} file(s) checked` : `drift: ${drifted} of ${files.length} file(s) differ`;
}

function printCheckHuman(result: CheckResult, meta: ConvertMeta): void {
  console.log(
    `Checking ${result.from} -> ${result.targets.map((t) => t.id).join(', ')} (src: ${meta.src}, out: ${meta.out}, scope: ${meta.scope}, kinds: ${meta.kinds.join(',')})`,
  );
  printWarnings(result.warnings);
  for (const target of result.targets) {
    console.log('');
    console.log(`Target ${target.id}:`);
    if (target.files.length === 0) console.log('  (no files planned)');
    for (const f of target.files) {
      const mergeInfo = f.merge ? ` [merge ${f.merge}]` : '';
      console.log(`  ${STATUS_LABELS[f.status]} ${f.path}${mergeInfo}${f.message ? `: ${f.message}` : ''}`);
      for (const note of f.notes ?? []) console.log(`  NOTE ${f.path}: ${note}`);
    }
    for (const f of target.files) {
      if (f.diff !== undefined) console.log(`\n${f.diff.trimEnd()}`);
    }
    console.log('');
    console.log(`Loss report (${target.id}):`);
    console.log(formatLossReport(allDiagnosticsFor(result.source, target)));
  }
  printVariables(result.targets);
  console.log('');
  console.log(`Result: ${checkSummary(result)}`);
}

function buildCheckJson(result: CheckResult, meta: ConvertMeta): unknown {
  return {
    from: result.from,
    to: result.targets.map((t) => t.id),
    scope: meta.scope,
    src: meta.src,
    out: meta.out,
    ...(meta.config !== undefined ? { config: meta.config } : {}),
    ...(result.warnings ? { warnings: result.warnings } : {}),
    inSync: result.inSync,
    sourceDiagnostics: result.source.diagnostics,
    targets: result.targets,
  };
}

function buildCheckReport(result: CheckResult, meta: ConvertMeta): string {
  const lines = reportHeader(result, meta, 'check (nothing written)');
  lines.push(`Result: **${checkSummary(result)}**`, '');
  for (const target of result.targets) {
    lines.push(`## Target: ${target.id}`, '', '### File status', '');
    if (target.files.length === 0) lines.push('_No files planned._');
    for (const f of target.files) {
      lines.push(`- ${f.status} \`${f.path}\`${f.message ? `: ${f.message}` : ''}`);
      for (const note of f.notes ?? []) lines.push(`  - NOTE: ${note}`);
    }
    lines.push('');
    for (const f of target.files) {
      if (f.diff === undefined) continue;
      // The fence must be longer than any run of backticks in the diff.
      const longest = (f.diff.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 2);
      const fence = '`'.repeat(longest + 1);
      lines.push(`${fence}diff`, f.diff.trimEnd(), fence, '');
    }
    lines.push(reportLosses(result.source, target), '');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

interface Settings {
  conversion: ConversionOptions;
  meta: ConvertMeta;
}

/** Load the config file the options point to, and say so: a config is never applied silently. */
async function loadProjectConfig(rawOpts: Record<string, unknown>): Promise<{ file?: string; config: ProjectConfig }> {
  if (rawOpts.config === false) return { config: {} };
  const file = rawOpts.config !== undefined ? String(rawOpts.config) : await findConfigFile('.');
  if (file === undefined) return { config: {} };
  const loaded = await loadConfig(file);
  const message = `Using config ${loaded.file}`;
  if (rawOpts.json) console.error(message);
  else console.log(message);
  return loaded;
}

/** Combine command line flags, the config file and the defaults, in that order of precedence. */
async function resolveSettings(rawOpts: Record<string, unknown>): Promise<Settings> {
  const flagValue = (name: string): string | undefined => (rawOpts[name] === undefined ? undefined : String(rawOpts[name]));
  const { file, config } = await loadProjectConfig(rawOpts);
  const required = (option: string): UsageError =>
    new UsageError(`required option '${option}' not specified; pass it or set it in ${CONFIG_FILE_NAMES[0]}`);

  const fromFlag = flagValue('from');
  const toFlag = flagValue('to');
  const from = fromFlag !== undefined ? parseFrom(fromFlag) : config.from;
  if (from === undefined) throw required('--from <id>');
  const to = toFlag !== undefined ? parseTargets(toFlag) : config.to;
  if (to === undefined) throw required('--to <ids>');
  const kinds = parseKinds(flagValue('kinds') ?? config.kinds?.join(','));
  const scope = parseScope(flagValue('scope') ?? config.scope);
  const chosenSrc = flagValue('src') ?? config.src;
  if (scope === 'user' && chosenSrc === undefined && flagValue('scope') === undefined) {
    // The config may come with someone else's repository: it must not decide to copy the user's own settings into it.
    throw new UsageError("the config file asks to read your home directory ('scope': 'user'); pass --scope user to allow it");
  }
  const src = chosenSrc ?? (scope === 'user' ? os.homedir() : '.');
  const out = flagValue('out') ?? config.out ?? '.';

  const options: AdapterOptions = { ...config.options };
  if (typeof rawOpts.legacyPrompts === 'boolean') options.copilot = { ...options.copilot, legacyPrompts: rawOpts.legacyPrompts };
  const configVersion = parseOpencodeConfig(flagValue('opencodeConfig'));
  if (configVersion !== undefined) options.opencode = { ...options.opencode, configVersion };

  // Entries on the command line win one by one; the config file fills in the rest.
  const modelMap = { ...config.modelMap, ...parseModelMapOption(rawOpts.modelMap) };
  const expandImports = typeof rawOpts.expandImports === 'boolean' ? rawOpts.expandImports : config.expandImports;

  const secrets = parseSecrets(flagValue('secrets')) ?? config.secrets ?? 'copy';

  const copyHookScripts = typeof rawOpts.copyHookScripts === 'boolean' ? rawOpts.copyHookScripts : config.copyHookScripts;

  return {
    conversion: { from, to, src, out, kinds, scope, options, modelMap, expandImports, secrets, copyHookScripts, ignore: config.ignore, rename: config.rename },
    meta: { src, out, scope, kinds, dryRun: rawOpts.dryRun === true, force: rawOpts.force === true, secrets, config: file },
  };
}

async function writeReport(rawOpts: Record<string, unknown>, buildReport: () => string): Promise<void> {
  if (rawOpts.report === undefined) return;
  const reportPath = path.resolve(String(rawOpts.report));
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, buildReport(), 'utf8');
  if (!rawOpts.json) console.log(`Report written to ${reportPath}`);
}

async function cmdConvert(rawOpts: Record<string, unknown>): Promise<void> {
  const { conversion, meta } = await resolveSettings(rawOpts);
  const result = await convert({ ...conversion, force: meta.force, dryRun: meta.dryRun });
  await writeReport(rawOpts, () => buildMarkdownReport(result, meta));
  if (rawOpts.json) {
    console.log(JSON.stringify(buildJsonOutput(result, meta), null, 2));
  } else {
    printConvertHuman(result, meta);
  }
  process.exitCode = result.targets.some((target) => targetHasErrors(result.source, target)) ? 1 : 0;
}

async function cmdCheck(rawOpts: Record<string, unknown>): Promise<void> {
  const { conversion, meta } = await resolveSettings(rawOpts);
  const result = await check({ ...conversion, diff: rawOpts.diff === true });
  await writeReport(rawOpts, () => buildCheckReport(result, meta));
  if (rawOpts.json) {
    console.log(JSON.stringify(buildCheckJson(result, meta), null, 2));
  } else {
    printCheckHuman(result, meta);
  }
  const hasErrors = result.targets.some((t) => allDiagnosticsFor(result.source, t).some((d) => d.level === 'error'));
  process.exitCode = result.inSync && !hasErrors ? 0 : 1;
}

async function cmdInit(dir: string, rawOpts: Record<string, unknown>): Promise<void> {
  const stat = await fs.stat(dir).catch(() => undefined);
  if (!stat?.isDirectory()) throw new Error(`Directory '${dir}' does not exist or is not a directory`);
  const existing = await findConfigFile(dir);
  const name = existing === undefined ? '.harness-bridge.jsonc' : path.basename(existing);

  const detected = await detectHarnesses(dir);
  const guess = chooseStarter(detected);
  const from = rawOpts.from !== undefined ? parseFrom(String(rawOpts.from)) : guess.from;
  const to = rawOpts.to !== undefined ? parseTargets(String(rawOpts.to)) : guess.to.filter((id) => id !== from);
  const content = starterConfig({ from, to });

  const result = await writePlannedFiles(dir, [{ path: name, content }], { force: rawOpts.force === true });
  const problem = [...result.conflicts, ...result.errors][0];
  if (problem) throw new Error(`${path.resolve(dir, problem.path)}: ${problem.message}`);

  console.log(`Detected: ${detected.length > 0 ? detected.join(', ') : '(none)'}`);
  console.log(`Wrote ${path.resolve(dir, name)} (from: ${from}, to: ${to.length > 0 ? to.join(', ') : 'not set'})`);
  if (to.length === 0) console.log('Next: set "to" in the file, then run `harness-bridge convert --dry-run`.');
  else console.log('Next: check "from" and "to" in the file, then run `harness-bridge convert --dry-run`.');
}

async function cmdInspect(rawOpts: Record<string, unknown>): Promise<void> {
  const from = parseFrom(String(rawOpts.from));
  const scope = parseScope(rawOpts.scope as string | undefined);
  const src = rawOpts.src !== undefined ? String(rawOpts.src) : scope === 'user' ? os.homedir() : '.';
  const resolved = await resolveSourceHarness(from, src);
  const { bundle } = await readHarnessDetailed(resolved, { src, scope, kinds: ALL_KINDS });
  const hasErrors = bundle.diagnostics.some((d) => d.level === 'error');
  if (rawOpts.json) {
    console.log(JSON.stringify(maskBundleSecrets(bundle), null, 2));
  } else {
    printInspectHuman(resolved, bundle);
  }
  process.exitCode = hasErrors ? 1 : 0;
}

async function cmdDetect(dir: string, rawOpts: Record<string, unknown>): Promise<void> {
  const detected = await detectHarnesses(dir);
  if (rawOpts.json) {
    console.log(
      JSON.stringify(
        {
          dir,
          detected: detected.map((id) => {
            const a = getAdapter(id);
            return { id, displayName: a.displayName, status: a.status };
          }),
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(`Harnesses detected in ${dir}:`);
  if (detected.length === 0) {
    console.log('  (none)');
    return;
  }
  for (const id of detected) {
    const a = getAdapter(id);
    console.log(`  - ${id} (${a.displayName})`);
  }
}

function cmdList(rawOpts: Record<string, unknown>): void {
  if (rawOpts.json) {
    console.log(
      JSON.stringify(
        listAdapters().map((a) => ({ id: a.id, displayName: a.displayName, status: a.status, supports: a.supports })),
        null,
        2,
      ),
    );
    return;
  }
  printAdapterTable();
}

/** Options shared by `convert` and `check`. */
function addConversionOptions(command: Command): Command {
  return command
    .option('--from <id>', 'source harness id (or "auto"); required unless set in the config file')
    .option('--to <ids>', 'target harness id(s), comma-separated; required unless set in the config file')
    .option('--src <dir>', 'source directory (default "."; $HOME with --scope user)')
    .option('--out <dir>', 'output directory (default ".")')
    .option('--kinds <kinds>', 'comma-separated kinds (default all)')
    .option('--scope <scope>', 'project|user (default project)')
    .option('--legacy-prompts', 'Copilot: write commands as legacy .github/prompts/*.prompt.md instead of skills')
    .option('--no-legacy-prompts', 'Copilot: write skills even if the config file asks for legacy prompts')
    .option('--opencode-config <version>', 'OpenCode config dialect: v1 (default) or v2')
    .option(
      '--model-map <entries>',
      'replace model names, e.g. "sonnet=claude-sonnet-5-5,codex:opus=<model>" (repeatable)',
      collectOption,
    )
    .option('--expand-imports', 'inline @path instruction imports for targets that have no imports')
    .option('--no-expand-imports', 'keep imports as text even if the config file asks to inline them')
    .option('--secrets <mode>', 'literal MCP secrets: copy (default), env (reference environment variables) or strip (leave out)')
    .option('--copy-hook-scripts', 'copy scripts that hook commands run into the hook folder of the target (default: only report them)')
    .option('--no-copy-hook-scripts', 'do not copy hook scripts even if the config file asks for it')
    .option('--config <file>', `config file (default: ${CONFIG_FILE_NAMES.join(' or ')} in the current directory)`)
    .option('--no-config', 'ignore the config file')
    .option('--report <file>', 'write a markdown loss report')
    .option('--json', 'print machine-readable JSON (MCP secrets masked)')
    .exitOverride();
}

function buildProgram(): Command {
  const program = new Command();
  program
    .name('harness-bridge')
    .description('Convert AI coding harness customization artifacts with an explicit loss report.')
    .version(VERSION, '-V, --version')
    .showHelpAfterError(false)
    .exitOverride();

  program
    .command('list')
    .description('List harnesses and their support matrix')
    .option('--json', 'print machine-readable JSON')
    .exitOverride()
    .action((opts: Record<string, unknown>) => {
      cmdList(opts);
    });

  program
    .command('detect')
    .description('Show which harness configs exist in a directory')
    .argument('[dir]', 'directory to inspect', '.')
    .option('--json', 'print machine-readable JSON')
    .exitOverride()
    .action(async (dir: string, opts: Record<string, unknown>) => {
      await cmdDetect(dir, opts);
    });

  program
    .command('inspect')
    .description('Read a harness configuration and dump the canonical IR')
    .requiredOption('--from <id>', 'source harness id (or "auto")')
    .option('--src <dir>', 'source directory (default "."; $HOME with --scope user)')
    .option('--scope <scope>', 'project|user', 'project')
    .option('--json', 'print machine-readable JSON (MCP secrets masked)')
    .exitOverride()
    .action(async (opts: Record<string, unknown>) => {
      await cmdInspect(opts);
    });

  addConversionOptions(
    program.command('convert').description('Convert artifacts from one harness to one or more harnesses'),
  )
    .option('--dry-run', 'print the file plan + diagnostics, write nothing')
    .option('--force', 'overwrite existing non-merge files')
    .action(async (opts: Record<string, unknown>) => {
      await cmdConvert(opts);
    });

  addConversionOptions(
    program
      .command('check')
      .description('Compare what convert would write with the files on disk; writes nothing, exits 1 on drift'),
  )
    .option('--diff', 'print a unified diff of every file that differs (secrets masked)')
    .action(async (opts: Record<string, unknown>) => {
      await cmdCheck(opts);
    });

  program
    .command('init')
    .description(`Detect harnesses and write a starter ${CONFIG_FILE_NAMES[1]}`)
    .argument('[dir]', 'project directory', '.')
    .option('--from <id>', 'source harness id (default: detected)')
    .option('--to <ids>', 'target harness id(s), comma-separated (default: the other detected ones)')
    .option('--force', 'overwrite an existing config file')
    .exitOverride()
    .action(async (dir: string, opts: Record<string, unknown>) => {
      await cmdInit(dir, opts);
    });

  return program;
}

async function main(): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.exitCode === 0) {
        process.exitCode = 0;
        return;
      }
      // Commander already prints its error message to stderr unless output was suppressed.
      if (err.message && !/^(error:|warning:)/i.test(err.message)) {
        console.error(err.message);
      }
      process.exitCode = 2;
      return;
    }
    if (err instanceof UsageError || err instanceof ConfigError) {
      console.error(`Error: ${err.message}`);
      process.exitCode = 2;
      return;
    }
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

void main();
