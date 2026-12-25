/**
 * Preview of a conversion without a source tree (roadmap W-4).
 *
 * Nothing here is written down by hand: a made-up project (`explain-sample.ts`)
 * goes through the real adapters.  It is written and read back as the source
 * harness, which leaves what that harness can hold, and is then planned for the
 * target.  The diagnostics say what gets lost and why, and reading the target
 * back tells a changed field from a lost one.
 */

import { isDeepStrictEqual } from 'node:util';
import { getAdapter } from './adapters/registry.js';
import { sampleBundle } from './explain-sample.js';
import { findCanonicalPlaceholders, placeholderFallback, type PlaceholderTokenType } from './ir/placeholders.js';
import { ARTIFACT_KINDS, type Adapter, type ArtifactKind, type Bundle, type Diagnostic, type HarnessId, type Hook, type McpOAuth, type PlannedFile } from './ir/types.js';
import { readBack } from './util/temp-tree.js';

/** `absent`: the source harness has nothing of this kind to convert. */
export type ExplainResult = 'kept' | 'partly' | 'approximated' | 'lost' | 'absent';

export interface ExplainedChange {
  /** Fields, placeholders, or whole items such as a hook event or a kind of rule. */
  what: string[];
  /** The diagnostic a conversion gives, for the first of them. */
  why: string;
}

export interface ExplainedKind {
  kind: ArtifactKind;
  result: ExplainResult;
  /** What arrives unchanged: variants of the kind (hook events, transports, ...) and fields. */
  kept: { items: string[]; fields: string[] };
  /** Still there, but in another form or to be checked. */
  approximated: ExplainedChange[];
  lost: ExplainedChange[];
}

export interface ExplainedTarget {
  id: HarnessId;
  kinds: ExplainedKind[];
  /** Remarks about the target as a whole. */
  notes: string[];
}

export interface Explanation {
  from: HarnessId;
  targets: ExplainedTarget[];
}

export interface ExplainOptions {
  from: HarnessId;
  to: HarnessId | HarnessId[];
  kinds?: ArtifactKind[];
}

/** One sample item: how it is called in diagnostics and in the output, and a bundle with nothing else. */
interface SampleItem {
  item: string;
  label: string;
  /** The label says something, because the kind has several variants. */
  variant: boolean;
  value: object;
  alone: Bundle;
}

/** Fields that identify an item or belong to an adapter; `dir`, `event` and `type` are in the label. */
const NOT_FIELDS = new Set(['name', 'scope', 'sourcePath', 'extra', 'dir', 'event', 'type']);
/** Fields with a value in the sample that appears nowhere else, so it can be searched in the written files. */
const DISTINCTIVE = new Set(['model', 'agent', 'argumentHint']);

/** Shown when a field changes and no diagnostic says so; the tests know every case. */
export const UNEXPLAINED = 'is not read back from the target in the same form; a conversion does not mention it';

export function itemsOf(bundle: Bundle, kind: ArtifactKind): SampleItem[] {
  const { source, mcpServers } = bundle;
  const empty: Bundle = { source, instructions: [], rules: [], skills: [], commands: [], agents: [], mcpServers, hooks: [], diagnostics: [] };
  switch (kind) {
    case 'instructions':
      return bundle.instructions.map((ins) => ({
        item: ins.name, label: ins.dir === '' ? 'in the project root' : 'in a subdirectory', variant: true, value: ins, alone: { ...empty, instructions: [ins] },
      }));
    case 'rules':
      return bundle.rules.map((rule) => ({ item: rule.name, label: rule.name, variant: true, value: rule, alone: { ...empty, rules: [rule] } }));
    case 'skills':
      return bundle.skills.map((skill) => ({ item: skill.name, label: 'the skill itself', variant: false, value: skill, alone: { ...empty, skills: [skill] } }));
    case 'commands':
      return bundle.commands.map((command) => ({ item: command.name, label: 'the command itself', variant: false, value: command, alone: { ...empty, commands: [command] } }));
    case 'agents':
      return bundle.agents.map((agent) => ({ item: agent.name, label: 'the agent itself', variant: false, value: agent, alone: { ...empty, agents: [agent] } }));
    case 'mcp':
      return bundle.mcpServers.map((server) => ({ item: server.name, label: server.name, variant: true, value: server, alone: { ...empty, mcpServers: [server] } }));
    case 'hooks':
      return bundle.hooks.map((hook) => ({
        item: hook.event, label: hook.type === 'command' ? hook.event : `${hook.event} (${hook.type})`, variant: true, value: hook, alone: { ...empty, hooks: [hook] },
      }));
    case 'permissions':
      return (['allow', 'ask', 'deny'] as const).flatMap((effect) =>
        (bundle.permissions?.[effect] ?? []).map((rule) => ({
          item: rule, label: `${effect} ${rule}`, variant: true, value: {}, alone: { ...empty, permissions: { allow: [], ask: [], deny: [], [effect]: [rule] } },
        })),
      );
  }
}

