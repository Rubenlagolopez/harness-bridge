import { cite, each, type FileRule } from '../schema.js';

const doc = cite('aider.md');

/** Every command line option is a valid key; types are only checked where they decide what is loaded. */
const options = (line: number, names: string): ReturnType<typeof each> => each(names.split(' '), doc.any(line));

export const aiderFiles: FileRule[] = [
  {
    paths: ['.aider.conf.yml'],
    format: 'yaml',
    rule: doc.object(155, {
      // `read:` without a value is the same as no key.
      read: doc.stringOrList(162, { types: ['string', 'array', 'null'] }),
      file: doc.stringOrList(162, { types: ['string', 'array', 'null'] }),
      ...options(87, 'load'),
      ...options(88, 'message message-file'),
      ...options(107, 'architect'),
      ...options(108, 'auto-accept-architect'),
      ...options(109, 'edit-format editor-edit-format'),
      ...options(
        112,
        'model weak-model editor-model model-settings-file model-metadata-file alias reasoning-effort thinking-tokens ' +
          'show-model-warnings check-model-accepts-settings max-chat-history-tokens verify-ssl timeout list-models',
      ),
      ...options(147, 'git-commit-verify'),
      ...options(157, 'yes-always'),
      ...options(
        158,
        'openai-api-key anthropic-api-key env-file set-env api-key openai-api-base openai-api-type openai-api-version ' +
          'openai-api-deployment-id openai-organization-id',
      ),
      ...options(
        159,
        'git gitignore add-gitignore-files aiderignore subtree-only auto-commits dirty-commits attribute-author ' +
          'attribute-committer attribute-co-authored-by attribute-commit-message-author attribute-commit-message-committer ' +
          'commit-prompt commit dry-run show-diffs skip-sanity-check-repo',
      ),
      ...options(160, 'lint lint-cmd auto-lint test-cmd auto-test test'),
      ...options(161, 'map-tokens map-refresh map-multiplier-no-files'),
      ...options(
        162,
        'watch-files chat-language commit-language voice-format voice-language voice-input-device notifications ' +
          'notifications-command suggest-shell-commands detect-urls fancy-input multiline encoding line-endings editor gui ' +
          'copy-paste vim check-update just-check-update show-release-notes install-main-branch upgrade shell-completions ' +
          'disable-playwright verbose help version dark-mode light-mode pretty stream code-theme show-prompts apply ' +
          'apply-clipboard-edits exit show-repo-map',
      ),
      ...options(163, 'opus sonnet haiku 4 4o mini 4-turbo 35turbo deepseek o1-mini o1-preview'),
      ...options(164, 'input-history-file chat-history-file restore-chat-history llm-history-file'),
    }),
  },
];
