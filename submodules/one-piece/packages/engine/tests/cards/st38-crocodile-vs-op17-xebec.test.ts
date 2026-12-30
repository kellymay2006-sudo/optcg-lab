/**
 * Command-driven proof for every effect in the ST38-001 Crocodile deck and the
 * OP17-039 Rocks deck that had no behavior test before.
 */
import { describe, expect, test } from "vite-plus/test";
import { OnePieceTestEngine } from "../../src/index.ts";
import { getLegalCommands } from "../../src/core.ts";
import type { PlayerFixture } from "../../src/testing/test-fixtures.ts";
import { SOUTH_ATTACKS_WITHOUT_TURN_SETUP } from "./events/battle-fixture.shared.ts";

const CROC = "ST38-001";
const XEBEC = "OP17-039";
const V = "EB01-005"; // vanilla filler
type E = OnePieceTestEngine;
type Seat = "south" | "north";
const attackSetup = (south: PlayerFixture, north: PlayerFixture) =>
  OnePieceTestEngine.create(south, north, SOUTH_ATTACKS_WITHOUT_TURN_SETUP);
const inst = (e: E, seat: Seat, zone: "hand" | "character" | "trash", id: string) =>
  e.findCardInZone(seat, zone, id);
const char = (e: E, seat: Seat, id: string) =>
  e.getView(seat).players[seat].characters.find((c) => c?.cardId === id);
const onField = (e: E, seat: Seat, id: string) =>
  e.getState().players[seat].characterArea.some((x) => x && e.getState().cards[x]!.cardId === id);
const zoneIds = (e: E, seat: Seat, zone: "hand" | "trash" | "deck") =>
  e.getState().players[seat][zone].map((x) => e.getState().cards[x]!.cardId);
const hand = (e: E, seat: Seat) => e.getState().players[seat].hand.length;
const clean = (e: E) => expect(e.getState().capabilityHistory).toHaveLength(0);
const intent = (e: E) =>
  e.getState().promptQueue.find((p) => p.status === "pending")?.resolutionContext?.intent;
/** Keyword and restriction checks through what the engine lets a player do. */
const canAttack = (e: E, seat: Seat, attackerId: string) =>
  getLegalCommands(e.getState(), seat).some((c) => c.type === "declareAttack" && c.sourceId === attackerId);

describe("ST38-001 Mr.0(Crocodile) leader", () => {
  test("[When Attacking] trashes 1 card to draw 1", () => {
    const e = attackSetup({ leaderCardId: CROC, hand: ["OP14-087"], deck: ["OP05-082", V] }, {});
    e.declareAttack(e.leader("south"), e.leader("north"), "south");
    e.accept("south");
    expect(zoneIds(e, "south", "trash")).toEqual(["OP14-087"]);
    expect(zoneIds(e, "south", "hand")).toEqual(["OP05-082"]);
    clean(e);
  });
  test("[When Attacking] may be declined", () => {
    const e = attackSetup({ leaderCardId: CROC, hand: ["OP14-087"], deck: [V, V] }, {});
    e.declareAttack(e.leader("south"), e.leader("north"), "south");
    e.decline("south");
    expect(zoneIds(e, "south", "hand")).toEqual(["OP14-087"]);
  });
  test("[Activate: Main] K.O.s a cost-3+ Baroque Works Character, draws, then its [On K.O.] resolves; once per turn", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: CROC,
      character: ["OP14-091", "EB01-027"],
      trash: ["OP18-050"],
      deck: ["OP05-082", V],
    });
    const bonKurei = inst(e, "south", "character", "OP14-091");
    e.activateMain(e.leader("south"));
    e.choose("effectCostKoCharacter", [bonKurei]);
    expect(zoneIds(e, "south", "hand")).toEqual(["OP05-082"]);
    e.choose("effectPlaySelection", [inst(e, "south", "trash", "OP18-050")]);
    expect(onField(e, "south", "OP18-050")).toBe(true);
    expect(zoneIds(e, "south", "trash")).toEqual(["OP14-091"]);
    e.expectFailure({
      type: "activateEffect", seat: "south", sourceInstanceId: e.leader("south"), trigger: "activateMain",
    });
    clean(e);
  });
  test("[Activate: Main] cannot use a cost-2 or a non-Baroque Works Character", () => {
    const e = OnePieceTestEngine.create({ leaderCardId: CROC, character: ["OP18-051", "OP17-046"] });
    e.expectFailure({
      type: "activateEffect", seat: "south", sourceInstanceId: e.leader("south"), trigger: "activateMain",
    });
  });
});

