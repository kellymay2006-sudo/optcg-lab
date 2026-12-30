import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import "@tcg/op-cards";
import { isLegal, parseDecklist } from "./decklist.ts";
import { analyse, applyChanges, compare, countCards, makePlan, makeVariations, survivors, verdict, winRate, zFor, type Wins } from "./optimizer.ts";

const text = readFileSync(new URL("./matchup/my-deck.txt", import.meta.url), "utf8");
const deck = parseDecklist(text, "mine").deck!;
const spec = { deck, adds: [{ id: "OP18-047", min: 1, max: 3 }, { id: "OP18-050", min: 1, max: 2 }], cuts: [{ id: "OP14-096", min: 2 }, { id: "EB01-027", min: 3 }], locks: ["ST38-008"] };

describe("deck variations", () => {
  it("makes every legal deck inside the limits, once each", () => {
    const r = makeVariations(spec);
    // Copies added (a,b) with a 0-2, b 0-1; cuts up to 2 and 1: 1 in = 2 adds x 2 cuts, 2 in = 2 x 2, 3 in = 1 x 1.
    expect(r.errors).toEqual([]);
    expect(r.combinations).toBe(9);
    expect(r.variations.length + r.illegal).toBe(9);
    expect(new Set(r.variations.map((v) => [...v.deck.main].sort().join())).size).toBe(r.variations.length);
    for (const v of r.variations) {
      const c = countCards(v.deck.main);
      expect(v.deck.main).toHaveLength(50);
      expect(isLegal(v.deck)).toBe(true);
      expect(c["ST38-008"]).toBe(3);
      expect(c["OP14-096"]).toBeGreaterThanOrEqual(2);
      expect(c["EB01-027"]).toBeGreaterThanOrEqual(3);
      expect(c["OP18-047"]).toBeLessThanOrEqual(3);
      for (const [id, d] of Object.entries(v.changes)) expect((c[id] ?? 0) - (countCards(deck.main)[id] ?? 0)).toBe(d);
    }
  });
  it("only touches the slots of the cards it swaps, so shuffles stay the same", () => {
    const v = applyChanges(deck.main, { "OP18-047": 2, "OP14-096": -2 });
    const moved = v.flatMap((id, i) => (id === deck.main[i] ? [] : [[deck.main[i], id]]));
    expect(moved).toEqual([["OP14-096", "OP18-047"], ["OP14-096", "OP18-047"]]);
  });
  it("rejects locked, repeated, unknown and impossible choices, and wrong colors", () => {
    expect(makeVariations({ ...spec, locks: ["EB01-027"] }).errors.join()).toContain("locked");
    expect(makeVariations({ ...spec, cuts: [{ id: "OP18-047", min: 0 }] }).errors.join()).toContain("listed twice");
    expect(makeVariations({ ...spec, adds: [{ id: "XX99-999", min: 0, max: 1 }] }).errors.join()).toContain("Unknown");
    expect(makeVariations({ ...spec, adds: [{ id: "OP18-047", min: 3, max: 2 }] }).errors.join()).toContain("minimum");
    expect(makeVariations({ ...spec, cuts: [] }).errors.join()).toContain("willing to cut");
    const red = makeVariations({ ...spec, adds: [{ id: "OP01-016", min: 1, max: 1 }] });
    expect(red.variations).toHaveLength(0);
    expect(red.errors.join()).toContain("deck-building rule");
  });
  it("counts huge requests without building them", () => {
    const cuts = Object.entries(countCards(deck.main)).filter(([id]) => !["OP18-047", "OP18-050"].includes(id)).map(([id]) => ({ id, min: 0 }));
    const r = makeVariations({ ...spec, adds: spec.adds.map((a) => ({ ...a, max: 4 })), cuts, locks: [] });
    expect(r.tooMany).toBe(true);
    expect(r.combinations).toBeGreaterThan(2000);
  });
});

describe("game plan", () => {
  it("full mode plays everything, plus the original, then validates", () => {
    const p = makePlan(9, 2, { games: 100, efficient: false, finalists: 3, validationGames: 200 });
    expect(p.screeningGames).toBe(10 * 2 * 100);
    expect(p.validationTotal).toBe((5 + 1) * 2 * 200);
  });
  it("efficient mode uses fewer games, in growing even rounds", () => {
    const o = { games: 160, finalists: 5, validationGames: 200 };
    const e = makePlan(64, 3, { ...o, efficient: true }), f = makePlan(64, 3, { ...o, efficient: false });
    expect(e.screeningGames).toBeLessThan(f.screeningGames / 2);
    expect(e.rounds.at(-1)).toEqual({ games: 160, keep: 5 });
    e.rounds.forEach((r, i) => { expect(r.games % 2).toBe(0); expect(r.games).toBeGreaterThan(e.rounds[i - 1]?.games ?? 0); });
  });
});

