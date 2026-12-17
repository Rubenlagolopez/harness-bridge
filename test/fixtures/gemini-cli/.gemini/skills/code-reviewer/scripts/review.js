// Minimal bundled review helper used by the code-reviewer skill.
export function review(files) {
  return files.map((file) => ({ file, issues: [] }));
}