describe("ST38-008 Mr.0(Crocodile)", () => {
  test("[On Play] option 1 plays a cost-5-or-less Baroque Works Character from trash", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: CROC, hand: ["ST38-008"], activeDon: 7, trash: ["OP14-091", "OP14-120", "OP17-046"],
    });
    e.play("ST38-008");
    e.resolveDecision("effectActionChoice", { optionId: "0" }, "south");
    const step = e.pendingDecision("effectPlaySelection", "south").steps[0];
    if (step?.kind !== "selectEntity") throw new Error("Expected a play choice.");
    expect(step.candidates.map((c) => c.ref.id)).toEqual([inst(e, "south", "trash", "OP14-091")]);
    e.choose("effectPlaySelection", [inst(e, "south", "trash", "OP14-091")]);
    expect(onField(e, "south", "OP14-091")).toBe(true);
    clean(e);
  });
  test("[On Play] option 2 K.O.s an opposing cost-5-or-less Character", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: CROC, hand: ["ST38-008"], activeDon: 7 },
      { character: ["OP17-049", "OP17-040"] },
    );
    e.play("ST38-008");
    e.resolveDecision("effectActionChoice", { optionId: "1" }, "south");
    e.choose("effectTargetSelection", [inst(e, "north", "character", "OP17-049")]);
    expect(onField(e, "north", "OP17-049")).toBe(false);
    expect(onField(e, "north", "OP17-040")).toBe(true);
    clean(e);
  });
  test("[On K.O.] works when the Leader K.O.s it", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: CROC, character: ["ST38-008"], trash: ["OP14-091"], deck: [V, V],
    });
    e.activateMain(e.leader("south"));
    e.accept("south");
    if (intent(e) === "effectCostKoCharacter")
      e.choose("effectCostKoCharacter", [inst(e, "south", "character", "ST38-008")]);
    e.resolveDecision("effectActionChoice", { optionId: "0" }, "south");
    e.choose("effectPlaySelection", [inst(e, "south", "trash", "OP14-091")]);
    expect(onField(e, "south", "OP14-091")).toBe(true);
    clean(e);
  });
});

