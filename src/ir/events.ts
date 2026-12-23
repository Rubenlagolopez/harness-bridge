/**
 * Canonical hook events and per-harness event-name maps (spec section 5).
 *
 * Canonical events: sessionStart, sessionEnd, userPromptSubmit, preToolUse,
 * postToolUse, stop, subagentStart, subagentStop, preCompact, notification,
 * fileSave, plus `other:<harnessEventName>` for harness-specific extras.
 *
 * Registration model: each adapter registers its map at module load via
 * `registerEventMap(harnessId, map)` where map is canonical -> harness name.
 * Adapters with no declarative hook system (e.g. OpenCode) simply do not
 * register a map.  Read src/adapters/claude-code.ts and
 * docs/ADAPTER_GUIDE.md.
 */

import type { CanonicalEvent, HarnessId } from './types.js';

export const CANONICAL_EVENTS = [
  'sessionStart',
  'sessionEnd',
  'userPromptSubmit',
  'preToolUse',
  'postToolUse',
  'stop',
  'subagentStart',
  'subagentStop',
  'preCompact',
  'notification',
  'fileSave',
] as const;

export type KnownCanonicalEvent = (typeof CANONICAL_EVENTS)[number];

export type EventMap = Partial<Record<KnownCanonicalEvent, string>>;

/**
 * What a hook matcher is tested against on an event.  A canonical event is
 * present in a harness's matcher-support map only when that harness's
 * documentation describes matcher semantics for the event (F-08).  Missing
 * events mean "no documented matcher support" (including UNVERIFIED cases).
 */
export type MatcherSubject =
  | 'toolName'
  | 'agentType'
  | 'sessionStartReason'
  | 'sessionEndReason'
  | 'compactTrigger'
  | 'notificationType'
  | 'fileName'
  | 'filePath'
  | 'fileEditTool'
  | 'sessionType'
  | 'lifecycle';

export type EventMatcherSupport = Partial<Record<KnownCanonicalEvent, MatcherSubject>>;

const eventMaps = new Map<string, EventMap>();
const eventMatcherSupport = new Map<string, EventMatcherSupport>();

/** Register the canonical -> harness event-name map (and matcher metadata) for a harness. */
export function registerEventMap(
  harnessId: HarnessId | string,
  map: EventMap,
  matcherSupport?: EventMatcherSupport,
): void {
  eventMaps.set(harnessId, map);
  if (matcherSupport !== undefined) eventMatcherSupport.set(harnessId, matcherSupport);
}

export function getEventMap(harnessId: HarnessId | string): EventMap | undefined {
  return eventMaps.get(harnessId);
}

/** Events on which `harnessId` documents a matcher, and what the matcher tests. */
export function getEventMatcherSupport(harnessId: HarnessId | string): EventMatcherSupport | undefined {
  return eventMatcherSupport.get(harnessId);
}

export function clearEventMaps(): void {
  eventMaps.clear();
  eventMatcherSupport.clear();
}

export function isKnownCanonicalEvent(event: string): event is KnownCanonicalEvent {
  return (CANONICAL_EVENTS as readonly string[]).includes(event);
}

/**
 * Convert a harness event name to a canonical event.
 * Unmapped names become `other:<name>` so they survive a round-trip.
 */
export function toCanonicalEvent(harnessId: HarnessId | string, raw: string): CanonicalEvent {
  const map = eventMaps.get(harnessId);
  if (map) {
    for (const [canonical, harnessName] of Object.entries(map)) {
      if (harnessName === raw) return canonical as KnownCanonicalEvent;
    }
  }
  return `other:${raw}`;
}

/**
 * Convert a canonical event to a harness event name.
 * Returns undefined when the harness has no mapping for this event.
 * `other:<name>` maps back to `<name>` unless the harness map has a mapping
 * for a custom entry (not needed currently).
 */
export function fromCanonicalEvent(harnessId: HarnessId | string, event: CanonicalEvent): string | undefined {
  if (event.startsWith('other:')) return event.slice('other:'.length);
  const map = eventMaps.get(harnessId);
  if (!map) return undefined;
  return map[event as KnownCanonicalEvent];
}

/**
 * Every event name a harness documents, with the lines in docs/research-final/.
 * Used to validate files, and to decide whether an `other:<name>` event of
 * another harness exists in the target.
 */
