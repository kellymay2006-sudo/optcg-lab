/**
 * Deck Variation Optimizer: which decks to test, how many games to play, and what the results prove.
 * No simulation happens here and no win rate is ever modelled: every number comes from finished games.
 *
 * Fairness: a variation puts each added card into the slot of the card it replaces, so with the same
 * seed both decks get the same shuffle. Even game numbers go first and odd ones go second, and every
 * comparison with the original is made game by game on the same seed.
 */
import { getCard, hasCard } from "@tcg/op-cards";
import { isLegal, type Deck } from "./decklist.ts";

export interface AddRule { id: string; min: number; max: number }   // copies in the finished deck
export interface CutRule { id: string; min: number }                // fewest copies you'd still play
export interface OptimizerSpec { deck: Deck; adds: AddRule[]; cuts: CutRule[]; locks: string[] }
export interface Variation { id: string; deck: Deck; changes: Record<string, number> }
export interface VariationSet { errors: string[]; combinations: number; illegal: number; tooMany: boolean; variations: Variation[]; adds: string[]; cuts: string[] }

export const MAX_VARIATIONS = 2000;

const canon = (id: string) => getCard(id).id;
export function countCards(main: readonly string[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const id of main) c[id] = (c[id] ?? 0) + 1;
  return c;
}

/** Swap cards in place: the last copies of a reduced card give up their slots to the added cards. */
export function applyChanges(main: readonly string[], changes: Record<string, number>): string[] {
  const out = [...main], open: number[] = [];
  for (const [id, d] of Object.entries(changes)) for (let i = out.length - 1, n = -d; i >= 0 && n > 0; i--) if (main[i] === id) { open.push(i); n--; }
  open.sort((a, b) => a - b);
  let k = 0;
  for (const [id, d] of Object.entries(changes)) for (let n = 0; n < d; n++) out[open[k++]!] = id;
  return out;
}

export function makeVariations(spec: OptimizerSpec, limit = MAX_VARIATIONS): VariationSet {
  const errors: string[] = [], have = countCards(spec.deck.main), whole = (n: number) => Number.isInteger(n) && n >= 0 && n <= 50;
  const label = (id: string) => `${getCard(id).name} (${id})`;
  const fail = (): VariationSet => ({ errors, combinations: 0, illegal: 0, tooMany: false, variations: [], adds: [], cuts: [] });
  if (spec.deck.main.length !== 50 || !isLegal(spec.deck)) errors.push("The original deck must be a legal 50-card deck.");
  for (const r of [...spec.adds, ...spec.cuts]) if (!hasCard(r.id)) errors.push(`Unknown card: ${r.id}`);
  if (errors.length) return fail();
  const locks = new Set(spec.locks.filter(hasCard).map(canon));
  const adds = spec.adds.map((a) => ({ ...a, id: canon(a.id) })), cuts = spec.cuts.map((c) => ({ ...c, id: canon(c.id) })), seen = new Set<string>();
  for (const r of [...adds, ...cuts]) {
    if (seen.has(r.id)) errors.push(`${label(r.id)} is listed twice. Use each card once, as an addition or as a cut.`);
    seen.add(r.id);
    if (locks.has(r.id)) errors.push(`${label(r.id)} is locked, so its copies can't change.`);
  }
  for (const a of adds) if (!whole(a.min) || !whole(a.max) || a.min > a.max) errors.push(`${label(a.id)}: the minimum must be a whole number no larger than the maximum.`);
    else if (a.max < (have[a.id] ?? 0)) errors.push(`${label(a.id)}: you already play ${have[a.id]}. To play fewer, mark it as a card you can cut.`);
  for (const c of cuts) if (!whole(c.min) || !have[c.id] || c.min >= have[c.id]!) errors.push(`${label(c.id)}: nothing to cut with those settings.`);
  if (!adds.length) errors.push("Add at least one card you're considering.");
  if (!cuts.length) errors.push("Choose at least one card you're willing to cut.");
  if (errors.length) return fail();

  const addRange = adds.map((a) => ({ id: a.id, lo: Math.max(0, a.min - (have[a.id] ?? 0)), hi: a.max - (have[a.id] ?? 0) }));
  const cutRange = cuts.map((c) => ({ id: c.id, lo: 0, hi: have[c.id]! - c.min }));
  const ways = (rs: typeof addRange) => rs.reduce((w, r) => { const n: number[] = []; w.forEach((x, t) => { for (let d = r.lo; d <= r.hi; d++) n[t + d] = (n[t + d] ?? 0) + x; }); return Array.from(n, (x) => x ?? 0); }, [1]);
  const wa = ways(addRange), wc = ways(cutRange);
  // The unchanged deck is the original itself, not a variation.
  const combinations = wa.reduce((t, x, d) => t + (d ? x * (wc[d] ?? 0) : 0), 0);
  const base = { errors, combinations, illegal: 0, adds: adds.map((a) => a.id), cuts: cuts.map((c) => c.id) };
  if (combinations > limit) return { ...base, tooMany: true, variations: [] };
  if (!combinations) { errors.push("No deck fits those limits. Allow more cuts or fewer copies."); return { ...base, tooMany: false, variations: [] }; }

  const variations: Variation[] = []; let illegal = 0;
  const vectors = (rs: typeof addRange, total: number | null, visit: (v: number[], sum: number) => void) => {
    const walk = (i: number, v: number[], sum: number) => {
      if (total !== null && sum > total) return;
      if (i === rs.length) { if (total === null || sum === total) visit(v, sum); return; }
      for (let d = rs[i]!.lo; d <= rs[i]!.hi; d++) walk(i + 1, [...v, d], sum + d);
    };
    walk(0, [], 0);
  };
  vectors(addRange, null, (av, sum) => { if (sum && wc[sum]) vectors(cutRange, sum, (cv) => {
    const changes: Record<string, number> = {};
    av.forEach((d, i) => { if (d) changes[addRange[i]!.id] = d; });
    cv.forEach((d, i) => { if (d) changes[cutRange[i]!.id] = -d; });
    const id = `V${variations.length + 1}`, deck = { name: id, leader: spec.deck.leader, main: applyChanges(spec.deck.main, changes) };
    if (isLegal(deck)) variations.push({ id, deck, changes }); else illegal++;
  }); });
  if (!variations.length) errors.push("Every combination breaks a deck-building rule (color, copy limit or banlist).");
  return { ...base, illegal, tooMany: false, variations };
}

