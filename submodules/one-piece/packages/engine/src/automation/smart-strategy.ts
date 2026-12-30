/**
 * OPTCG Lab: second-generation fast bot.
 *
 * Wraps the original heuristic bot and replaces the decisions it got wrong:
 *  - [Counter] Events: knows when they are castable and how much they are
 *    really worth, puts the bonus on the card being attacked, and spends the
 *    cheapest set of cards that wins the battle.
 *  - Leader / Character abilities that K.O. or trash your own cards: only when
 *    the trade is worth it, and after that card has attacked.
 *  - Discards: throws away the least useful card, not the lowest-cost one.
 *  - On-attack boosts: only paid for when they change the battle.
 *  - Removal: aims at the opponent's best card even when your own cards are
 *    also legal targets.
 *
 * It reads only public information plus its own hand. Nothing is keyed to a
 * specific card number; it all comes from the coded effects.
 */
import type { Action, EffectBlock, OPCard } from "@tcg/op-types";
import type {
  EngineCommand,
  LegalCommandDescriptor,
  MatchSeat,
  MatchState,
  PromptState,
} from "../types.ts";
import {
  baseCost,
  basePower,
  effectBlocksFor,
  effectsAreNegated,
  getCardCost,
  getCardCounter,
  getCardForInstance,
  getCardPower,
  getInstance,
  getKeywords,
  getPlayer,
  otherSeat,
} from "../shared.ts";
import { evaluateConditions } from "../effects/conditions.ts";
import { candidatePoolForTarget } from "../effects/targeting.ts";
import type { OnePieceBotAgent } from "./bot-strategies.ts";
import { createHeuristicAgent, type HeuristicPolicy } from "./heuristic-strategy.ts";

export interface SmartWeights {
  /** Cards we will spend to avoid a hit that leaves us on [0, 1, 2, 3, 4+] life. */
  readonly lifeValue: readonly [number, number, number, number, number];
  /** Value of drawing a card. */
  readonly draw: number;
  /** Board value per point of cost. */
  readonly perCost: number;
  /** Net gain required before K.O.ing or trashing our own Character for value. */
  readonly sacrificeMargin: number;
}

export const SMART_WEIGHTS: SmartWeights = {
  lifeValue: [3.2, 1.9, 1.1, 0.4, 0],
  draw: 1.15,
  perCost: 0.5,
  sacrificeMargin: 0.25,
};

type Ctx = { state: MatchState; seat: MatchSeat; w: SmartWeights };

const flat = (actions: readonly Action[]): Action[] =>
  actions.flatMap((a) => {
    if ("actions" in a && Array.isArray(a.actions)) return [a, ...flat(a.actions as Action[])];
    if (a.action === "choice") return [a, ...a.options.flatMap((o) => flat(o))];
    if (a.action === "conditional") return [a, ...flat(a.whenTrue), ...flat(a.whenFalse ?? [])];
    return [a];
  });

const chars = (state: MatchState, seat: MatchSeat): string[] =>
  getPlayer(state, seat).characterArea.filter((x): x is string => x !== null);

const totalDon = (state: MatchState, seat: MatchSeat): number => {
  const p = getPlayer(state, seat);
  return (
    p.activeDon +
    p.restedDon +
    [p.leaderInstanceId, ...chars(state, seat)].reduce(
      (t, id) => t + (state.cards[id]?.attachedDon ?? 0),
      0,
    )
  );
};

const powerOf = (state: MatchState, id: string): number => {
  try {
    return getCardPower(state, id);
  } catch {
    return basePower(getCardForInstance(state, id));
  }
};

/** Value of what a card does the moment it is played by an effect or from hand. */
function onPlayValue({ state, seat, w }: Ctx, card: OPCard): number {
  let v = 0;
  for (const block of effectBlocksFor(card, "onPlay")) {
    if (block.costs?.length) continue; // extra payments are not guaranteed
    for (const a of flat(block.actions)) {
      if (a.action === "draw") v += a.player === "opponent" ? 0 : w.draw * Number(a.amount ?? 1);
      else if (a.action === "trashFromHand" && a.player === "self") v -= 0.5 * Number(a.amount ?? 1);
      else if (a.action === "search") v += w.draw;
      else if (a.action === "cannotAttack" && chars(state, otherSeat(seat)).length) v += 0.9;
      else if (
        (a.action === "ko" || a.action === "returnToDeck" || a.action === "returnToHand") &&
        chars(state, otherSeat(seat)).length
      )
        v += 1.2;
    }
  }
  return v;
}

/** What a Character on the board is worth to its controller, in "cards". */
function boardValue(ctx: Ctx, id: string): number {
  const { state, w } = ctx;
  const card = getCardForInstance(state, id);
  let v = 0.3 + baseCost(card) * w.perCost;
  if (getKeywords(state, id).has("blocker")) v += 0.6;
  if (card.effects?.effects?.some((b) => b.trigger === "activateMain" || b.trigger === "onOpponentAttack"))
    v += 0.4;
  if (card.effects?.replacementEffects?.length) v += 0.4;
  return v;
}