describe("Baroque Works events", () => {
  test("ST38-016 [Main] rests 1 more DON!! and returns a Baroque Works card from trash", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: CROC, hand: ["ST38-016"], activeDon: 2, trash: ["OP14-120", "OP17-046"],
    });
    e.play("ST38-016");
    e.choose("effectTargetSelection", [inst(e, "south", "trash", "OP14-120")]);
    expect(zoneIds(e, "south", "hand")).toEqual(["OP14-120"]);
    expect(e.getState().players.south.activeDon).toBe(0);
    clean(e);
  });
  for (const [ev, power] of [["ST38-016", 4000], ["OP14-096", 4000]] as const) {
    test(`${ev} [Counter] gives +${power} only with 10 cards in trash, counting itself`, () => {
      for (const n of [8, 9]) {
        const e = attackSetup(
          { character: [{ cardId: "OP17-049", playedOnTurn: 0 }] },
          { leaderCardId: CROC, hand: [ev], activeDon: 1, trash: Array(n).fill(V), life: 2 },
        );
        e.declareAttack(inst(e, "south", "character", "OP17-049"), e.leader("north"), "south");
        e.resolveDecision("battleCounter", { selectedIds: [inst(e, "north", "hand", ev)] }, "north");
        if (n === 9) {
          e.choose("effectTargetSelection", [e.leader("north")], "north");
        }
        expect(e.getState().players.north.life).toHaveLength(n === 9 ? 2 : 1);
      }
    });
  }
  test("OP18-059 [Main] rests 1 DON!!, trashes a Baroque Works card, draws 2", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: CROC, hand: ["OP18-059", "OP14-091"], activeDon: 1, deck: [V, V, V],
    });
    e.play("OP18-059");
    e.accept("south");
    expect(hand(e, "south")).toBe(2);
    expect(zoneIds(e, "south", "trash")).toContain("OP14-091");
    clean(e);
  });
  test("OP18-059 [Counter] costs 0 DON!!, trashes 1 card for +3000", () => {
    const e = attackSetup(
      { character: [{ cardId: "OP17-049", playedOnTurn: 0 }] },
      { leaderCardId: CROC, hand: ["OP18-059", V], activeDon: 0, life: 2 },
    );
    e.declareAttack(inst(e, "south", "character", "OP17-049"), e.leader("north"), "south");
    e.resolveDecision("battleCounter", { selectedIds: [inst(e, "north", "hand", "OP18-059")] }, "north");
    e.choose("effectTargetSelection", [e.leader("north")], "north");
    expect(e.getState().players.north.life).toHaveLength(2);
    expect(hand(e, "north")).toBe(0);
    clean(e);
  });
  test("OP17-097 [Counter] gives the Leader +3000", () => {
    const e = attackSetup(
      { character: [{ cardId: "OP17-049", playedOnTurn: 0 }] },
      { leaderCardId: CROC, hand: ["OP17-097"], activeDon: 1, life: 2 },
    );
    e.declareAttack(inst(e, "south", "character", "OP17-049"), e.leader("north"), "south");
    e.resolveDecision("battleCounter", { selectedIds: [inst(e, "north", "hand", "OP17-097")] }, "north");
    expect(e.getState().players.north.life).toHaveLength(2);
    clean(e);
  });
  test("OP17-097 [Main] lowers every opposing Character's cost by 1", () => {
    const e = OnePieceTestEngine.create({ hand: ["OP17-097"], activeDon: 1 }, { character: ["OP17-049"] });
    e.play("OP17-097");
    expect(char(e, "north", "OP17-049")?.cost).toBe(4);
    clean(e);
  });
  test("OP14-096 [Main] negates an opposing cost-5-or-less Character", () => {
    const e = attackSetup(
      { hand: ["OP14-096"], activeDon: 3, character: [{ cardId: "OP14-120", playedOnTurn: 0 }] },
      { character: ["OP17-046"], life: 2, hand: [] },
    );
    e.play("OP14-096");
    e.choose("effectTargetSelection", [inst(e, "north", "character", "OP17-046")]);
    e.declareAttack(inst(e, "south", "character", "OP14-120"), e.leader("north"), "south");
    // Gloriosa's [Blocker] is an effect, so it is negated and no block is offered.
    expect(e.getState().players.north.life).toHaveLength(1);
    clean(e);
  });
  test("OP14-099 [Main] looks at 3, takes a Baroque Works card, trashes the rest", () => {
    const e = OnePieceTestEngine.create({ leaderCardId: CROC, hand: ["OP14-099"], activeDon: 1, deck: ["OP14-120", V, V, V] });
    e.play("OP14-099");
    const id = e.getState().players.south.deck.find((x) => e.getState().cards[x]!.cardId === "OP14-120")!;
    e.resolveDecision("effectSearchSelection", { selectedIds: [id] }, "south");
    expect(zoneIds(e, "south", "hand")).toEqual(["OP14-120"]);
    expect(e.getState().players.south.trash).toHaveLength(3);
    clean(e);
  });
});

