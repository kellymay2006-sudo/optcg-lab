/**
 * Look-ahead bot ("deep"): imagines many futures for each option and picks the best.
 *
 * For a decision it lists the options, then plays each one out in the same set of imagined worlds.
 * A world keeps everything the bot can see and reshuffles what it can't (opponent hand/deck/life, its
 * own deck/life). Both sides continue with the fast bot until the start of the bot's next turn, where
 * the position is scored by win chance learned from self-play (value.ts). Weak options are dropped
 * each round, and the fast bot's own choice is only overruled when the futures clearly say so.
 *
 * It searches main-phase moves and also prompts: counters, blockers, targets, discards, yes/no offers.
 */
import type { EngineCommand, LegalCommandDescriptor, MatchSeat, MatchState, PromptState } from "../../types.ts";
import { commandFromDescriptor, type OnePieceBotAgent, type OnePieceBotDecisionContext } from "../bot-strategies.ts";
import { heuristicAgent } from "../heuristic-strategy.ts";
import { applyInPlace, trimmed } from "./fast-apply.ts";
import { stepSafe } from "./fast-play.ts";
import { learnedValue } from "./value.ts";

export interface SearchOptions {
  /** Total imagined futures per main-phase decision. */
  budget: number;
  /** The same for prompts (counter, block, target...). 0 = leave prompts to the fast bot. */
  promptBudget?: number;
  /** Extra turns to look past the current one (1 = through the opponent's reply). */
  horizonTurns: number;
  maxRolloutCommands: number;
  rollout: OnePieceBotAgent;
  /** Stop early when an option wins in every sampled future, or clearly leads. */
  earlyStop: boolean;
  /** Mean-score gap (on a -1..1 scale) that counts as "clearly best". */
  clearGap: number;
  /** Overrule the fast bot only when the lead is at least this many standard errors. */
  confidence: number;
}

export const DEFAULT_SEARCH: SearchOptions = {
  budget: 24,
  horizonTurns: 1,
  maxRolloutCommands: 400,
  rollout: heuristicAgent,
  earlyStop: true,
  clearGap: 0.5,
  confidence: 0.7,
};

function rng(seed: number) {
  let x = (seed >>> 0) || 1;
  return () => ((x = (x * 1103515245 + 12345) >>> 0) / 4294967296);
}

/** Copy the state and reshuffle every card identity the viewer cannot see. */
export function determinize(state: MatchState, viewer: MatchSeat, random: () => number): MatchState {
  const s = structuredClone(trimmed(state)) as MatchState;
  // Cards the viewer is looking at right now (a search, a reveal) stay what they are.
  const open = new Set<string>();
  const busy = JSON.stringify([s.promptQueue.filter((p) => p.status === "pending" && p.seat === viewer), s.resolutionQueue]);
  for (const inst of Object.values(s.cards)) if (inst.owner === viewer && inst.zone === "deck" && busy.includes(inst.instanceId)) open.add(inst.instanceId);
  const mine: string[] = [], theirs: string[] = [];
  for (const inst of Object.values(s.cards)) {
    if (inst.faceUp || inst.publicKnowledge || open.has(inst.instanceId)) continue;
    const z = inst.zone as string;
    if (inst.owner === viewer) { if (z === "deck" || z === "life") mine.push(inst.instanceId); }
    else if (z === "deck" || z === "life" || z === "hand") theirs.push(inst.instanceId);
  }
  for (const ids of [mine, theirs]) {
    const cardIds = ids.map((id) => s.cards[id]!.cardId);
    for (let i = cardIds.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [cardIds[i], cardIds[j]] = [cardIds[j]!, cardIds[i]!];
    }
    ids.forEach((id, i) => (s.cards[id]!.cardId = cardIds[i]!));
  }
  return s;
}

/** Position score in [-1, 1] from `seat`'s point of view. */
export function evaluate(state: MatchState, seat: MatchSeat): number {
  if (state.winner) return state.winner === seat ? 1 : -1;
  const v = learnedValue(state, state.activeSeat);
  return state.activeSeat === seat ? v : -v;
}