/** What we get back when one of our own Characters is K.O.'d. */
function koGain(ctx: Ctx, id: string): number {
  const { state, seat } = ctx;
  if (effectsAreNegated(state, id)) return 0;
  const card = getCardForInstance(state, id);
  let best = 0;
  for (const block of effectBlocksFor(card, "onKo")) {
    let gain = 0;
    let cost = 0;
    for (const c of block.costs ?? [])
      if (c.cost === "trashFromHand") {
        const worst = cheapestDiscards(ctx, Number(c.amount), []);
        if (worst === null) cost = 99;
        else cost += worst;
      }
    for (const a of block.actions) gain += actionValue(ctx, a, id);
    best += Math.max(0, gain - cost);
  }
  void seat;
  return best;
}

/** Rough value of one action for the player `ctx.seat` when they control it. */
function actionValue(ctx: Ctx, a: Action, sourceId: string): number {
  const { state, seat, w } = ctx;
  const foe = otherSeat(seat);
  const pool = (target: any): string[] => {
    try {
      return candidatePoolForTarget(state, seat, sourceId, target).candidateIds;
    } catch {
      return [];
    }
  };
  switch (a.action) {
    case "draw":
      return (a.player === "opponent" ? -1 : 1) * w.draw * Number(a.amount ?? 1);
    case "trashFromHand": {
      const n = Number(a.amount ?? 1);
      const whose = a.player === "opponent" ? foe : seat;
      const held = Math.min(n, getPlayer(state, whose).hand.length);
      return a.player === "opponent" ? held * 0.9 : -held * 0.6;
    }
    case "search":
      return w.draw;
    case "play": {
      const zones = ([] as string[]).concat((a.source as any)?.zone ?? []);
      if ((a as any).self) return boardValue(ctx, sourceId);
      if (chars(state, seat).length >= 6) return 0;
      let ids: string[] = pool({
        player: "self",
        zones,
        count: { amount: "all" },
        filters: (a as any).filters,
      });
      ids = ids.filter((id) => id !== sourceId);
      let best = 0;
      for (const id of ids) {
        const v =
          boardValue(ctx, id) +
          onPlayValue(ctx, getCardForInstance(state, id)) -
          (getInstance(state, id).zone === "hand" ? 0.9 : 0);
        best = Math.max(best, v);
      }
      return best;
    }
    case "ko":
    case "returnToDeck":
    case "returnToHand":
    case "trashFromField": {
      const ids = pool((a as any).target);
      const theirs = ids.filter((id) => getInstance(state, id).controller === foe);
      const mineInTrash = ids.filter((id) => getInstance(state, id).zone === "trash");
      if (a.action === "returnToHand" && mineInTrash.length)
        return Math.max(...mineInTrash.map((id) => handValue({ ...ctx }, id)));
      return theirs.length ? Math.max(...theirs.map((id) => foeValue(ctx, id))) : 0;
    }
    case "cannotAttack":
      return pool((a as any).target).some((id) => !isLocked(state, id)) ? 0.9 : 0;
    case "choice":
      return Math.max(
        0,
        ...a.options.map((o) => o.reduce((t, x) => t + actionValue(ctx, x, sourceId), 0)),
      );
    case "sequence":
    case "optional":
      return a.actions.reduce((t, x) => t + actionValue(ctx, x, sourceId), 0);
    default:
      return 0;
  }
}

const isLocked = (state: MatchState, id: string): boolean =>
  Object.values(state.modifiers).some(
    (m) => m.targetId === id && (m as any).attackRestriction === "cannotAttack",
  );

/** Value of removing an opposing Character. */
function foeValue(ctx: Ctx, id: string): number {
  const inst = getInstance(ctx.state, id);
  return boardValue(ctx, id) + basePower(getCardForInstance(ctx.state, id)) / 10000 + inst.attachedDon * 0.1;
}

// ─── Hand ────────────────────────────────────────────────────────────────────

interface CounterUse {
  id: string;
  power: number;
  don: number;
  /** Total value of the cards it uses up. */
  price: number;
  isEvent: boolean;
}

