/**
 * How good is this position? Win chance learned from self-play (train-value.ts), read at the start of
 * `seat`'s turn. Uses only what that player can see: both boards, life counts, hand sizes, its own hand.
 */
import type { MatchSeat, MatchState } from "../../types.ts";
import { baseCost, getCardCounter, getCardForInstance, getCardPower, getKeywords } from "../../shared.ts";
import { VALUE_WEIGHTS } from "./value-weights.ts";

const quiet = <T,>(f: () => T, d: T): T => { try { return f(); } catch { return d; } };

export const FEATURES = [
  "bias", "myLife0", "myLife1", "myLife2", "myLife3", "myLife4", "opLife0", "opLife1", "opLife2", "opLife3", "opLife4",
  "myHand", "opHand", "myCounter", "myChars", "opChars", "myCost", "opCost", "myAttack", "opAttack", "myBlock", "opBlock",
  "myDon", "opDon", "myTrash10", "opTrash10", "myHitsVsLife", "opHitsVsLife", "myDeckLow", "opDeckLow",
] as const;

export function features(state: MatchState, seat: MatchSeat): number[] {
  const foe: MatchSeat = seat === "south" ? "north" : "south";
  const leaderPower = (s: MatchSeat) => quiet(() => getCardPower(state, state.players[s].leaderInstanceId), 5000);
  const side = (s: MatchSeat) => {
    const p = state.players[s], enemy = leaderPower(s === "south" ? "north" : "south");
    const ids = p.characterArea.filter((x): x is string => x !== null);
    let cost = 0, attackers = 0, blockers = 0;
    for (const id of ids) {
      cost += baseCost(getCardForInstance(state, id));
      if (quiet(() => getCardPower(state, id), 0) + 1000 >= enemy) attackers++;
      if (quiet(() => getKeywords(state, id).has("blocker"), false)) blockers++;
    }
    const don = p.activeDon + p.restedDon + [p.leaderInstanceId, ...ids].reduce((t, id) => t + (state.cards[id]?.attachedDon ?? 0), 0);
    return { life: p.life.length, hand: p.hand.length, chars: ids.length, cost, attackers, blockers, don, trash: p.trash.length, deck: p.deck.length };
  };
  const me = side(seat), op = side(foe);
  const counter = state.players[seat].hand.reduce((t, id) => t + quiet(() => getCardCounter(state, id), 0), 0) / 1000;
  const life = (n: number) => [0, 1, 2, 3, 4].map((k) => (n === k ? 1 : 0));
  return [1, ...life(me.life), ...life(op.life), me.hand / 5, op.hand / 5, counter / 5, me.chars / 3, op.chars / 3, me.cost / 10, op.cost / 10,
    me.attackers / 3, op.attackers / 3, me.blockers / 2, op.blockers / 2, me.don / 10, op.don / 10, me.trash >= 10 ? 1 : 0, op.trash >= 10 ? 1 : 0,
    Math.max(-3, me.attackers + 1 - op.life - op.blockers) / 3, Math.max(-3, op.attackers + 1 - me.life - me.blockers) / 3,
    me.deck < 6 ? 1 : 0, op.deck < 6 ? 1 : 0];
}

/** Position score in [-1, 1]: -1 lost, 1 won. */
export function learnedValue(state: MatchState, seat: MatchSeat): number {
  if (state.winner) return state.winner === seat ? 1 : -1;
  const f = features(state, seat);
  let z = 0;
  for (let i = 0; i < f.length; i++) z += f[i]! * (VALUE_WEIGHTS[i] ?? 0);
  return 0.98 * (2 / (1 + Math.exp(-z)) - 1);
}