describe("statistics", () => {
  it("uses correct critical values", () => {
    expect(zFor(0.05)).toBeCloseTo(1.95996, 3);
    expect(zFor(0.001)).toBeCloseTo(3.29053, 3);
    expect(zFor(0.00001)).toBeCloseTo(4.41717, 3);
  });
  it("matches the Wilson interval and ignores unfinished games", () => {
    const w = winRate([...Array(30).fill(1), ...Array(70).fill(0), null, -1]);
    expect(w.games).toBe(100); expect(w.lo).toBeCloseTo(0.2189, 3); expect(w.hi).toBeCloseTo(0.3958, 3);
  });
  it("compares only games both decks finished, and never calls a tiny sample", () => {
    const wins: Wins = { original: { o: [0, 0, 1, null] }, V1: { o: [1, 1, 1, 1] } };
    const e = compare(wins, "V1", "original", ["o"]);
    expect(e.games).toBe(3); expect(e.diff).toBeCloseTo(2 / 3); expect(verdict(e)).toBe("unclear");
  });

  // Made-up games with known truth: each copy of a card shifts the win chance by a fixed amount.
  let s = 1; const rand = () => ((s = (Math.imul(s, 48271) >>> 0) % 2147483647) / 2147483647);
  const world = (worth: Record<string, number>, games: number, ids: ReturnType<typeof makeVariations>["variations"], opps = ["o1", "o2"]): Wins => {
    const w: Wins = { original: {} }; for (const v of ids) w[v.id] = {};
    for (const o of opps) { const luck = Array.from({ length: games }, rand); w.original![o] = luck.map((x) => (x < 0.4 ? 1 : 0));
      for (const v of ids) { const p = 0.4 + Object.entries(v.changes).reduce((t, [id, d]) => t + d * (worth[id] ?? 0), 0); w[v.id]![o] = luck.map((x) => ((rand() < 0.7 ? x : rand()) < p ? 1 : 0)); } }
    return w;
  };
  const set = makeVariations(spec), input = { base: deck, variations: set.variations, opponents: ["o1", "o2"], adds: set.adds, cuts: set.cuts };
  it("finds a real improvement, the right copies and the right cut", () => {
    s = 7; const worth = { "OP18-047": 0.09, "OP14-096": -0.03, "EB01-027": 0.06 };
    const a = analyse({ ...input, screening: world(worth, 2500, set.variations), validation: world(worth, 2500, set.variations) });
    expect(a.best!.proven).toBe(true);
    expect(set.variations.find((v) => v.id === a.best!.id)!.changes["OP18-047"]).toBe(2);
    expect(a.copies.find((c) => c.id === "OP18-047")!.best).toBe(3);
    expect(a.cuts[0]).toMatchObject({ id: "OP14-096", known: true, clear: true });
  });
  it("rarely claims a winner when every deck is equal", () => {
    s = 11; let claims = 0;
    for (let t = 0; t < 200; t++) if (analyse({ ...input, screening: world({}, 60, set.variations), validation: world({}, 60, set.variations) }).best!.proven) claims++;
    expect(claims).toBeLessThanOrEqual(14); // aim: at most about 5%, one direction
  });
  it("never calls screening results proven, and says when evidence is thin", () => {
    s = 3; const a = analyse({ ...input, screening: world({ "OP18-047": 0.2 }, 400, set.variations), validation: {} });
    expect(a.best!.proven).toBe(false); expect(a.warnings.join()).toContain("screening");
  });
  it("keeps each matchup's best deck when eliminating", () => {
    const wins: Wins = { original: { a: [0, 0], b: [0, 0] }, V1: { a: [1, 1], b: [1, 1] }, V2: { a: [0, 0], b: [0, 0] }, V3: { a: [1, 1], b: [0, 0] } };
    wins.V2!.b = [1, 1]; wins.V1!.b = [1, 0];
    expect(survivors(wins, ["V1", "V2", "V3"], ["a", "b"], 1)).toEqual(["V1", "V2"]);
  });
});