/** Real counter power of a hand card for this battle (null = unusable now). */
function counterUse(ctx: Ctx, id: string, targetId: string | null, don: number): CounterUse | null {
  const { state, seat } = ctx;
  const card = getCardForInstance(state, id);
  if (card.cardType === "character") {
    const power = getCardCounter(state, id);
    return power > 0 ? { id, power, don: 0, price: handValue(ctx, id), isEvent: false } : null;
  }
  if (card.cardType !== "event") return null;
  const cost = baseCost(card);
  if (cost > don) return null;
  let power = 0;
  let extra = 0;
  for (const block of effectBlocksFor(card, "counter")) {
    if (!conditionsHold(ctx, block, id)) continue;
    let payable = true;
    for (const c of block.costs ?? []) {
      if (c.cost === "trashFromHand") {
        const worst = cheapestDiscards(ctx, Number(c.amount), [id], c.filters as any);
        if (worst === null) payable = false;
        else extra += worst;
      } else if (c.cost === "restDon") {
        if (cost + Number(c.amount) > don) payable = false;
      } else if (c.cost === "koCharacter" || c.cost === "trashCharacter") {
        const mine = chars(state, seat).filter((x) => x !== targetId);
        if (!mine.length) payable = false;
        else extra += Math.min(...mine.map((x) => boardValue(ctx, x)));
      } else extra += 0.8;
    }
    if (!payable) continue;
    for (const a of flat(block.actions)) {
      if (a.action !== "modifyPower" || !("target" in a)) continue;
      const value = Number(a.value);
      if (value > 0 && (targetId === null || hits(ctx, a.target, id, targetId))) power += value;
      else if (value < 0 && state.battle && hits(ctx, a.target, id, state.battle.attackerId)) power -= value;
    }
  }
  return power > 0 ? { id, power, don: cost, price: handValue(ctx, id) + extra, isEvent: true } : null;
}

function hits({ state, seat }: Ctx, target: any, sourceId: string, id: string): boolean {
  try {
    return candidatePoolForTarget(state, seat, sourceId, target).candidateIds.includes(id);
  } catch {
    return false;
  }
}