/** Two copies of a card in the same condition are the same option. */
function twin(state: MatchState, id: string | undefined): string {
  const c = id ? state.cards[id] : undefined;
  return c ? `${c.cardId}/${c.zone}/${c.controller}/${c.rested}/${c.attachedDon}/${c.zone === "character" ? c.playedOnTurn : ""}` : String(id);
}

function expand(state: MatchState, seat: MatchSeat, base: EngineCommand | null, legal: LegalCommandDescriptor[], ctx?: OnePieceBotDecisionContext): EngineCommand[] {
  const out: EngineCommand[] = [];
  const seen = new Set<string>();
  const push = (c: EngineCommand | null) => {
    if (!c) return;
    const k = Object.entries(c).filter(([f]) => f !== "slotIndex").map(([f, v]) => `${f}:${typeof v === "string" && state.cards[v] ? twin(state, v) : JSON.stringify(v)}`).join("|");
    if (!seen.has(k)) { seen.add(k); out.push(c); }
  };
  push(base);
  for (const d of legal) {
    if (d.seat !== seat || d.type === "concede") continue;
    if (d.type === "declareAttack" && d.sourceId && d.targetIds) {
      for (const t of d.targetIds) push({ type: "declareAttack", seat, attackerId: d.sourceId, targetId: t } as EngineCommand);
    } else push(commandFromDescriptor(state, seat, d, ctx));
  }
  if (legal.some((d) => d.seat === seat && d.type === "endTurn")) push({ type: "endTurn", seat } as EngineCommand);
  return out;
}

const PROMPTS = new Set(["battleCounter", "battleBlocker", "effectOptional", "effectTargetSelection", "effectActionChoice", "effectCostKoCharacter",
  "effectCostTrashFromHand", "effectTrashFromHandSelection", "effectKoReplacement", "effectRemovalReplacement", "effectSearchSelection", "effectPlaySelection"]);

function expandPrompt(state: MatchState, prompt: PromptState, base: EngineCommand): EngineCommand[] {
  const answer = { type: "resolvePrompt", seat: prompt.seat, promptId: prompt.id };
  const out: EngineCommand[] = [base], seen = new Set<string>();
  const b = base as any, key = (id: string) => twin(state, id);
  const live = prompt.options.filter((o) => o.enabled !== false);
  if (prompt.maxSelections === 1 && Array.isArray(b.selectedIds)) {
    seen.add(b.selectedIds.map(key).join());
    if (prompt.minSelections === 0 && b.selectedIds.length) { seen.add(""); out.push({ ...answer, selectedIds: [] } as unknown as EngineCommand); }
    for (const o of live) {
      const id = o.targetId ?? o.id, k = key(id);
      if (seen.has(k) || !state.cards[id]) continue;
      seen.add(k); out.push({ ...answer, selectedIds: [id] } as unknown as EngineCommand);
    }
  } else if (typeof b.optionId === "string") {
    for (const o of live) if (o.id !== b.optionId) out.push({ ...answer, optionId: o.id } as unknown as EngineCommand);
  } else if (prompt.minSelections === 0 && b.selectedIds?.length) out.push({ ...answer, selectedIds: [] } as unknown as EngineCommand);
  return out.slice(0, 9);
}

function rollout(world: MatchState, seat: MatchSeat, first: EngineCommand, stopAt: number, opts: SearchOptions, random: () => number): number {
  const r0 = applyInPlace(structuredClone(world), first);
  if (!r0.accepted) return -2; // not allowed: never pick it
  let s = r0.state;
  const agents = { south: opts.rollout, north: opts.rollout } as Record<MatchSeat, OnePieceBotAgent>;
  const ctx = { random };
  try {
    for (let i = 0; i < opts.maxRolloutCommands; i++) {
      if (s.status === "finished" || s.turnNumber >= stopAt) break;
      const r = stepSafe(s, agents, ctx, applyInPlace);
      if (!r.accepted) break;
      s = r.state;
    }
  } catch { return 0; }
  return evaluate(s, seat);
}

export interface SearchStats { decisions: number; rollouts: number; ms: number; overrides: number; lethal?: number }

