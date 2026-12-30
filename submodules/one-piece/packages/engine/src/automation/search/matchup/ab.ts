/**
 * Is bot X better than bot Y? Every shuffle is played twice with the bots swapping decks, half going first.
 *   bun matchup/ab.ts --x=fast --y=fast-old [--shuffles=300] [--a=my.txt --b=opp.txt | --field=decks/meta.json]
 *   optional JSON: --xPolicy --yPolicy --xSearch --ySearch   optional: --budget=24 --xBudget --yBudget --seed=ab
 */
import { readFileSync } from "node:fs";
import { parseDecklist, type Deck } from "../decklist.ts";
import { runJobs } from "../pool.ts";
import type { Job } from "../play.ts";
const arg = (n: string, d?: string) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const here = new URL(".", import.meta.url).pathname;
const list = (f: string, name: string): Deck => { const p = parseDecklist(readFileSync(f, "utf8"), name); if (!p.deck) throw new Error(p.errors.join("; ")); return p.deck; };
const x = arg("x", "fast")!, y = arg("y", "fast-old")!, n = Number(arg("shuffles", "300")), budget = Number(arg("budget", "24")), seed = arg("seed", "ab")!;
const json = (k: string) => (arg(k) ? JSON.parse(arg(k)!) : undefined), num = (k: string) => (arg(k) ? Number(arg(k)) : budget);
const field: Deck[] | null = arg("field") ? JSON.parse(readFileSync(arg("field")!, "utf8")) : null;
const A = list(arg("a", here + "my-deck.txt")!, "A"), B = list(arg("b", here + "opponent.txt")!, "B");
const X = { bot: x, pol: json("xPolicy"), s: json("xSearch"), b: num("xBudget") }, Y = { bot: y, pol: json("yPolicy"), s: json("ySearch"), b: num("yBudget") };
const jobs: Job[] = [];
for (let k = 0; k < n; k++) {
  const a = field ? field[Math.floor(k / 2) % field.length]! : A, b = field ? field[(Math.floor(k / 2) * 7 + 3) % field.length]! : B;
  for (const [p, q] of [[X, Y], [Y, X]] as const)
    jobs.push({ id: seed, a, b, k, aBot: p.bot, bBot: q.bot, aPolicy: p.pol, bPolicy: q.pol, aSearch: p.s, bSearch: q.s, aBudget: p.b, bBudget: q.b, tag: p === X ? "x" : "y" } as Job);
}
const t = Date.now(), rs = await runJobs(jobs, { budget });
const by = new Map<number, number[]>(); let broken = 0, xA = 0, xB = 0, nA = 0, nB = 0;
for (const r of rs as any[]) {
  if (!r.winner) { broken++; continue; }
  const xIsA = r.tag === "x", won = (r.winner === "a") === xIsA ? 1 : 0;
  by.set(r.k, [...(by.get(r.k) ?? []), won]); if (xIsA) { nA++; xA += won; } else { nB++; xB += won; }
}
const pairs = [...by.values()].filter((v) => v.length === 2).map((v) => (v[0]! + v[1]!) / 2), m = pairs.reduce((s, v) => s + v, 0) / pairs.length;
const se = Math.sqrt(pairs.reduce((s, v) => s + (v - m) ** 2, 0) / (pairs.length - 1) / pairs.length);
console.log(`${x} beats ${y}: ${(100 * m).toFixed(1)}% ± ${(196 * se).toFixed(1)} (${pairs.length * 2} games, decks swapped evenly; broken ${broken})`);
console.log(`  as deck A: ${(100 * xA / nA).toFixed(0)}%   as deck B: ${(100 * xB / nB).toFixed(0)}%   ${((Date.now() - t) / 1000).toFixed(0)}s`);
