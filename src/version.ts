/**
 * Version of the CLI, read from package.json at runtime in dev/test and
 * injected at build time for standalone binaries.
 *
 * `scripts/build-binaries.sh` passes `--define __HB_VERSION__='"x.y.z"'` to
 * `bun build --compile`; when the define is absent (tsx, vitest, tsc-built
 * dist/) we fall back to reading package.json relative to this module.
 */
import { createRequire } from 'node:module';

declare const __HB_VERSION__: string | undefined;

function resolveVersion(): string {
  if (typeof __HB_VERSION__ === 'string' && __HB_VERSION__.length > 0) {
    return __HB_VERSION__;
  }
  const require = createRequire(import.meta.url);
  const pkg = require('../package.json') as { version?: unknown };
  if (typeof pkg.version !== 'string') {
    throw new Error('harness-bridge: package.json is missing a version string');
  }
  return pkg.version;
}

export const VERSION: string = resolveVersion();
