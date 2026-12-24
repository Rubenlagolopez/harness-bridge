/**
 * Write the generated parts of README.md and README.es.md (roadmap C-7):
 *
 *   npm run docs:notes
 *
 * `support` is what the adapters declare, `losses` is what `explain` finds out
 * by running them.  `test/unit/docs-notes.test.ts` fails when the text between
 * the markers is not what this script writes.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_KINDS, explain, HARNESS_IDS, listAdapters, type ExplainedKind, type ExplainedTarget, type HarnessId } from '../src/index.js';

/** The harness that can hold the most, so that the table shows losses of the targets only. */
const SOURCE: HarnessId = 'claude-code';

interface Words {
  support: [id: string, name: string, status: string];
  losses: [to: string, lost: string, approximated: string, without: string];
  and: string;
  /** Names of `explain` that are no field names. */
  names: Record<string, string>;
}

const PLACEHOLDERS = ['named arguments', 'positional arguments', 'all arguments', 'shell output', 'file contents'];
const OAUTH = ['oauth.clientId', 'oauth.callbackPort', 'oauth.authServerMetadataUrl', 'oauth.scopes'];

export const READMES: Record<string, Words> = {
  'README.md': {
    support: ['Harness id', 'Display name', 'Status'],
    losses: ['To', 'Lost', 'Approximated', 'The others arrive without'],
    and: 'and',
    names: { 'sse-server': 'SSE servers', http: 'HTTP hooks', prompt: 'prompt hooks' },
  },
  'README.es.md': {
    support: ['ID del harness', 'Nombre visible', 'Estado'],
    losses: ['Hacia', 'Se pierde', 'Aproximado', 'El resto llega sin'],
    and: 'y',
    names: {
      placeholders: 'marcadores',
      'named arguments': 'argumentos con nombre',
      'positional arguments': 'argumentos posicionales',
      'all arguments': 'todos los argumentos',
      'shell output': 'salida de shell',
      'file contents': 'contenido de archivos',
      'sse-server': 'servidores SSE',
      http: 'hooks HTTP',
      prompt: 'hooks de prompt',
    },
  },
};

const table = ([header = [], ...rows]: string[][]): string =>
  [`| ${header.join(' | ')} |`, `|${header.map(() => '---|').join('')}`, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n');

/** The name of a group instead of all its members. */
const collapse = (names: string[], group: string[], name: string): string[] =>
  group.every((member) => names.includes(member)) ? [...names.filter((other) => !group.includes(other)), name] : names;

/** What a kind that is partly converted loses; undefined when that is nothing or cannot be named shortly. */
function missing(kind: ExplainedKind, words: Words): string | undefined {
  // Permission rules are listed one by one, which says little without the rules of the sample.
  if (kind.kind === 'permissions' || kind.lost.length === 0) return undefined;
  const lost = [...new Set(kind.lost.flatMap(({ what }) => what))];
  const names = collapse(collapse(lost, OAUTH, 'oauth'), PLACEHOLDERS, 'placeholders').map((name) => {
    const type = /\((http|prompt)\)$/.exec(name)?.[1];
    return words.names[type ?? name] ?? (name.includes(' ') || name === 'placeholders' ? name : `\`${name}\``);
  });
  const last = names.pop();
  return `**${kind.kind}**: ${names.length > 0 ? `${names.join(', ')} ${words.and} ` : ''}${last}`;
}

function lossesRow({ id, kinds }: ExplainedTarget, words: Words): string[] {
  const isApproximated = (kind: ExplainedKind): boolean => kind.result === 'approximated' || (kind.result === 'partly' && missing(kind, words) === undefined);
  const list = (some: ExplainedKind[]): string => some.map(({ kind }) => kind).join(', ') || '–';
  const others = kinds.filter((kind) => kind.result === 'partly' && !isApproximated(kind)).map((kind) => missing(kind, words));
  return [`\`${id}\``, list(kinds.filter(({ result }) => result === 'lost')), list(kinds.filter(isApproximated)), others.join('; ') || '–'];
}

export async function generatedParts(words: Words): Promise<Record<string, string>> {
  const { targets } = await explain({ from: SOURCE, to: HARNESS_IDS.filter((id) => id !== SOURCE) });
  return {
    support: table([
      [...words.support, ...ARTIFACT_KINDS],
      ...listAdapters().map((a) => [`\`${a.id}\``, a.displayName, a.status, ...ARTIFACT_KINDS.map((kind) => a.supports[kind])]),
    ]),
    losses: table([words.losses, ...targets.map((target) => lossesRow(target, words))]),
  };
}

/** Replace the text between `<!-- generated:<name> ... -->` and `<!-- /generated:<name> -->`. */
export function withParts(text: string, parts: Record<string, string>): string {
  let result = text;
  for (const [name, content] of Object.entries(parts)) {
    const [start, end] = [new RegExp(`<!-- generated:${name}\\b.*-->\\n`), `<!-- /generated:${name} -->`];
    const opening = start.exec(result);
    const close = result.indexOf(end);
    if (!opening || close < opening.index) throw new Error(`no '${name}' markers`);
    result = `${result.slice(0, opening.index + opening[0].length)}\n${content}\n\n${result.slice(close)}`;
  }
  return result;
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [name, words] of Object.entries(READMES)) {
    const file = path.join(root, name);
    const text = await fs.readFile(file, 'utf8');
    const updated = withParts(text, await generatedParts(words));
    if (updated !== text) await fs.writeFile(file, updated);
    console.log(`${name}: ${updated === text ? 'up to date' : 'updated'}`);
  }
}
