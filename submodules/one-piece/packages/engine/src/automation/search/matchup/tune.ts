/** Try many settings of the fast bot against its current settings, all on the same shuffles, decks swapped evenly.
 *   bun matchup/tune.ts --variants=v.json [--shuffles=100] [--seed=tune] [--field=decks/meta.json]   (v.json: { "name": policy, ... }) */
import { readFileSync } from "node:fs";
import { parseDecklist, type Deck } from "../decklist.ts";
import { runJobs } from "../pool.ts";
import type { Job } from "../play.ts";
const arg = (n: string, d?: string) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const here = new URL(".", import.meta.url).pathname, n = Number(arg("shuffles", "100")), seed = arg("seed", "tune")!;
const list = (f: string): Deck => parseDecklist(readFileSync(here + f, "utf8"), f).deck!;
const field: Deck[] | null = arg("field") ? JSON.parse(readFileSync(arg("field")!, "utf8")) : null, A = list("my-deck.txt"), B = list("opponent.txt");
const variants: Record<string, any> = JSON.parse(readFileSync(arg("variants")!, "utf8")), ref = arg("ref") ? JSON.parse(arg("ref")!) : undefined;
const jobs: Job[] = [];
for (const [name, pol] of Object.entries(variants)) for (let k = 0; k < n; k++) {
  const a = field ? field[(k >> 1) % field.length]! : A, b = field ? field[((k >> 1) * 7 + 3) % field.length]! : B;
  jobs.push({ id: seed, tag: name + "|x", a, b, k, aPolicy: pol, bPolicy: ref } as Job, { id: seed, tag: name + "|y", a, b, k, aPolicy: ref, bPolicy: pol } as Job);
}
const rs: any[] = await runJobs(jobs), out: Array<[string, number, number, number, number]> = [];
for (const name of Object.keys(variants)) {
  const pair = new Map<number, number[]>(); let a = 0, b = 0;
  for (const r of rs) if (r.winner && r.tag.startsWith(name + "|")) { const x = r.tag.endsWith("|x"), w = (r.winner === "a") === x ? 1 : 0; if (x) a += w; else b += w; pair.set(r.k, [...(pair.get(r.k) ?? []), w]); }
  const v = [...pair.values()].filter((p) => p.length === 2).map((p) => (p[0]! + p[1]!) / 2), m = v.reduce((s, x) => s + x, 0) / v.length;
  out.push([name, m, 1.96 * Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1) / v.length), a / n, b / n]);
}
out.sort((x, y) => y[1] - x[1]);
for (const [name, m, e, a, b] of out) console.log(`${(100 * m).toFixed(1).padStart(5)}% ± ${(100 * e).toFixed(1)}   my deck ${(100 * a).toFixed(0)}%  theirs ${(100 * b).toFixed(0)}%   ${name}`);
