#!/usr/bin/env node
// Compare two golden-snapshot directories (old vs new).
// Verifies that planned file hashes are identical and that diagnostics only
// change code/field/message (level/kind/item identity and counts stay equal).
// Usage: node scripts/compare-golden.mjs <old-dir> <new-dir>
import * as fs from 'node:fs';
import * as path from 'node:path';

const [oldDir, newDir] = process.argv.slice(2);
if (!oldDir || !newDir) {
  console.error('usage: node scripts/compare-golden.mjs <old-snapshot-dir> <new-snapshot-dir>');
  process.exit(2);
}

const files = fs.readdirSync(oldDir).filter((f) => f.endsWith('.json')).sort();
const counts = {
  manifests: 0,
  files: 0,
  oldDiagnostics: 0,
  newDiagnostics: 0,
  changed: 0,
  reclassified: 0,
  fieldAdded: 0,
  messageOnly: 0,
};
const reclassByTarget = new Map();
const codeChanges = new Map();
const problems = [];

const add = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
const ident = (d) => JSON.stringify([d.level, d.kind, d.item ?? null]);

function pairDiagnostics(oldList, newList) {
  const groups = new Map();
  for (const d of oldList) {
    if (!groups.has(ident(d))) groups.set(ident(d), { old: [], new: [] });
    groups.get(ident(d)).old.push(d);
  }
  for (const d of newList) {
    if (!groups.has(ident(d))) groups.set(ident(d), { old: [], new: [] });
    groups.get(ident(d)).new.push(d);
  }
  const pairs = [];
  for (const [key, { old: o0, new: n0 }] of groups) {
    const o = [...o0];
    const n = [...n0];
    if (o.length !== n.length) {
      problems.push(`identity count mismatch ${key}: ${o.length} old vs ${n.length} new`);
    }
    const take = (pred) => {
      for (const od of [...o]) {
        const idx = n.findIndex((nd) => pred(od, nd));
        if (idx === -1) continue;
        const nd = n.splice(idx, 1)[0];
        o.splice(o.indexOf(od), 1);
        pairs.push([od, nd]);
      }
    };
    take((od, nd) => od.code === nd.code && od.message === nd.message && (od.field ?? null) === (nd.field ?? null));
    take((od, nd) => od.code === nd.code && od.message === nd.message && (nd.field ?? null) !== null && od.field === undefined);
    take((od, nd) => od.code === nd.code);
    for (let i = 0; i < Math.min(o.length, n.length); i++) pairs.push([o[i], n[i]]);
  }
  return pairs;
}

for (const file of files) {
  const oldSnap = JSON.parse(fs.readFileSync(path.join(oldDir, file), 'utf8'));
  const newPath = path.join(newDir, file);
  if (!fs.existsSync(newPath)) {
    problems.push(`${file}: missing in new snapshots`);
    continue;
  }
  const newSnap = JSON.parse(fs.readFileSync(newPath, 'utf8'));
  if (oldSnap.source !== newSnap.source) problems.push(`${file}: source differs`);
  const oldTargets = Object.keys(oldSnap.targets).sort();
  const newTargets = Object.keys(newSnap.targets).sort();
  if (JSON.stringify(oldTargets) !== JSON.stringify(newTargets)) {
    problems.push(`${file}: target keys differ`);
    continue;
  }
  for (const target of oldTargets) {
    counts.manifests += 1;
    const oldT = oldSnap.targets[target];
    const newT = newSnap.targets[target];
    if (JSON.stringify(oldT.files) !== JSON.stringify(newT.files)) {
      problems.push(`${file}:${target}: planned file paths/hashes differ`);
    }
    counts.files += oldT.files.length;
    counts.oldDiagnostics += oldT.diagnostics.length;
    counts.newDiagnostics += newT.diagnostics.length;
    for (const d of newT.diagnostics) {
      if (d.field !== undefined && d.field !== null) {
        if (d.code !== 'lossy' && d.code !== 'approximated') {
          problems.push(`${file}:${target}: field on ${d.code}: ${d.message}`);
        }
      }
      if (d.code === 'dropped' && d.field !== undefined && d.field !== null) {
        problems.push(`${file}:${target}: dropped diagnostic with field: ${d.message}`);
      }
    }
    for (const [o, n] of pairDiagnostics(oldT.diagnostics, newT.diagnostics)) {
      const codeChanged = o.code !== n.code;
      const fieldChanged = (o.field ?? null) !== (n.field ?? null);
      const messageChanged = o.message !== n.message;
      if (!codeChanged && !fieldChanged && !messageChanged) continue;
      counts.changed += 1;
      const key = `${o.code} -> ${n.code} (field ${n.field ?? '-'})`;
      add(codeChanges, key);
      if (o.code === 'dropped' && n.code !== 'dropped') {
        if (n.field === undefined) problems.push(`${file}:${target}: reclassified without field: ${n.message}`);
        counts.reclassified += 1;
        add(reclassByTarget, target.split(':')[0]);
      }
      if (!codeChanged && !messageChanged && fieldChanged) counts.fieldAdded += 1;
      if (!codeChanged && fieldChanged && messageChanged) counts.messageOnly += 1;
    }
  }
}

console.log(`compared ${counts.manifests} target manifests (${files.length} source files)`);
console.log(`planned file entries: ${counts.files} — hashes/paths identical: ${problems.some((p) => p.includes('planned file')) ? 'NO' : 'YES'}`);
console.log(`diagnostics: ${counts.oldDiagnostics} old -> ${counts.newDiagnostics} new`);
console.log(`changed diagnostics: ${counts.changed} (field added only: ${counts.fieldAdded}, message+field: ${counts.messageOnly})`);
console.log(`reclassified dropped -> lossy/approximated: ${counts.reclassified}`);
console.log('by target adapter:', Object.fromEntries([...reclassByTarget].sort()));
console.log('code changes:');
for (const [key, n] of [...codeChanges].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  console.log(`  ${key}: ${n}`);
}
if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
