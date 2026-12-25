import { cite, each, eachEvent, required, skillName, type FileRule, type Rule } from '../schema.js';
import { optionalSkillKeys } from './standards.js';

const doc = cite('codex.md');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const SUMMARIES = ['auto', 'concise', 'detailed', 'none'];
const VERBOSITIES = ['low', 'medium', 'high'];
const APPROVAL_MODES = ['auto', 'prompt', 'writes', 'approve'];
const strings = (line: number): Rule => doc.map(line, doc.string(line));

const mcpServer: Rule = doc.object(
  437,
  {
    environment_id: doc.string(446),
    enabled: doc.boolean(469),
    required: doc.boolean(470),
    startup_readiness: doc.oneOf(471, ['connection', 'catalog']),
    startup_timeout_sec: doc.number(472),
    startup_timeout_ms: doc.number(473),
    tool_timeout_sec: doc.number(474),
    enabled_tools: doc.strings(475),
    disabled_tools: doc.strings(476),
    supports_parallel_tool_calls: doc.boolean(477),
    tool_input_schema_max_bytes: doc.integer(478),
    omit_tools_from: doc.list(479, doc.oneOf(479, ['direct', 'deferred', 'code_mode'])),
    default_tools_approval_mode: doc.oneOf(480, APPROVAL_MODES),
    tools: doc.map(481, doc.object(481, { approval_mode: doc.oneOf(481, APPROVAL_MODES), output_token_limit: doc.integer(482) })),
  },
  {
    variantOf: (server) => ('url' in server ? 'http' : 'stdio'),
    variants: {
      stdio: doc.object(441, {
        command: required(doc.string(441)),
        args: doc.strings(442),
        env: strings(443),
        env_vars: doc.list(444, doc.any(444, { types: ['string', 'object'], keys: { name: required(doc.string(444)), source: doc.oneOf(444, ['local', 'remote']) } })),
        cwd: doc.string(445),
      }),
      http: doc.object(452, {
        url: required(doc.string(452)),
        auth: doc.oneOf(453, ['oauth', 'chatgpt']),
        oauth: doc.object(454, {
          client_id: doc.string(454),
          client_secret: doc.string(455),
          callback_url: doc.string(456),
          callback_port: doc.integer(457),
        }),
        bearer_token_env_var: doc.string(458),
        http_headers: strings(459),
        http_headers_helper: doc.string(460),
        env_http_headers: strings(461),
        scopes: doc.strings(462),
        oauth_resource: doc.string(463),
      }),
    },
  },
);

const handler: Rule = doc.object(
  564,
  {
    type: required(
      doc.oneOf(566, ['command', 'mcp_tool', 'prompt', 'agent'], {
        checks: [doc.check(566, 'info', 'is a type that Codex reads but never runs', (type) => type !== 'prompt' && type !== 'agent')],
      }),
    ),
    timeout: doc.number(567),
    statusMessage: doc.string(568),
    additionalContextLimit: doc.number(569),
    async: doc.boolean(570),
    commandWindows: doc.string(571),
    command_windows: doc.string(571),
  },
  {
    variantOf: (hook) => String(hook.type),
    variants: {
      command: doc.object(573, { command: required(doc.string(573)) }),
      mcp_tool: doc.object(573, { server: required(doc.string(573)), tool: required(doc.string(573)), input: doc.openObject(573) }),
      prompt: doc.object(566, { prompt: doc.string(566) }),
      agent: doc.object(566, { prompt: doc.string(566) }),
    },
  },
);
const hooks = (line: number): Rule =>
  doc.object(line, eachEvent('codex', doc.list(577, doc.object(562, { matcher: doc.string(562), hooks: required(doc.list(562, handler)) }))));

/** Settings that a custom agent and the main config share. */
const modelKeys: Record<string, Rule> = {
  model: doc.string(763),
  model_reasoning_effort: doc.oneOf(767, EFFORTS),
  model_reasoning_summary: doc.oneOf(769, SUMMARIES),
  model_verbosity: doc.oneOf(770, VERBOSITIES),
};
const skillSettings: Record<string, Rule> = {
  config: doc.list(784, doc.object(374, { path: doc.string(374), name: doc.string(374), enabled: doc.boolean(374) })),
  bundled: doc.object(784, { enabled: doc.boolean(784) }),
  include_instructions: doc.boolean(784),
};

