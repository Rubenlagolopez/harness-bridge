import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import {
  findCanonicalPlaceholders,
  getAdapter,
  implementedAdapters,
  parseFrontmatter,
  parseJsonc,
  type ArtifactKind,
  type Bundle,
  type Diagnostic,
  type HarnessId,
  type Hook,
  type McpServer,
} from '../src/index.js';
import { hookItemName } from '../src/adapters/common.js';
import {
  ALL,
  fixtureDir,
  fixtureExists,
  makeTempDir,
  removeDir,
  stripForCompare,
  writePlan,
} from './helpers.js';

/**
 * Exact-item diagnostic matching (F-12): diagnostics cover an item only when
 * their `item` field equals the canonical item name (never substring matches).
 */
function diagCovers(diags: Diagnostic[], kind: ArtifactKind, item: string): boolean {
  return diags.some((d) => d.kind === kind && d.item === item);
}

function diagMentions(diags: Diagnostic[], kind: ArtifactKind, item: string, field: RegExp): boolean {
  return diags.some((d) => d.kind === kind && d.item === item && field.test(d.message));
}

function isSameList(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  const s1 = [...left].sort();
  const s2 = [...right].sort();
  return s1.every((v, i) => v === s2[i]);
}

function hookMatchesFor(hook: Hook): (h: Hook) => boolean {
  return (h: Hook): boolean =>
    h.event === hook.event &&
    h.type === hook.type &&
    h.command === hook.command &&
    h.url === hook.url &&
    h.prompt === hook.prompt;
}

function hookDiagsFor(diags: Diagnostic[], hook: Hook): Diagnostic[] {
  const item = hookItemName(hook);
  return diags.filter(
    (d) =>
      d.kind === 'hooks' &&
      (d.item === item || d.item === hook.event || d.item?.startsWith(`${hook.event}:`)),
  );
}

interface PresentItem {
  kind: ArtifactKind;
  item: string;
}

/** Assert no source item is silently missing: present in target IR or covered by a diagnostic. */
function assertNoSilentLoss(source: Bundle, target: Bundle, planDiags: Diagnostic[]): PresentItem[] {
  const missing: string[] = [];
  const presentItems: PresentItem[] = [];

  for (const ins of source.instructions) {
    const body = ins.body.trim();
    const actual =
      target.instructions.some((t) => t.name === ins.name) ||
      (body.length > 0 && target.instructions.some((t) => t.body.includes(body))) ||
      (body.length === 0 && target.instructions.some((t) => t.name === ins.name || t.body === ''));
    if (!actual && !diagCovers(planDiags, 'instructions', ins.name)) missing.push(`instructions:${ins.name}`);
    else if (actual) presentItems.push({ kind: 'instructions', item: ins.name });
  }

  for (const rule of source.rules) {
    const body = rule.body.trim();
    const actual =
      target.rules.some((r) => r.name === rule.name) ||
      (body.length > 0 && target.instructions.some((t) => t.body.includes(body)));
    if (!actual && !diagCovers(planDiags, 'rules', rule.name)) missing.push(`rules:${rule.name}`);
    else if (actual) presentItems.push({ kind: 'rules', item: rule.name });
  }

  for (const skill of source.skills) {
    const actual = target.skills.some((s) => s.name === skill.name);
    if (!actual && !diagCovers(planDiags, 'skills', skill.name)) missing.push(`skills:${skill.name}`);
    else if (actual) presentItems.push({ kind: 'skills', item: skill.name });
  }

  for (const cmd of source.commands) {
    const actual =
      target.commands.some((c) => c.name === cmd.name) || target.skills.some((s) => s.name === cmd.name);
    if (!actual && !diagCovers(planDiags, 'commands', cmd.name)) missing.push(`commands:${cmd.name}`);
    else if (actual) presentItems.push({ kind: 'commands', item: cmd.name });
  }

  for (const agent of source.agents) {
    const actual = target.agents.some((a) => a.name === agent.name);
    if (!actual && !diagCovers(planDiags, 'agents', agent.name)) missing.push(`agents:${agent.name}`);
    else if (actual) presentItems.push({ kind: 'agents', item: agent.name });
  }

  for (const server of source.mcpServers) {
    const actual = target.mcpServers.some((m) => m.name === server.name);
    if (!actual && !diagCovers(planDiags, 'mcp', server.name)) missing.push(`mcp:${server.name}`);
    else if (actual) presentItems.push({ kind: 'mcp', item: server.name });
  }

  for (const hook of source.hooks) {
    const actual = target.hooks.some(hookMatchesFor(hook));
    if (!actual) {
      // Each lost hook must be accounted for by a diagnostic naming its event
      // (or event:matcher); when several hooks share an event we require one
      // diagnostic per lost hook, not a single shared mention.
      const event = hook.event;
      const allDiagsForEvent = planDiags.filter(
        (d) => d.kind === 'hooks' && (d.item === event || d.item?.startsWith(`${event}:`)),
      );
      const missingForEvent = source.hooks.filter(
        (h) => h.event === event && !target.hooks.some(hookMatchesFor(h)),
      ).length;
      if (allDiagsForEvent.length < missingForEvent) {
        missing.push(`hooks:${event}`);
      }
    } else {
      presentItems.push({ kind: 'hooks', item: hook.event });
    }
  }

  if (source.permissions) {
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      for (const rule of source.permissions[effect]) {
        const actual = (target.permissions?.[effect] ?? []).includes(rule);
        if (!actual && !diagCovers(planDiags, 'permissions', rule)) missing.push(`permissions:${effect}:${rule}`);
        else if (actual) presentItems.push({ kind: 'permissions', item: rule });
      }
    }
  }

  expect(missing, `silently lost items: ${missing.join(', ')}`).toEqual([]);
  return presentItems;
}

