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
