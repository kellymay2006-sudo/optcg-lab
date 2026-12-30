/**
 * Learn the position score from self-play and write value-weights.ts.
 *   bun train-value.ts [--games=1200] [--seed=val]     (half this matchup, half the wider field)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { createMatch } from "../../core.ts";
import "@tcg/op-cards";
import { parseDecklist, donCount, type Deck } from "./decklist.ts";
import { makeBot } from "./agents.ts";
import { stepSafe } from "./fast-play.ts";
import { applyInPlace, trimmed } from "./fast-apply.ts";
import { FEATURES, features } from "./value.ts";
const arg = (n: string, d?: string) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const here = new URL(".", import.meta.url).pathname, games = Number(arg("games", "1200")), seed = arg("seed", "val")!, cores = cpus().length;
type Row = { g: number; f: number[]; y: number };
if (arg("shard") !== undefined) {
  const list = (f: string): Deck => parseDecklist(readFileSync(here + "matchup/" + f, "utf8"), f).deck!;
  const A = list("my-deck.txt"), B = list("opponent.txt"), field: Deck[] = JSON.parse(readFileSync(here + "decks/meta.json", "utf8"));
  const out: Row[] = [];
  for (let g = Number(arg("shard")); g < games; g += cores) {
    const own = g % 8 < 4, a = own ? A : field[g % field.length]!, b = own ? B : field[(g * 7 + 3) % field.length]!;
    const pc = (d: Deck, n: string) => ({ playerName: n, leaderCardId: d.leader, mainDeck: [...d.main], donDeckCount: donCount(d.leader) });
    let s = structuredClone(trimmed(createMatch({ firstPlayer: (g >> 3) % 2 ? "south" : "north", seed: `${seed}-${g}`, shuffleDecks: true, skipFirstTurnDraw: true,
      players: { south: pc(a, "south"), north: pc(b, "north") } } as any)));
    let r = (g * 2654435761 + 97) >>> 0 || 1; const ctx = { random: () => ((r = (r * 1103515245 + 12345) >>> 0) / 4294967296) };
    const bots = { south: makeBot("fast", a.leader, 0), north: makeBot("fast", b.leader, 0) };
    const seen: Array<{ seat: "south" | "north"; f: number[] }> = []; let turn = 2;
    try {
      for (let i = 0; i < 2000 && s.status !== "finished"; i++) {
        if (s.status === "active" && s.turnNumber > turn) { turn = s.turnNumber; seen.push({ seat: s.activeSeat, f: features(s, s.activeSeat) }); }
        const q = stepSafe(s, bots, ctx, applyInPlace); if (!q.accepted) break; s = q.state;
      }
    } catch { continue; }
    if (s.winner) for (const x of seen) out.push({ g, f: x.f, y: x.seat === s.winner ? 1 : 0 });
  }
  writeFileSync(arg("out")!, JSON.stringify(out)); process.exit(0);
}
const files = Array.from({ length: cores }, (_, i) => `/tmp/value-${process.pid}-${i}.json`);
await Promise.all(files.map((f, i) => Bun.spawn(["bun", import.meta.path, `--shard=${i}`, `--games=${games}`, `--seed=${seed}`, `--out=${f}`], { stdout: "inherit", stderr: "inherit" }).exited));
const rows: Row[] = files.flatMap((f) => JSON.parse(readFileSync(f, "utf8")));
const test = rows.filter((r) => (r.g >> 4) % 5 === 0), train = rows.filter((r) => (r.g >> 4) % 5 !== 0), n = FEATURES.length;
const p = (w: number[], f: number[]) => 1 / (1 + Math.exp(-f.reduce((t, x, i) => t + x * w[i]!, 0)));
const fit = (d: Row[]) => { const w = Array(n).fill(0); for (let e = 0; e < 1500; e++) { const g = Array(n).fill(0);
  for (const r of d) { const err = r.y - p(w, r.f); for (let i = 0; i < n; i++) g[i] += err * r.f[i]!; }
  for (let i = 0; i < n; i++) w[i] += 1.0 * (g[i] / d.length - (i ? 0.0008 : 0) * w[i]); } return w; };
const w = fit(train), hit = (d: Row[], ok: (r: Row) => boolean) => ((100 * d.filter(ok).length) / d.length).toFixed(1);
const loss = (d: Row[]) => (-d.reduce((t, r) => t + Math.log(r.y ? p(w, r.f) : 1 - p(w, r.f)), 0) / d.length).toFixed(3);
console.log(`${rows.length} positions; on unseen games it calls the winner ${hit(test, (r) => p(w, r.f) > 0.5 === (r.y === 1))}% of the time (log loss ${loss(test)}, train ${loss(train)})`);
for (const own of [true, false]) { const d = test.filter((r) => (r.g % 8 < 4) === own); console.log(own ? "  this matchup" : "  wider field ", hit(d, (r) => p(w, r.f) > 0.5 === (r.y === 1)) + "%", loss(d)); }
FEATURES.forEach((f, i) => process.stdout.write(`${f} ${w[i]!.toFixed(2)}  `)); console.log();
writeFileSync(here + "value-weights.ts", `/** Written by train-value.ts from ${rows.length} self-play positions. Order: FEATURES in value.ts. */\nexport const VALUE_WEIGHTS: number[] = ${JSON.stringify(w.map((x) => Math.round(x * 1000) / 1000))};\n`);
