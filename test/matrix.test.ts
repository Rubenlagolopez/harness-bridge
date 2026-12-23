import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import {
  findCanonicalPlaceholders,
  fromCanonicalTool,
  getAdapter,
  implementedAdapters,
  parseFrontmatter,
  parseJsonc,
  parseRuleString,
  validateContent,
  type ArtifactKind,
  type Bundle,
  type Diagnostic,
  type HarnessId,
  type Hook,
  type McpServer,
  type PlannedFile,
} from '../src/index.js';
import { hookItemName } from '../src/adapters/common.js';
import {
  ALL,
  fixtureDir,
  fixtureExists,
  makeTempDir,
  readFixture,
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

function diagMentions(diags: Diagnostic[], kind: ArtifactKind, item: string, field: RegExp, expectedField?: string): boolean {
  return diags.some(
    (d) =>
      d.kind === kind &&
      d.item === item &&
      field.test(d.message) &&
      (expectedField === undefined || d.field === expectedField),
  );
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

  const hookPresence = new Map<string, { total: number; present: number }>();
  for (const hook of source.hooks) {
    const item = hookItemName(hook);
    const actual = target.hooks.some(hookMatchesFor(hook));
    const counts = hookPresence.get(item) ?? { total: 0, present: 0 };
    counts.total += 1;
    if (actual) counts.present += 1;
    hookPresence.set(item, counts);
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
    }
  }
  // Two hooks can share an item name (same event:matcher, different handler
  // type).  Treat the item as present only when every hook with that name is
  // present, so a dropped sibling's diagnostic is not attributed to the one
  // that was written.
  for (const [item, counts] of hookPresence) {
    if (counts.present === counts.total) presentItems.push({ kind: 'hooks', item });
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

/**
 * T-4 / R-1: an item present in the target re-read must not carry a
 * whole-item `dropped` diagnostic (no message-based exemptions).  Field-level
 * losses on written items use `lossy`/`approximated` and must set `field`;
 * whole-item `dropped` diagnostics never carry `field`.
 */
function assertNoWholeItemDropped(presentItems: PresentItem[], planDiags: Diagnostic[]): void {
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const { kind, item } of presentItems) {
    const key = `${kind}:${item}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const d of planDiags) {
      if (d.kind !== kind || d.item !== item) continue;
      if (d.code === 'dropped') {
        failures.push(`${kind}:${item} — whole-item dropped diagnostic for present item: ${d.message}`);
      }
      if (d.field !== undefined && d.code === 'dropped') {
        failures.push(`${kind}:${item} — dropped diagnostic carries field '${d.field}': ${d.message}`);
      }
      if (d.field !== undefined && d.field.trim().length === 0) {
        failures.push(`${kind}:${item} — empty field on diagnostic: ${d.message}`);
      }
    }
  }
  for (const d of planDiags) {
    if (d.code === 'dropped' && d.field !== undefined) {
      failures.push(`whole-item dropped diagnostic must not set field ('${d.field}'): ${d.kind}:${d.item ?? '?'} — ${d.message}`);
    }
    if (d.field !== undefined) {
      if (d.field.trim().length === 0) {
        failures.push(`field-level diagnostic has an empty field: ${d.kind}:${d.item ?? '?'} — ${d.message}`);
      }
      if (d.code !== 'lossy' && d.code !== 'approximated') {
        failures.push(
          `field-level diagnostic must use lossy/approximated, got ${d.code} (field '${d.field}'): ${d.kind}:${d.item ?? '?'} — ${d.message}`,
        );
      }
    }
  }
  expect(failures, `whole-item dropped diagnostics for items present in target:\n${failures.join('\n')}`).toEqual([]);
}

/** Adapters may rewrite `${env:X}` / `${X}` references; the endpoint is the same. */
const sameReferences = (value: string | undefined): string | undefined => value?.replaceAll('${env:', '${');

/**
 * C-5: transport and endpoint of every source MCP server survive exactly, or
 * the server is dropped by name, or a diagnostic with that very `field` says
 * what changed.  A disabled server never comes out enabled.
 */
function assertMcpServersSurvive(
  source: Bundle,
  target: Bundle,
  planned: PlannedFile[],
  planDiags: Diagnostic[],
  failures: string[],
): void {
  for (const server of source.mcpServers) {
    const own = planDiags.filter((d) => d.kind === 'mcp' && d.item === server.name);
    const written = target.mcpServers.find((m) => m.name === server.name);
    if (!written) {
      if (own.some((d) => d.code === 'dropped' && d.level === 'warn' && d.field === undefined)) continue;
      // Global-only settings go to a snippet that a project read does not see.
      const snippet = planned.find((f) => f.path.startsWith('harness-bridge-out/') && String(f.content).includes(JSON.stringify(server.name)));
      const endpoint = JSON.stringify(server.transport === 'stdio' ? server.command : server.url);
      if (!snippet || !String(snippet.content).includes(endpoint)) failures.push(`mcp:${server.name} is neither written nor dropped`);
      if (server.enabled === false && !/"disabled": true/.test(String(snippet?.content))) failures.push(`mcp:${server.name} lost enabled:false`);
      continue;
    }
    const diagnosed = (field: string): boolean => own.some((d) => d.field === field);
    if (written.transport !== server.transport && !diagnosed('transport')) failures.push(`mcp:${server.name} transport changed`);
    if (sameReferences(written.command) !== sameReferences(server.command)) failures.push(`mcp:${server.name} command changed`);
    if (sameReferences(written.url) !== sameReferences(server.url)) failures.push(`mcp:${server.name} url changed`);
    if (JSON.stringify(written.args ?? []).replaceAll('${env:', '${') !== JSON.stringify(server.args ?? []).replaceAll('${env:', '${')) {
      failures.push(`mcp:${server.name} args changed`);
    }
    if (server.enabled === false && written.enabled !== false) failures.push(`mcp:${server.name} is disabled but came out enabled`);
    for (const field of ['startupTimeoutMs', 'autoApproveTools', 'headersHelper'] as const) {
      const value = server[field];
      if (value === undefined || JSON.stringify(value) === JSON.stringify(written[field]) || diagnosed(field)) continue;
      failures.push(`mcp:${server.name} ${field} lost without diagnostic`);
    }
    for (const [key, value] of Object.entries(server.oauth ?? {})) {
      const kept = JSON.stringify((written.oauth as Record<string, unknown> | undefined)?.[key]) === JSON.stringify(value);
      if (!kept && !diagnosed(`oauth.${key}`)) failures.push(`mcp:${server.name} oauth.${key} lost without diagnostic`);
    }
  }
}

/** F-12: field-level assertions for skills, MCP servers and hooks. */
function assertFieldFidelity(source: Bundle, target: Bundle, planDiags: Diagnostic[], planned: PlannedFile[]): void {
  const failures: string[] = [];

  for (const skill of source.skills) {
    const targetSkill = target.skills.find((s) => s.name === skill.name);
    if (!targetSkill) continue;
    if (skill.paths !== undefined && skill.paths.length > 0 && !isSameList(skill.paths, targetSkill.paths)) {
      if (!diagMentions(planDiags, 'skills', skill.name, /paths?/i, 'paths')) {
        failures.push(`skills:${skill.name} paths lost without diagnostic (source ${JSON.stringify(skill.paths)}, target ${JSON.stringify(targetSkill.paths)})`);
      }
    }
    if (skill.license !== undefined && targetSkill.license !== skill.license) {
      if (!diagMentions(planDiags, 'skills', skill.name, /license/i, 'license')) {
        failures.push(`skills:${skill.name} license lost without diagnostic (source ${JSON.stringify(skill.license)}, target ${JSON.stringify(targetSkill.license)})`);
      }
    }
    if (skill.allowedTools !== undefined && skill.allowedTools.length > 0 && !isSameList(skill.allowedTools, targetSkill.allowedTools)) {
      if (!diagMentions(planDiags, 'skills', skill.name, /allowed-?tools/i, 'allowedTools')) {
        failures.push(`skills:${skill.name} allowedTools lost without diagnostic (source ${JSON.stringify(skill.allowedTools)}, target ${JSON.stringify(targetSkill.allowedTools)})`);
      }
    }
    if (
      skill.disableModelInvocation !== undefined &&
      targetSkill.disableModelInvocation !== skill.disableModelInvocation
    ) {
      if (!diagMentions(planDiags, 'skills', skill.name, /disableModelInvocation|disable-model-invocation|autoinvoke|model[- ]invocation/i, 'disableModelInvocation')) {
        failures.push(`skills:${skill.name} disableModelInvocation lost without diagnostic (source ${skill.disableModelInvocation}, target ${targetSkill.disableModelInvocation})`);
      }
    }
  }

  for (const server of source.mcpServers) {
    const targetServer: McpServer | undefined = target.mcpServers.find((m) => m.name === server.name);
    if (!targetServer) continue;
    if (targetServer.transport !== server.transport) {
      if (!diagMentions(planDiags, 'mcp', server.name, /transport|sse|streamable/i, 'transport')) {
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
      if (!diagMentions(planDiags, 'mcp', server.name, /timeout/i, 'timeoutMs')) {
        failures.push(`mcp:${server.name} timeoutMs lost without diagnostic (source ${server.timeoutMs}, target ${targetServer.timeoutMs})`);
      }
    }
    if (server.env !== undefined) {
      for (const k of Object.keys(server.env)) {
        if (targetServer.env && Object.prototype.hasOwnProperty.call(targetServer.env, k)) continue;
        if (!diagMentions(planDiags, 'mcp', server.name, /env|environment/i, 'env')) {
          failures.push(`mcp:${server.name} env key '${k}' lost without diagnostic`);
        }
        break;
      }
    }
    if (server.headers !== undefined) {
      for (const k of Object.keys(server.headers)) {
        if (targetServer.headers && Object.prototype.hasOwnProperty.call(targetServer.headers, k)) continue;
        if (!diagMentions(planDiags, 'mcp', server.name, /header/i, 'headers')) {
          failures.push(`mcp:${server.name} header key '${k}' lost without diagnostic`);
        }
        break;
      }
    }
  }

  assertMcpServersSurvive(source, target, planned, planDiags, failures);

  for (const hook of source.hooks) {
    const matched = target.hooks.find(hookMatchesFor(hook));
    const eventDiags = hookDiagsFor(planDiags, hook);
    if (matched) {
      // event and type are equality-checked by hookMatchesFor.
      if (hook.matcher !== undefined && matched.matcher !== hook.matcher) {
        if (!eventDiags.some((d) => /matcher/i.test(d.message) && d.field === 'matcher')) {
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

/**
 * F-09: every permission rule emitted into the target must use a tool the
 * target's tool map knows (or a documented adapter pseudo-tool) or be
 * explicitly diagnosed as approximated/lossy.
 */
function assertPermissionRulesKnownOrDiagnosed(
  source: Bundle,
  target: Bundle,
  targetId: HarnessId,
  planDiags: Diagnostic[],
): void {
  const pseudoPermissionTools: Partial<Record<HarnessId, ReadonlySet<string>>> = {
    opencode: new Set([
      '*',
      'list',
      'todo',
      'external_directory',
      'question',
      'lsp',
      'doom_loop',
      'generate_image',
      'execute',
      'opencode_list_mcp_resources',
      'opencode_read_mcp_resource',
    ]),
    zed: new Set(['*']),
    windsurf: new Set(['write']),
    grok: new Set(['*']),
  };
  const ctx = { mcpServers: target.mcpServers.map((s) => s.name) };
  const sourceMappedTools = new Set<string>();
  for (const effect of ['allow', 'ask', 'deny'] as const) {
    for (const rule of source.permissions?.[effect] ?? []) {
      const conv = fromCanonicalTool(targetId, parseRuleString(rule).tool, ctx);
      if (conv.known) sourceMappedTools.add(conv.name);
    }
  }
  const failures: string[] = [];
  for (const effect of ['allow', 'ask', 'deny'] as const) {
    for (const rule of target.permissions?.[effect] ?? []) {
      const parsed = parseRuleString(rule);
      const known =
        fromCanonicalTool(targetId, parsed.tool, ctx).known ||
        pseudoPermissionTools[targetId]?.has(parsed.tool) === true ||
        sourceMappedTools.has(parsed.tool);
      if (known) continue;
      const diagnosed = planDiags.some(
        (d) =>
          d.kind === 'permissions' &&
          d.item === rule &&
          (d.code === 'approximated' || d.code === 'lossy'),
      );
      if (!diagnosed) {
        failures.push(`${effect}:${rule} uses canonical tool '${parsed.tool}' with no ${targetId} mapping and no diagnostic`);
      }
    }
  }
  expect(failures, `emitted permission rules use unmapped canonical tools:\n${failures.join('\n')}`).toEqual([]);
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
          const invalid = plan.files
            .flatMap((f) => (typeof f.content === 'string' ? (validateContent(targetAdapter.id, f.path, f.content) ?? []) : []))
            .filter((issue) => issue.level !== 'info');
          expect(invalid, 'planned files do not follow the documented format').toEqual([]);

          const target = await targetAdapter.read(out, { scope: 'project', kinds: ALL });
          const badRead = target.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
          expect(badRead, `target re-read diagnostics: ${JSON.stringify(badRead)}`).toEqual([]);

          const presentItems = assertNoSilentLoss(source, target, plan.diagnostics);
          assertNoWholeItemDropped(presentItems, plan.diagnostics);
          assertFieldFidelity(source, target, plan.diagnostics, plan.files);
          assertPlaceholderTokens(source, target, plan.diagnostics);
          assertPermissionRulesKnownOrDiagnosed(source, target, targetAdapter.id, plan.diagnostics);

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

describe('diagnostic code policy (R-1): whole-item dropped vs field-level lossy', () => {
  async function planFromClaude(target: HarnessId) {
    const bundle = await readFixture('claude-code');
    return getAdapter(target).plan(bundle, { kinds: ALL });
  }

  function fieldDiag(plan: { diagnostics: Diagnostic[] }, kind: ArtifactKind, item: string, field: string) {
    return plan.diagnostics.find((d) => d.kind === kind && d.item === item && d.field === field);
  }

  it('reports skill/agent/MCP field losses as lossy with field and keeps whole-item drops as dropped without field', async () => {
    const cursor = await planFromClaude('cursor');
    const deploy = cursor.diagnostics.filter((d) => d.kind === 'skills' && d.item === 'deploy');
    expect(deploy.every((d) => d.code !== 'dropped')).toBe(true);
    for (const field of ['allowedTools', 'license', 'compatibility']) {
      const d = fieldDiag(cursor, 'skills', 'deploy', field);
      expect(d, `cursor deploy ${field}`).toBeDefined();
      expect(d!.code).toBe('lossy');
      expect(d!.message.endsWith('; dropped')).toBe(false);
    }
    const cursorHttpHook = cursor.diagnostics.find(
      (d) => d.kind === 'hooks' && d.item === 'sessionStart:startup' && d.code === 'dropped',
    );
    expect(cursorHttpHook).toBeDefined();
    expect(cursorHttpHook!.field).toBeUndefined();

    const copilot = await planFromClaude('copilot');
    expect(fieldDiag(copilot, 'skills', 'deploy', 'compatibility')?.code).toBe('lossy');
    expect(fieldDiag(copilot, 'skills', 'deploy', 'metadata')?.code).toBe('lossy');
    expect(fieldDiag(copilot, 'agents', 'code-reviewer', 'disallowedTools')?.code).toBe('lossy');
    expect(fieldDiag(copilot, 'mcp', 'api-server', 'timeoutMs')?.code).toBe('lossy');
    const copilotSse = copilot.diagnostics.find((d) => d.kind === 'mcp' && d.item === 'sse-server');
    expect(copilotSse).toMatchObject({ code: 'dropped' });
    expect(copilotSse!.field).toBeUndefined();

    const codex = await planFromClaude('codex');
    for (const field of ['allowedTools', 'license', 'compatibility', 'metadata']) {
      expect(fieldDiag(codex, 'skills', 'deploy', field)?.code, `codex deploy ${field}`).toBe('lossy');
    }
    expect(fieldDiag(codex, 'agents', 'code-reviewer', 'tools')?.code).toBe('lossy');
    expect(fieldDiag(codex, 'agents', 'code-reviewer', 'disallowedTools')?.code).toBe('lossy');
    expect(codex.diagnostics.find((d) => d.kind === 'mcp' && d.item === 'sse-server')?.code).toBe('dropped');
  });

  it('reports config-level extras and OpenCode skill fields as field-level lossy without renaming items', async () => {
    const opencode = await planFromClaude('opencode');
    const schema = opencode.diagnostics.find((d) => d.kind === 'permissions' && d.item === 'settings.$schema');
    expect(schema).toMatchObject({ code: 'lossy', field: 'settings.$schema', item: 'settings.$schema' });
    const defaultMode = opencode.diagnostics.find(
      (d) => d.kind === 'permissions' && d.item === 'permissions.defaultMode',
    );
    expect(defaultMode).toMatchObject({ code: 'lossy', field: 'permissions.defaultMode' });
    const allowed = fieldDiag(opencode, 'skills', 'deploy', 'allowedTools');
    expect(allowed?.code).toBe('lossy');
    expect(allowed?.message.endsWith('; dropped')).toBe(false);
    expect(opencode.diagnostics.find((d) => d.kind === 'mcp' && d.item === 'sse-server')?.code).toBe('dropped');
    const sse = opencode.diagnostics.find((d) => d.kind === 'mcp' && d.item === 'sse-server');
    expect(sse!.field).toBeUndefined();
  });

  it('keeps whole-item losses dropped without field (agent/MCP/hooks/permissions in Aider)', async () => {
    const aider = await planFromClaude('aider');
    for (const kind of ['agents', 'mcp', 'hooks', 'permissions'] as const) {
      const dropped = aider.diagnostics.filter((d) => d.kind === kind && d.code === 'dropped');
      expect(dropped.length, `aider ${kind}`).toBeGreaterThan(0);
      expect(dropped.every((d) => d.field === undefined)).toBe(true);
    }
    const deploy = aider.diagnostics.filter((d) => d.kind === 'skills' && d.item === 'deploy');
    expect(deploy.some((d) => d.code === 'lossy' && d.field?.includes('allowedTools'))).toBe(true);
    expect(deploy.some((d) => d.code === 'lossy' && d.field === 'files')).toBe(true);
  });
});