/** The same item after the target read its own files, if it has a counterpart there. */
export function counterpart(target: Bundle, kind: ArtifactKind, sample: SampleItem): object | undefined {
  if (kind === 'hooks') {
    const { event, type, matcher } = sample.value as Hook;
    const hooks = target.hooks.filter((hook) => hook.event === event && hook.type === type);
    return hooks.find((hook) => (hook.matcher === undefined) === (matcher === undefined)) ?? hooks[0];
  }
  const found = itemsOf(target, kind).find((other) => other.item === sample.item);
  return (found ?? (kind === 'commands' ? itemsOf(target, 'skills').find((other) => other.item === sample.item) : undefined))?.value;
}

/** The fields of an item that say something about it; OAuth settings count one by one, as in diagnostics. */
export const fieldsOf = (value: object): [string, unknown][] =>
  Object.entries(value)
    .filter(([name, field]) => !NOT_FIELDS.has(name) && field !== undefined)
    .flatMap(([name, field]): [string, unknown][] =>
      name === 'oauth' ? Object.entries(field as McpOAuth).map(([key, setting]) => [`oauth.${key}`, setting]) : [[name, field]]);

/**
 * The fields a diagnostic is about: `frontmatter.arguments`, `includeTools/excludeTools`,
 * `license, metadata`, or the harness's own `oauth.auth_server_metadata_url`.
 */
export function fieldsIn(d: Diagnostic): string[] {
  if (d.code === 'model') return ['model'];
  return (d.field ?? '')
    .split(/[,/]\s*/)
    .filter((name) => name !== '')
    .map((name) => name.replace(/^frontmatter\./, '').replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()));
}

const PLACEHOLDERS: Record<PlaceholderTokenType, string> = {
  args: 'all arguments',
  arg: 'positional arguments',
  argname: 'named arguments',
  shell: 'shell output',
  file: 'file contents',
  input: 'prompted input',
};

