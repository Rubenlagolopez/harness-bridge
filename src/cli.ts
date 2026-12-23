#!/usr/bin/env node
/**
 * harness-bridge CLI (spec section 8).
 *
 * Commands: list, detect [dir], inspect --from <id>, convert --from <id> --to <ids>.
 * Exit codes: 0 on success (even with warnings), 1 on runtime/IO/error diagnostics,
 * 2 on bad usage.  MCP env/header values are masked in inspect, dry-run and
 * JSON/report output, but copied verbatim into target config files.
 */

import { Command, CommanderError } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ARTIFACT_KINDS,
  convert,
  detectHarnesses,
  formatLossReport,
  formatLossReportMarkdown,
  getAdapter,
  isHarnessId,
  listAdapters,
  maskBundleSecrets,
  maskPlannedContent,
  readHarnessDetailed,
  resolveSourceHarness,
  type AdapterOptions,
  type ArtifactKind,
  type Bundle,
  type ConvertResult,
  type ConvertTargetResult,
  type Diagnostic,
  type HarnessId,
  type PlannedFile,
  type RollbackResult,
  type Scope,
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

function allDiagnosticsFor(source: Bundle, target: ConvertTargetResult): Diagnostic[] {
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
  options?: AdapterOptions;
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
  for (const target of result.targets) {
    console.log('');
    console.log(`Target ${target.id}:`);
    if (target.files.length === 0) {
      console.log('  (no files planned)');
    }
    for (const f of target.files) {
      const mergeInfo = f.merge ? ` [merge ${f.merge}]` : '';
      console.log(`  ${meta.dryRun ? 'plan' : 'write'} ${f.path}${mergeInfo} (${bytesLength(f.content)} bytes)`);
      if (meta.dryRun) {
        console.log(`--- ${f.path} ---`);
        const text = displayContent(f.content);
        console.log(text.endsWith('\n') ? text.slice(0, -1) : text);
        console.log(`--- end ${f.path} ---`);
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
}

function buildJsonOutput(result: ConvertResult, meta: ConvertMeta): unknown {
  return {
    from: result.from,
    to: result.targets.map((t) => t.id),
    scope: meta.scope,
    src: meta.src,
    out: meta.out,
    dryRun: meta.dryRun,
    source: maskBundleSecrets(result.source),
    targets: result.targets.map((t) => ({
      id: t.id,
      files: t.files.map((f: PlannedFile) => ({
        path: f.path,
        merge: f.merge,
        content: jsonFileContent(f.content),
      })),
      diagnostics: t.diagnostics,
      write: t.write,
    })),
  };
}

function buildMarkdownReport(result: ConvertResult, meta: ConvertMeta): string {
  const lines: string[] = [];
  lines.push('# harness-bridge conversion report');
  lines.push('');
  lines.push(`- From: \`${result.from}\``);
  lines.push(`- To: ${result.targets.map((t) => `\`${t.id}\``).join(', ')}`);
  lines.push(`- Source: \`${meta.src}\``);
  lines.push(`- Output: \`${meta.out}\``);
  lines.push(`- Scope: \`${meta.scope}\``);
  lines.push(`- Kinds: ${meta.kinds.map((k) => `\`${k}\``).join(', ')}`);
  lines.push(`- Mode: ${meta.dryRun ? 'dry-run (nothing written)' : `write${meta.force ? ' (force)' : ''}`}`);
  lines.push('');
  lines.push('_MCP env/header values are never included in this report; they are copied as-is into target config files._');
  lines.push('');
  for (const target of result.targets) {
    lines.push(`## Target: ${target.id}`);
    lines.push('');
    lines.push('### File plan');
    lines.push('');
    if (target.files.length === 0) {
      lines.push('_No files planned._');
    } else {
      for (const f of target.files) {
        lines.push(`- \`${f.path}\`${f.merge ? ` (merge: ${f.merge})` : ''} — ${bytesLength(f.content)} bytes`);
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
    lines.push(formatLossReportMarkdown(allDiagnosticsFor(result.source, target)).replace(/^# harness-bridge conversion report\n+/, ''));
    lines.push('');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdConvert(rawOpts: Record<string, unknown>): Promise<void> {
  const from = parseFrom(String(rawOpts.from));
  const to = parseTargets(String(rawOpts.to));
  const kinds = parseKinds(rawOpts.kinds as string | undefined);
  const scope = parseScope(rawOpts.scope as string | undefined);
  const src = rawOpts.src !== undefined ? String(rawOpts.src) : scope === 'user' ? os.homedir() : '.';
  const out = rawOpts.out !== undefined ? String(rawOpts.out) : '.';
  const dryRun = rawOpts.dryRun === true;
  const force = rawOpts.force === true;
  const opencodeConfig = parseOpencodeConfig(
    rawOpts.opencodeConfig !== undefined ? String(rawOpts.opencodeConfig) : undefined,
  );
  const options: AdapterOptions = {};
  if (rawOpts.legacyPrompts === true) options.copilot = { legacyPrompts: true };
  if (opencodeConfig !== undefined) options.opencode = { configVersion: opencodeConfig };
  const adapterOptions: AdapterOptions | undefined = Object.keys(options).length > 0 ? options : undefined;

  const result = await convert({ from, to, src, out, kinds, scope, force, dryRun, options: adapterOptions });
  const meta: ConvertMeta = { src, out, scope, kinds, dryRun, force, options: adapterOptions };

  let hasErrors = false;
  for (const target of result.targets) {
    if (targetHasErrors(result.source, target)) hasErrors = true;
  }

  if (rawOpts.report !== undefined) {
    const reportPath = path.resolve(String(rawOpts.report));
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    await fs.writeFile(reportPath, buildMarkdownReport(result, meta), 'utf8');
    if (!rawOpts.json) console.log(`Report written to ${reportPath}`);
  }

  if (rawOpts.json) {
    console.log(JSON.stringify(buildJsonOutput(result, meta), null, 2));
  } else {
    printConvertHuman(result, meta);
  }
  process.exitCode = hasErrors ? 1 : 0;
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

  program
    .command('convert')
    .description('Convert artifacts from one harness to one or more harnesses')
    .requiredOption('--from <id>', 'source harness id (or "auto")')
    .requiredOption('--to <ids>', 'target harness id(s), comma-separated')
    .option('--src <dir>', 'source directory (default "."; $HOME with --scope user)')
    .option('--out <dir>', 'output directory (default ".")')
    .option('--kinds <kinds>', 'comma-separated kinds (default all)')
    .option('--scope <scope>', 'project|user', 'project')
    .option('--dry-run', 'print the file plan + diagnostics, write nothing')
    .option('--force', 'overwrite existing non-merge files')
    .option('--legacy-prompts', 'Copilot: write commands as legacy .github/prompts/*.prompt.md instead of skills')
    .option('--opencode-config <version>', 'OpenCode config dialect: v1 (default) or v2')
    .option('--report <file>', 'write a markdown loss report')
    .option('--json', 'print machine-readable JSON (MCP secrets masked)')
    .exitOverride()
    .action(async (opts: Record<string, unknown>) => {
      await cmdConvert(opts);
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
    if (err instanceof UsageError) {
      console.error(`Error: ${err.message}`);
      process.exitCode = 2;
      return;
    }
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

void main();