// Diagnostics whose code is `dropped` but which only report a lost sub-field /
// feature of an artifact that was still written (F-01 paths, field losses).
function isFieldLevelDropped(d: Diagnostic): boolean {
  const m = d.message;
  return (
    /^Field '/.test(m) ||
    /^Config field '/.test(m) ||
    /^Supporting file /.test(m) ||
    /^Skill .*(allowedTools|license|compatibility|metadata|disableModelInvocation)\b/i.test(m) ||
    /^Skill '.+' paths scoping\b/.test(m) ||
    /^Command (description|argumentHint|agent|allowedTools|model|tools selection)\b/.test(m) ||
    /^(Prompt-file|Workflow) frontmatter field\b/.test(m) ||
    /^Rule description\b/.test(m) ||
    /^Agent (?:'[^']+' )?(?:tools|disallowedTools)\b/.test(m) ||
    /^(?:Remote )?MCP server '.+' (?:has|uses)\b/.test(m) ||
    /^Hook (?:matcher|timeout)\b/.test(m) ||
    /frontmatter\.[A-Za-z0-9_-]+/.test(m) ||
    /disableModelInvocation\b/.test(m) ||
    /allowedTools\b/.test(m) ||
    /argumentHint\b/.test(m) ||
    /includeTools|excludeTools|timeoutMs\b/.test(m) ||
    /unsafe path/.test(m)
  );
}

