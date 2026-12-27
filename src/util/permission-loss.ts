import { isDeepStrictEqual as equal } from 'node:util';
import { rulesOverlap } from '../adapters/permission-rules.js';
import { deepMerge } from './merge.js';

type Config = Record<string, unknown>;
const object = (v: unknown): Config => v && typeof v === 'object' && !Array.isArray(v) ? v as Config : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const removed = (before: unknown, after: unknown): boolean => list(before).some((v) => !list(after).some((other) => equal(v, other)));
const rank = (v: unknown): number => v === 'deny' ? 2 : v === 'ask' || v === 'confirm' ? 1 : 0;

/** Flatten both OpenCode formats in evaluation order, including shorthand defaults. */
function ordered(config: Config): Config[] {
  if (Array.isArray(config.permissions)) return config.permissions.map(object);
  const expand = (value: unknown) => Object.entries(typeof value === 'string' ? { '*': value } : object(value));
  return expand(config.permission).flatMap(([action, rules]) =>
    expand(rules).map(([resource, effect]) => ({ action, resource, effect })));
}

/**
 * Last match wins. Each old restriction must survive and any weaker rule
 * following it must already have been an exception in that position. Do not
 * assume different action names are disjoint (for example bash and shell).
 */
function losesOrderedRule(before: Config[], after: Config[]): boolean {
  const positions = (rules: Config[]) => new Map(rules.map((rule, i) => [JSON.stringify(rule), i]));
  const [old, next] = [positions(before), positions(after)];
  return before.some((rule, i) => {
    const strength = rank(rule.effect);
    if (!strength) return false;
    const at = next.get(JSON.stringify(rule)) ?? (strength === 1 ? next.get(JSON.stringify({ ...rule, effect: 'deny' })) : undefined);
    if (at === undefined) return true;
    return after.slice(at + 1).some((other) => {
      if (rank(other.effect) >= strength || (old.get(JSON.stringify(other)) ?? -1) > i) return false;
      if (rule.action !== 'bash' || other.action !== 'bash') return true;
      return rulesOverlap(`bash(${rule.resource})`, `bash(${other.resource})`);
    });
  });
}

function losesZedRule(before: Config, after: Config): boolean {
  if (rank(before.default) > rank(after.default)) return true;
  const [own, next] = [object(before.tools), object(after.tools)];
  return Object.keys({ ...own, ...next }).some((tool) => {
    const a = object(own[tool]);
    const b = object(next[tool]);
    const fallback = rank(a.default ?? before.default);
    return removed(a.always_deny, b.always_deny) || removed(a.always_confirm, b.always_confirm)
      || fallback > rank(b.default ?? after.default)
      || (fallback > 0 && removed(b.always_allow, a.always_allow))
      || (fallback > 1 && removed(b.always_confirm, a.always_confirm));
  });
}

/** Compare the actual merged values, without quoting potentially private rules. */
export function permissionLoss(file: string, before: Config, after: Config, lower?: Config): string | undefined {
  if (/(^|\/)opencode\.jsonc?$/.test(file)) {
    if (lower) {
      // OpenCode loads .json before .jsonc, concatenating V2 arrays.
      const combined = (config: Config) => ({
        permission: config.permission === undefined ? lower.permission : deepMerge(lower.permission, config.permission),
        ...(lower.permissions || config.permissions ? { permissions: [...list(lower.permissions), ...list(config.permissions)] } : {}),
      });
      if (losesOrderedRule(ordered(combined(before)), ordered(combined(after)))) return 'ordered OpenCode permissions';
    }
    if (losesOrderedRule(ordered(before), ordered(after))) return 'ordered OpenCode permissions';
    // V1 and V2 can coexist in one file. Check changes to the V1 map as well.
    if (before.permissions && losesOrderedRule(ordered({ permission: before.permission }), ordered({ permission: after.permission }))) return 'permission';
  }
  if (file === '.codex/config.toml') {
    for (const key of ['approval_policy', 'sandbox_mode', 'sandbox_workspace_write', 'permissions']) {
      if (before[key] !== undefined && !equal(before[key], after[key])) return key;
    }
  }
  if (losesZedRule(object(object(before.agent).tool_permissions), object(object(after.agent).tool_permissions))) return 'agent.tool_permissions';
  if (removed(object(before.autoRun).block_instructions, object(after.autoRun).block_instructions)) return 'autoRun.block_instructions';
  for (const key of ['permissions', 'permission']) {
    const a = object(before[key]);
    const b = object(after[key]);
    const lost = ['ask', 'deny'].filter((effect) => removed(a[effect], b[effect]));
    if (lost.length) return lost.map((effect) => `${key}.${effect}`).join(', ');
    // A more specific Devin allow can override a broad ask.
    if (file.endsWith('devin/config.json') && list(a.ask).length && removed(b.allow, a.allow)) return 'permissions.ask';
    if ((a.defaultMode !== undefined || list(a.ask).length || list(a.deny).length) && a.defaultMode !== b.defaultMode) return 'permissions.defaultMode';
  }
  return undefined;
}

/** Higher Gemini policy priorities win. Treat ties and unknown matchers conservatively. */
export function overridesPolicy(own: unknown, planned: unknown): boolean {
  const policies = (v: unknown) => list(object(v).rule).map(object);
  const strength = (rule: Config) => rule.decision === 'ask_user' ? 1 : rank(rule.decision);
  return policies(own).some((rule) => policies(planned).some((next) =>
    strength(rule) > strength(next) && !(Number(rule.priority) > Number(next.priority))));
}