// ─── Plan ────────────────────────────────────────────────────────────────────

export interface PlanOptions { games: number; efficient: boolean; finalists: number; validationGames: number }
export interface Round { games: number; keep: number }   // total games per matchup by the end of the round, then how many go on
export interface Plan { rounds: Round[]; finalists: number; maxFinalists: number; validationGames: number; screeningGames: number; validationTotal: number; totalGames: number; smallestGap: number }

const even = (n: number, min: number) => Math.max(min, 2 * Math.round(n / 2));

export function makePlan(variations: number, opponents: number, o: PlanOptions): Plan {
  const games = even(o.games, 2), finalists = Math.min(variations, Math.max(1, Math.floor(o.finalists))), validationGames = o.validationGames > 0 ? even(o.validationGames, 2) : 0;
  const rounds: Round[] = [];
  if (o.efficient && variations > finalists) {
    let steps = Math.ceil(Math.log2(variations / finalists));
    while (steps > 0 && games / 2 ** steps < 20) steps--;
    let left = variations;
    for (let r = steps; r >= 0; r--) { left = r ? Math.max(finalists, Math.ceil(left / 2)) : finalists; const g = even(games / 2 ** r, 2); if (g > (rounds.at(-1)?.games ?? 0)) rounds.push({ games: g, keep: left }); }
  } else rounds.push({ games, keep: finalists });
  // The best deck for each matchup is always carried along with the overall leaders.
  let alive = variations, before = 0, screeningGames = 0;
  for (const r of rounds) { screeningGames += (alive + 1) * opponents * (r.games - before); before = r.games; alive = Math.min(alive, r.keep + opponents); }
  const maxFinalists = Math.min(variations, finalists + opponents);
  const validationTotal = validationGames ? (maxFinalists + 1) * opponents * validationGames : 0;
  return { rounds, finalists, maxFinalists, validationGames, screeningGames, validationTotal, totalGames: screeningGames + validationTotal,
    smallestGap: 1.96 * Math.sqrt(0.5 / Math.max(1, (validationGames || games) * opponents)) };
}

// ─── Statistics ──────────────────────────────────────────────────────────────

/** wins[deck][opponent][game] = 1 won, 0 lost, missing/-1 not finished. Deck "original" is the baseline. */
export type Wins = Record<string, Record<string, Array<number | null | undefined>>>;
export interface Estimate { diff: number; lo: number; hi: number; games: number }
export type Verdict = "better" | "worse" | "unclear";