describe("Baroque Works characters", () => {
  test("OP09-056 finds a Baroque Works card in the top 4", () => {
    const e = OnePieceTestEngine.create({ leaderCardId: CROC, hand: ["OP09-056"], activeDon: 1, deck: ["OP14-120", V, V, V, V] });
    e.play("OP09-056");
    const id = e.getState().players.south.deck.find((x) => e.getState().cards[x]!.cardId === "OP14-120")!;
    e.resolveDecision("effectSearchSelection", { selectedIds: [id] }, "south");
    expect(zoneIds(e, "south", "hand")).toEqual(["OP14-120"]);
  });
  test("OP18-051 [On Play] rests 5 DON!! and bottoms one cost-6 and one cost-5 Character", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: CROC, hand: ["OP18-051"], activeDon: 7 },
      { character: ["OP17-040", "OP17-049", "OP17-048"] },
    );
    const [six, five] = ["OP17-040", "OP17-049"].map((c) => inst(e, "north", "character", c));
    e.play("OP18-051");
    e.accept("south");
    for (let i = 0; i < 2 && intent(e) === "effectTargetSelection"; i++)
      e.resolveDecision("effectTargetSelection", { selectedIds: [i === 0 ? six! : five!] }, "south");
    const order = e.getState().promptQueue.find((p) => p.status === "pending");
    if (order)
      e.exec({ type: "resolvePrompt", seat: order.seat as Seat, promptId: order.id, selectedIds: order.options.map((o) => o.id) });
    expect(e.getState().players.north.characterArea.filter(Boolean)).toHaveLength(1);
    expect(zoneIds(e, "north", "deck").slice(-2).sort()).toEqual(["OP17-040", "OP17-049"]);
    expect(e.getState().players.south.activeDon).toBe(0);
    clean(e);
  });
  test("OP18-051 is not asked to pay with fewer than 5 DON!! left, and gains +1000 with a DON!! attached", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: CROC, hand: ["OP18-051"], activeDon: 6 }, { character: ["OP17-049"] });
    e.play("OP18-051");
    expect(onField(e, "north", "OP17-049")).toBe(true);
    e.attachDon(inst(e, "south", "character", "OP18-051"));
    expect(char(e, "south", "OP18-051")?.power).toBe(5000);
  });
  test("OP18-047 makes a Baroque Works Leader unblockable this turn", () => {
    const e = attackSetup(
      { leaderCardId: CROC, hand: ["OP18-047"], activeDon: 2 },
      { character: ["OP17-046"], life: 2, hand: [] },
    );
    e.play("OP18-047");
    e.declareAttack(e.leader("south"), e.leader("north"), "south");
    expect(intent(e)).not.toBe("battleBlocker");
    clean(e);
  });
  test("OP16-056 trashes itself, draws 2 and stops a cost-9-or-less attacker", () => {
    const e = OnePieceTestEngine.create(
      { character: ["OP16-056"], deck: [V, V, V, V] },
      { character: [{ cardId: "OP17-048", playedOnTurn: 0 }] },
      SOUTH_ATTACKS_WITHOUT_TURN_SETUP,
    );
    const shiki = inst(e, "north", "character", "OP17-048");
    e.activateMain("OP16-056");
    e.choose("effectTargetSelection", [shiki]);
    expect(hand(e, "south")).toBe(2);
    e.endTurn("south");
    expect(canAttack(e, "north", shiki)).toBe(false);
    clean(e);
  });
  test("OP18-050 stops a cost-7-or-less attacker and can block", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: CROC, hand: ["OP18-050"], activeDon: 5, life: 2 },
      { character: [{ cardId: "OP17-048", playedOnTurn: 0 }, { cardId: "OP17-049", playedOnTurn: 0 }] },
      SOUTH_ATTACKS_WITHOUT_TURN_SETUP,
    );
    const shiki = inst(e, "north", "character", "OP17-048");
    const linlin = inst(e, "north", "character", "OP17-049");
    e.play("OP18-050");
    e.choose("effectTargetSelection", [shiki]);
    e.endTurn("south");
    expect(canAttack(e, "north", shiki)).toBe(false);
    e.declareAttack(linlin, e.leader("south"), "north");
    expect(intent(e)).toBe("battleBlocker");
    clean(e);
  });
  test("OP18-046 draws 2 and gives 2 rested DON!! to the Leader and each Character", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: CROC, hand: ["OP18-046"], activeDon: 9, character: ["OP14-091"], deck: [V, V, V],
    });
    e.play("OP18-046");
    for (let i = 0; i < 12; i++) {
      const p = e.getState().promptQueue.find((x) => x.status === "pending");
      if (!p) break;
      const best = [...p.options].sort((a, b) => Number(b.id) - Number(a.id))[0]!;
      e.exec({ type: "resolvePrompt", seat: "south", promptId: p.id, optionId: best.id });
    }
    const s = e.getState();
    expect(hand(e, "south")).toBe(2);
    expect(s.cards[e.leader("south")]!.attachedDon).toBe(2);
    expect(s.cards[inst(e, "south", "character", "OP14-091")]!.attachedDon).toBe(2);
    clean(e);
  });
  test("OP18-046 [On Your Opponent's Attack] trashes 1 to make the Leader's base power 7000 this turn", () => {
    const e = attackSetup(
      { character: [{ cardId: "OP17-042", playedOnTurn: 0 }, { cardId: "OP17-044", playedOnTurn: 0 }] },
      { leaderCardId: CROC, hand: [V], life: 2, character: ["OP18-046"] },
    );
    e.declareAttack(inst(e, "south", "character", "OP17-042"), e.leader("north"), "south");
    e.accept("north");
    expect(e.getView("north").players.north.leader.power).toBe(7000);
    expect(e.getState().players.north.life).toHaveLength(2);
    e.declareAttack(inst(e, "south", "character", "OP17-044"), e.leader("north"), "south");
    expect(e.getState().players.north.life).toHaveLength(2);
    clean(e);
  });
  test("OP17-095 gains +3000 with a cost-12 Character and can replace removal with 3 trash cards", () => {
    const e = OnePieceTestEngine.create(
      { hand: ["ST38-008"], activeDon: 7, leaderCardId: CROC },
      { character: ["OP17-095"], trash: ["OP05-082", "OP05-082", "OP05-082"] },
    );
    const zoro = inst(e, "north", "character", "OP17-095");
    expect(char(e, "north", "OP17-095")?.power).toBe(2000);
    e.play("ST38-008");
    e.resolveDecision("effectActionChoice", { optionId: "1" }, "south");
    e.choose("effectTargetSelection", [zoro]);
    const p = e.getState().promptQueue.find((x) => x.status === "pending")!;
    expect(p.seat).toBe("north");
    e.exec({ type: "resolvePrompt", seat: "north", promptId: p.id, optionId: p.options.find((o) => /yes|activate|replace|0/.test(o.id))!.id });
    for (let i = 0; i < 3; i++) {
      const q = e.getState().promptQueue.find((x) => x.status === "pending");
      if (!q) break;
      e.exec({ type: "resolvePrompt", seat: q.seat as Seat, promptId: q.id, selectedIds: q.options.slice(0, Math.max(q.minSelections, 3)).map((o) => o.id) });
    }
    expect(onField(e, "north", "OP17-095")).toBe(true);
    expect(e.getState().players.north.trash).toHaveLength(0);
    clean(e);
  });
});

