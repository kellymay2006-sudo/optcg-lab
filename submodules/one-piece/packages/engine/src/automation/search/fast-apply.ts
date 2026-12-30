import { Immer } from "immer";
import type { EngineCommand, MatchState } from "../../types.ts";
import { emitEvent } from "../../shared.ts";
import {
  applyQueuedCommandMutation,
  privateChoicesForJoKenPo,
  rememberPrivateJoKenPoChoices,
} from "../../engine/commands.ts";
import { drainResolutionQueue } from "../../engine/queue.ts";

// Separate Immer instance: no patches, no auto-freeze. Search-only.
const immer = new Immer({ autoFreeze: false });

/** Same rules path as core.applyCommand, minus patches, validation and animations. */
export function fastApply(state: MatchState, command: EngineCommand): { state: MatchState; accepted: boolean } {
  let accepted = false;
  const privateContext = privateChoicesForJoKenPo(state);
  const next = immer.produce(state, (draft: MatchState) => {
    const result = applyQueuedCommandMutation(draft, command, privateContext);
    accepted = result.accepted;
    if (accepted) {
      drainResolutionQueue(draft);
      rememberPrivateJoKenPoChoices(draft, privateContext);
      emitEvent(draft, "commandAccepted", command.seat, { visibility: command.seat === "judge" ? "judge" : "public", data: { commandType: command.type } });
    }
  });
  return { state: accepted ? next : state, accepted };
}

/** Trim append-only histories; the rules never read old entries for legality. */
export function trimmed(state: MatchState): MatchState {
  const s = state as any;
  // Answered prompts are never read again; keep the last few plus anything still pending.
  const q = s.promptQueue as Array<{ status: string }>;
  const promptQueue = q.length > 12 ? q.filter((p, i) => p.status === "pending" || i >= q.length - 8) : q;
  return { ...s, promptQueue, logHistory: [], commandHistory: [], eventHistory: s.eventHistory.slice(-50), capabilityHistory: [] };
}

/** Clone-and-mutate: no Immer proxies at all. Fastest path for search rollouts. */
export function cloneApply(state: MatchState, command: EngineCommand): { state: MatchState; accepted: boolean } {
  const draft = structuredClone(trimmed(state)) as MatchState;
  const privateContext = privateChoicesForJoKenPo(draft);
  const result = applyQueuedCommandMutation(draft, command, privateContext);
  if (!result.accepted) return { state, accepted: false };
  drainResolutionQueue(draft);
  rememberPrivateJoKenPoChoices(draft, privateContext);
  emitEvent(draft, "commandAccepted", command.seat, {
    visibility: command.seat === "judge" ? "judge" : "public",
    data: { commandType: command.type },
  });
  return { state: draft, accepted: true };
}

/**
 * Mutate `state` directly. Only for throw-away copies (imagined futures): the caller must own
 * the state. A refused command is checked before anything moves, so the state stays usable.
 */
export function applyInPlace(state: MatchState, command: EngineCommand): { state: MatchState; accepted: boolean } {
  const s = state as any;
  const q = s.promptQueue as Array<{ status: string }>;
  if (q.length > 12) s.promptQueue = q.filter((p, i) => p.status === "pending" || i >= q.length - 8);
  s.logHistory = []; s.commandHistory = []; s.capabilityHistory = [];
  if (s.eventHistory.length > 80) s.eventHistory = s.eventHistory.slice(-50);
  const privateContext = privateChoicesForJoKenPo(state);
  const result = applyQueuedCommandMutation(state, command, privateContext);
  if (!result.accepted) return { state, accepted: false };
  drainResolutionQueue(state);
  rememberPrivateJoKenPoChoices(state, privateContext);
  emitEvent(state, "commandAccepted", command.seat, {
    visibility: command.seat === "judge" ? "judge" : "public",
    data: { commandType: command.type },
  });
  return { state, accepted: true };
}
