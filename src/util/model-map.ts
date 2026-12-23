/**
 * Model mapping (roadmap C-3): user-supplied `source model -> target model`
 * entries.  There is no built-in table; docs/research-final/ documents no
 * cross-vendor aliases.
 */

import { HARNESS_IDS } from '../ir/types.js';

/** A comma that is not inside `[...]`, so `opus=claude-opus-5[effort=high,context=300k]` is one entry. */
const ENTRY_SEPARATOR_RE = /,(?![^[\]]*\])/;

/**
 * Parse `source=target` entries, several per string separated by commas.  Only
 * the first `=` splits.  `<harness id>:source=target` limits an entry to one
 * target; any other colon belongs to the model name (`qwen3:8b`).  Throws an
 * Error with a user-facing message for malformed or duplicate entries.
 */
export function parseModelMap(values: readonly string[]): Record<string, string> {
  const map = new Map<string, string>();
  for (const entry of values.flatMap((value) => value.split(ENTRY_SEPARATOR_RE))) {
    const at = entry.indexOf('=');
    const key = entry.slice(0, Math.max(at, 0)).trim();
    const model = entry.slice(at + 1).trim();
    const bareKey = HARNESS_IDS.some((id) => key === `${id}:`) ? '' : key;
    if (at < 0 || bareKey === '' || model === '') {
      throw new Error(`Invalid model mapping '${entry.trim()}'. Expected '<source model>=<target model>'`);
    }
    if (map.has(key)) throw new Error(`Duplicate model mapping for '${key}'`);
    map.set(key, model);
  }
  return Object.fromEntries(map);
}

/** The mapped model for a target, or undefined when the map has no entry for it. */
export function mappedModel(
  modelMap: Readonly<Record<string, string>> | undefined,
  targetId: string,
  model: string,
): string | undefined {
  if (!modelMap) return undefined;
  for (const key of [`${targetId}:${model}`, model]) {
    if (Object.hasOwn(modelMap, key)) return modelMap[key];
  }
  return undefined;
}
