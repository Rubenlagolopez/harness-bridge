import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ArtifactKind, Bundle, Diagnostic, DiagnosticCode, DiagnosticLevel } from '../ir/types.js';
import { ARTIFACT_KINDS } from '../ir/types.js';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter.js';
import {
  findSecrets, isArgumentList, looksSecret, NOT_A_SECRET_KEY, redactBytes, redactStrings, redactText, secretArgument, secretsInUrl, SECRET_OBJECT_KEYS, SECRET_VALUE_KEYS,
} from './mask.js';

/** Convenience constructor for a diagnostic. */
export function makeDiagnostic(
  level: DiagnosticLevel,
  code: DiagnosticCode,
  kind: ArtifactKind,
  message: string,
  item?: string,
  field?: string,
): Diagnostic {
  return {
    level,
    code,
    kind,
    ...(item !== undefined ? { item } : {}),
    ...(field !== undefined ? { field } : {}),
    message,
  };
}

/** Small mutable collector used by adapters while reading/planning. */
export class DiagnosticCollector {
  readonly items: Diagnostic[] = [];

  add(
    level: DiagnosticLevel,
    code: DiagnosticCode,
    kind: ArtifactKind,
    message: string,
    item?: string,
    field?: string,
  ): Diagnostic {
    const d = makeDiagnostic(level, code, kind, message, item, field);
    this.items.push(d);
    return d;
  }

  info(code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string, field?: string): void {
    this.add('info', code, kind, message, item, field);
  }

  warn(code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string, field?: string): void {
    this.add('warn', code, kind, message, item, field);
  }

  error(code: DiagnosticCode, kind: ArtifactKind, message: string, item?: string, field?: string): void {
    this.add('error', code, kind, message, item, field);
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
      const subject = [d.item, d.field].filter((v): v is string => v !== undefined && v.length > 0).join(' · ');
      const item = subject ? ` [${subject}]` : '';
      const stage = d.stage === undefined ? '' : ` (${d.stage})`;
      lines.push(`    - ${d.level}/${d.code}${stage}${item}: ${d.message}`);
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
        const subject = [d.item, d.field].filter((v): v is string => v !== undefined && v.length > 0).join(' · ');
        const item = subject ? ` **[${subject}]**` : '';
        const stage = d.stage === undefined ? '' : ` (${d.stage})`;
        lines.push(`- \`${d.level}/${d.code}\`${stage}${item}: ${d.message}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Recursively mask secret values in a copy of `value`.
 *
 * Used for `inspect` output and dry-run previews: values of objects named
 * `env`, `environment` and `headers` become `***`, as do string values under
 * obviously-secret key names (any key containing api-key/token/secret/
 * password/authorization/credential).  The real Bundle/planned files keep the
 * values so they are copied to the target config as-is.
 */
export function maskSecrets<T>(value: T): T {
  return maskSecretsInner(value, undefined, false) as T;
}

/** The secrets in `value` that are long enough to look for in other text. */
export function secretValues(value: unknown): string[] {
  const found: string[] = [];
  const visit = (current: unknown, key: string, inSecret: boolean): void => {
    if (Array.isArray(current)) {
      current.forEach((item: unknown, i) => {
        const argument = isArgumentList(key) ? secretArgument(current, i) : undefined;
        if (argument !== undefined && !/^[$%{]/.test(argument)) found.push(argument);
        visit(item, key, inSecret);
      });
    }
    else if (current !== null && typeof current === 'object' && !(current instanceof Uint8Array)) {
      for (const [name, child] of Object.entries(current)) visit(child, name, inSecret || SECRET_OBJECT_KEYS.has(name));
    } else if (typeof current === 'string') {
      // Of the values below `env`, only those with a secret name or form: `development` is no secret.
      const text = current.replace(/^(?:Bearer|Basic|Token|ApiKey)\s+/i, '');
      const isNamed = SECRET_VALUE_KEYS.test(key) && !NOT_A_SECRET_KEY.test(key);
      if ((isNamed || (inSecret && looksSecret(text))) && !/^[$%{]/.test(text)) found.push(text);
      found.push(...findSecrets(current));
    }
  };
  visit(value, '', false);
  return [...new Set(found)].filter((secret) => secret.length >= 8);
}

function maskSecretsInner(value: unknown, parentKey: string | undefined, inSecret: boolean): unknown {
  if (Array.isArray(value)) {
    return value.map((v, i) => (isArgumentList(parentKey) && secretArgument(value, i) !== undefined ? '***' : maskSecretsInner(v, parentKey, inSecret)));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_OBJECT_KEYS.has(key) && child !== null && typeof child === 'object' && !Array.isArray(child)) {
        const masked: Record<string, unknown> = {};
        for (const k of Object.keys(child as Record<string, unknown>)) masked[k] = '***';
        out[key] = masked;
      } else {
        out[key] = maskSecretsInner(child, key, inSecret || SECRET_VALUE_KEYS.test(key));
      }
    }
    return out;
  }
  if (typeof value === 'string' && (inSecret || (parentKey !== undefined && SECRET_VALUE_KEYS.test(parentKey)) || secretsInUrl(value).length > 0)) {
    return '***';
  }
  return value;
}

function maskStructured(value: unknown): unknown {
  return redactStrings(maskSecrets(value));
}

/** Mask secrets embedded in a planned file's content for dry-run/JSON output; `known` ones wherever they are. */
export function maskPlannedContent(content: string | Uint8Array, known: readonly string[] = []): string | Uint8Array {
  return typeof content === 'string' ? redactText(maskFields(content), known) : redactBytes(content, known);
}

function maskFields(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return JSON.stringify(maskStructured(parsed), null, 2) + '\n';
    } catch {
      // Fall through: TOML tables also start with '['.
    }
  }
  if (/^\s*(?:\[|#|[A-Za-z0-9_"'.-]+\s*=)/.test(content)) {
    try {
      const parsed = parseToml(content) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
        const masked = maskStructured(parsed) as Record<string, unknown>;
        let out = stringifyToml(masked);
        if (!out.endsWith('\n')) out += '\n';
        return out;
      }
    } catch {
      // Not TOML.
    }
  }
  // Markdown with YAML frontmatter (e.g. Copilot agents/skills) may carry
  // secret values in frontmatter such as agent-scoped mcp-servers env maps.
  if (/^---[ \t]*\r?\n/.test(content)) {
    const parsed = parseFrontmatter(content);
    if (parsed.hasFrontmatter && !parsed.error) {
      const maskedData = maskStructured(parsed.data) as Record<string, unknown>;
      if (JSON.stringify(maskedData) !== JSON.stringify(parsed.data)) {
        return serializeFrontmatter(maskedData, parsed.body);
      }
      return content;
    }
  }
  // YAML config files (`.aider.conf.yml`, `.roomodes`, ...).  Only rewrite when
  // a secret value was actually masked so plain Markdown that happens to parse
  // as a YAML mapping is left untouched.
  try {
    const parsed = parseYaml(content) as unknown;
    if (parsed !== null && typeof parsed === 'object') {
      const masked = maskStructured(parsed);
      if (JSON.stringify(masked) !== JSON.stringify(parsed)) {
        let out = stringifyYaml(masked, { lineWidth: 0 });
        if (!out.endsWith('\n')) out += '\n';
        return out;
      }
    }
  } catch {
    // Not YAML; return unchanged.
  }
  return content;
}

/** Return a Bundle safe to print: MCP env/headers and hook headers masked. */
export function maskBundleSecrets(bundle: Bundle): Bundle {
  return redactStrings(maskSecrets(bundle), secretValues(bundle));
}