const good = (x: number | null | undefined): x is number => x === 0 || x === 1;

/** z for a two-sided confidence level (Acklam's inverse normal). */
export function zFor(alpha: number): number {
  const p = 1 - alpha / 2, q = p < 0.97575 ? p - 0.5 : Math.sqrt(-2 * Math.log(1 - p));
  if (p < 0.97575) { const r = q * q; return (((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r + 138.357751867269) * r - 30.66479806614716) * r + 2.506628277459239) * q / (((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r + 66.80131188771972) * r - 13.28068155288572) * r + 1); }
  return -(((((-0.007784894002430293 * q - 0.3223964580411365) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783) / ((((0.007784695709041462 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1);
}

export function winRate(row: ReadonlyArray<number | null | undefined> = []): { rate: number; lo: number; hi: number; games: number } {
  const v = row.filter(good), n = v.length; if (!n) return { rate: NaN, lo: 0, hi: 1, games: 0 };
  const p = v.reduce((a, b) => a + b, 0) / n, z = 1.96, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return { rate: p, lo: (c - m) / d, hi: (c + m) / d, games: n };
}

/** Difference on shared seeds only: just the games where exactly one of the two decks won carry information. */
function paired(a: ReadonlyArray<number | null | undefined> = [], b: ReadonlyArray<number | null | undefined> = []) {
  let up = 0, down = 0, n = 0;
  for (let k = 0; k < Math.min(a.length, b.length); k++) { const x = a[k], y = b[k]; if (!good(x) || !good(y)) continue; n++; if (x > y) up++; else if (y > x) down++; }
  // Half a game added to every outcome (Agresti-Min), so a handful of games can never look certain.
  const N = n + 2, d = (up - down) / N;
  return { n, diff: n ? (up - down) / n : NaN, centre: d, variance: ((up + down + 1) / N - d * d) / N };
}

export function compare(wins: Wins, deck: string, against: string, opponents: readonly string[], alpha = 0.05): Estimate {
  const ps = opponents.map((o) => paired(wins[deck]?.[o], wins[against]?.[o])), m = ps.length;
  if (!m || ps.some((p) => !p.n)) return { diff: NaN, lo: -1, hi: 1, games: 0 };
  const diff = ps.reduce((t, p) => t + p.diff, 0) / m, centre = ps.reduce((t, p) => t + p.centre, 0) / m, half = zFor(alpha) * Math.sqrt(ps.reduce((t, p) => t + p.variance, 0)) / m;
  return { diff, lo: Math.max(-1, Math.min(diff, centre - half)), hi: Math.min(1, Math.max(diff, centre + half)), games: ps.reduce((t, p) => t + p.n, 0) };
}
export const verdict = (e: Estimate): Verdict => (e.games && e.lo > 0 ? "better" : e.games && e.hi < 0 ? "worse" : "unclear");

/** Which variations go on: the best overall plus the best in each matchup. */
export function survivors(wins: Wins, ids: readonly string[], opponents: readonly string[], keep: number): string[] {
  const score = (id: string, os: readonly string[]) => { const d = compare(wins, id, "original", os).diff; return Number.isNaN(d) ? -9 : d; };
  const top = (os: readonly string[]) => [...ids].sort((a, b) => score(b, os) - score(a, os) || ids.indexOf(a) - ids.indexOf(b));
  const out = new Set(top(opponents).slice(0, keep));
  for (const o of opponents) out.add(top([o])[0]!);
  return ids.filter((id) => out.has(id));
}

export interface Row { id: string; overall: Estimate; overallRate: number; perOpponent: Record<string, Estimate & { rate: number; rateLo: number; rateHi: number }>; verdict: Verdict }
export interface CopyEffect { id: string; best: number | null; clear: boolean; byCopies: Array<{ copies: number; decks: number } & Estimate> }
export interface CutEffect { id: string; value: number; lo: number; hi: number; known: boolean; clear: boolean }
export interface Winner { id: string; versusOriginal: Estimate; proven: boolean; tiedWith: string[] }
export interface Analysis { screening: Row[]; validation: Row[]; original: { screening: Row["perOpponent"]; validation: Row["perOpponent"] };
  best: Winner | null; bestPer: Record<string, Winner>; copies: CopyEffect[]; cuts: CutEffect[]; sharedGames: number; warnings: string[] }

export function analyse(input: { base: Deck; variations: Variation[]; opponents: string[]; adds: string[]; cuts: string[]; screening: Wins; validation: Wins }): Analysis {
  const { variations, opponents, screening, validation } = input, warnings: string[] = [];
  const table = (wins: Wins): Row[] => {
    const ids = variations.map((v) => v.id).filter((id) => wins[id] && opponents.every((o) => wins[id]![o]?.some(good)));
    const alpha = 0.05 / Math.max(1, ids.length); // one false alarm in 20 for the whole table, not per row
    return ids.map((id) => {
      const perOpponent: Row["perOpponent"] = {};
      for (const o of opponents) { const w = winRate(wins[id]![o]); perOpponent[o] = { ...compare(wins, id, "original", [o], alpha / opponents.length), rate: w.rate, rateLo: w.lo, rateHi: w.hi }; }
      const overall = compare(wins, id, "original", opponents, alpha);
      return { id, overall, overallRate: opponents.reduce((t, o) => t + perOpponent[o]!.rate, 0) / opponents.length, perOpponent, verdict: verdict(overall) };
    }).sort((a, b) => (b.overall.diff || 0) - (a.overall.diff || 0));
  };
  const baseline = (wins: Wins) => Object.fromEntries(opponents.map((o) => { const w = winRate(wins.original?.[o]); return [o, { diff: 0, lo: 0, hi: 0, games: w.games, rate: w.rate, rateLo: w.lo, rateHi: w.hi }]; }));
  const sRows = table(screening), vRows = table(validation), fresh = vRows.length > 0, wins = fresh ? validation : screening, rows = fresh ? vRows : sRows;

  const winner = (os: string[]): Winner | null => {
    const n = rows.length; if (!n) return null;
    const scored = rows.map((r) => ({ id: r.id, e: compare(wins, r.id, "original", os, 0.05 / (n * (os.length === opponents.length ? 1 : opponents.length))) })).sort((a, b) => b.e.diff - a.e.diff);
    const top = scored[0]!;
    return { id: top.id, versusOriginal: top.e, proven: fresh && top.e.lo > 0,
      tiedWith: scored.slice(1).filter((s) => compare(wins, top.id, s.id, os, 0.05 / Math.max(1, n - 1)).lo <= 0).map((s) => s.id) };
  };
  const best = winner(opponents), bestPer: Record<string, Winner> = {};
  for (const o of opponents) { const w = winner([o]); if (w) bestPer[o] = w; }

  // Card effects use only games every variation played, so no deck counts more than another.
  const length = (id: string) => Math.min(...opponents.map((o) => screening[id]?.[o]?.length ?? 0)), ids = variations.map((v) => v.id);
  const shared = ids.length && screening.original ? Math.min(length("original"), ...ids.map(length)) : 0;
  const blocks: Array<{ o: number; base: number; y: number[] }> = [];
  opponents.forEach((o, oi) => { for (let k = 0; k < shared; k++) { const y = ids.map((id) => screening[id]![o]![k]), b = screening.original![o]![k]; if (good(b) && y.every(good)) blocks.push({ o: oi, base: b, y: y as number[] }); } });
  /** Average over seeds of a per-game contrast; the seed is the unit because all decks share it. */
  const bySeed = (f: (b: (typeof blocks)[number]) => number, alpha: number): Estimate => {
    let mean = 0, variance = 0, games = 0;
    for (let oi = 0; oi < opponents.length; oi++) { const v = blocks.filter((b) => b.o === oi).map(f), n = v.length; if (n < 2) return { diff: NaN, lo: -1, hi: 1, games: 0 };
      const m = v.reduce((a, b) => a + b, 0) / n; mean += m / opponents.length; variance += (v.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1) + 0.25 / n) / n / opponents.length ** 2; games += n; }
    const h = zFor(alpha) * Math.sqrt(variance); return { diff: mean, lo: mean - h, hi: mean + h, games };
  };
  const have = countCards(input.base.main);
  const copies = input.adds.map((id): CopyEffect => {
    const groups = new Map<number, number[]>(); variations.forEach((v, i) => { const n = (have[id] ?? 0) + (v.changes[id] ?? 0); groups.set(n, [...(groups.get(n) ?? []), i]); });
    const list = [...groups].sort((a, b) => a[0] - b[0]), avg = (b: (typeof blocks)[number], g: number[]) => g.reduce((t, i) => t + b.y[i]!, 0) / g.length;
    const byCopies = list.map(([n, g]) => ({ copies: n, decks: g.length, ...bySeed((b) => avg(b, g) - b.base, 0.05 / list.length) }));
    const top = [...byCopies].filter((x) => x.games).sort((a, b) => b.diff - a.diff)[0]; if (!top) return { id, best: null, clear: false, byCopies };
    const tg = groups.get(top.copies)!, clear = list.length > 1 && list.every(([n, g]) => n === top.copies || bySeed((b) => avg(b, tg) - avg(b, g), 0.05 / (list.length - 1)).lo > 0);
    return { id, best: top.copies, clear, byCopies };
  });
  const cuts = cutEffects(variations, input.adds, input.cuts, blocks.length ? bySeed : null);

  const undecided = (fresh ? vRows : sRows).filter((r) => r.verdict === "unclear").length;
  if (!fresh && sRows.length) warnings.push("These are screening results only. The top deck partly looks best because it got lucky, so confirm it with fresh games before trusting it.");
  if (best && !best.proven) warnings.push("No variation is proven better than your original deck. Treat the ranking as a hint, not an answer.");
  if (best?.tiedWith.length) warnings.push(`${best.tiedWith.length} other deck${best.tiedWith.length > 1 ? "s" : ""} can't be told apart from the top deck with this many games.`);
  if (undecided) warnings.push(`${undecided} of ${rows.length} ${fresh ? "validated" : "tested"} variations are too close to your original to call. More games would narrow the ranges.`);
  const low = rows.length ? Math.min(...rows.flatMap((r) => opponents.map((o) => r.perOpponent[o]!.games))) : 0;
  if (rows.length && low < 100) warnings.push(`Some matchups have only ${low} shared games per deck. Below about 100, even big gaps can be luck.`);
  return { screening: sRows, validation: vRows, original: { screening: baseline(screening), validation: baseline(validation) }, best, bestPer, copies, cuts, sharedGames: shared, warnings };
}

/**
 * Which cut costs least? Least squares over all variations separates each cut from whatever was added with it.
 * Value = points gained by taking the copy from this card instead of the average candidate cut.
 */
function cutEffects(variations: Variation[], adds: string[], cuts: string[], bySeed: ((f: (b: { base: number; y: number[] }) => number, alpha: number) => Estimate) | null): CutEffect[] {
  const cols = [...adds, ...cuts], n = cols.length, X = variations.map((v) => cols.map((c) => v.changes[c] ?? 0));
  const A = cols.map((_, i) => [...cols.map((_, j) => X.reduce((t, r) => t + r[i]! * r[j]!, 0) + (i === j ? 1e-6 : 0)), ...cols.map((_, j) => (i === j ? 1 : 0))]);
  for (let i = 0; i < n; i++) { let p = i; for (let r = i; r < n; r++) if (Math.abs(A[r]![i]!) > Math.abs(A[p]![i]!)) p = r; [A[i], A[p]] = [A[p]!, A[i]!];
    const d = A[i]![i]!; for (let j = 0; j < 2 * n; j++) A[i]![j]! /= d; for (let r = 0; r < n; r++) if (r !== i) { const f = A[r]![i]!; if (f) for (let j = 0; j < 2 * n; j++) A[r]![j]! -= f * A[i]![j]!; } }
  const inverse = A.map((r) => r.slice(n));
  return cuts.map((id, ci) => {
    const contrast = cols.map((_, j) => (j < adds.length ? 0 : 1 / cuts.length - (j === adds.length + ci ? 1 : 0)));
    const g = inverse.map((r) => r.reduce((t, x, j) => t + x * contrast[j]!, 0)), weights = X.map((r) => r.reduce((t, x, j) => t + x * g[j]!, 0));
    // Can the tested decks answer this at all? Rebuild the contrast from them and see.
    const back = cols.map((_, j) => X.reduce((t, r, i) => t + r[j]! * weights[i]!, 0)), known = cuts.length > 1 && back.every((x, j) => Math.abs(x - contrast[j]!) < 1e-3);
    const e = known && bySeed ? bySeed((b) => b.y.reduce((t, y, i) => t + (y - b.base) * weights[i]!, 0), 0.05 / cuts.length) : null;
    return e && e.games ? { id, value: e.diff, lo: e.lo, hi: e.hi, known: true, clear: e.lo > 0 || e.hi < 0 } : { id, value: 0, lo: 0, hi: 0, known: false, clear: false };
  }).sort((a, b) => b.value - a.value);
}