/** Compare options (the first is the fast bot's own choice) and return the best. */
function pick(state: MatchState, seat: MatchSeat, cands: EngineCommand[], budget: number, opts: SearchOptions, seed: number, stats?: SearchStats): EngineCommand {
  const t0 = Date.now(), base = cands[0]!;
  const stopAt = state.turnNumber + (state.activeSeat === seat ? 1 : 0) + opts.horizonTurns;
  const worlds: MatchState[] = [];
  const world = (k: number) => (worlds[k] ??= determinize(state, seat, rng(seed + k * 7919)));
  type Option = { c: EngineCommand; v: number[] };
  const all: Option[] = cands.map((c) => ({ c, v: [] }));
  const mean = (o: Option) => o.v.reduce((a, b) => a + b, 0) / o.v.length;
  let pool = all, used = 0;
  const rounds = Math.max(1, Math.ceil(Math.log2(pool.length)));
  const perRound = Math.max(pool.length, Math.floor(budget / rounds));
  while (pool.length > 1 && used < budget * 1.5) {
    const each = Math.max(1, Math.floor(perRound / pool.length));
    for (const o of pool) for (let k = 0; k < each; k++) {
      const n = o.v.length;
      o.v.push(rollout(world(n), seat, o.c, stopAt, opts, rng(seed + n * 104729 + 1)));
      used++;
    }
    const ranked = [...pool].sort((a, b) => mean(b) - mean(a));
    const top = ranked[0]!, second = ranked[1]!;
    if (opts.earlyStop && top.v.length >= 2) {
      if (mean(top) >= 0.999) { if (stats) stats.lethal = (stats.lethal ?? 0) + 1; pool = [top]; break; }
      if (mean(top) - mean(second) >= opts.clearGap) { pool = [top]; break; }
    }
    const keep = ranked.slice(0, Math.max(1, Math.ceil(ranked.length / 2)));
    if (!keep.includes(all[0]!)) keep.push(all[0]!);
    pool = keep.length === pool.length && keep.length <= 2 && used >= budget ? [keep[0]!] : keep;
  }
  let best = [...pool].sort((a, b) => mean(b) - mean(a))[0]!;
  const own = all[0]!;
  if (best !== own && mean(own) > -1.5) {
    // Same worlds for both, so compare them world by world.
    const n = Math.min(best.v.length, own.v.length), d = Array.from({ length: n }, (_, k) => best.v[k]! - own.v[k]!);
    const m = d.reduce((a, b) => a + b, 0) / n, sd = n > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : 0.4;
    if (m < opts.confidence * Math.max(sd, 0.03) / Math.sqrt(n)) best = own;
  }
  if (stats) { stats.decisions++; stats.rollouts += used; stats.ms += Date.now() - t0; if (best !== own) stats.overrides++; }
  return best.c === base ? base : best.c;
}

export function createSearchAgent(id: string, opts: SearchOptions = DEFAULT_SEARCH, stats?: SearchStats): OnePieceBotAgent {
  const seedOf = (ctx?: OnePieceBotDecisionContext) => Math.floor((ctx?.random() ?? Math.random()) * 2 ** 31);
  const promptBudget = opts.promptBudget ?? Math.round(opts.budget * 0.6);
  return {
    id,
    resolvePrompt(state, prompt, ctx) {
      const base = (opts.rollout.resolvePrompt ?? heuristicAgent.resolvePrompt)!(state, prompt, ctx);
      const seat = prompt.seat as MatchSeat;
      if (!base || !promptBudget || state.status !== "active" || !PROMPTS.has(prompt.resolutionContext?.intent ?? "")) return base;
      const cands = expandPrompt(state, prompt, base);
      return cands.length <= 1 ? base : pick(state, seat, cands, promptBudget, opts, seedOf(ctx), stats);
    },
    choose(state, seat, legal, ctx) {
      const base = opts.rollout.choose(state, seat, legal, ctx);
      if (state.status !== "active") return base;
      const cands = expand(state, seat, base, legal, ctx);
      return cands.length <= 1 ? (base ?? cands[0] ?? null) : pick(state, seat, cands, opts.budget, opts, seedOf(ctx), stats);
    },
  };
}
