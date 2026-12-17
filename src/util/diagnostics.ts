import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import type { ArtifactKind, Bundle, Diagnostic, DiagnosticCode, DiagnosticLevel } from '../ir/types.js';
import { ARTIFACT_KINDS } from '../ir/types.js';

/** Convenience constructor for a diagnostic. */
export function makeDiagnostic(
  level: DiagnosticLevel,
  code: DiagnosticCode,
  kind: ArtifactKind,
  message: string,
  item?: string,
): Diagnostic {
  return item === undefined ? { level, code, kind, message } : { level, code, kind, item, message };
}

/** Small mutable collector used by adapters while reading/planning. */
export class DiagnosticCollector {
  readonly items: Diagnostic[] = [];

  add(level: DiagnosticLevel, code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string): Diagnostic {
    const d = makeDiagnostic(level, code, kind, message, item);
    this.items.push(d);
    return d;
  }

  info(code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string): void {
    this.add('info', code, kind, message, item);
  }

  warn(code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string): void {
    this.add('warn', code, kind, message, item);
  }

  error(code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string): void {
    this.add('error', code, kind, message, item);
  }

  get hasErrors(): boolean {
    return this.items.some((d) => d.level === 'error');
  }

  drain(): Diagnostic[] {
    return this.items.splice(0, this.items.length);
  }
}

export interface LossReportGroup {
  kind: ArtifactKind;
  count: number;
  diagnostics: Diagnostic[];
}

export interface LossReport {
  total: number;
  byLevel: Record<DiagnosticLevel, number>;
  groups: LossReportGroup[];
}

/** Group diagnostics by artifact kind (all eight kinds always present). */
export function groupDiagnostics(diagnostics: Diagnostic[]): LossReport {
  const byLevel: Record<DiagnosticLevel, number> = { info: 0, warn: 0, error: 0 };
  const groups: LossReportGroup[] = ARTIFACT_KINDS.map((kind) => ({ kind, count: 0, diagnostics: [] }));
  const groupByKind = new Map(groups.map((g) => [g.kind, g]));
  for (const d of diagnostics) {
    byLevel[d.level] += 1;
    const g = groupByKind.get(d.kind);
    if (g) {
      g.diagnostics.push(d);
      g.count += 1;
    }
  }
  return { total: diagnostics.length, byLevel, groups };
}

/** Render the loss report as human-readable text grouped by kind. */
export function formatLossReport(diagnostics: Diagnostic[]): string {
  const report = groupDiagnostics(diagnostics);
  const lines: string[] = [];
  lines.push(
    `Loss report: ${report.total} diagnostic(s) — errors: ${report.byLevel.error}, warnings: ${report.byLevel.warn}, info: ${report.byLevel.info}`,
  );
  for (const group of report.groups) {
    lines.push(`  ${group.kind}: ${group.count}`);
    for (const d of group.diagnostics) {
      const item = d.item ? ` [${d.item}]` : '';
      lines.push(`    - ${d.level}/${d.code}${item}: ${d.message}`);
    }
  }
  return lines.join('\n');
}

/** Render the loss report as markdown for `--report`. */
export function formatLossReportMarkdown(diagnostics: Diagnostic[]): string {
  const report = groupDiagnostics(diagnostics);
  const lines: string[] = [];
  lines.push('# harness-bridge conversion report');
  lines.push('');
  lines.push(
    `Diagnostics: **${report.total}** (errors: ${report.byLevel.error}, warnings: ${report.byLevel.warn}, info: ${report.byLevel.info})`,
  );
  lines.push('');
  lines.push('## Loss report by kind');
  lines.push('');
  for (const group of report.groups) {
    lines.push(`### ${group.kind} (${group.count})`);
    lines.push('');
    if (group.diagnostics.length === 0) {
      lines.push('_None._');
    } else {
      for (const d of group.diagnostics) {
        const item = d.item ? ` **[${d.item}]**` : '';
        lines.push(`- \`${d.level}/${d.code}\`${item}: ${d.message}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

const SECRET_OBJECT_KEYS = new Set(['env', 'environment', 'headers', 'http_headers']);
const SECRET_VALUE_KEYS = /^(token|api[_-]?key|client[_-]?secret|password|secret|authorization)$/i;

/**
 * Recursively mask secret values in a copy of `value`.
 *
 * Used for `inspect` output and dry-run previews: values of objects named
 * `env`, `environment` and `headers` become `***`, as do string values under
 * obviously-secret key names.  The real Bundle/planned files keep the values
 * so they are copied to the target config as-is.
 */
export function maskSecrets<T>(value: T): T {
  return maskSecretsInner(value, undefined) as T;
}

function maskSecretsInner(value: unknown, parentKey: string | undefined): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => maskSecretsInner(v, parentKey));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_OBJECT_KEYS.has(key) && child !== null && typeof child === 'object' && !Array.isArray(child)) {
        const masked: Record<string, unknown> = {};
        for (const k of Object.keys(child as Record<string, unknown>)) masked[k] = '***';
        out[key] = masked;
      } else {
        out[key] = maskSecretsInner(child, key);
      }
    }
    return out;
  }
  if (typeof value === 'string' && parentKey && SECRET_VALUE_KEYS.test(parentKey)) {
    return '***';
  }
  return value;
}

/** Mask secrets embedded in a planned file's content for dry-run/JSON output. */
export function maskPlannedContent(content: string | Uint8Array): string | Uint8Array {
  if (typeof content !== 'string') return content;
  const trimmed = content.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return JSON.stringify(maskSecrets(parsed), null, 2) + '\n';
    } catch {
      // Fall through: TOML tables also start with '['.
    }
  }
  if (/^\s*(?:\[|#|[A-Za-z0-9_"'.-]+\s*=)/.test(content)) {
    try {
      const parsed = parseToml(content) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
        let out = stringifyToml(maskSecrets(parsed) as Record<string, unknown>);
        if (!out.endsWith('\n')) out += '\n';
        return out;
      }
    } catch {
      // Not TOML; return unchanged.
    }
  }
  return content;
}

/** Return a Bundle safe to print: MCP env/headers and hook headers masked. */
export function maskBundleSecrets(bundle: Bundle): Bundle {
  return maskSecrets(bundle);
}
