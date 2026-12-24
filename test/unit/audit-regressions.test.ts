import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  convert,
  fromCanonicalMatcher,
  getAdapter,
  implementedAdapters,
  parseFrontmatter,
  readHarnessDetailed,
  toCanonicalMatcher,
  type Bundle,
  type Hook,
} from '../../src/index.js';
import { fixtureDir, makeTempDir, removeDir, runCli } from '../helpers.js';

/** Regression tests added during the independent audit (docs/AUDIT.md). */

describe('audit regression: Copilot hooks', () => {
  const copilot = getAdapter('copilot');

  it('drops prompt hooks on events other than sessionStart with a diagnostic', () => {
    const bundle: Bundle = {
      source: 'claude-code',
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      permissions: undefined,
      diagnostics: [],
      hooks: [
        { event: 'userPromptSubmit', type: 'prompt', prompt: 'Classify: {{ARGS}}', scope: 'project' },
        { event: 'sessionStart', type: 'prompt', prompt: 'Welcome', scope: 'project' },
      ],
    };
    const plan = copilot.plan(bundle, { kinds: ['hooks'] });
    const file = plan.files.find((f) => f.path === '.github/hooks/hooks.json');
    expect(file).toBeDefined();
    const parsed = JSON.parse(file!.content as string) as { hooks: Record<string, unknown[]> };
    expect(parsed.hooks.userPromptSubmitted).toBeUndefined();
    expect(parsed.hooks.sessionStart).toHaveLength(1);
    expect(parsed.hooks.sessionStart[0]).toMatchObject({ type: 'prompt', prompt: 'Welcome' });
    expect(
      plan.diagnostics.some(
        (d) => d.code === 'dropped' && d.kind === 'hooks' && d.item === 'userPromptSubmit' && /sessionStart/.test(d.message),
      ),
    ).toBe(true);
  });

  it('maps hook matchers to Copilot runtime tool names, not agent tool aliases', () => {
    expect(toCanonicalMatcher('copilot', 'edit|execute')).toBe('edit|bash');
    expect(toCanonicalMatcher('copilot', 'view')).toBe('read');
    expect(fromCanonicalMatcher('copilot', 'bash')).toBe('bash|powershell');
    expect(fromCanonicalMatcher('copilot', 'read')).toBe('view');
    expect(fromCanonicalMatcher('copilot', 'edit|write')).toBe('edit|apply_patch|create');
    // Round-trips through canonical form.
    expect(toCanonicalMatcher('copilot', fromCanonicalMatcher('copilot', 'edit|write'))).toBe('edit|write');
    expect(toCanonicalMatcher('copilot', fromCanonicalMatcher('copilot', 'bash|grep'))).toBe('bash|grep');
    // Unknown matchers (notification types etc.) pass through untouched.
    expect(toCanonicalMatcher('copilot', 'permission_prompt')).toBe('permission_prompt');
  });
});

describe('audit regression: matcher dedupe', () => {
  it('dedupes canonical tools that collapse onto the same target token', () => {
    // Cursor maps both edit and write onto the `Write` hook tool family.
    expect(fromCanonicalMatcher('cursor', 'edit|write')).toBe('Write');
    expect(toCanonicalMatcher('cursor', 'Write|Write')).toBe('write');
  });
});

describe('audit regression: Claude Code permissions', () => {
  it('drops canonical rules with no Claude Code equivalent instead of emitting invalid rules', () => {
    const claude = getAdapter('claude-code');
    const bundle: Bundle = {
      source: 'opencode',
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
      permissions: {
        allow: ['*', 'bash(git status *)'],
        ask: ['external_directory(*)', 'read(*.env)'],
        deny: ['bash(git push *)'],
      },
    };
    const plan = claude.plan(bundle, { kinds: ['permissions'] });
    const file = plan.files.find((f) => f.path === '.claude/settings.json');
    expect(file).toBeDefined();
    const settings = JSON.parse(file!.content as string) as { permissions: Record<string, string[]> };
    expect(settings.permissions.allow).toEqual(['Bash(git status *)']);
    expect(settings.permissions.ask).toEqual(['Read(**/*.env)']);
    expect(settings.permissions.deny).toEqual(['Bash(git push *)']);
    const dropped = plan.diagnostics.filter((d) => d.kind === 'permissions' && d.code === 'dropped');
    expect(dropped.map((d) => d.item).sort()).toEqual(['*', 'external_directory(*)']);
  });
});

