import { isDeepStrictEqual as equal } from 'node:util';
import { parsePrefixRules } from '../adapters/codex-rules.js';
import { patternCovers, rulesOverlap } from '../adapters/permission-rules.js';
import { parseRuleString, type ParsedRule } from '../ir/tools.js';
import { deepMerge, parseConfig } from './merge.js';

type Config = Record<string, unknown>;
const object = (v: unknown): Config => v && typeof v === 'object' && !Array.isArray(v) ? v as Config : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const removed = (before: unknown, after: unknown): boolean => list(before).some((v) => !list(after).some((other) => equal(v, other)));
const rank = (v: unknown): number => v === 'deny' || v === 'forbidden' ? 2 : v === 'ask' || v === 'confirm' || v === 'prompt' ? 1 : 0;

/** Flatten both OpenCode formats in evaluation order, including shorthand defaults. */
function ordered(config: Config): Config[] {
  if (Array.isArray(config.permissions)) return config.permissions.map(object);
  const expand = (value: unknown) => Object.entries(typeof value === 'string' ? { '*': value } : object(value));
  return expand(config.permission).flatMap(([action, rules]) =>
    expand(rules).map(([resource, effect]) => ({ action, resource, effect })));
}

/** The names of OpenCode V2 for actions of V1, and the tools that both put under `edit`. */
const ACTIONS = new Map<unknown, string>([['shell', 'bash'], ['subagent', 'task'], ['write', 'edit'], ['patch', 'edit']]);
const action = (rule: Config): string => ACTIONS.get(rule.action) ?? String(rule.action ?? '*');
const resource = (rule: Config): string => String(rule.resource ?? '*');
const covers = (broad: Config, rule: Config): boolean =>
  patternCovers(action(broad), action(rule)) && patternCovers(resource(broad), resource(rule));

/**
 * Last match wins.  An old restriction is lost when no rule as strict covers
 * it, or when a later weaker rule applies to all of it.  A later rule for only
 * a part of it is an exception, such as `npm test` where the rest asks: adding
 * those is what an import of permissions is for, and a note names them.
 */
function losesOrderedRule(before: Config[], after: Config[]): boolean {
  const name = (rule: Config): string => JSON.stringify([action(rule), resource(rule), rule.effect]);
  const old = new Map(before.map((rule, i) => [name(rule), i]));
  return before.some((rule, i) => {
    const strength = rank(rule.effect);
    if (!strength || before.slice(i + 1).some((later) => covers(later, rule))) return false; // it never applied
    const at = after.findLastIndex((other) => rank(other.effect) >= strength && covers(other, rule));
    return at < 0 || after.slice(at + 1).some((other) => {
      if (rank(other.effect) >= strength || (old.get(name(other)) ?? -1) > i) return false;
      const isException = covers(rule, other) && !covers(other, rule);
      return !isException && rulesOverlap(`${action(rule)}(${resource(rule)})`, `${action(other)}(${resource(other)})`);
    });
  });
}

function losesZedRule(before: Config, after: Config): boolean {
  if (rank(before.default) > rank(after.default)) return true;
  const [own, next] = [object(before.tools), object(after.tools)];
  return Object.keys({ ...own, ...next }).some((tool) => {
    const a = object(own[tool]);
    const b = object(next[tool]);
    // Where the default denies and nothing is allowed by name, no other rule is missed.
    if (rank(b.default ?? after.default) === 2 && list(b.always_allow).length === 0) return false;
    // `always_allow` never beats the other two lists, so a new entry is only an exception to the default.
    return removed(a.always_deny, b.always_deny) || removed(a.always_confirm, [...list(b.always_confirm), ...list(b.always_deny)])
      || rank(a.default ?? before.default) > rank(b.default ?? after.default);
  });
}

/** From strict to loose.  Codex's `never` is not here: in a sandbox it is a firm no, and without one it allows everything. */
const LEVELS: Record<string, unknown[]> = {
  defaultMode: ['plan', 'dontAsk', 'default', 'acceptEdits', 'auto', 'bypassPermissions'],
  sandbox_mode: ['read-only', 'workspace-write', 'danger-full-access'],
  approval_policy: ['untrusted', 'on-request'],
};
/** True when `after` is looser, or when one of the two cannot be compared. */
function isLooser(key: string, before: unknown, after: unknown): boolean {
  const [from, to] = [before, after].map((value) => (LEVELS[key] ?? []).indexOf(value)) as [number, number];
  return !equal(before, after) && (from < 0 || to < 0 || to > from);
}
/** `manual` is another name of Claude Code's `default`. */
const modeOf = (permissions: Config): unknown => (permissions.defaultMode === 'manual' ? undefined : permissions.defaultMode) ?? 'default';

/** Settings of Claude Code and Gemini CLI that restrict while they are on. */
const SWITCHES = /^(?:disable|block|deny)|^toolSandboxing$/;
const isOn = (value: unknown): boolean => value === true || value === 'disable';

/** Gemini CLI and Devin compare the first words of a command. */
const startsWith = (command: string, words: string): boolean => `${command} `.startsWith(`${words} `);

/**
 * True when a wider rule keeps a narrower one: the one for the whole tool, or a
 * command that is the start of the other.  Other patterns have to be the same,
 * because a star may stop at the next folder or need an argument.
 */
