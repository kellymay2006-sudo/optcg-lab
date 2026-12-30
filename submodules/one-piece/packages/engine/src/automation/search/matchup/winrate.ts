/**
 * Win rate of one exact deck against one exact opponent, going first and second, with 95% margins.
 *   bun matchup/winrate.ts [--bot=fast|deep] [--games=2000] [--a=my.txt --b=opp.txt] [--seed=main] [--budget=24] [--save=file.jsonl]
 * Half the games go first. With --save, finished games are kept and a rerun carries on from there.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parseDecklist, type Deck } from "../decklist.ts";
import { runJobs, wilson } from "../pool.ts";
const arg = (n: string, d?: string) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const here = new URL(".", import.meta.url).pathname;
const list = (f: string, n: string): Deck => { const p = parseDecklist(readFileSync(f, "utf8"), n); if (!p.deck || p.errors.length) throw new Error(p.errors.join("; ")); return p.deck; };
const a = list(arg("a", here + "my-deck.txt")!, "My deck"), b = list(arg("b", here + "opponent.txt")!, "Opponent");
const bot = arg("bot", "fast")!, games = Number(arg("games", "2000")), budget = Number(arg("budget", "24")), seed = arg("seed", "main")!, save = arg("save");
const done: any[] = save && existsSync(save) ? readFileSync(save, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const report = () => {
  const ok = done.filter((r) => r.winner && !r.broken);
  const line = (label: string, rs: any[]) => { const w = rs.filter((r) => r.winner === "a").length, [lo, hi] = wilson(w, rs.length);
    console.log(`  ${label}: ${(100 * w / rs.length).toFixed(1)}%  (likely range ${(100 * lo).toFixed(1)}–${(100 * hi).toFixed(1)}%, ${w}/${rs.length})`); };
  console.log(`${bot} bot, ${ok.length} games (${done.length - ok.length} unfinished), average ${(ok.reduce((t, r) => t + r.turns, 0) / ok.length).toFixed(1)} turns`);
  line("overall     ", ok); line("going first ", ok.filter((r) => r.aFirst)); line("going second", ok.filter((r) => !r.aFirst));
};
const have = new Set(done.map((r) => r.k)), left = Array.from({ length: games }, (_, k) => k).filter((k) => !have.has(k)), step = bot.startsWith("deep") ? 20 : 1000;
for (let i = 0; i < left.length; i += step) {
  const rs = await runJobs(left.slice(i, i + step).map((k) => ({ id: seed, a, b, k })), { bot, budget });
  done.push(...rs); if (save) appendFileSync(save, rs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  if (i + step < left.length) report();
}
report();