/** Diagnostics that only differ in names, values, paths and placeholders explain the same thing. */
const template = (message: string): string =>
  message
    .replace(/[\w.*-]*\/[\w./*-]+/g, '')
    .replace(/'[^']*'|\{\{.*?\}\}|\[.*\]/g, '')
    .replace(/\((?:[^()]|\([^()]*\))*\)/g, '');

/** Changes grouped by reason. */
class Changes {
  private readonly groups = new Map<string, { why: string; items: string[]; fields: Map<string, string[]> }>();

  private group(message: string): { items: string[]; fields: Map<string, string[]> } {
    const why = message.replace(/; (?:dropped|not carried over)$/, '');
    const key = template(why);
    const group = this.groups.get(key) ?? { why, items: [], fields: new Map<string, string[]>() };
    this.groups.set(key, group);
    return group;
  }

  addItem(label: string, message: string): void {
    this.group(message).items.push(label);
  }

  addField(field: string, sample: SampleItem, message: string): void {
    const { fields } = this.group(message);
    fields.set(field, [...(fields.get(field) ?? []), ...(sample.variant ? [sample.label] : [])]);
  }

  /** `keptFields` are fine in some variants, so for those the affected ones are named. */
  list(keptFields: ReadonlySet<string>): ExplainedChange[] {
    return [...this.groups.values()].map(({ why, items, fields }) => ({
      what: [
        ...new Set([
          ...items,
          ...[...fields].map(([field, labels]) => (keptFields.has(field) && labels.length > 0 ? `${field} of ${labels.join(' and ')}` : field)),
        ]),
      ],
      why,
    }));
  }
}

/** Commands in formats that the adapters read but never write: they plan commands as skills. */
const commandFile = (path: string): PlannedFile => ({
  path,
  content: '---\ndescription: Example command\nargument-hint: "[file]"\n---\nReview $ARGUMENTS and report what you find.\n',
});
const LEGACY_COMMANDS: Partial<Record<HarnessId, PlannedFile>> = {
  codex: commandFile('.codex/prompts/example.md'),
  copilot: commandFile('.github/prompts/example.prompt.md'),
  windsurf: commandFile('.windsurf/workflows/example.md'),
};

async function explainKind(from: Adapter, to: Adapter, kind: ArtifactKind, notes: Set<string>): Promise<ExplainedKind> {
  // Rules and tool lists name MCP servers, so the servers come along to resolve those names.
  // From a generic harness: adapters take the fields of their own harness from `extra`, which the sample lacks.
  const project = from.plan(sampleBundle(from.id === 'agents-md' ? 'aider' : 'agents-md'), { kinds: [kind, 'mcp'] });
  const legacy = kind === 'commands' ? LEGACY_COMMANDS[from.id] : undefined;
  const source = await readBack(from, legacy ? [legacy] : project.files, [kind, 'mcp']);
  const samples = itemsOf(source, kind);
  if (from.supports[kind] === 'none' || samples.length === 0) {
    return { kind, result: 'absent', kept: { items: [], fields: [] }, approximated: [], lost: [] };
  }
  const together = to.plan(source, { kinds: [kind, 'mcp'] });
  // Many targets turn commands into skills.
  const target = await readBack(to, together.files, kind === 'commands' ? ['commands', 'skills', 'mcp'] : [kind, 'mcp']);

  const approximated = new Changes();
  const lost = new Changes();
  const keptItems = new Set<string>();
  const keptFields = new Set<string>();
  let lostItems = 0;
  let approximatedItems = 0;
  for (const sample of samples) {
    const plan = to.plan(sample.alone, { kinds: [kind] });
    const written = plan.files.map((file) => (typeof file.content === 'string' ? file.content : '')).join('\n');
    const own = plan.diagnostics.filter((d) => {
      // A hook is named by its event, with or without the matcher.
      const isOwn = d.kind === kind && (d.item === sample.item || (kind === 'hooks' && d.item?.startsWith(`${sample.item}:`)));
      if (!isOwn) notes.add(d.message);
      return isOwn;
    });
    const dropped = own.find((d) => d.code === 'dropped' && d.field === undefined);
    if (dropped) {
      lostItems += 1;
      lost.addItem(sample.label, dropped.message);
      continue;
    }

    const other = counterpart(target, kind, sample);
    const arrived = new Map(fieldsOf(other ?? {}));
    const fields = new Map(fieldsOf(sample.value));
    const isWritten = (name: string): boolean => DISTINCTIVE.has(name) && written.includes(String(fields.get(name)));
    const changed = new Set<string>();
    let whole = false;
    let remarks = false;
    for (const d of own) {
      const tokens = findCanonicalPlaceholders(d.message).map((match) => match.token);
      const names = fieldsIn(d);
      if (tokens.length > 0) {
        for (const token of tokens) {
          (written.includes(placeholderFallback(token)) ? lost : approximated).addField(PLACEHOLDERS[token.type], sample, d.message);
        }
      } else if (names.length > 0 && kind !== 'permissions') {
        for (const name of names) {
          changed.add(name);
          (arrived.get(name) !== undefined || isWritten(name) || d.code === 'approximated' ? approximated : lost).addField(name, sample, d.message);
        }
      } else {
        whole ||= d.code === 'approximated';
        remarks = true;
        approximated.addItem(sample.label, d.message);
      }
    }
    if (whole) approximatedItems += 1;
    if (sample.variant && !remarks) keptItems.add(sample.label);
    for (const [name, value] of fields) {
      if (changed.has(name)) continue;
      // The text of an item is always there; other fields count when the target reads them back.
      const same = other ? name === 'body' || isDeepStrictEqual(arrived.get(name), value) || isWritten(name) : !whole;
      if (same) keptFields.add(name);
      else if (!whole) approximated.addField(name, sample, UNEXPLAINED);
    }
  }

  const changes = { approximated: approximated.list(keptFields), lost: lost.list(keptFields) };
  const result = ((): ExplainResult => {
    if (lostItems === samples.length) return 'lost';
    if (lostItems + approximatedItems === samples.length) return 'approximated';
    return changes.approximated.length + changes.lost.length === 0 ? 'kept' : 'partly';
  })();
  return { kind, result, kept: { items: [...keptItems], fields: [...keptFields] }, ...changes };
}

/** What a conversion keeps, changes and loses, per target and kind, with the reasons. */
export async function explain(opts: ExplainOptions): Promise<Explanation> {
  const from = getAdapter(opts.from);
  const kinds = opts.kinds && opts.kinds.length > 0 ? opts.kinds : ARTIFACT_KINDS;
  const targets: ExplainedTarget[] = [];
  for (const id of Array.isArray(opts.to) ? opts.to : [opts.to]) {
    const explained: ExplainedKind[] = [];
    const notes = new Set<string>();
    for (const kind of kinds) explained.push(await explainKind(from, getAdapter(id), kind, notes));
    targets.push({ id, kinds: explained, notes: [...notes] });
  }
  return { from: from.id, targets };
}
