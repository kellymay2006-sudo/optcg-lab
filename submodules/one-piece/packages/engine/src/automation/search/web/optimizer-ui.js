/* ---------- Deck Variation Optimizer (maths in ../optimizer.ts, run by the worker) ---------- */
(() => {
  const opt = { deck: null, adds: new Map(), rules: new Map(), pool: new Map(), opps: [], set: null, plan: null, run: null, sort: { key: "overall", dir: -1 } };
  const ask = async (type, body) => { const r = await helperCall({ type, ...body }); if (r.type === "error") throw new Error(r.message); return r.value ?? r; };
  const count = (main) => main.reduce((c, id) => (c[id] = (c[id] || 0) + 1, c), {});
  const pp = (x) => Number.isFinite(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(100 * x).toFixed(1)} pp` : "–";
  const p1 = (x) => Number.isFinite(x) ? (100 * x).toFixed(1) + "%" : "–";
  const num = (id, lo, hi, d) => { const n = Math.floor(+$(id).value); return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : d)); };
  const cname = (id) => CARDS[id]?.name ?? NAMES[id]?.name ?? opt.pool.get(id)?.name ?? id;
  const speedKey = (bot) => "optcg-opt-speed2-" + bot;
  const timeText = (s) => s < 60 ? "under a minute" : s < 3600 ? `about ${Math.round(s / 60)} minutes` : `about ${(s / 3600).toFixed(1)} hours`;
  const workersN = () => Math.min(4, Math.max(1, +$("workers").value || 1));

  /* setup */
  $("optPreset").innerHTML = $("loadDeck").innerHTML;
  $("optPreset").onchange = (e) => { if (!e.target.value) return; const [k, i] = e.target.value.split("|"); $("optDeck").value = toText(FIELDS[k].decks[+i]); readDeck(); };
  let typing; $("optDeck").oninput = () => { clearTimeout(typing); $("optPreset").value = ""; typing = setTimeout(readDeck, 350); };
  let reading = 0;
  async function readDeck() {
    const turn = ++reading; stale();
    const r = await helperCall({ type: "parse", text: $("optDeck").value }); if (turn !== reading) return;
    const bad = !r.deck || r.errors.length || r.deck.main.length !== 50;
    $("optDeckMsg").innerHTML = bad ? (r.errors.length ? r.errors : ["The deck needs exactly 50 cards plus a leader."]).map((x) => `<div class=err>${esc(x)}</div>`).join("") : "<div class=ok>50 cards, legal deck.</div>";
    const leader = opt.deck?.leader; opt.deck = bad ? null : r.deck;
    if (opt.deck) {
      if (leader !== opt.deck.leader) { opt.pool = new Map((await ask("pool", { leader: opt.deck.leader })).cards.map((c) => [c.id, c])); if (turn !== reading) return;
        for (const id of [...opt.adds.keys()]) if (!opt.pool.has(id)) opt.adds.delete(id);
        $("optPool").innerHTML = [...opt.pool.values()].map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join(""); }
      const have = count(opt.deck.main); for (const id of [...opt.rules.keys()]) if (!have[id]) opt.rules.delete(id);
      await loadCards([opt.deck.leader, ...Object.keys(have), ...opt.adds.keys()]); if (turn !== reading) return;
    }
    drawCards();
  }
  function drawCards() {
    if (!opt.deck) { $("optCuts").innerHTML = '<p class="mute">Enter a legal deck first.</p>'; $("optAdds").innerHTML = ""; return; }
    const have = count(opt.deck.main), line = (id, sub, set, c = "") => `<div class="opt-row ${c}">${cimg(id)}<div><b>${esc(cname(id))}</b><small>${esc(id)} · ${sub}</small></div><div class=set>${set}</div></div>`;
    const pick = (attr, id, from, to, v, label) => `<select ${attr}="${id}" aria-label="${esc(label + " " + cname(id))}">${Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => `<option ${n === v ? "selected" : ""}>${n}</option>`).join("")}</select>`;
    $("optAdds").innerHTML = [...opt.adds].map(([id, r]) => line(id, `you play ${have[id] || 0} now`, `<span>min</span>${pick("data-opt-min", id, 0, 4, r.min, "Minimum copies of")}<span>max</span>${pick("data-opt-max", id, 0, 4, r.max, "Maximum copies of")}<button class="btn ghost" data-opt-drop="${id}" aria-label="Remove ${esc(cname(id))}">✕</button>`)).join("") || '<p class="mute">No cards added yet.</p>';
    $("optCuts").innerHTML = Object.keys(have).sort((a, b) => (CARDS[a]?.cost ?? 0) - (CARDS[b]?.cost ?? 0) || a.localeCompare(b)).map((id) => {
      const r = opt.rules.get(id) ?? { mode: "same" }, trying = opt.adds.has(id);
      return line(id, `${have[id]} in deck`, trying ? "<span class=mute>In your “cards to try” list</span>" : `<select data-opt-mode="${id}" aria-label="What may change for ${esc(cname(id))}">${[["same", "Unchanged"], ["cut", "Can cut"], ["lock", "🔒 Locked"]].map(([v, t]) => `<option value="${v}" ${r.mode === v ? "selected" : ""}>${t}</option>`).join("")}</select>${r.mode === "cut" ? `<span>keep at least</span>${pick("data-opt-keep", id, 0, have[id] - 1, r.min, "Fewest copies to keep of")}` : ""}`, r.mode);
    }).join("");
  }
  async function addCard() {
    if (!opt.deck) { $("optAddMsg").textContent = "Enter a legal deck first."; return; }
    const q = $("optSearch").value.trim(), low = q.toLowerCase(), all = [...opt.pool.values()];
    const hits = opt.pool.has(q.toUpperCase()) ? [opt.pool.get(q.toUpperCase())] : low.length > 1 ? all.filter((c) => c.name.toLowerCase() === low).concat(all.filter((c) => c.name.toLowerCase() !== low && c.name.toLowerCase().includes(low))) : [];
    const id = hits[0]?.id, have = opt.deck ? count(opt.deck.main) : {};
    if (!id) { $("optAddMsg").textContent = /^[a-z]+\d*-\d+$/i.test(q) ? `${q.toUpperCase()} isn't a card this leader can play, or it isn't in the simulator yet.` : "No card found that this leader can play."; return; }
    if (hits.length > 1) { $("optAddMsg").textContent = `Several cards match. Use the number: ${hits.slice(0, 6).map((c) => `${c.id} ${c.name}`).join(", ")}${hits.length > 6 ? "…" : ""}`; return; }
    if (opt.rules.get(id)?.mode === "lock") { $("optAddMsg").textContent = `${cname(id)} is locked. Unlock it first.`; return; }
    $("optAddMsg").textContent = ""; $("optSearch").value = ""; opt.rules.delete(id);
    opt.adds.set(id, { min: have[id] || 0, max: 4 }); await loadCards([id]); stale(); drawCards();
  }
  $("optAdd").onclick = addCard; $("optSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addCard(); } });
  $("tab-optimize").addEventListener("click", (e) => { const d = e.target.closest("[data-opt-drop]"); if (d) { opt.adds.delete(d.dataset.optDrop); stale(); drawCards(); } });
  $("tab-optimize").addEventListener("change", (e) => {
    const t = e.target, d = t.dataset;
    if (d.optMin) opt.adds.get(d.optMin).min = +t.value; else if (d.optMax) opt.adds.get(d.optMax).max = +t.value;
    else if (d.optMode) { opt.rules.set(d.optMode, { mode: t.value, min: 0 }); drawCards(); document.querySelector(`[data-opt-mode="${d.optMode}"]`)?.focus(); }
    else if (d.optKeep) opt.rules.get(d.optKeep).min = +t.value;
    else if (d.optOpp !== undefined) { opt.opps[+d.optOpp].on = t.checked; countOpps(); }
    else if (!["optGames", "optBot", "optEff", "optVal", "optFinal", "optValGames"].includes(t.id)) return;
    if (t.id === "optEff") { if (t.checked) $("optVal").checked = true; $("optVal").disabled = t.checked; }
    stale();
  });
  $("optVal").disabled = true;

  /* opponents */
  for (const f of Object.values(FIELDS)) for (const d of f.decks) opt.opps.push({ group: f.label, name: d.name, leader: d.leader, main: d.main, on: false });
  const countOpps = () => { const n = opt.opps.filter((o) => o.on).length; $("optOppCount").textContent = n ? `${n} selected.` : "Choose one or more decks to test against."; };
  function drawOpps() { let g = null; $("optOpps").innerHTML = opt.opps.map((o, i) => `${o.group !== g ? `<b>${esc(g = o.group)}</b>` : ""}<label><input type="checkbox" data-opt-opp="${i}" ${o.on ? "checked" : ""}>${lthumb(o.leader)}<span>${esc(o.name)}</span></label>`).join(""); countOpps(); }
  $("optOppAdd").onclick = async () => {
    const r = await helperCall({ type: "parse", text: $("optOppText").value });
    if (!r.deck || r.errors.length) { $("optOppMsg").innerHTML = `<div class=err>${esc(r.errors.join("; ") || "Not a legal deck.")}</div>`; return; }
    opt.opps.unshift({ group: "Your pasted decks", name: $("optOppName").value.trim() || `Pasted deck ${opt.opps.filter((o) => o.group === "Your pasted decks").length + 1}`, leader: r.deck.leader, main: r.deck.main, on: true });
    $("optOppText").value = $("optOppName").value = ""; $("optOppMsg").innerHTML = "<div class=ok>Added and selected.</div>"; stale(); drawOpps();
  };
  drawOpps();

  /* plan */
  let planTurn = 0;
  function stale() { planTurn++; opt.plan = null; if (!opt.run) { $("optRun").disabled = true; $("optPlan").classList.add("hidden"); } }
  const jobsFor = (decks, opps, seed, from, to, done) => {
    const jobs = []; // two games at a time (one first, one second) so stopping early stays balanced
    for (let k = from; k < to; k += 2) for (const v of decks) opps.forEach((o, i) => { for (const g of [k, k + 1]) if (g < to && !done?.(v.name, i, g)) jobs.push({ id: `${seed}-${i}`, tag: `${v.name}|${i}`, a: v, b: o, k: g }); });
    return jobs;
  };
  $("optPreview").onclick = async () => {
    if (opt.run) return; stale(); stopOwner("optimizer"); /* drop an older speed check so this one starts now */ const turn = planTurn, out = $("optPlanOut"), say = (h) => { out.innerHTML = h; };
    $("optPlan").classList.remove("hidden"); say("Working out the combinations…");
    const errs = [], chosen = opt.opps.filter((o) => o.on);
    if (!opt.deck) errs.push("Enter a legal original deck."); if (!chosen.length) errs.push("Choose at least one opponent.");
    let set;
    if (opt.deck) { set = await ask("optVariations", { spec: { deck: opt.deck, adds: [...opt.adds].map(([id, r]) => ({ id, ...r })), cuts: [...opt.rules].filter(([, r]) => r.mode === "cut").map(([id, r]) => ({ id, min: r.min })), locks: [...opt.rules].filter(([, r]) => r.mode === "lock").map(([id]) => id) } }); errs.push(...set.errors); }
    if (turn !== planTurn) return;
    if (set?.tooMany) errs.push(`Those limits allow ${set.combinations.toLocaleString()} decks. The most one test can hold is 2,000. Narrow the minimum and maximum copies, or cut fewer different cards.`);
    if (errs.length) { say(errs.map((x) => `<div class=err>${esc(x)}</div>`).join("")); return; }
    const names = new Set(), opps = chosen.map((o) => { let n = o.name, i = 2; while (names.has(n)) n = `${o.name} (${i++})`; names.add(n); return { name: n, leader: o.leader, main: o.main }; });
    const efficient = $("optEff").checked, bot = $("optBot").value, options = { games: num("optGames", 2, 5000, 100), efficient, finalists: num("optFinal", 1, 20, 5), validationGames: efficient || $("optVal").checked ? num("optValGames", 2, 10000, 400) : 0 };
    const plan = await ask("optPlan", { variations: set.variations.length, opponents: opps.length, options }); if (turn !== planTurn) return;
    const show = (time) => say(`<div class=stats><div><div class=mute>Legal variations</div><div class=big>${set.variations.length.toLocaleString()}</div></div><div><div class=mute>${plan.rounds.length > 1 || plan.validationTotal ? "Games, up to" : "Games"}</div><div class=big>${plan.totalGames.toLocaleString()}</div></div><div><div class=mute>Estimated time</div><div class=big style="font-size:24px">${time}</div></div></div>
      <p>${set.illegal ? `${set.illegal} of ${set.combinations} combinations broke a deck-building rule and were left out. ` : ""}Your original deck plays every game too.</p>
      <ul><li>${plan.rounds.length > 1 ? plan.rounds.map((r, i) => `Round ${i + 1}: up to ${r.games} games per matchup${i < plan.rounds.length - 1 ? `, then keep the best ${r.keep}` : ""}`).join("</li><li>") : `Every variation plays ${plan.rounds[0].games} games per matchup`}</li>${plan.rounds.length > 1 ? "<li>The best deck for each single matchup is always kept as well.</li>" : ""}<li>${plan.validationGames ? `Then up to ${plan.maxFinalists} finalists and your original play ${plan.validationGames} new games per matchup` : "No fresh confirmation games, so nothing can be called proven"}</li></ul>
      <p class="note">${plan.validationGames ? "Even in the confirmation games, a" : "A"} real difference smaller than about ${(100 * plan.smallestGap).toFixed(0)} points will probably come out as “not enough evidence”. Double that precision takes four times the games.</p>${plan.totalGames > 20000 ? '<div class="opt-warn">This is a big test for a browser. Keep the page open and the device plugged in, or lower the numbers.</div>' : ""}`);
    show("timing a few games…");
    // Time real games on this device. They aren't counted in the results.
    let ms = store.get(speedKey(bot), null);
    if (!(ms?.at > Date.now() - 864e5 && ms.leader === opt.deck.leader && ms.opps === opps.map((o) => o.leader).join())) {
      const w = workersN(), sample = Array.from({ length: bot === "deep" ? w : w * 3 }, (_, k) => ({ id: "speed", a: { ...opt.deck, name: "Original" }, b: opps[k % opps.length], k })); let n = 0, t0 = performance.now();
      const r = await runJobs(sample, bot, w, () => { n++; }, { title: "Speed check", owner: "optimizer", light: true, onStart: () => { t0 = performance.now(); } /* waiting in the queue is not playing time */ });
      if (n && !r.stopped) { ms = { per: (performance.now() - t0) / n, at: Date.now(), leader: opt.deck.leader, opps: opps.map((o) => o.leader).join() }; store.set(speedKey(bot), ms); } else ms = null;
    }
    if (turn !== planTurn) return;
    show(ms ? timeText(ms.per * plan.totalGames / 1000) : "unknown"); opt.plan = { set, plan, opps, bot, base: opt.deck, options, locks: [...opt.rules].filter(([, r]) => r.mode === "lock").map(([id]) => id) }; $("optRun").disabled = false;
  };

  /* run */
  $("optStop").onclick = () => { if (opt.run) opt.run.stopped = true; stopOwner("optimizer"); };
  $("optRun").onclick = async () => {
    if (!opt.plan || opt.run) return;
    const { set, plan, opps, bot, base } = opt.plan, seed = "opt" + Math.floor(Math.random() * 1e9).toString(36);
    const st = opt.run = { ...opt.plan, seed, stopped: false, errors: [], screening: {}, validation: {}, done: 0, total: plan.totalGames, t0: performance.now() };
    const original = { name: "original", leader: base.leader, main: base.main }, byId = new Map(set.variations.map((v) => [v.id, v.deck]));
    $("optRun").disabled = $("optPreview").disabled = true; $("optStop").classList.remove("hidden"); $("optOut").classList.add("hidden");
    let wake; try { wake = await navigator.wakeLock?.request("screen"); } catch { /* optional */ }
    const play = async (wins, ids, from, to, tag, title) => {
      const jobs = jobsFor([original, ...ids.map((id) => byId.get(id))], opps, `${seed}-${tag}`, from, to);
      const r = await runJobs(jobs, bot, workersN(), (g) => {
        const [id, i] = g.tag.split("|"), o = opps[+i].name; ((wins[id] ??= {})[o] ??= [])[g.k] = g.broken || !g.winner ? -1 : g.winner === "a" ? 1 : 0; st.done++;
        const s = (performance.now() - st.t0) / 1000; $("optProg").style.width = Math.min(100, 100 * st.done / st.total) + "%";
        $("optText").textContent = `${title}: ${st.done.toLocaleString()} of up to ${st.total.toLocaleString()} games · ${timeText(s / st.done * (st.total - st.done))} left`;
      }, { title: `Deck optimizer: ${title}`, owner: "optimizer", light: true, onStart: () => { if (!st.done) st.t0 = performance.now(); } });
      if (r.stopped) st.stopped = true; st.errors.push(...r.errors); return !st.stopped && !r.errors.length;
    };
    try {
      let alive = set.variations.map((v) => v.id), before = 0, ok = true; const names = opps.map((o) => o.name);
      for (const [i, r] of plan.rounds.entries()) {
        ok = await play(st.screening, alive, before, r.games, "screen", plan.rounds.length > 1 ? `Round ${i + 1} of ${plan.rounds.length}, ${alive.length} decks` : "Testing"); if (!ok) break;
        before = r.games; alive = await ask("optSurvivors", { wins: st.screening, ids: alive, opponents: names, keep: r.keep });
      }
      if (ok && plan.validationGames) await play(st.validation, alive, 0, plan.validationGames, "fresh", `Confirming ${alive.length} finalists`);
      await finish(st);
      $("optText").textContent = `${st.stopped ? "Stopped early" : st.errors.length ? "Incomplete: " + st.errors[0] : "Done"}: ${st.done.toLocaleString()} games played.`;
      if (!st.stopped && !st.errors.length) $("optProg").style.width = "100%";
    } catch (e) { $("optText").textContent = "Something went wrong: " + (e?.message ?? e); }
    finally { try { await wake?.release(); } catch { /* already gone */ } opt.run = null; $("optRun").disabled = !opt.plan; $("optPreview").disabled = false; $("optStop").classList.add("hidden"); }
  };

  /* results */
  async function finish(st) {
    const saved = { version: 1, date: new Date().toISOString(), seed: st.seed, bot: st.bot, stopped: st.stopped || !!st.errors.length, base: st.base, locks: st.locks, options: st.options, opps: st.opps, adds: st.set.adds, cuts: st.set.cuts, variations: st.set.variations, screening: st.screening, validation: st.validation };
    await showResults(saved); store.set("optcg-opt-last", saved); $("optLast").classList.add("hidden");
  }
  $("optLast").onclick = () => showResults(store.get("optcg-opt-last", null));
  const last = store.get("optcg-opt-last", null); if (last?.version === 1) $("optLast").classList.remove("hidden");
  const verdictText = { better: "Better", worse: "Worse", unclear: "Not enough evidence" };
  const deckOf = (id) => id === "original" ? opt.res.base : opt.res.variations.find((v) => v.id === id).deck;
  const changesText = (id) => id === "original" ? "Original deck" : Object.entries(opt.res.variations.find((v) => v.id === id).changes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n > 0 ? "+" : "−"}${Math.abs(n)} ${cname(c)} (${c})`).join(", ");
  const changesHtml = (id) => id === "original" ? "<b>Original deck</b>" : `<b>${id}</b><div class=opt-chg>${Object.entries(opt.res.variations.find((v) => v.id === id).changes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `<div class="${n > 0 ? "hi" : "lo"}">${n > 0 ? "+" : "−"}${Math.abs(n)} ${esc(cname(c))} <span class=mute>${esc(c)}</span></div>`).join("")}</div>`;
  async function showResults(res) {
    if (!res) return; opt.res = res; const names = opt.names = res.opps.map((o) => o.name);
    await loadCards([...new Set([...res.adds, ...res.cuts])]);
    const a = opt.an = await ask("optAnalyse", { input: { base: res.base, variations: res.variations, opponents: names, adds: res.adds, cuts: res.cuts, screening: res.screening, validation: res.validation } });
    const list = (id) => `<button class="btn ghost" data-opt-list="${id}">See deck list</button>`, range = (e) => `likely ${pp(e.lo)} to ${pp(e.hi)}`;
    const w = (label, x) => { if (!x) return ""; const keep = !(x.versusOriginal.diff > 0); return `<div class=chip style="min-width:240px"><span>${esc(label)}</span><b>${keep ? "Your original deck" : x.id}</b>${keep ? `No tested version did better (${x.id} came closest at ${pp(x.versusOriginal.diff)}).` : `${changesHtml(x.id).replace(/^<b>.*?<\/b>/, "")}<div><b style="font-size:16px">${pp(x.versusOriginal.diff)}</b> ${range(x.versusOriginal)}<br>${x.proven ? "<span class=hi>Proven better in fresh games</span>" : "<span class=mute>Not proven better than your original</span>"}</div>${x.tiedWith.length ? `<div class=mute>Can't be told apart from: ${x.tiedWith.slice(0, 6).join(", ")}${x.tiedWith.length > 6 ? "…" : ""}</div>` : ""}`}${list(keep ? "original" : x.id)}</div>`; };
    const fresh = a.validation.length > 0, basis = fresh ? a.original.validation : a.original.screening;
    $("optSummary").innerHTML = `<h3 style="margin-top:0">Best decks${fresh ? ", from fresh confirmation games" : ", from screening games only"}</h3>${res.stopped ? '<div class="opt-warn">This test stopped early. These are partial results.</div>' : ""}${a.warnings.map((x) => `<div class="opt-warn">${esc(x)}</div>`).join("")}
      <p>Your original deck: ${names.map((n) => `<b>${p1(basis[n].rate)}</b> vs ${esc(n)} <span class=mute>(${p1(basis[n].rateLo)}–${p1(basis[n].rateHi)}, ${basis[n].games} games)</span>`).join("; ")}</p>
      <div class=chips>${w("Best overall" + (names.length > 1 ? " (all opponents count equally)" : ""), a.best)}${names.length > 1 ? names.map((n) => w("Best vs " + n, a.bestPer[n])).join("") : ""}</div>`;
    $("optCopies").innerHTML = `<h3 style="margin-top:0">How many copies?</h3><p class=mute style="font-size:13px">Average result of all decks with that many copies, on the ${a.sharedGames} games per matchup every variation played.</p>${a.copies.map((c) => `<h4>${esc(cname(c.id))} <span class=mute>${esc(c.id)}</span></h4><p>${c.best === null ? "Not enough games yet." : c.byCopies.length < 2 ? `Only ${c.best} was tested.` : c.clear ? `<b class=hi>${c.best} copies did best.</b>` : `<b>${c.best}</b> did best so far, but the evidence isn't strong enough to be sure.`}</p><table><tr><th>Copies</th><th class=n>Change</th><th class=n>Likely range</th></tr>${c.byCopies.map((b) => `<tr><td>${b.copies}</td><td class=n>${pp(b.diff)}</td><td class=n>${b.games ? `${pp(b.lo)} to ${pp(b.hi)}` : "–"}</td></tr>`).join("")}</table>`).join("")}`;
    const known = a.cuts.filter((c) => c.known);
    $("optRemove").innerHTML = `<h3 style="margin-top:0">What to cut first</h3>${known.length ? `<p class=mute style="font-size:13px">Points gained by cutting one copy of this card instead of an average card from your cut list, whatever was added in its place.</p><table><tr><th>Card</th><th class=n>Per copy cut</th><th class=n>Likely range</th><th>Evidence</th></tr>${known.map((c) => `<tr><td>${esc(cname(c.id))} <span class=mute>${esc(c.id)}</span></td><td class="n ${c.clear ? c.value > 0 ? "hi" : "lo" : ""}">${pp(c.value)}</td><td class=n>${pp(c.lo)} to ${pp(c.hi)}</td><td>${c.clear ? c.value > 0 ? "Good cut" : "Keep it" : "Not enough"}</td></tr>`).join("")}</table>` : `<p>${res.cuts.length < 2 ? "Only one card was on the cut list, so there's nothing to compare it with." : "The tested decks can't separate these cuts yet. Allow more combinations or play more games."}</p>`}`;
    $("optSet").innerHTML = `${fresh ? "<option value=validation>Finalists: fresh games</option>" : ""}<option value=screening>All variations: screening games</option>`;
    opt.sort = { key: "overall", dir: -1 }; drawTable(); $("optListCard").classList.add("hidden"); $("optOut").classList.remove("hidden");
  }
  const rowsNow = () => {
    const which = $("optSet").value, base = opt.an.original[which], n = opt.names, zero = { diff: 0, lo: 0, hi: 0, games: n.reduce((t, o) => t + base[o].games, 0) };
    const all = [...opt.an[which], { id: "original", overall: zero, overallRate: n.reduce((t, o) => t + base[o].rate, 0) / n.length, perOpponent: base, verdict: "" }];
    const val = (r) => opt.sort.key === "name" ? (r.id === "original" ? 0 : +r.id.slice(1)) : opt.sort.key === "overall" ? r.overall.diff : opt.sort.key === "rate" ? r.overallRate : opt.sort.key === "games" ? r.overall.games : opt.sort.key === "verdict" ? { better: 3, "": 2, unclear: 1, worse: 0 }[r.verdict] : r.perOpponent[n[+opt.sort.key.slice(1)]].diff;
    return all.sort((x, y) => opt.sort.dir * ((val(x) || 0) - (val(y) || 0)));
  };
  function drawTable() {
    const n = opt.names, heads = [["name", "Deck"], ["rate", "Win rate"], ["overall", "Change"], ["verdict", "Verdict"], ...n.map((o, i) => ["o" + i, "vs " + o]), ["games", "Games"]];
    $("optTable").innerHTML = `<tr>${heads.map(([k, t]) => `<th aria-sort="${opt.sort.key === k ? opt.sort.dir < 0 ? "descending" : "ascending" : "none"}"><button data-opt-sort="${k}">${esc(t)}${opt.sort.key === k ? opt.sort.dir < 0 ? " ▼" : " ▲" : ""}</button></th>`).join("")}<th></th></tr>` + rowsNow().map((r) => `<tr class="${r.id === "original" ? "base" : ""}"><td>${changesHtml(r.id)}</td><td><b>${p1(r.overallRate)}</b></td><td class=wr>${r.id === "original" ? "–" : `${pp(r.overall.diff)}<small>${pp(r.overall.lo)} to ${pp(r.overall.hi)}</small>`}</td><td class="${r.verdict === "better" ? "hi" : r.verdict === "worse" ? "lo" : "mute"}">${verdictText[r.verdict] ?? "Baseline"}</td>${n.map((o) => { const e = r.perOpponent[o]; return `<td>${p1(e.rate)}<small>win range ${p1(e.rateLo)}–${p1(e.rateHi)}</small>${r.id === "original" ? "" : `<b class="${e.lo > 0 ? "hi" : e.hi < 0 ? "lo" : ""}">${pp(e.diff)}</b><small>${pp(e.lo)} to ${pp(e.hi)}</small>`}</td>`; }).join("")}<td>${r.overall.games.toLocaleString()}</td><td><button class="btn ghost" data-opt-list="${r.id}">List</button></td></tr>`).join("");
  }
  $("optSet").onchange = drawTable;
  $("optOut").addEventListener("click", (e) => {
    const s = e.target.closest("[data-opt-sort]"), l = e.target.closest("[data-opt-list]");
    if (s) { const k = s.dataset.optSort; opt.sort = { key: k, dir: opt.sort.key === k ? -opt.sort.dir : k === "name" ? 1 : -1 }; drawTable(); document.querySelector(`[data-opt-sort="${k}"]`)?.focus(); }
    if (l) { const id = l.dataset.optList; opt.listed = id; $("optListName").textContent = id === "original" ? "Original deck" : `${id}: ${changesText(id)}`; $("optList").value = toText(deckOf(id)); $("optCopyMsg").textContent = ""; $("optListCard").classList.remove("hidden"); $("optListCard").scrollIntoView({ block: "start" }); $("optListName").focus(); }
  });
  $("optCopy").onclick = async () => { try { await navigator.clipboard.writeText($("optList").value); $("optCopyMsg").textContent = "Copied."; } catch { $("optList").select(); $("optCopyMsg").textContent = "Selected. Use your device's Copy."; } };
  $("optUse").onclick = () => { $("deck").value = $("optList").value; $("deck").dataset.name = opt.listed === "original" ? "Original deck" : `Optimizer ${opt.listed}`; check(); document.querySelector('nav button[data-tab="test"]').click(); };
  const save = (name, type, text) => { const u = URL.createObjectURL(new Blob([text], { type })), l = document.createElement("a"); l.href = u; l.download = name; document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); };
  const cell = (v) => { let s = String(v ?? ""); if (typeof v === "string" && /^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }, f = (x) => Number.isFinite(x) ? +(100 * x).toFixed(2) : "";
  $("optCsv").onclick = () => {
    const n = opt.names, head = ["Deck", "Changes", "Win rate %", "Change pp", "Change low pp", "Change high pp", "Verdict", "Shared games", ...n.flatMap((o) => ["win rate %", "win low %", "win high %", "change pp", "change low pp", "change high pp", "shared games"].map((x) => `vs ${o}: ${x}`)), "Deck list"];
    const rows = rowsNow().map((r) => [r.id, changesText(r.id).replace(/−/g, "-"), f(r.overallRate), f(r.overall.diff), f(r.overall.lo), f(r.overall.hi), verdictText[r.verdict] ?? "Baseline", r.overall.games, ...n.flatMap((o) => { const e = r.perOpponent[o]; return [f(e.rate), f(e.rateLo), f(e.rateHi), f(e.diff), f(e.lo), f(e.hi), e.games]; }), toText(deckOf(r.id)).replace(/\n/g, " ")]);
    save(`deck-variations-${$("optSet").value}.csv`, "text/csv;charset=utf-8", "\ufeff" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n"));
  };
  $("optTxt").onclick = () => save("deck-variations.txt", "text/plain", ["original", ...opt.res.variations.map((v) => v.id)].map((id) => `// ${id === "original" ? "Original deck" : `${id}: ${changesText(id)}`}\n${toText(deckOf(id))}`).join("\n\n"));
  $("optJson").onclick = () => save("deck-variations-raw.json", "application/json", JSON.stringify(opt.res));

  let opened = false;
  document.querySelector('nav button[data-tab="optimize"]').addEventListener("click", () => { if (opened) return; opened = true; $("optDeck").value = $("deck").value; readDeck(); });
})();