/** T-4: an item present in the target re-read must not have a whole-item `dropped` diagnostic. */
function assertNoWholeItemDropped(presentItems: PresentItem[], planDiags: Diagnostic[]): void {
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const { kind, item } of presentItems) {
    const key = `${kind}:${item}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const d of planDiags) {
      if (d.kind !== kind || d.code !== 'dropped' || d.item !== item) continue;
      if (isFieldLevelDropped(d)) continue;
      failures.push(`${kind}:${item} — ${d.message}`);
    }
  }
  expect(failures, `whole-item dropped diagnostics for items present in target:\n${failures.join('\n')}`).toEqual([]);
}

/** F-12: field-level assertions for skills, MCP servers and hooks. */
function assertFieldFidelity(source: Bundle, target: Bundle, planDiags: Diagnostic[]): void {
  const failures: string[] = [];

  for (const skill of source.skills) {
    const targetSkill = target.skills.find((s) => s.name === skill.name);
    if (!targetSkill) continue;
    if (skill.paths !== undefined && skill.paths.length > 0 && !isSameList(skill.paths, targetSkill.paths)) {
      if (!diagMentions(planDiags, 'skills', skill.name, /paths?/i)) {
        failures.push(`skills:${skill.name} paths lost without diagnostic (source ${JSON.stringify(skill.paths)}, target ${JSON.stringify(targetSkill.paths)})`);
      }
    }
    if (skill.license !== undefined && targetSkill.license !== skill.license) {
      if (!diagMentions(planDiags, 'skills', skill.name, /license/i)) {
        failures.push(`skills:${skill.name} license lost without diagnostic (source ${JSON.stringify(skill.license)}, target ${JSON.stringify(targetSkill.license)})`);
      }
    }
    if (skill.allowedTools !== undefined && skill.allowedTools.length > 0 && !isSameList(skill.allowedTools, targetSkill.allowedTools)) {
      if (!diagMentions(planDiags, 'skills', skill.name, /allowed-?tools/i)) {
        failures.push(`skills:${skill.name} allowedTools lost without diagnostic (source ${JSON.stringify(skill.allowedTools)}, target ${JSON.stringify(targetSkill.allowedTools)})`);
      }
    }
    if (
      skill.disableModelInvocation !== undefined &&
      targetSkill.disableModelInvocation !== skill.disableModelInvocation
    ) {
      if (!diagMentions(planDiags, 'skills', skill.name, /disableModelInvocation|disable-model-invocation|autoinvoke|model[- ]invocation/i)) {
        failures.push(`skills:${skill.name} disableModelInvocation lost without diagnostic (source ${skill.disableModelInvocation}, target ${targetSkill.disableModelInvocation})`);
      }
    }
  }

  for (const server of source.mcpServers) {
    const targetServer: McpServer | undefined = target.mcpServers.find((m) => m.name === server.name);
    if (!targetServer) continue;
    if (targetServer.transport !== server.transport) {
      if (!diagMentions(planDiags, 'mcp', server.name, /transport|sse|streamable/i)) {
        failures.push(`mcp:${server.name} transport lost without diagnostic (source ${server.transport}, target ${targetServer.transport})`);
      }
    }
    if (server.transport === 'stdio') {
      if (targetServer.command !== server.command || !isSameList(server.args, targetServer.args)) {
        if (!diagMentions(planDiags, 'mcp', server.name, /command|args|endpoint|transport/i)) {
          failures.push(`mcp:${server.name} stdio endpoint lost without diagnostic (source ${server.command} ${JSON.stringify(server.args)}, target ${targetServer.command} ${JSON.stringify(targetServer.args)})`);
        }
      }
    } else if (targetServer.url !== server.url) {
      if (!diagMentions(planDiags, 'mcp', server.name, /url|endpoint|transport/i)) {
        failures.push(`mcp:${server.name} url lost without diagnostic (source ${server.url}, target ${targetServer.url})`);
      }
    }
    if (server.timeoutMs !== undefined && targetServer.timeoutMs !== server.timeoutMs) {
      if (!diagMentions(planDiags, 'mcp', server.name, /timeout/i)) {
        failures.push(`mcp:${server.name} timeoutMs lost without diagnostic (source ${server.timeoutMs}, target ${targetServer.timeoutMs})`);
      }
    }
    if (server.env !== undefined) {
      for (const k of Object.keys(server.env)) {
        if (targetServer.env && Object.prototype.hasOwnProperty.call(targetServer.env, k)) continue;
        if (!diagMentions(planDiags, 'mcp', server.name, /env|environment/i)) {
          failures.push(`mcp:${server.name} env key '${k}' lost without diagnostic`);
        }
        break;
      }
    }
    if (server.headers !== undefined) {
      for (const k of Object.keys(server.headers)) {
        if (targetServer.headers && Object.prototype.hasOwnProperty.call(targetServer.headers, k)) continue;
        if (!diagMentions(planDiags, 'mcp', server.name, /header/i)) {
          failures.push(`mcp:${server.name} header key '${k}' lost without diagnostic`);
        }
        break;
      }
    }
  }

  for (const hook of source.hooks) {
    const matched = target.hooks.find(hookMatchesFor(hook));
    const eventDiags = hookDiagsFor(planDiags, hook);
    if (matched) {
      // event and type are equality-checked by hookMatchesFor.
      if (hook.matcher !== undefined && matched.matcher !== hook.matcher) {
        if (!eventDiags.some((d) => /matcher/i.test(d.message))) {
          failures.push(`hooks:${hook.event} matcher lost without diagnostic (source ${hook.matcher}, target ${matched.matcher})`);
        }
      }
      continue;
    }
    // Lost/approximated hook: require a diagnostic naming the event/hook.
    if (eventDiags.length === 0) {
      failures.push(`hooks:${hook.event} lost without a hook diagnostic naming its event`);
    }
  }

  expect(failures, `field fidelity failures:\n${failures.join('\n')}`).toEqual([]);
}

/** O-02/O-03: every canonical token in a source body is preserved or diagnosed. */
function assertPlaceholderTokens(source: Bundle, target: Bundle, planDiags: Diagnostic[]): void {
  const failures: string[] = [];
  const check = (kind: 'skills' | 'commands', item: { name: string; body: string }): void => {
    const tokens = [...new Set(findCanonicalPlaceholders(item.body).map((m) => m.token.raw))];
    if (tokens.length === 0) return;
    const targetBody =
      kind === 'skills'
        ? (target.skills.find((s) => s.name === item.name)?.body ?? target.commands.find((c) => c.name === item.name)?.body)
        : (target.commands.find((c) => c.name === item.name)?.body ?? target.skills.find((s) => s.name === item.name)?.body);
    if (targetBody === undefined) return; // whole item loss is covered by assertNoSilentLoss
    for (const raw of tokens) {
      if (targetBody.includes(raw)) continue;
      const diagnosed = planDiags.some(
        (d) =>
          d.kind === kind &&
          d.item === item.name &&
          (d.code === 'lossy' || d.code === 'dropped' || d.code === 'approximated'),
      );
      if (!diagnosed) {
        failures.push(`${kind}:${item.name} placeholder ${raw} lost without diagnostic naming the item`);
      }
    }
  };
  for (const skill of source.skills) check('skills', skill);
  for (const cmd of source.commands) check('commands', cmd);
  expect(failures, `placeholder loss failures:\n${failures.join('\n')}`).toEqual([]);
}

async function validatePlannedFilesParse(
  outDir: string,
  files: { path: string; content: string | Uint8Array }[],
): Promise<void> {
  for (const f of files) {
    const abs = path.join(outDir, ...f.path.split('/'));
    const disk = await fs.readFile(abs);
    const text = typeof f.content === 'string' ? f.content : disk.toString('utf8');
    if (f.path.endsWith('.json') || f.path.endsWith('.jsonc') || f.path.endsWith('.mcp.json')) {
      const parsed = parseJsonc(text);
      expect(parsed.errors, `invalid JSON in ${f.path}: ${parsed.errors.join('; ')}`).toEqual([]);
      expect(() => JSON.parse(text)).not.toThrow();
    } else if (f.path.endsWith('.toml')) {
      expect(() => parseToml(text)).not.toThrow();
    } else if (f.path.endsWith('.md') || f.path.endsWith('.mdc')) {
      const parsed = parseFrontmatter(text);
      expect(parsed.error, `invalid frontmatter in ${f.path}: ${parsed.error}`).toBeUndefined();
    } else if (
      f.path.endsWith('.yml') ||
      f.path.endsWith('.yaml') ||
      path.posix.basename(f.path) === '.roomodes'
    ) {
      expect(() => parseYaml(text), `invalid YAML in ${f.path}`).not.toThrow();
    }
  }
}

const active = implementedAdapters();

/**
 * Matrix: every implemented source x every implemented target.  New adapters
 * with supports != none are included automatically as soon as they have a
 * fixture directory; missing fixtures fail with a clear message.
 */
describe('conversion matrix: every implemented source x every implemented target', () => {
  for (const sourceAdapter of active) {
    for (const targetAdapter of active) {
      it(`${sourceAdapter.id} -> ${targetAdapter.id}`, async () => {
        expect(
          await fixtureExists(sourceAdapter.id),
          `missing fixture directory test/fixtures/${sourceAdapter.id}`,
        ).toBe(true);

        const source = await sourceAdapter.read(fixtureDir(sourceAdapter.id as HarnessId), {
          scope: 'project',
          kinds: ALL,
        });
        expect(source.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

        const plan = targetAdapter.plan(source, { kinds: ALL });
        expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

        const out = await makeTempDir(`hb-matrix-${sourceAdapter.id}-${targetAdapter.id}-`);
        try {
          await writePlan(out, plan.files);
          await validatePlannedFilesParse(out, plan.files);

          const target = await targetAdapter.read(out, { scope: 'project', kinds: ALL });
          const badRead = target.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
          expect(badRead, `target re-read diagnostics: ${JSON.stringify(badRead)}`).toEqual([]);

          const presentItems = assertNoSilentLoss(source, target, plan.diagnostics);
          assertNoWholeItemDropped(presentItems, plan.diagnostics);
          assertFieldFidelity(source, target, plan.diagnostics);
          assertPlaceholderTokens(source, target, plan.diagnostics);

          // Round-trip stability of the target IR: plan/re-read must be parseable JSON-serialisable IR.
          expect(() => JSON.stringify(stripForCompare(target))).not.toThrow();
        } finally {
          await removeDir(out);
        }
      });
    }
  }

  it('discovers every implemented adapter automatically', () => {
    const expected = new Set(active.map((a) => a.id));
    for (const id of ['claude-code', 'opencode', 'agents-md']) {
      // Reference adapters are present; new adapters are covered by the loop above.
      if (expected.has(id)) expect(getAdapter(id).supports).toBeDefined();
    }
    expect(active.length).toBeGreaterThanOrEqual(3);
  });
});
