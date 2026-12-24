/** File names that are fine on one system and a problem on another. */

/** Windows opens a device for these names, with any extension: `aux.md`, `con`. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;

/** Why Windows cannot have a file with this relative path, or undefined when it can. */
export function windowsNameProblem(relPath: string): string | undefined {
  for (const segment of relPath.replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.' || segment === '..') continue;
    if (DEVICE.test(segment)) return `'${segment}' is a reserved name on Windows`;
    const [char] = /[<>:"|?*\u0001-\u001f]/.exec(segment) ?? [];
    if (char !== undefined) return `Windows file names cannot have ${JSON.stringify(char)} ('${segment}')`;
    if (/[. ]$/.test(segment)) return `Windows file names cannot end with a dot or a space ('${segment}')`;
  }
  return undefined;
}

/** Equal for paths that macOS and Windows normally treat as the same file. */
export const caseInsensitiveKey = (target: string): string => target.normalize('NFC').toLowerCase();
