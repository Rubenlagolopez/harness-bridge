/**
 * Line-based unified diff (Myers' O(ND) algorithm), without dependencies.
 *
 * Work and output are bounded: very different files fall back to "everything
 * replaced" (still a correct diff, just not a minimal one) and long output is
 * cut with a note.
 */

import type { FileComparison } from './fs.js';
import { maskPair } from './mask.js';

const CONTEXT = 3;
/** Give up on a minimal diff after this many changed lines. */
const MAX_EDITS = 2000;
const MAX_OUTPUT_LINES = 2000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Split into lines that keep their line break, so a missing final one is a difference. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

type Op = ' ' | '-' | '+';

/** Shortest edit script from `a` to `b` as one operation per line. */
function editScript(a: string[], b: string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const middle = myers(a.slice(head, a.length - tail), b.slice(head, b.length - tail));
  return [...Array<Op>(head).fill(' '), ...middle, ...Array<Op>(tail).fill(' ')];
}

function myers(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  // furthest[k + max + 1] is the furthest x reached on diagonal k = x - y.
  const furthest = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  const at = (row: Int32Array, d: number, k: number): number => row[k + d + 1] ?? 0;
  /** True when the best way to diagonal `k` in step `d` is an insertion (down). */
  const goesDown = (d: number, k: number, left: number, right: number): boolean => k === -d || (k !== d && left < right);

  for (let d = 0; d <= max; d += 1) {
    // Keep only the part of the state this step can read.
    trace.push(furthest.slice(max - d, max + d + 3));
    for (let k = -d; k <= d; k += 2) {
      const left = furthest[k + max] ?? 0;
      const right = furthest[k + max + 2] ?? 0;
      let x = goesDown(d, k, left, right) ? right : left + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x += 1;
      furthest[k + max + 1] = x;
      if (x >= n && x - k >= m) return backtrack(d);
    }
  }
  return [...Array<Op>(n).fill('-'), ...Array<Op>(m).fill('+')];

  function backtrack(steps: number): Op[] {
    const ops: Op[] = [];
    let x = n;
    let y = m;
    for (let d = steps; d >= 0; d -= 1) {
      const row = trace[d]!;
      const k = x - y;
      const down = goesDown(d, k, at(row, d, k - 1), at(row, d, k + 1));
      const previousK = down ? k + 1 : k - 1;
      const previousX = d === 0 ? 0 : at(row, d, previousK);
      const previousY = d === 0 ? 0 : previousX - previousK;
      while (x > previousX && y > previousY) {
        ops.push(' ');
        x -= 1;
        y -= 1;
      }
      if (d > 0) ops.push(down ? '+' : '-');
      x = previousX;
      y = previousY;
    }
    return ops.reverse();
  }
}

/** Unified diff between two texts; an empty string when they are equal. */
export function unifiedDiff(before: string, after: string, beforeLabel: string, afterLabel: string): string {
  if (before === after) return '';
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = editScript(a, b);

  // Group changes whose context would touch or overlap into one hunk.
  const hunks: [start: number, end: number][] = [];
  ops.forEach((op, i) => {
    if (op === ' ') return;
    const last = hunks.at(-1);
    if (last && i - CONTEXT <= last[1]) last[1] = i + CONTEXT + 1;
    else hunks.push([Math.max(0, i - CONTEXT), i + CONTEXT + 1]);
  });

  const out = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  let position = 0;
  let x = 0;
  let y = 0;
  for (const [start, end] of hunks) {
    x += start - position;
    y += start - position;
    const [fromX, fromY] = [x, y];
    const lines: string[] = [];
    for (position = start; position < Math.min(end, ops.length); position += 1) {
      const op = ops[position]!;
      const line = op === '+' ? b[y]! : a[x]!;
      if (op !== '+') x += 1;
      if (op !== '-') y += 1;
      lines.push(op + (line.endsWith('\n') ? line.slice(0, -1) : `${line}\n\\ No newline at end of file`));
    }
    out.push(`@@ -${hunkRange(fromX, x - fromX)} +${hunkRange(fromY, y - fromY)} @@`);
    // Not a spread: a hunk can have more lines than a call can have arguments.
    for (const line of lines) out.push(line);
  }
  if (out.length > MAX_OUTPUT_LINES) {
    const hidden = out.length - MAX_OUTPUT_LINES;
    return [...out.slice(0, MAX_OUTPUT_LINES), `... diff cut: ${hidden} more line(s)`].join('\n') + '\n';
  }
  return out.join('\n') + '\n';
}

function hunkRange(start: number, count: number): string {
  // An empty range names the line before it.
  if (count === 0) return `${start},0`;
  return count === 1 ? `${start + 1}` : `${start + 1},${count}`;
}

/** Text of a file, or undefined for binary content. */
function decode(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Printable diff of a file that is not in sync, with secrets masked on both sides. */
export function diffComparison(file: FileComparison): string | undefined {
  const { before, after } = file;
  if (!after || (before && Buffer.from(before).equals(after))) return undefined;
  const from = before ? `a/${file.path}` : '/dev/null';
  const to = `b/${file.path}`;
  if (!before && after.byteLength === 0) return `New empty file ${to}\n`;
  if ((before?.byteLength ?? 0) > MAX_FILE_BYTES || after.byteLength > MAX_FILE_BYTES) {
    return `Files ${from} and ${to} differ (too large to show)\n`;
  }
  const texts = [decode(before ?? new Uint8Array()), decode(after)];
  if (texts[0] === undefined || texts[1] === undefined) return `Binary files ${from} and ${to} differ\n`;
  const masked = maskPair(file.path, file.merge, texts[0], texts[1]);
  if (!masked) return `Files ${from} and ${to} differ (not shown: a version cannot be parsed, so its secrets cannot be masked)\n`;

  const diff = unifiedDiff(masked.before, masked.after, from, to);
  const notes: string[] = [];
  if (masked.changedSecrets.length > 0) {
    notes.push(`Masked value differs in ${file.path}: ${masked.changedSecrets.join(', ')}`);
  } else if (diff === '') {
    notes.push(`Files ${from} and ${to} differ only in masked text, comments or formatting`);
  }
  if (texts[0].replaceAll('\r\n', '\n') === texts[1].replaceAll('\r\n', '\n')) {
    notes.push(`Files ${from} and ${to} differ only in line endings`);
  }
  return diff + notes.map((note) => `${note}\n`).join('');
}