function keepsRule(kept: unknown, rule: unknown): boolean {
  if (equal(kept, rule)) return true;
  if (typeof kept !== 'string' || typeof rule !== 'string') return false;
  const [a, b] = [kept, rule].map((text) => parseRuleString(text.replace(/:\*\)$/, ' *)'))) as [ParsedRule, ParsedRule]; // `git:*` is `git *`
  const tool = a.tool.toLowerCase(); // Devin has `exec` and `Exec(git)`
  if (tool !== b.tool.toLowerCase() || a.specifier === undefined) return tool === b.tool.toLowerCase();
  if (tool === 'exec') return startsWith(b.specifier ?? '', a.specifier);
  return tool === 'bash' && /^[^*?]*\*?$/.test(a.specifier) && patternCovers(a.specifier, b.specifier ?? '*');
}
const losesRule = (before: unknown, after: unknown[]): boolean => list(before).some((rule) => !after.some((kept) => keepsRule(kept, rule)));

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
      if (before[key] !== undefined && isLooser(key, before[key], after[key])) return key;
    }
  }
  if (losesZedRule(object(object(before.agent).tool_permissions), object(object(after.agent).tool_permissions))) return 'agent.tool_permissions';
  if (removed(object(before.autoRun).block_instructions, object(after.autoRun).block_instructions)) return 'autoRun.block_instructions';
  const core = object(before.tools).core;
  if (core !== undefined && removed(object(after.tools).core, core)) return 'tools.core'; // the only tools that Gemini may use
  for (const key of ['permissions', 'permission', 'security']) {
    const a = object(before[key]);
    const b = object(after[key]);
    // What was asked for and is denied now did not get weaker.
    const lost = [...(losesRule(a.ask, [...list(b.ask), ...list(b.deny)]) ? ['ask'] : []), ...(losesRule(a.deny, list(b.deny)) ? ['deny'] : [])];
    if (lost.length) return lost.map((effect) => `${key}.${effect}`).join(', ');
    if (isLooser('defaultMode', modeOf(a), modeOf(b))) return 'permissions.defaultMode';
    const off = Object.keys(a).find((name) => SWITCHES.test(name) && isOn(a[name]) && !isOn(b[name]));
    if (off) return `${key}.${off}`;
  }
  return undefined;
}

const policies = (v: unknown): Config[] => list(object(v).rule).map(object);
const strength = (rule: Config): number => (rule.decision === 'ask_user' ? 1 : rank(rule.decision));

/** True when the planned rule `next` is about something else than `rule`, or about only a part of it. */
function isOtherOrPart(next: Config, rule: Config): boolean {
  const names = (value: unknown): string[] => [value ?? '*'].flat().map(String);
  const pairs = names(next.toolName).flatMap((a) => names(rule.toolName).map((b) => [a, b] as const));
  if (pairs.every(([a, b]) => !patternCovers(a, b) && !patternCovers(b, a))) return true;
  const known = new Set(['toolName', 'commandPrefix', 'decision', 'priority', 'denyMessage']);
  if (Object.keys(rule).some((key) => !known.has(key))) return false; // a matcher that is not understood here
  if (pairs.some(([a, b]) => a !== b && patternCovers(a, b))) return false;
  if (pairs.every(([a, b]) => a !== b)) return true;
  if (next.commandPrefix === undefined) return false;
  const prefixes = names(rule.commandPrefix ?? '');
  return names(next.commandPrefix).every((prefix) => prefixes.every((own) => own !== prefix && !own.startsWith(prefix)));
}

/** Higher Gemini policy priorities win. Treat ties and unknown matchers conservatively. */
export function overridesPolicy(own: unknown, planned: unknown): boolean {
  return policies(own).some((rule) => policies(planned).some((next) =>
    strength(rule) > strength(next) && !(Number(rule.priority) > Number(next.priority)) && !isOtherOrPart(next, rule)));
}

/**
 * True when a restriction of one of our own policy files is not in the new
 * version.  In both formats a rule for the first words covers longer commands.
 */
export function losesPolicy(file: string, before: string, after: string): boolean {
  if (file.endsWith('.toml')) {
    const old = parseConfig('toml', before).value;
    if (!old) return /deny|ask_user/.test(before);
    const next = policies(parseConfig('toml', after).value);
    const rest = (rule: Config): Config => ({ ...rule, decision: 0, priority: 0, commandPrefix: 0 });
    const prefixes = (rule: Config): string[] => [rule.commandPrefix ?? ''].flat().map(String);
    // A wider rule with less priority may only be a default, below what is allowed by name.
    const keeps = (other: Config, rule: Config): boolean => equal(other.commandPrefix, rule.commandPrefix) || (Number(other.priority) >= Number(rule.priority)
      && prefixes(rule).every((own) => prefixes(other).some((prefix) => prefix === '' || startsWith(own, prefix))));
    return policies(old).some((rule) => strength(rule) > 0
      && !next.some((other) => strength(other) >= strength(rule) && equal(rest(other), rest(rule)) && keeps(other, rule)));
  }
  const [own, next] = [parsePrefixRules(before), parsePrefixRules(after)];
  if (own.errors.length > 0) return /forbidden|prompt/.test(before);
  return own.rules.some((rule) => rank(rule.decision) > 0
    && !next.rules.some((other) => rank(other.decision) >= rank(rule.decision) && other.pattern.every((word, i) => equal(word, rule.pattern[i]))));
}