export const DOCUMENTED_EVENTS: Partial<Record<HarnessId, readonly string[]>> = {
  // claude-code.md:570
  'claude-code': [
    'SessionStart', 'Setup', 'InstructionsLoaded', 'UserPromptSubmit', 'UserPromptExpansion', 'PreSkillShellCommand',
    'MessageDisplay', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'PostToolBatch',
    'PermissionDenied', 'Notification', 'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'Stop',
    'StopFailure', 'Interrupt', 'TeammateIdle', 'ConfigChange', 'CwdChanged', 'DirectoryAdded', 'FileChanged',
    'WorktreeCreate', 'WorktreeRemove', 'PreCompact', 'PostCompact', 'PreModelSwitch', 'PostModelSwitch', 'SessionEnd',
    'Elicitation', 'ElicitationResult',
  ],
  // codex.md:577
  codex: [
    'SessionStart', 'SessionEnd', 'SubagentStart', 'SubagentStop', 'PreToolUse', 'PermissionRequest', 'PostToolUse',
    'PreModelRequest', 'PostModelRequest', 'PreCompact', 'PostCompact', 'UserPromptSubmit', 'Stop', 'Interrupt',
  ],
  // gemini-cli.md:392
  'gemini-cli': [
    'SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeModel', 'AfterModel', 'BeforeToolSelection',
    'BeforeTool', 'AfterTool', 'PreCompress', 'Notification',
  ],
  // github-copilot.md:451, and the aliases in line 453
  copilot: [
    'agentStop', 'errorOccurred', 'notification', 'permissionRequest', 'postToolUse', 'postToolUseFailure', 'preCompact',
    'preToolUse', 'sessionEnd', 'sessionStart', 'subagentStart', 'subagentStop', 'userPromptSubmitted',
    'userPromptTransformed', 'PreToolUse', 'SessionStart', 'Stop', 'SubagentStop',
  ],
  // cursor.md:453-455
  cursor: [
    'sessionStart', 'sessionEnd', 'preToolUse', 'postToolUse', 'postToolUseFailure', 'subagentStart', 'subagentStop',
    'beforeShellExecution', 'afterShellExecution', 'beforeMCPExecution', 'afterMCPExecution', 'beforeReadFile',
    'afterFileEdit', 'beforeSubmitPrompt', 'preCompact', 'stop', 'afterAgentResponse', 'afterAgentThought',
    'beforeTabFileRead', 'afterTabFileEdit', 'workspaceOpen',
  ],
  // cursor.md:490 (Terminal UI)
  grok: [
    'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
    'PermissionDenied', 'Stop', 'StopFailure', 'Notification', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact',
  ],
  // windsurf.md:323
  windsurf: [
    'PreToolUse', 'PostToolUse', 'PermissionRequest', 'UserPromptSubmit', 'Stop', 'PreCompact', 'PostCompaction',
    'SessionStart', 'SessionTitle', 'SessionEnd',
  ],
  // cline.md:264
  cline: [
    'TaskStart', 'TaskResume', 'TaskCancel', 'TaskComplete', 'TaskError', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
    'PreCompact', 'SessionShutdown', 'Notification',
  ],
  // kiro.md:432-438, 446
  kiro: [
    'PromptSubmit', 'UserPromptSubmit', 'AgentStop', 'Stop', 'SubagentStop', 'SessionStart', 'AgentSpawn', 'agentSpawn',
    'SessionEnd', 'PreCompaction', 'PostCompaction', 'PreCompact', 'PostCompact', 'PreToolUse', 'PermissionRequest',
    'PostToolUse', 'FileCreate', 'FileSave', 'FileDelete', 'PostFileSave', 'PreTaskExecution', 'PostTaskExecution',
    'Manual', 'userTriggered',
  ],
};

// Built-in map for the phase-1 reference adapter. New adapters call
// registerEventMap() from their own module.
registerEventMap(
  'claude-code',
  {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmit: 'UserPromptSubmit',
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    stop: 'Stop',
    subagentStart: 'SubagentStart',
    subagentStop: 'SubagentStop',
    preCompact: 'PreCompact',
    notification: 'Notification',
    fileSave: 'FileChanged',
  },
  {
    // docs/research-final/claude-code.md:568-570 (matcher target in parentheses)
    sessionStart: 'sessionStartReason',
    sessionEnd: 'sessionEndReason',
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    subagentStart: 'agentType',
    subagentStop: 'agentType',
    preCompact: 'compactTrigger',
    notification: 'notificationType',
    fileSave: 'fileName',
  },
);