describe('audit regression: missing source directory', () => {
  it('rejects a nonexistent --src instead of reporting an empty successful conversion', async () => {
    const missing = path.join('/tmp', 'harness-bridge-does-not-exist-audit');
    await expect(
      convert({ from: 'claude-code', to: 'opencode', src: missing, dryRun: true }),
    ).rejects.toThrow(/does not exist or is not a directory/);
    await expect(readHarnessDetailed('claude-code', { src: missing })).rejects.toThrow(/does not exist/);

    const cli = runCli(['convert', '--from', 'claude-code', '--to', 'opencode', '--src', missing, '--dry-run']);
    expect(cli.status).toBe(1);
    expect(cli.stdout + cli.stderr).toMatch(/does not exist or is not a directory/);
  });
});

describe('audit regression: hook script references', () => {
  it('warns when a converted hook command references a script file that is not copied', async () => {
    const out = await makeTempDir('hb-audit-scripts-');
    try {
      const result = await convert({
        from: 'claude-code',
        to: 'cursor',
        src: fixtureDir('claude-code'),
        out,
        kinds: ['hooks'],
      });
      const diags = result.targets[0]!.diagnostics;
      const lint = diags.find((d) => d.kind === 'hooks' && d.message.includes('.claude/hooks/lint.sh'));
      expect(lint).toBeDefined();
      expect(lint!.code).toBe('lossy');
      expect(lint!.message).toMatch(/not copied/);
      // Same source -> same target does not warn (the script is still in place).
      const same = await convert({
        from: 'claude-code',
        to: 'claude-code',
        src: fixtureDir('claude-code'),
        out: await makeTempDir('hb-audit-scripts-same-'),
        kinds: ['hooks'],
      });
      expect(same.targets[0]!.diagnostics.some((d) => d.message.includes('not copied'))).toBe(false);
    } finally {
      await removeDir(out);
    }
  });

  it('fixture hook scripts exist for the reference above', async () => {
    await fs.access(path.join(fixtureDir('claude-code'), '.claude/hooks/lint.sh'));
  });
});

function emptyBundle(source: Bundle['source'], overrides: Partial<Bundle> = {}): Bundle {
  return {
    source,
    instructions: [],
    rules: [],
    skills: [],
    commands: [],
    agents: [],
    mcpServers: [],
    hooks: [],
    diagnostics: [],
    ...overrides,
  };
}

function commandHook(overrides: Partial<Hook> & Pick<Hook, 'event'>): Hook {
  return { type: 'command', command: 'echo hi', scope: 'project', ...overrides };
}

