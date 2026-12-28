/**
 * Validation of harness files (roadmap W-3).
 *
 *  - `validateContent`: one file, given its text.
 *  - `validateDirectory`: every file of a harness in a project.
 *  - `validateChange`: what a conversion is about to write over what is there.
 */

import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import type { HarnessId } from '../ir/types.js';
import { parseFrontmatter } from '../util/frontmatter.js';
import { readTextIfExists, walkFiles, withSourceReads, type InspectedFile } from '../util/fs.js';
import { withoutSourceText } from '../util/mask.js';
import { parseJsonc } from '../util/merge.js';
import { FILE_RULES } from './rules/index.js';
import { checkValue, type FileRule, type Finding } from './schema.js';

export interface ValidationIssue extends Finding {
  /** Path of the file, relative to the project. */
  file: string;
  /** An error that was in the user's own file before the conversion, reported as a warning. */
  existing?: true;
}

/** `*` stays within a path segment and `**` crosses them. */
function globToRegExp(glob: string): RegExp {
  const source = glob
    .split(/(\*\*\/|\*)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '*') return '[^/]*';
      return part.replace(/[.+?^$(){}|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`);
}

const MATCHERS = new Map<string, RegExp>();
function matches(glob: string, file: string): boolean {
  let matcher = MATCHERS.get(glob);
  if (!matcher) MATCHERS.set(glob, (matcher = globToRegExp(glob)));
  return matcher.test(file);
}

function findRule(id: HarnessId, file: string): FileRule | undefined {
  return FILE_RULES[id].find((rule) => rule.paths.some((glob) => matches(glob, file)));
}

type Parsed = { value: unknown } | { error: string } | { skip: true };

function parseContent(rule: FileRule, text: string): Parsed {
  try {
    switch (rule.format) {
      case 'json':
        return { value: JSON.parse(text) as unknown };
      case 'jsonc': {
        const { value, errors } = parseJsonc(text);
        return errors.length > 0 ? { error: errors.join('; ') } : { value };
      }
      case 'toml':
        return { value: parseToml(text) };
      case 'yaml':
        return { value: (parseYaml(text) as unknown) ?? {} };
      case 'frontmatter': {
        const { hasFrontmatter, data, error } = parseFrontmatter(text);
        if (error !== undefined) return { error };
        return hasFrontmatter || !rule.frontmatterOptional ? { value: data } : { skip: true };
      }
    }
  } catch (err) {
    // Parsers quote the file, which may hold secrets.
    return { error: withoutSourceText(err instanceof Error ? err.message : String(err)) };
  }
}

const FORMAT_NAMES: Record<FileRule['format'], string> = {
  json: 'JSON (this file cannot have comments or trailing commas)',
  jsonc: 'JSON',
  toml: 'TOML',
  yaml: 'YAML',
  frontmatter: 'YAML frontmatter',
};

/** Check one file.  Returns undefined when nothing is known about files with this path. */
export function validateContent(id: HarnessId, file: string, text: string): ValidationIssue[] | undefined {
  const fileRule = findRule(id, file);
  if (!fileRule) return undefined;
  const { rule, format } = fileRule;
  const parsed = parseContent(fileRule, text.startsWith('\uFEFF') ? text.slice(1) : text);
  if ('skip' in parsed) return [];
  if ('error' in parsed) {
    // Tools read broken frontmatter as if there were none; that only hurts if they need it.
    const needed = format !== 'frontmatter' || Object.values(rule.keys ?? {}).some((key) => key.required === 'error');
    const message = `is not valid ${FORMAT_NAMES[format]}: ${parsed.error}`;
    return [{ level: needed ? 'error' : 'warn', file, key: '', message, source: rule.source }];
  }
  const wrongType = format === 'frontmatter' ? 'warn' : 'error';
  return checkValue(parsed.value, rule, { file, wrongType }).map((finding) => ({ file, ...finding }));
}

export interface DirectoryValidation {
  /** Files that were checked, relative to the directory. */
  files: string[];
  issues: ValidationIssue[];
}

/** Check every file that the harness has in `dir` and whose format is known. */
export async function validateDirectory(id: HarnessId, dir: string): Promise<DirectoryValidation> {
  return withSourceReads(dir, async (notes) => {
    const result = await checkFiles(id, dir);
    for (const [file, reason] of notes.refused) {
      result.issues.push({ file: path.relative(dir, file).split(path.sep).join('/'), level: 'error', key: '', message: reason, source: 'source file' });
    }
    return result;
  });
}

async function checkFiles(id: HarnessId, dir: string): Promise<DirectoryValidation> {
  const files = new Set<string>();
  for (const glob of FILE_RULES[id].flatMap((rule) => rule.paths)) {
    if (!glob.includes('*')) {
      files.add(glob);
      continue;
    }
    // `.roo/skills-*/**` starts at `.roo`.
    const base = glob.slice(0, glob.lastIndexOf('/', glob.indexOf('*')));
    for (const file of await walkFiles(path.join(dir, base))) {
      if (matches(glob, `${base}/${file}`)) files.add(`${base}/${file}`);
    }
  }
  const result: DirectoryValidation = { files: [], issues: [] };
  for (const file of [...files].sort()) {
    const text = await readTextIfExists(path.join(dir, file));
    if (text === undefined) continue;
    result.files.push(file);
    result.issues.push(...(validateContent(id, file, text) ?? []));
  }
  return result;
}

const textOf = (content: string | Uint8Array): string =>
  typeof content === 'string' ? content : Buffer.from(content).toString('utf8');

/**
 * Check what a conversion would leave in a file.  Only what the conversion is
 * responsible for counts: errors that were already in the user's file are
 * returned as warnings, and its other findings are left to `validate`, as are
 * all remarks of level `info`.
 */
export function validateChange(id: HarnessId, change: InspectedFile): ValidationIssue[] {
  if (!findRule(id, change.path)) return [];
  const issuesOf = (content: string | Uint8Array | undefined): ValidationIssue[] =>
    content === undefined ? [] : (validateContent(id, change.path, textOf(content)) ?? []);
  const same = (a: ValidationIssue, b: ValidationIssue): boolean => a.key === b.key && a.message === b.message;

  const after = issuesOf(change.after).filter((issue) => issue.level !== 'info');
  if (after.length === 0) return [];
  const before = issuesOf(change.before);
  const planned = issuesOf(change.planned);
  return after.flatMap((issue): ValidationIssue[] => {
    // The same problem can also be in the planned content, e.g. in a list that was replaced.
    const existing = before.some((other) => same(other, issue)) && !planned.some((other) => same(other, issue));
    if (!existing) return [issue];
    return issue.level === 'error' ? [{ ...issue, level: 'warn', existing: true }] : [];
  });
}