const config: Rule = doc.object(
  685,
  {
    ...modelKeys,
    mcp_servers: doc.map(431, mcpServer),
    hooks: hooks(552),
    approval_policy: doc.any(707, {
      types: ['string', 'object'],
      values: ['on-request', 'never', 'on-failure'],
      checks: [doc.check(798, 'info', "'on-failure' is deprecated", (value) => value !== 'on-failure')],
      keys: {
        granular: doc.object(707, each(['sandbox_approval', 'rules', 'mcp_elicitations', 'request_permissions', 'skill_approval'], doc.boolean(707))),
      },
    }),
    approvals_reviewer: doc.oneOf(708, ['user', 'auto_review']),
    auto_review: doc.object(708, { policy: doc.string(708) }),
    sandbox_mode: doc.oneOf(709, ['read-only', 'workspace-write', 'danger-full-access']),
    sandbox_workspace_write: doc.object(709, {
      writable_roots: doc.strings(709),
      network_access: doc.boolean(709),
      exclude_tmpdir_env_var: doc.boolean(709),
      exclude_slash_tmp: doc.boolean(709),
    }),
    default_permissions: doc.string(711),
    permissions: doc.map(711, doc.openObject(711)),
    // `<name>` tables declare roles next to the global settings.
    agents: doc.object(
      384,
      {
        enabled: doc.boolean(384),
        max_concurrent_threads_per_session: doc.number(385),
        max_threads: doc.number(385),
        default_subagent_model: doc.string(386),
        default_subagent_reasoning_effort: doc.oneOf(387, EFFORTS),
        interrupt_message: doc.boolean(388),
      },
      { rest: doc.object(389, { description: doc.string(389), config_file: doc.string(390) }) },
    ),
    features: doc.openObject(782),
    skills: doc.object(784, { ...skillSettings, max_context_tokens: doc.number(784) }),
    review_model: doc.string(764),
    plan_mode_reasoning_effort: doc.oneOf(768, EFFORTS),
    model_context_window: doc.number(771),
    model_auto_compact_token_limit: doc.number(772),
    personality: doc.oneOf(773, ['none', 'friendly', 'pragmatic'], { deprecated: 'is deprecated' }),
    developer_instructions: doc.string(774),
    model_instructions_file: doc.string(775),
    project_root_markers: doc.strings(776),
    project_doc_max_bytes: doc.number(777),
    project_doc_fallback_filenames: doc.strings(778),
    shell_environment_policy: doc.openObject(781),
    web_search: doc.oneOf(783, ['cached', 'indexed', 'live', 'disabled']),
    ...each(['marketplaces', 'plugins'], doc.openObject(788)),
    tui: doc.openObject(789),
    desktop: doc.openObject(791),
    mcp_optional_startup_grace_ms: doc.integer(484),
    mcp_oauth_callback_port: doc.integer(484),
    mcp_oauth_callback_url: doc.string(484),
    ...each(
      ['openai_base_url', 'chatgpt_base_url', 'apps_mcp_product_sku', 'model_provider', 'model_providers', 'notify', 'profile', 'profiles', 'experimental_realtime_ws_base_url', 'otel'],
      doc.any(701, { checks: [doc.check(701, 'warn', 'is ignored in a project config', () => false)] }),
    ),
  },
  // Line 794 points to a longer list of keys that the research does not repeat.
  { unknownKeys: 'info' },
);

const agent: Rule = doc.object(362, {
  ...modelKeys,
  name: required(doc.string(366)),
  description: required(doc.string(367)),
  developer_instructions: required(doc.string(368)),
  features: doc.openObject(373),
  skills: doc.object(374, skillSettings),
});

const openaiYaml: Rule = doc.object(227, {
  interface: doc.object(
    251,
    each(['display_name', 'short_description', 'icon_small', 'icon_large', 'brand_color', 'default_prompt'], doc.string(251)),
  ),
  policy: doc.object(250, { allow_implicit_invocation: doc.boolean(250) }),
  dependencies: doc.object(252, {
    tools: doc.list(252, doc.object(252, each(['type', 'value', 'description', 'transport', 'url'], doc.string(252)))),
  }),
});

export const codexFiles: FileRule[] = [
  { paths: ['.codex/config.toml'], format: 'toml', rule: config },
  {
    paths: ['.codex/hooks.json'],
    format: 'jsonc',
    rule: doc.object(562, { description: doc.string(562), hooks: required(hooks(562)) }),
  },
  { paths: ['.codex/agents/**/*.toml'], format: 'toml', rule: agent },
  {
    paths: ['.agents/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(219, {
      name: required(skillName(doc, 223)),
      description: required(doc.string(224)),
      // Not listed for Codex, which builds on the standard (line 218).
      ...optionalSkillKeys,
    }),
  },
  { paths: ['.agents/skills/**/agents/openai.yaml'], format: 'yaml', rule: openaiYaml },
];