describe('audit regression: matcher semantics per event (F-08)', () => {
  it('drops non-tool-event matchers for Copilot and Cursor, keeps the hook and warns it runs more often', () => {
    for (const targetId of ['copilot', 'cursor'] as const) {
      for (const [event, matcher] of [
        ['sessionStart', 'startup'],
        ['userPromptSubmit', 'prompt-tag'],
      ] as const) {
        const bundle = emptyBundle('claude-code', {
          hooks: [commandHook({ event, matcher })],
        });
        const plan = getAdapter(targetId).plan(bundle, { kinds: ['hooks'] });
        const matcherDiags = plan.diagnostics.filter(
          (d) => d.kind === 'hooks' && d.code === 'lossy' && d.field === 'matcher',
        );
        expect(matcherDiags, `${targetId} ${event}`).toHaveLength(1);
        expect(matcherDiags[0]!.level).toBe('warn');
        expect(matcherDiags[0]!.item).toBe(`${event}:${matcher}`);
        expect(matcherDiags[0]!.message).toContain(`'${matcher}'`);
        expect(matcherDiags[0]!.message).toMatch(/run more often/);

        const file = plan.files.find((f) =>
          targetId === 'copilot' ? f.path === '.github/hooks/hooks.json' : f.path === '.cursor/hooks.json',
        );
        expect(file, `${targetId} hook file`).toBeDefined();
        const parsed = JSON.parse(file!.content as string) as { hooks: Record<string, Record<string, unknown>[]> };
        const targetEvent = targetId === 'copilot'
          ? (event === 'sessionStart' ? 'sessionStart' : 'userPromptSubmitted')
          : (event === 'sessionStart' ? 'sessionStart' : 'beforeSubmitPrompt');
        const entries = parsed.hooks[targetEvent] ?? [];
        expect(entries, `${targetId} ${targetEvent}`).toHaveLength(1);
        expect(entries[0]).not.toHaveProperty('matcher');
      }
    }
  });

  it('omits a match-everything matcher the target cannot hold without a false warning', () => {
    for (const matcher of ['*', '', '.*']) {
      const bundle = emptyBundle('claude-code', { hooks: [commandHook({ event: 'sessionStart', matcher })] });
      const plan = getAdapter('copilot').plan(bundle, { kinds: ['hooks'] });
      expect(plan.files[0]!.content).not.toContain('matcher');
      expect(plan.diagnostics.filter((d) => d.field === 'matcher')).toEqual([]);
    }
  });

  it('drops a matcher when the target documents different matcher semantics on the event', () => {
    const bundle = emptyBundle('claude-code', {
      hooks: [commandHook({ event: 'fileSave', matcher: 'src/**/*.ts' })],
    });
    const plan = getAdapter('cursor').plan(bundle, { kinds: ['hooks'] });
    const matcherDiags = plan.diagnostics.filter(
      (d) => d.kind === 'hooks' && d.code === 'lossy' && d.field === 'matcher',
    );
    expect(matcherDiags).toHaveLength(1);
    expect(matcherDiags[0]!.message).toContain("'src/**/*.ts'");
    expect(matcherDiags[0]!.message).toMatch(/tests the matcher against fileEditTool/);
    expect(matcherDiags[0]!.message).toMatch(/run more often/);
    const file = plan.files.find((f) => f.path === '.cursor/hooks.json')!;
    const parsed = JSON.parse(file.content as string) as { hooks: Record<string, Record<string, unknown>[]> };
    expect(parsed.hooks.afterFileEdit).toHaveLength(1);
    expect(parsed.hooks.afterFileEdit[0]).not.toHaveProperty('matcher');
  });

  it('keeps tool-event matchers unchanged and preserves compatible lifecycle matchers', () => {
    const bundle = emptyBundle('claude-code', {
      hooks: [
        commandHook({ event: 'preToolUse', matcher: 'bash' }),
        commandHook({ event: 'postToolUse', matcher: 'edit|write' }),
        commandHook({ event: 'sessionStart', matcher: 'startup' }),
      ],
    });
    const copilot = getAdapter('copilot').plan(bundle, { kinds: ['hooks'] });
    const copilotHooks = JSON.parse(
      copilot.files.find((f) => f.path === '.github/hooks/hooks.json')!.content as string,
    ) as { hooks: Record<string, Record<string, unknown>[]> };
    expect(copilotHooks.hooks.preToolUse[0]!.matcher).toBe('bash|powershell');
    expect(copilotHooks.hooks.postToolUse[0]!.matcher).toBe('edit|apply_patch|create');
    expect(copilotHooks.hooks.sessionStart[0]).not.toHaveProperty('matcher');
    expect(
      copilot.diagnostics.filter((d) => d.kind === 'hooks' && d.code === 'lossy' && d.field === 'matcher'),
    ).toHaveLength(1);

    // Codex documents SessionStart matchers on the same session-start reason.
    const codex = getAdapter('codex').plan(bundle, { kinds: ['hooks'] });
    const codexHooks = JSON.parse(
      codex.files.find((f) => f.path === '.codex/hooks.json')!.content as string,
    ) as { hooks: Record<string, Record<string, unknown>[]> };
    expect(codexHooks.hooks.PreToolUse[0]!.matcher).toBe('Bash');
    expect(codexHooks.hooks.PostToolUse[0]!.matcher).toBe('apply_patch|Write');
    expect(codexHooks.hooks.SessionStart[0]!.matcher).toBe('startup');
    expect(
      codex.diagnostics.some((d) => d.kind === 'hooks' && d.field === 'matcher'),
    ).toBe(false);
  });

  it('keeps every matcher when converting to the same harness', () => {
    const claude = getAdapter('claude-code').plan(
      emptyBundle('claude-code', {
        hooks: [
          commandHook({ event: 'sessionStart', matcher: 'startup' }),
          commandHook({ event: 'userPromptSubmit', matcher: 'custom' }),
        ],
      }),
      { kinds: ['hooks'] },
    );
    const settings = JSON.parse(
      claude.files.find((f) => f.path === '.claude/settings.json')!.content as string,
    ) as { hooks: Record<string, { matcher?: string }[]> };
    expect(settings.hooks.SessionStart[0]!.matcher).toBe('startup');
    expect(settings.hooks.UserPromptSubmit[0]!.matcher).toBe('custom');
    expect(claude.diagnostics.some((d) => d.kind === 'hooks' && d.field === 'matcher')).toBe(false);

    const cursor = getAdapter('cursor').plan(
      emptyBundle('cursor', {
        hooks: [commandHook({ event: 'userPromptSubmit', matcher: 'bash|read' })],
      }),
      { kinds: ['hooks'] },
    );
    const hooks = JSON.parse(
      cursor.files.find((f) => f.path === '.cursor/hooks.json')!.content as string,
    ) as { hooks: Record<string, { matcher?: string }[]> };
    expect(hooks.hooks.beforeSubmitPrompt[0]!.matcher).toBe('Shell|Read');
    expect(cursor.diagnostics.some((d) => d.kind === 'hooks' && d.field === 'matcher')).toBe(false);
  });
});