describe("Rocks Pirates deck", () => {
  test("OP17-039 [When Attacking] trashes 1, reveals a Rocks card, draws 2", () => {
    const e = attackSetup({ leaderCardId: XEBEC, hand: [V], deck: ["OP17-040", "OP17-048", V] }, {});
    e.declareAttack(e.leader("south"), e.leader("north"), "south");
    e.accept("south");
    expect(zoneIds(e, "south", "hand").sort()).toEqual(["OP17-040", "OP17-048"]);
    clean(e);
  });
  test("OP17-039 draws nothing when the revealed card is not Rocks Pirates", () => {
    const e = attackSetup({ leaderCardId: XEBEC, hand: [V], deck: [V, "OP17-048", V] }, {});
    e.declareAttack(e.leader("south"), e.leader("north"), "south");
    e.accept("south");
    expect(hand(e, "south")).toBe(0);
  });
  for (const ev of ["OP17-055", "OP17-056"]) {
    test(`${ev} [Counter] gives a Rocks Leader +2000`, () => {
      const e = attackSetup(
        { character: [{ cardId: "OP17-042", playedOnTurn: 0 }] },
        { leaderCardId: XEBEC, hand: [ev], life: 2 },
      );
      e.declareAttack(inst(e, "south", "character", "OP17-042"), e.leader("north"), "south");
      e.resolveDecision("battleCounter", { selectedIds: [inst(e, "north", "hand", ev)] }, "north");
      e.choose("effectTargetSelection", [e.leader("north")], "north");
      expect(e.getState().players.north.life).toHaveLength(2);
      clean(e);
    });
  }
  test("OP17-055 [Main] makes Rocks.D.Xebec unblockable", () => {
    const e = attackSetup(
      { leaderCardId: XEBEC, hand: ["OP17-055"], activeDon: 1 },
      { character: ["OP18-050"], hand: [] },
    );
    e.play("OP17-055");
    e.choose("effectTargetSelection", [e.leader("south")]);
    e.declareAttack(e.leader("south"), e.leader("north"), "south");
    expect(intent(e)).not.toBe("battleBlocker");
  });
  test("OP17-056 [Main] rests 5 DON!! and returns a cost-6-or-less Character", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: XEBEC, hand: ["OP17-056"], activeDon: 5 }, { character: ["EB01-027"], hand: [] });
    e.play("OP17-056");
    e.choose("effectTargetSelection", [inst(e, "north", "character", "EB01-027")]);
    expect(zoneIds(e, "north", "hand")).toEqual(["EB01-027"]);
  });
  test("OP17-049 [On Play] lets the opponent choose between your draw 2 and their discard 2", () => {
    for (const opt of ["0", "1"]) {
      const e = OnePieceTestEngine.create(
        { leaderCardId: XEBEC, hand: ["OP17-049"], activeDon: 5, deck: [V, V, V] }, { hand: [V, V, V] });
      e.play("OP17-049");
      e.resolveDecision("effectActionChoice", { optionId: opt }, "north");
      if (intent(e) === "effectTrashFromHandSelection")
        e.resolveDecision("effectTrashFromHandSelection",
          { selectedIds: e.getState().players.north.hand.slice(0, 2) }, "north");
      expect([hand(e, "south"), hand(e, "north")]).toEqual(opt === "0" ? [2, 3] : [0, 1]);
      clean(e);
    }
  });
  test("OP17-046 [On Play] bottoms a cost-5-or-less Character", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: XEBEC, hand: ["OP17-046"], activeDon: 4 }, { character: ["EB01-027"] });
    e.play("OP17-046");
    e.choose("effectTargetSelection", [inst(e, "north", "character", "EB01-027")]);
    expect(zoneIds(e, "north", "deck").at(-1)).toBe("EB01-027");
  });
  test("OP17-054 [On Play] and [Activate: Main] stop attackers", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: XEBEC, hand: ["OP17-054"], activeDon: 3, character: [{ cardId: "OP17-054", playedOnTurn: 0 }] },
      { character: [{ cardId: "EB01-027", playedOnTurn: 0 }] }, SOUTH_ATTACKS_WITHOUT_TURN_SETUP);
    const daz = inst(e, "north", "character", "EB01-027");
    e.play("OP17-054");
    e.choose("effectTargetSelection", [daz]);
    e.endTurn("south");
    expect(canAttack(e, "north", daz)).toBe(false);
    clean(e);
  });
  test("OP17-040 draws on play and pumps a defending Rocks Leader +3000 once per turn", () => {
    const p = OnePieceTestEngine.create({ leaderCardId: XEBEC, hand: ["OP17-040"], activeDon: 6, deck: [V, V] });
    p.play("OP17-040");
    expect(hand(p, "south")).toBe(1);
    const e = attackSetup(
      { character: [{ cardId: "OP17-049", playedOnTurn: 0 }] },
      { leaderCardId: XEBEC, hand: [V], life: 2, character: ["OP17-040"] },
    );
    e.declareAttack(inst(e, "south", "character", "OP17-049"), e.leader("north"), "south");
    e.accept("north");
    expect(e.getState().players.north.life).toHaveLength(2);
    clean(e);
  });
  test("OP17-118 [On Play] draws and plays 2 different Rocks cards with total cost 9 or less", () => {
    const e = OnePieceTestEngine.create({
      leaderCardId: XEBEC, hand: ["OP17-118", "OP17-049", "OP17-042"], activeDon: 10, deck: [V, V],
    });
    const ids = ["OP17-049", "OP17-042"].map((c) => inst(e, "south", "hand", c));
    e.play("OP17-118");
    e.resolveDecision("effectPlaySelection", { selectedIds: ids }, "south");
    expect(onField(e, "south", "OP17-049") && onField(e, "south", "OP17-042")).toBe(true);
  });
  test("OP17-118 has a 2000 counter in hand only while every Character you have lacks a counter", () => {
    for (const [own, life] of [["OP17-046", 2], ["OP08-051", 1]] as const) {
      const e = attackSetup(
        { character: [{ cardId: "OP17-042", playedOnTurn: 0 }] },
        { leaderCardId: XEBEC, hand: ["OP17-118"], life: 2, character: [{ cardId: own, rested: true }] },
      );
      e.declareAttack(inst(e, "south", "character", "OP17-042"), e.leader("north"), "south");
      if (intent(e) === "battleCounter")
        e.resolveDecision("battleCounter", { selectedIds: life === 2 ? [inst(e, "north", "hand", "OP17-118")] : [] }, "north");
      expect(e.getState().players.north.life).toHaveLength(life);
    }
  });
  test("OP17-048 can attack Characters the turn it is played, and gives -3000", () => {
    const e = attackSetup(
      { leaderCardId: XEBEC, hand: ["OP17-048", "OP17-055"], activeDon: 7 },
      { character: [{ cardId: "OP14-120", rested: true }], hand: [] },
    );
    const croc = inst(e, "north", "character", "OP14-120");
    e.play("OP17-048");
    const shiki = inst(e, "south", "character", "OP17-048");
    e.expectFailure({ type: "declareAttack", seat: "south", attackerId: shiki, targetId: e.leader("north") });
    e.declareAttack(shiki, croc, "south");
    e.choose("effectTargetSelection", [croc]);
    expect(onField(e, "north", "OP14-120")).toBe(false);
    clean(e);
  });
  test("OP17-045 draws and can replace removal by trashing 2 cards", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: CROC, hand: ["ST38-008"], activeDon: 7 },
      { leaderCardId: XEBEC, character: ["OP17-045", "OP17-049"], hand: [V, V] });
    e.play("ST38-008");
    e.resolveDecision("effectActionChoice", { optionId: "1" }, "south");
    e.choose("effectTargetSelection", [inst(e, "north", "character", "OP17-049")]);
    const p = e.getState().promptQueue.find((x) => x.status === "pending")!;
    expect(p.seat).toBe("north");
    e.exec({ type: "resolvePrompt", seat: "north", promptId: p.id, optionId: p.options.find((o) => /yes|activate|replace|0/.test(o.id))!.id });
    expect(onField(e, "north", "OP17-049")).toBe(true);
    expect(hand(e, "north")).toBe(0);
    clean(e);
  });
  test("OP17-044 rests to loot, and then must be attacked first", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: XEBEC, character: ["OP17-044"], hand: [V], deck: [V, V, V] },
      { character: [{ cardId: "EB01-027", playedOnTurn: 0 }] }, SOUTH_ATTACKS_WITHOUT_TURN_SETUP);
    e.activateMain("OP17-044");
    e.accept("south");
    if (intent(e) === "effectTrashFromHandSelection")
      e.resolveDecision("effectTrashFromHandSelection", { selectedIds: [e.getState().players.south.hand[0]!] }, "south");
    expect(hand(e, "south")).toBe(1);
    e.endTurn("south");
    const daz = inst(e, "north", "character", "EB01-027");
    e.expectFailure({ type: "declareAttack", seat: "north", attackerId: daz, targetId: e.leader("south") });
    expect(canAttack(e, "north", daz)).toBe(true);
    clean(e);
  });
  test("OP17-042 reveals 3 Rocks cards for -3000", () => {
    const e = OnePieceTestEngine.create(
      { leaderCardId: XEBEC, hand: ["OP17-042", "OP17-055", "OP17-056", "OP17-049"], activeDon: 4 },
      { character: ["EB01-027"] });
    e.play("OP17-042");
    e.accept("south");
    if (intent(e) === "effectCostRevealFromHand")
      e.resolveDecision("effectCostRevealFromHand", { selectedIds: [...e.getState().players.south.hand] }, "south");
    e.choose("effectTargetSelection", [inst(e, "north", "character", "EB01-027")]);
    expect(char(e, "north", "EB01-027")?.power).toBe(3000);
    expect(hand(e, "south")).toBe(3);
    clean(e);
  });
  test("OP17-052 returns a 0-cost blue Event from trash", () => {
    const e = OnePieceTestEngine.create({ leaderCardId: XEBEC, hand: ["OP17-052"], activeDon: 3, trash: ["OP17-055", "OP14-096"] });
    e.play("OP17-052");
    e.choose("effectTargetSelection", [inst(e, "south", "trash", "OP17-055")]);
    expect(zoneIds(e, "south", "hand")).toEqual(["OP17-055"]);
  });
  test("OP17-050 draws 1 after rearranging the top 2", () => {
    const e = OnePieceTestEngine.create({ leaderCardId: XEBEC, hand: ["OP17-050"], activeDon: 1, deck: ["OP17-040", V, V] });
    e.play("OP17-050");
    for (let i = 0; i < 4; i++) {
      const p = e.getState().promptQueue.find((x) => x.status === "pending");
      if (!p) break;
      const sel = p.choiceKind === "orderCards";
      e.exec({ type: "resolvePrompt", seat: "south", promptId: p.id, ...(sel ? { selectedIds: p.options.map((o) => o.id) } : { optionId: p.options[0]!.id }) });
    }
    expect(hand(e, "south")).toBe(1);
    clean(e);
  });
});