/** An Event is already in the trash when its own text is checked, so count it. */
function conditionsHold({ state, seat }: Ctx, block: EffectBlock, sourceId: string): boolean {
  for (const c of block.conditions ?? []) {
    if (c.condition === "zoneCount" && c.zone === "trash" && c.player === "self" && c.comparison === "gte") {
      const own = getInstance(state, sourceId).zone === "hand" ? 1 : 0;
      if (getPlayer(state, seat).trash.length + own < Number(c.value)) return false;
      continue;
    }
    try {
      if (!evaluateConditions(state, seat, sourceId, [c]).matches) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** How much we want to keep a card in hand (or get it back from the trash). */
function handValue(ctx: Ctx, id: string): number {
  const { state, seat } = ctx;
  const card = getCardForInstance(state, id);
  const don = totalDon(state, seat);
  if (card.cardType === "character") {
    const cost = baseCost(card);
    const counter = getCardCounter(state, id) / 1000;
    const turnsAway = Math.max(0, cost - don - 2);
    const copies = getPlayer(state, seat).hand.filter((x) => state.cards[x]!.cardId === card.id).length;
    const play = Math.max(0.1, 0.25 + 0.2 * cost - 0.35 * turnsAway) - (cost >= 7 ? 0.35 * (copies - 1) : 0);
    return Math.max(play, 0) * 0.8 + counter * 0.55;
  }
  let v = 0.25;
  for (const block of effectBlocksFor(card, "counter"))
    for (const a of flat(block.actions))
      if (a.action === "modifyPower" && Number(a.value) > 0) {
        const live = conditionsHold(ctx, block, id) ? 1 : 0.45;
        const price = (block.costs ?? []).some((c) => c.cost === "trashFromHand") ? 0.5 : 0;
        v = Math.max(v, (Number(a.value) / 1000) * 0.4 * live - price + 0.1);
      }
  for (const block of effectBlocksFor(card, "main"))
    if (flat(block.actions).some((a) => a.action === "search" || a.action === "draw")) v = Math.max(v, 0.8);
  return v;
}

function cheapestDiscards(
  ctx: Ctx,
  n: number,
  exclude: string[],
  filters?: Array<{ filter: string; value?: unknown }>,
): number | null {
  const values = getPlayer(ctx.state, ctx.seat)
    .hand.filter((x) => !exclude.includes(x))
    .filter((x) => {
      if (!filters?.length) return true;
      return hits(ctx, { player: "self", zones: ["hand"], count: { amount: "all" }, filters }, x, x);
    })
    .map((x) => handValue(ctx, x))
    .sort((a, b) => a - b);
  return values.length < n ? null : values.slice(0, n).reduce((a, b) => a + b, 0);
}

/** Cheapest set of counters worth at least `needed` power. */
function bestDefense(uses: CounterUse[], needed: number, don: number): { ids: CounterUse[]; price: number } | null {
  if (needed <= 0) return { ids: [], price: 0 };
  let best: { ids: CounterUse[]; price: number } | null = null;
  const list = [...uses].sort((a, b) => b.power - a.power).slice(0, 12);
  const walk = (i: number, left: number, donLeft: number, price: number, picked: CounterUse[]) => {
    if (best && price >= best.price) return;
    if (left <= 0) {
      best = { ids: [...picked], price };
      return;
    }
    for (let j = i; j < list.length; j++) {
      const u = list[j]!;
      if (u.don > donLeft) continue;
      picked.push(u);
      walk(j + 1, left - u.power, donLeft - u.don, price + u.price, picked);
      picked.pop();
    }
  };
  walk(0, needed, don, 0, []);
  return best;
}

// ─── Defense ─────────────────────────────────────────────────────────────────

/** How many cards' worth of value it is to win the current battle as defender. */
function battleStake(ctx: Ctx): { stake: number; needed: number; targetIsLeader: boolean } {
  const { state, seat, w } = ctx;
  const battle = state.battle!;
  const me = getPlayer(state, seat);
  const needed = powerOf(state, battle.attackerId) - powerOf(state, battle.targetId) - battle.counterTotal + 1;
  const targetIsLeader = battle.targetId === me.leaderInstanceId;
  if (!targetIsLeader) {
    const lost = boardValue(ctx, battle.targetId) - 0.8 * koGain(ctx, battle.targetId);
    return { stake: Math.max(0, lost * 0.8), needed, targetIsLeader };
  }
  const double = getKeywords(state, battle.attackerId).has("doubleAttack") ? 2 : 1;
  const life = me.life.length;
  if (life < double && life === 0) return { stake: 100, needed, targetIsLeader };
  // Attacks still to come this turn that already beat the Leader.
  const foe = getPlayer(state, otherSeat(seat));
  const mine = powerOf(state, me.leaderInstanceId);
  const coming = [foe.leaderInstanceId, ...foe.characterArea.filter((x): x is string => x !== null)]
    .filter((id) => {
      const inst = state.cards[id]!;
      if (id === battle.attackerId || inst.rested || isLocked(state, id)) return false;
      if (inst.zone === "character" && inst.playedOnTurn === state.turnNumber && !getKeywords(state, id).has("rush"))
        return false;
      return powerOf(state, id) + foe.activeDon * 1000 >= mine;
    })
    .map((id) => powerOf(state, id) - mine + 1);
  const mustStop = double + coming.length - life;
  if (mustStop > 0) {
    // This attack plus the rest would kill us: stop the cheapest ones.
    const cheaper = coming.filter((n) => n < needed).length;
    if (cheaper < mustStop) return { stake: 100, needed, targetIsLeader };
  }
  const after = Math.max(0, life - double);
  return { stake: w.lifeValue[Math.min(4, after)]! * (double > 1 ? 1.6 : 1), needed, targetIsLeader };
}

function usesForBattle(ctx: Ctx, optionIds?: string[]): CounterUse[] {
  const me = getPlayer(ctx.state, ctx.seat);
  const target = ctx.state.battle!.targetId;
  return (optionIds ?? me.hand)
    .map((id) => counterUse(ctx, id, target, me.activeDon))
    .filter((x): x is CounterUse => x !== null);
}

const select = (prompt: PromptState, selectedIds: string[]): EngineCommand => ({
  type: "resolvePrompt",
  seat: prompt.seat as MatchSeat,
  promptId: prompt.id,
  selectedIds,
});
const option = (prompt: PromptState, optionId: string): EngineCommand => ({
  type: "resolvePrompt",
  seat: prompt.seat as MatchSeat,
  promptId: prompt.id,
  optionId,
});
const yesNo = (prompt: PromptState, yes: boolean): EngineCommand => {
  const want = yes ? ["yes", "activate"] : ["no", "skip"];
  const found = prompt.options.find((o) => want.includes(o.id));
  return option(prompt, found?.id ?? prompt.options[yes ? 0 : prompt.options.length - 1]!.id);
};
const live = (state: MatchState, prompt: PromptState): string[] =>
  prompt.options
    .filter((o) => o.enabled !== false)
    .map((o) => o.targetId ?? o.id)
    .filter((id) => state.cards[id] !== undefined);

function answerCounter(ctx: Ctx, prompt: PromptState): EngineCommand {
  if (!ctx.state.battle) return select(prompt, []);
  const { stake, needed } = battleStake(ctx);
  if (needed <= 0) return select(prompt, []);
  const don = getPlayer(ctx.state, ctx.seat).activeDon;
  const plan = bestDefense(usesForBattle(ctx, live(ctx.state, prompt)), needed, don);
  if (!plan || plan.price > stake || !plan.ids.length) return select(prompt, []);
  // Events that discard as a cost go first, while there are cards to discard.
  const first = [...plan.ids].sort((a, b) => Number(b.isEvent) - Number(a.isEvent))[0]!;
  return select(prompt, [first.id]);
}

function answerBlocker(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const { state, seat } = ctx;
  if (!state.battle) return null;
  const ids = live(state, prompt);
  if (!ids.length) return select(prompt, []);
  const { stake, needed } = battleStake(ctx);
  if (needed <= 0) return select(prompt, []);
  const attacker = powerOf(state, state.battle.attackerId);
  const price = (id: string) =>
    powerOf(state, id) > attacker ? 0.15 : Math.max(0.1, boardValue(ctx, id) - koGain(ctx, id));
  const blocker = [...ids].sort((a, b) => price(a) - price(b))[0]!;
  const plan = bestDefense(usesForBattle(ctx), needed, getPlayer(state, seat).activeDon);
  const alternative = Math.min(stake, plan?.price ?? stake);
  return select(prompt, price(blocker) < alternative ? [blocker] : []);
}

/** [On Your Opponent's Attack] / [When Attacking] style offers. */
function answerOptional(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const { state, seat, w } = ctx;
  const rc = prompt.resolutionContext;
  if (rc?.intent !== "effectOptional" || !state.cards[rc.sourceInstanceId]) return null;
  if (getInstance(state, rc.sourceInstanceId).controller !== seat) return null;
  const card = getCardForInstance(state, rc.sourceInstanceId);
  const block = rc.activatedBlock ?? effectBlocksFor(card, rc.trigger)[rc.blockIndex];
  if (!block) return null;
  const discard = (block.costs ?? []).find((c) => c.cost === "trashFromHand");
  const price = discard
    ? cheapestDiscards(ctx, Number(discard.amount), [], discard.filters as any)
    : 0;
  if (price === null) return yesNo(prompt, false);
  const actions = flat(block.actions);
  const battle = state.battle;

  if (rc.trigger === "onOpponentAttack" && battle) {
    const { stake, needed, targetIsLeader } = battleStake(ctx);
    let gain = 0;
    let lasting = false;
    for (const a of actions) {
      if (!("target" in a) || !a.target) continue;
      if (a.action === "modifyPower") {
        const v = Number(a.value);
        if (v > 0 && hits(ctx, a.target, rc.sourceInstanceId, battle.targetId)) gain += v;
        if (v < 0 && hits(ctx, a.target, rc.sourceInstanceId, battle.attackerId)) gain -= v;
      } else if (a.action === "setBasePower" && targetIsLeader) {
        const leader = battle.targetId;
        gain += Math.max(0, Number(a.value) - Math.max(basePower(getCardForInstance(state, leader)), powerOf(state, leader)));
        lasting = true;
      } else return null;
    }
    if (gain <= 0) return actions.some((a) => a.action === "modifyPower" || a.action === "setBasePower") ? yesNo(prompt, false) : null;
    if (needed <= 0) return yesNo(prompt, false);
    const don = getPlayer(state, seat).activeDon;
    const uses = usesForBattle(ctx);
    const without = bestDefense(uses, needed, don)?.price ?? Infinity;
    const rest = needed - gain;
    const withIt = price + (rest <= 0 ? 0 : (bestDefense(uses, rest, don)?.price ?? Infinity));
    const worth = lasting && stake < 100 ? stake * 1.6 + 0.4 : stake;
    return yesNo(prompt, withIt <= worth && (withIt <= without || without > stake));
  }

  if ((rc.trigger === "whenAttacking" || rc.trigger === "onYourAttack") && battle) {
    const diff = powerOf(state, battle.attackerId) - powerOf(state, battle.targetId);
    let value = 0;
    for (const a of actions) {
      if (a.action === "draw") value += a.player === "opponent" ? 0 : w.draw * Number(a.amount ?? 1);
      else if (a.action === "revealFromDeck") value += w.draw * 1.5;
      else if (a.action === "modifyPower") {
        const v = Math.abs(Number(a.value));
        const helps =
          Number(a.value) > 0 ? true : getInstance(state, battle.targetId).zone === "character";
        // Turning a loss into a hit is worth a lot; more pressure is worth a little.
        if (helps) value += diff < 0 && diff + v >= 0 ? 1.5 : diff < 2000 ? 0.6 : 0.15;
        else if (Number(a.value) < 0) value += 0.2;
      } else return null;
    }
    if (getPlayer(state, seat).deck.length <= 4) return yesNo(prompt, false);
    return yesNo(prompt, value >= price);
  }

  // Everything else: accept unless it plainly loses value.
  if (rc.trigger === "onPlay" && (block.costs ?? []).some((c) => c.cost === "restDon")) {
    const value = block.actions.reduce((t, a) => t + actionValue(ctx, a, rc.sourceInstanceId), 0);
    return yesNo(prompt, value > 0);
  }
  if (rc.trigger === "onKo" && discard) {
    const value = block.actions.reduce((t, a) => t + actionValue(ctx, a, rc.sourceInstanceId), 0);
    return yesNo(prompt, value > price);
  }
  return null;
}

function answerReplacement(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const rc = prompt.resolutionContext;
  if (rc?.intent !== "effectKoReplacement" && rc?.intent !== "effectRemovalReplacement") return null;
  if (prompt.choiceKind !== "confirm" || !ctx.state.cards[rc.targetId]) return null;
  const a = rc.replacementAction;
  if (a.action !== "trashFromHand" || a.player === "opponent") return null;
  const price = cheapestDiscards(ctx, Number(a.amount), []);
  return yesNo(prompt, price !== null && price < boardValue(ctx, rc.targetId));
}

function answerChoice(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const rc = prompt.resolutionContext;
  if (rc?.intent !== "effectActionChoice") return null;
  const owner = rc.controller;
  const view: Ctx = { ...ctx, seat: owner };
  const scores = rc.options.map((actions, i) => ({
    i,
    v: actions.reduce((t, a) => {
      // An opponent choosing for us gives up the option that costs them least.
      if (owner !== ctx.seat && a.action === "trashFromHand" && a.player === "opponent")
        return t + (cheapestDiscards(ctx, Math.min(Number(a.amount), getPlayer(ctx.state, ctx.seat).hand.length), []) ?? 0);
      return t + actionValue(view, a, rc.sourceInstanceId);
    }, 0),
  }));
  scores.sort((x, y) => (owner === ctx.seat ? y.v - x.v : x.v - y.v));
  for (const s of scores) if (prompt.options.some((o) => o.id === String(s.i))) return option(prompt, String(s.i));
  return null;
}

// ─── Targets ─────────────────────────────────────────────────────────────────

const REMOVAL = new Set(["ko", "returnToHand", "returnToDeck", "trashFromField", "rest", "freeze", "negateEffects"]);

function answerTargets(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const { state, seat } = ctx;
  const rc = prompt.resolutionContext;
  if (rc?.intent !== "effectTargetSelection" || rc.controller !== seat) return null;
  const a = rc.action as any;
  const ids = live(state, prompt);
  if (!ids.length || prompt.maxSelections < 1) return null;
  const take = (list: string[]) => select(prompt, list.slice(0, Math.max(prompt.minSelections, Math.min(list.length, prompt.maxSelections))));
  const mine = ids.filter((id) => getInstance(state, id).controller === seat);
  const theirs = ids.filter((id) => getInstance(state, id).controller !== seat);
  const battle = state.battle;

  if (a.action === "returnToHand" && ids.every((id) => getInstance(state, id).zone === "trash"))
    return take([...ids].sort((x, y) => recoverValue(ctx, y) - recoverValue(ctx, x)));

  if (a.action === "modifyPower" || a.action === "setPower") {
    const up = Number(a.value) > 0;
    if (up) {
      const own = battle
        ? [battle.targetId, battle.attackerId].filter((id) => mine.includes(id))
        : [...mine].sort((x, y) => powerOf(state, y) - powerOf(state, x));
      return own.length ? take([own[0]!]) : null;
    }
    if (!theirs.length) return prompt.minSelections ? null : select(prompt, []);
    const inBattle = battle && [battle.attackerId, battle.targetId].find((id) => theirs.includes(id));
    if (inBattle) return take([inBattle]);
    // Off battle: weaken something we could then K.O.
    const reach = Math.max(0, ...[getPlayer(state, seat).leaderInstanceId, ...chars(state, seat)]
      .filter((id) => !getInstance(state, id).rested).map((id) => powerOf(state, id)));
    const score = (id: string) => {
      const inst = getInstance(state, id);
      const p = powerOf(state, id);
      return foeValue(ctx, id) + (inst.rested && p > reach && p + Number(a.value) <= reach ? 5 : 0);
    };
    return take([...theirs].sort((x, y) => score(y) - score(x)));
  }

  if (a.action === "cannotAttack") {
    if (!theirs.length) return null;
    const score = (id: string) => (isLocked(state, id) ? -10 : 0) + powerOf(state, id) / 1000 + boardValue(ctx, id) * 0.3;
    return take([...theirs].sort((x, y) => score(y) - score(x)).slice(0, 1));
  }

  if (REMOVAL.has(a.action)) {
    if (theirs.length) return take([...theirs].sort((x, y) => foeValue(ctx, y) - foeValue(ctx, x)).slice(0, prompt.maxSelections));
    if (prompt.minSelections === 0) return select(prompt, []);
    return select(prompt, [...mine].sort((x, y) => boardValue(ctx, x) - boardValue(ctx, y)).slice(0, prompt.minSelections));
  }
  return null;
}

/** Best card to add to hand: something we can use soon. */
function recoverValue(ctx: Ctx, id: string): number {
  const { state, seat } = ctx;
  const card = getCardForInstance(state, id);
  const copies = getPlayer(state, seat).hand.filter((x) => state.cards[x]!.cardId === card.id).length;
  const don = totalDon(state, seat);
  const cost = baseCost(card);
  const curve = card.cardType === "character" ? (cost <= don + 2 ? cost * 0.12 : -0.4) : 0;
  return handValue(ctx, id) + curve - copies * 0.35 + 0.4 * Math.min(2, onPlayValue(ctx, card));
}

// ─── Costs paid with our own cards ───────────────────────────────────────────

/** Net value of K.O.ing (or trashing) this Character as a cost. */
function sacrificeNet(ctx: Ctx, id: string, ko: boolean): number {
  const inst = getInstance(ctx.state, id);
  // A rested body cannot block or attack before our next turn and may be attacked.
  return (ko ? koGain(ctx, id) : 0) - boardValue(ctx, id) * (inst.rested ? 0.85 : 1);
}

function answerCost(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const { state } = ctx;
  const intent = prompt.resolutionContext?.intent;
  const ids = live(state, prompt);
  if (!ids.length) return null;
  const n = Math.min(Math.max(prompt.minSelections, 1), ids.length);
  switch (intent) {
    case "effectCostTrashFromHand":
    case "effectTrashFromHandSelection":
    case "battleAttackHandTrashCost":
      if (!ids.every((id) => getInstance(state, id).zone === "hand")) return null;
      return select(prompt, [...ids].sort((a, b) => handValue(ctx, a) - handValue(ctx, b)).slice(0, n));
    case "effectCostKoCharacter":
      return select(prompt, [...ids].sort((a, b) => sacrificeNet(ctx, b, true) - sacrificeNet(ctx, a, true)).slice(0, n));
    case "playCharacterReplacement":
    case "effectPlayCharacterReplacement":
    case "effectCostTrashCharacter":
      return select(prompt, [...ids].sort((a, b) => boardValue(ctx, a) - boardValue(ctx, b)).slice(0, n));
    default:
      return null;
  }
}

function answerPlay(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const rc = prompt.resolutionContext;
  if (rc?.intent !== "effectPlaySelection" || rc.controller !== ctx.seat) return null;
  const { state } = ctx;
  const ids = live(state, prompt);
  if (!ids.length) return null;
  const a = rc.action as any;
  const value = (id: string) => boardValue(ctx, id) + onPlayValue(ctx, getCardForInstance(state, id));
  const ranked = [...ids].sort((x, y) => value(y) - value(x));
  const max = prompt.maxSelections;
  if (max <= 1) return select(prompt, ranked.slice(0, Math.max(prompt.minSelections, 1)));
  // Several cards under a shared limit (e.g. two different names, total cost 9).
  const cap = a.totalConstraint?.property === "cost" ? Number(a.totalConstraint.value) : Infinity;
  let best: { ids: string[]; v: number } = { ids: [], v: 0 };
  const walk = (i: number, left: number, v: number, picked: string[]) => {
    if (v > best.v) best = { ids: [...picked], v };
    if (picked.length >= max) return;
    for (let j = i; j < ranked.length; j++) {
      const card = getCardForInstance(state, ranked[j]!);
      if (baseCost(card) > left) continue;
      if (a.differentNames && picked.some((p) => getCardForInstance(state, p).name === card.name)) continue;
      picked.push(ranked[j]!);
      walk(j + 1, left - baseCost(card), v + value(ranked[j]!), picked);
      picked.pop();
    }
  };
  walk(0, cap, 0, []);
  return best.ids.length ? select(prompt, best.ids) : null;
}

function answerSearch(ctx: Ctx, prompt: PromptState): EngineCommand | null {
  const rc = prompt.resolutionContext;
  if (rc?.intent !== "effectSearchSelection" || (rc.action as any).revealDestination !== "hand") return null;
  const ids = live(ctx.state, prompt).filter((id) => rc.eligibleIds.includes(id));
  if (!ids.length) return select(prompt, []);
  const ranked = [...ids].sort((x, y) => recoverValue(ctx, y) - recoverValue(ctx, x));
  return select(prompt, ranked.slice(0, Math.max(1, Math.min(prompt.maxSelections, ranked.length, 1))));
}

/** "Up to N" DON!! gifts: take them all. The old bot always chose 0. */
function answerCount(prompt: PromptState): EngineCommand | null {
  const intent = prompt.resolutionContext?.intent;
  if (intent !== "effectGiveDonEachCount" && intent !== "effectGiveDonCount" && intent !== "effectDrawCount" && intent !== "effectAddDon")
    return null;
  const best = prompt.options.filter((o) => o.enabled !== false && /^\d+$/.test(o.id)).sort((a, b) => Number(b.id) - Number(a.id))[0];
  return best ? option(prompt, best.id) : null;
}

// ─── Main phase ──────────────────────────────────────────────────────────────

/** Should this [Main] Event be cast now rather than kept (often as a counter)? */
function eventWorthCasting(ctx: Ctx, id: string): boolean {
  const { state, seat } = ctx;
  const card = getCardForInstance(state, id);
  const main = effectBlocksFor(card, "main");
  if (!main.length) return false;
  const left = getPlayer(state, seat).activeDon - getCardCost(state, id);
  let value = 0;
  let judged = false;
  for (const block of main) {
    if (!conditionsHold(ctx, block, id)) continue;
    let price = 0;
    for (const c of block.costs ?? []) {
      if (c.cost === "restDon") {
        if (Number(c.amount) > left) price = 99;
      } else if (c.cost === "trashFromHand") {
        price += cheapestDiscards(ctx, Number(c.amount), [id], c.filters as any) ?? 99;
      } else if (c.cost === "koCharacter") {
        const mine = chars(state, seat);
        price += mine.length ? Math.min(...mine.map((x) => -sacrificeNet(ctx, x, true))) : 99;
      }
    }
    let v = 0;
    for (const a of flat(block.actions)) {
      const x = actionValue(ctx, a, id);
      if (["draw", "search", "play", "ko", "returnToDeck", "returnToHand", "trashFromField", "trashFromHand", "cannotAttack", "choice"].includes(a.action)) judged = true;
      if (a.action !== "choice") v += x;
    }
    if (price < 90) value += v - price;
  }
  const isCounter = effectBlocksFor(card, "counter").length > 0;
  if (!judged) return !isCounter; // unfamiliar effect: cast it unless it doubles as a counter
  return value > (isCounter ? handValue(ctx, id) + 0.3 : 0);
}

/** Net value of a card's [Activate: Main] when its cost uses up our own board or trash. */
function activationNet(ctx: Ctx, id: string): { net: number; wait: string[] } | null {
  const { state, seat } = ctx;
  const card = getCardForInstance(state, id);
  const block = effectBlocksFor(card, "activateMain")[0];
  if (!block) return null;
  const gain = block.actions.reduce((t, a) => t + actionValue(ctx, a, id), 0);
  const costs = block.costs ?? [];
  const ko = costs.find((c) => c.cost === "koCharacter");
  if (ko) {
    const pool = chars(state, seat).filter((x) =>
      hits(ctx, { player: "self", zones: ["character"], count: { amount: "all" }, filters: (ko as any).filters }, id, x),
    );
    if (!pool.length) return { net: -99, wait: [] };
    const best = [...pool].sort((a, b) => sacrificeNet(ctx, b, true) - sacrificeNet(ctx, a, true))[0]!;
    // Unknown payoffs (cost reduction, power loss...) keep a modest default value.
    const known = block.actions.every((a) => ["draw", "search", "trashFromDeck"].includes(a.action));
    return { net: (known ? gain : Math.max(gain, 1.6)) + sacrificeNet(ctx, best, true), wait: [best] };
  }
  if (costs.some((c) => c.cost === "trashThisCard"))
    return { net: gain - boardValue(ctx, id) * (getInstance(state, id).rested ? 0.85 : 1), wait: [id] };
  const trash = costs.find((c) => c.cost === "returnTrashToDeck") as { amount: number } | undefined;
  if (trash) {
    // Do not empty a trash our own cards are counting on.
    const have = getPlayer(state, seat).trash.length;
    const breaks = have >= 9 && have - trash.amount < 10 && usesTrash(ctx);
    return { net: gain - 0.2 - (breaks || (usesTrash(ctx) && have >= 5 && have < 10) ? 1 : 0), wait: [id] };
  }
  if (costs.some((c) => c.cost === "restThisCard")) return { net: gain, wait: [id] };
  return null;
}

const usesTrash = ({ state, seat }: Ctx): boolean =>
  getPlayer(state, seat).hand.some((id) =>
    (getCardForInstance(state, id).effects?.effects ?? []).some((b) =>
      b.conditions?.some((c) => c.condition === "zoneCount" && c.zone === "trash" && Number(c.value) >= 10),
    ),
  );

export function createSmartAgent(
  id: string,
  policy: HeuristicPolicy,
  weights: SmartWeights = SMART_WEIGHTS,
): OnePieceBotAgent {
  const base = createHeuristicAgent(id, policy);
  return {
    id,
    choose(state, seat, legal, context) {
      if (state.status !== "active") return base.choose(state, seat, legal, context);
      const ctx: Ctx = { state, seat, w: weights };
      const canStillAttack = new Set(
        legal.filter((c) => c.seat === seat && c.type === "declareAttack" && c.targetIds?.length).map((c) => c.sourceId!),
      );
      const later: Array<{ c: LegalCommandDescriptor; net: number }> = [];
      const now = legal.filter((c) => {
        if (c.seat !== seat || !c.sourceId) return true;
        if (c.type === "playCard" && getCardForInstance(state, c.sourceId).cardType === "event")
          return eventWorthCasting(ctx, c.sourceId);
        if (c.type === "activateEffect") {
          const judged = activationNet(ctx, c.sourceId);
          if (!judged) return true;
          if (judged.net < weights.sacrificeMargin) return false;
          // Let the card attack first, then cash it in.
          if (judged.wait.some((x) => canStillAttack.has(x))) {
            later.push({ c, net: judged.net });
            return false;
          }
        }
        return true;
      });
      const pick = base.choose(state, seat, now, context);
      if ((pick === null || pick.type === "endTurn") && later.length) {
        const best = later.sort((a, b) => b.net - a.net)[0]!.c;
        return { type: "activateEffect", seat, sourceInstanceId: best.sourceId!, trigger: "activateMain" };
      }
      return pick;
    },
    resolvePrompt(state, prompt, context) {
      if (prompt.kind !== "judge" && (prompt.seat === "north" || prompt.seat === "south")) {
        const ctx: Ctx = { state, seat: prompt.seat, w: weights };
        const intent = prompt.resolutionContext?.intent;
        const mine =
          intent === "battleCounter"
            ? answerCounter(ctx, prompt)
            : intent === "battleBlocker"
              ? answerBlocker(ctx, prompt)
              : (answerOptional(ctx, prompt) ??
                answerReplacement(ctx, prompt) ??
                answerChoice(ctx, prompt) ??
                answerTargets(ctx, prompt) ??
                answerPlay(ctx, prompt) ??
                answerSearch(ctx, prompt) ??
                answerCount(prompt) ??
                answerCost(ctx, prompt));
        if (mine) return mine;
      }
      return base.resolvePrompt?.(state, prompt, context) ?? null;
    },
  };
}