describe('audit regression: permission mapping hygiene (F-09)', () => {
  it('dedupes mapped permission rules for OpenCode agent permissions', () => {
    const bundle = emptyBundle('claude-code', {
      agents: [
        {
          name: 'reviewer',
          scope: 'project',
          description: 'Reviews code',
          body: 'Review it.',
          disallowedTools: ['write', 'edit'],
        },
      ],
    });
    const plan = getAdapter('opencode').plan(bundle, {
      kinds: ['agents'],
      options: { opencode: { configVersion: 2 } },
    });
    const file = plan.files.find((f) => f.path === '.opencode/agents/reviewer.md');
    expect(file).toBeDefined();
    const fm = parseFrontmatter(file!.content as string);
    expect(fm.data.permissions).toEqual([{ action: 'edit', resource: '*', effect: 'deny' }]);
  });

  it('dedupes mapped rules first-wins per effect without letting allow swallow deny', () => {
    const bundle = emptyBundle('claude-code', {
      permissions: {
        allow: ['edit', 'write'],
        ask: [],
        deny: ['write', 'edit'],
      },
    });
    const plan = getAdapter('windsurf').plan(bundle, { kinds: ['permissions'] });
    const file = plan.files.find((f) => f.path === '.devin/config.json');
    expect(file).toBeDefined();
    const config = JSON.parse(file!.content as string) as {
      permissions: { allow: string[]; deny: string[] };
    };
    expect(config.permissions.allow).toEqual(['edit']);
    expect(config.permissions.deny).toEqual(['edit']);
  });

  it('keeps rules for plugin or custom tools when converting to the same harness', () => {
    const rule = 'my_plugin_tool(src/*)';
    for (const [id, version] of [['opencode', 1], ['opencode', 2], ['windsurf', 0]] as const) {
      const bundle = emptyBundle(id, {
        permissions: { allow: [], ask: [], deny: [rule] },
        agents: id === 'opencode'
          ? [{ name: 'a', scope: 'project', description: 'd', body: 'b', disallowedTools: ['my_plugin_tool'] }]
          : [],
      });
      const plan = getAdapter(id).plan(bundle, {
        kinds: ['permissions', 'agents'],
        options: { opencode: { configVersion: version } },
      });
      for (const file of plan.files) expect(file.content, `${id}${version} ${file.path}`).toContain('my_plugin_tool');
      expect(plan.files.map((f) => f.content).join('\n')).toContain('src/*');
      expect(plan.diagnostics.filter((d) => d.code === 'dropped')).toEqual([]);
    }
  });

  it('never emits an unknown canonical tool and warns that dropping deny/ask weakens protection', () => {
    const unknownRule = 'mystery_tool(*)';
    const bundle = emptyBundle('claude-code', {
      permissions: { allow: [], ask: [unknownRule], deny: [unknownRule] },
    });
    for (const adapter of implementedAdapters()) {
      const plan = adapter.plan(bundle, { kinds: ['permissions'] });
      if (adapter.id === bundle.source) {
        // It is a rule of this harness, only unknown to us: leaving it out would delete a deny rule of the user.
        const { permissions } = JSON.parse(String(plan.files[0]!.content)) as { permissions: unknown };
        expect(permissions).toEqual({ allow: [], ask: [unknownRule], deny: [unknownRule] });
        continue;
      }
      const emitted = plan.files
        .map((f) => (typeof f.content === 'string' ? f.content : Buffer.from(f.content).toString('utf8')))
        .join('\n');
      expect(emitted, `${adapter.id} emitted unknown canonical tool`).not.toContain('mystery_tool');
      for (const effect of ['ask', 'deny'] as const) {
        const dropped = plan.diagnostics.filter(
          (d) =>
            d.kind === 'permissions' &&
            d.code === 'dropped' &&
            d.item === unknownRule &&
            d.message.includes(`(${effect})`),
        );
        expect(dropped, `${adapter.id} ${effect}`).toHaveLength(1);
        expect(dropped[0]!.level).toBe('warn');
        expect(dropped[0]!.message).toMatch(/weaken/i);
      }
    }
  });
});

describe('found by comparing every source and target (W-3, W-4)', () => {
  const rule = (globs: string): string => `---\nglobs: "${globs}"\nalwaysApply: false\n---\nBody\n`;

  it('does not split a glob at the comma inside its braces', async () => {
    const src = await makeTempDir('hb-braces-');
    try {
      await fs.mkdir(path.join(src, '.cursor', 'rules'), { recursive: true });
      await fs.writeFile(path.join(src, '.cursor', 'rules', 'a.mdc'), rule('**/*.{ts,tsx}, docs/{a,{b,c}}/*.md'));
      await fs.writeFile(path.join(src, '.cursor', 'rules', 'b.mdc'), rule('src/{a, lib/b'));
      const { rules } = await getAdapter('cursor').read(src, { scope: 'project', kinds: ['rules'] });
      expect(rules.map((r) => r.globs)).toEqual([['**/*.{ts,tsx}', 'docs/{a,{b,c}}/*.md'], ['src/{a', 'lib/b']]);
      const bundle = emptyBundle('cursor', { rules });
      const written = (id: string): string => String(getAdapter(id).plan(bundle, { kinds: ['rules'] }).files[0]!.content);
      expect(written('claude-code')).toContain('- "**/*.{ts,tsx}"\n');
      expect(written('cursor')).toContain('**/*.{ts,tsx}');
    } finally {
      await removeDir(src);
    }
  });

  it('keeps the path of an edit rule for Windsurf instead of allowing every edit', () => {
    const bundle = emptyBundle('claude-code', { permissions: { allow: ['edit(src/**)'], ask: [], deny: ['edit(secrets/**)', 'edit'] } });
    const { files, diagnostics } = getAdapter('windsurf').plan(bundle, { kinds: ['permissions'] });
    expect(JSON.parse(String(files[0]!.content))).toEqual({ permissions: { allow: ['Write(src/**)'], ask: [], deny: ['Write(secrets/**)', 'edit'] } });
    expect(diagnostics.filter((d) => d.item === 'edit(src/**)')).toEqual([expect.objectContaining({ code: 'lossy', field: 'tool' })]);
  });

  it('names the field of a rule that Cline and Windsurf cannot express', () => {
    const base = { scope: 'project' as const, body: 'Body' };
    const bundle = emptyBundle('cursor', {
      rules: [
        { ...base, name: 'model', activation: 'model', description: 'When needed' },
        { ...base, name: 'glob', activation: 'glob', globs: ['a/**', 'b/**'] },
      ],
    });
    const fields = (id: string): unknown[] =>
      getAdapter(id).plan(bundle, { kinds: ['rules'] }).diagnostics.filter((d) => d.kind === 'rules').map((d) => [d.item, d.field]);
    expect(fields('cline')).toEqual([['model', 'description'], ['model', 'activation']]);
    expect(fields('windsurf')).toEqual([['glob', 'globs']]);
  });
});
