import { test, describe } from "node:test";
import assert from "node:assert/strict";
import Schema, { player, dealerSeat, WINDS } from "../lib/schema.js";
import { allWindTiles } from "./helpers.js";

function seat(schema, position, name) {
  schema.addPlayer(name, position);
  return schema;
}

describe("seating and host", () => {
  test("the first player to sit becomes host", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Nan", "Bob");
    seat(schema, "Ton", "Alice");
    assert.equal(schema.host, "Bob", "host is whoever sat first, not whoever holds Ton");
  });

  test("a seat cannot be taken twice, and one player cannot hold two seats", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    assert.throws(() => schema.addPlayer("Bob", "Ton"), /already taken/);
    assert.throws(() => schema.addPlayer("Alice", "Nan"), /already has a seat/);
    assert.throws(() => schema.addPlayer("Bob", "Middle"), /not a valid seat/);
  });

  test("removing the host hands the role to a remaining player", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    assert.equal(schema.host, "Alice");
    schema.removePlayer("Alice");
    assert.equal(schema.host, "Bob");
  });

  test("seatOf tolerates a spectator; playerWind still throws", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    assert.equal(schema.seatOf("Alice"), "Ton");
    assert.equal(schema.seatOf("nobody"), undefined);
    assert.throws(() => schema.playerWind("nobody"));
  });
});

describe("starting a game", () => {
  // Regression: `start()` dealt the 14th tile to the first *occupied* seat but
  // left `turn` at its "Ton" default. With Ton empty nobody could ever act.
  test("turn points at the dealer even when the Ton seat is empty", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Nan", "Bob");
    seat(schema, "Shaa", "Cara");
    schema.start();

    assert.equal(schema.turn, "Nan", "turn must name an occupied seat");
    assert.equal(schema.previousTurn, "Nan");
    assert.ok(schema[schema.turn], "the seat named by turn must exist");
    assert.equal(schema[schema.turn].up.length, 14, "the dealer holds the 14th tile");
  });

  // Found by a flaky run of the suite. Where dealing stops in the wall depends on
  // the dice roll, and one wall access lacked the bounds wrap every other one
  // had, so certain rolls crashed the deal outright. Deal many times so the rare
  // roll is actually hit rather than waiting to meet it in a real game.
  test("dealing survives every dice roll", () => {
    for (let seats = 2; seats <= 4; seats++) {
      for (let attempt = 0; attempt < 300; attempt++) {
        const schema = new Schema({ name: "r" });
        ["Ton", "Nan", "Shaa", "Pei"]
          .slice(0, seats)
          .forEach((position, i) => seat(schema, position, `P${i}`));

        schema.start();

        const dealt = schema.seatedPlayers();
        assert.equal(dealt.length, seats);
        assert.ok(
          dealt.every((p) => p.up.every((t) => typeof t === "number")),
          `roll ${schema.roll} dealt a missing tile to a ${seats}-player table`,
        );
        assert.equal(schema[schema.turn].up.length, 14);
      }
    }
  });

  test("every seated player is dealt in", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    seat(schema, "Shaa", "Cara");
    schema.start();

    assert.equal(schema.Ton.up.length, 14);
    assert.equal(schema.Nan.up.length, 13);
    assert.equal(schema.Shaa.up.length, 13);
    assert.equal(schema.Pei, undefined);
    assert.ok(schema.wildcard, "a wildcard is chosen from the indicator");
  });
});

describe("who is the dealer", () => {
  // 庄家 is the first occupied seat in turn order, and the search starts at 东 --
  // so a spectator reserving that empty chair mid-hand walked straight into being
  // dealer of a game they are not playing.
  // An all-wind deck and a wildcard nobody can hold, so both tables below score
  // identically whatever the dice did -- the only difference between them is the
  // reserved chair.
  function twoPlayerTable({ lateArrival = false } = {}) {
    const schema = new Schema({ name: "r", tiles: allWindTiles() });
    seat(schema, "Nan", "Bob");
    seat(schema, "Shaa", "Cara");
    schema.start();
    schema.wildcard = { suit: "dragon", value: "Haku" };
    if (lateArrival) schema.addPlayer("Late", "Ton"); // the empty 东 chair, mid-hand
    return schema;
  }

  const tableWithLateArrival = () => twoPlayerTable({ lateArrival: true });

  test("a chair reserved mid-hand does not take the deal", () => {
    const schema = tableWithLateArrival();
    assert.equal(schema.Ton.waiting, true, "the newcomer is only reserving");
    assert.equal(dealerSeat(schema), "Nan", "the deal stays with the hand being played");
  });

  test("黄庄 pays the dealer, not the chair reserved mid-hand", () => {
    const schema = tableWithLateArrival();
    schema.washOut();

    assert.equal(schema.turn, "Nan", "the dealer takes the default win");
    assert.equal(schema.scores.Bob, 2, "and collects from the one other player");
    assert.equal(schema.scores.Cara, -2);
    assert.equal(
      schema.scores.Late,
      undefined,
      "a seat holding no tiles is neither paid nor charged",
    );
  });

  // The dealer's base doubling is read off `dealerSeat` twice -- once for the
  // winner, once for the loser. Pointed at a reserved chair it matched neither,
  // since that seat is skipped in the payment loop, so the doubling simply went
  // missing from every hand played after somebody sat down.
  test("a mid-hand arrival changes nothing about how the hand scores", () => {
    const withArrival = tableWithLateArrival();
    const alone = twoPlayerTable();

    for (const winner of ["Nan", "Shaa"]) {
      assert.equal(
        withArrival.computeRoundScore(winner).calcLoserScore(false, false, 0),
        alone.computeRoundScore(winner).calcLoserScore(false, false, 0),
        `${winner} winning scores the same either way`,
      );
    }
  });
});

describe("concealed views", () => {
  test("a seated player sees their own hand and nobody else's", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    schema.start();

    const view = Schema.concealed(schema, "Alice");
    assert.ok(view.Ton.up.every((t) => view.tiles[t] !== null), "own tiles visible");
    assert.ok(view.Nan.up.every((t) => view.tiles[t] === null), "opponent tiles hidden");
  });

  // Regression: concealed() used the throwing playerWind, so building a view for
  // a spectator blew up instead of simply revealing nothing.
  test("a spectator gets a view with no hands revealed", () => {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    schema.start();

    const view = Schema.concealed(schema, "watcher");
    assert.ok(view.Ton.up.every((t) => view.tiles[t] === null));
    assert.ok(view.Nan.up.every((t) => view.tiles[t] === null));
  });
});

describe("next game", () => {
  test("carries the host and the running scores", () => {
    const first = new Schema({ name: "r" });
    seat(first, "Ton", "Alice");
    seat(first, "Nan", "Bob");
    first.scores = { Alice: 30, Bob: -30 };
    first.started = true;
    first.completed = true;
    first.turn = "Nan";

    const next = Schema.nextGame(first, first);
    assert.equal(next.host, "Alice", "the host keeps running the table");
    assert.deepEqual(next.scores, { Alice: 30, Bob: -30 });
    assert.equal(next.started, false);
    assert.ok(next.seatedPlayers().every((p) => p.ready === false), "nobody is pre-readied");
  });

  test("the dealer keeps the deal after winning", () => {
    const first = new Schema({ name: "r" });
    seat(first, "Ton", "Alice");
    seat(first, "Nan", "Bob");
    first.started = true;
    first.completed = true;
    first.turn = "Ton"; // the dealer won

    const next = Schema.nextGame(first, first);
    assert.equal(next.Ton.name, "Alice", "seats do not rotate when the dealer wins");
  });

  // Seats no longer rotate every hand -- players keep their chairs and the deal
  // is a marker that moves round the table. A four-seat table, dealt from Ton.
  function fullTable() {
    const schema = new Schema({ name: "r" });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    seat(schema, "Shaa", "Cara");
    seat(schema, "Pei", "Dora");
    return schema;
  }

  // Finish a hand as a non-dealer win, so the deal is due to pass on.
  function nonDealerWin(schema) {
    schema.started = true;
    schema.completed = true;
    const dealer = dealerSeat(schema);
    schema.turn = WINDS.find((position) => schema[position] && position !== dealer);
    return schema;
  }

  test("a non-dealer win passes the deal on but leaves the seats put", () => {
    const first = nonDealerWin(fullTable());

    const next = Schema.nextGame(first, first);
    assert.equal(dealerSeat(next), "Nan", "the deal moves one seat round the table");
    assert.equal(next.Ton.name, "Alice", "every player keeps the chair they sat in");
    assert.equal(next.Nan.name, "Bob");
    assert.equal(next.Shaa.name, "Cara");
    assert.equal(next.Pei.name, "Dora");
  });

  test("the prevailing wind turns over after a full lap of the deal", () => {
    let schema = fullTable();
    assert.equal(schema.wind, "Ton");

    // Four non-dealer hands walk the deal Ton -> Nan -> Shaa -> Pei -> Ton.
    for (let hand = 0; hand < 3; hand++) {
      schema = Schema.nextGame(nonDealerWin(schema), schema);
      assert.equal(schema.wind, "Ton", "the wind holds until the lap is complete");
    }
    schema = Schema.nextGame(nonDealerWin(schema), schema);
    assert.equal(schema.wind, "Nan", "one full lap turns the prevailing wind over");
    assert.equal(dealerSeat(schema), "Ton", "and the deal is back where it started");
  });

  test("the seats reshuffle after two full laps, keeping the same players", () => {
    let schema = fullTable();

    // Seven passes: the deal has gone round not-quite twice, so nothing has
    // reshuffled yet and the chairs are still in their original order.
    for (let hand = 0; hand < 7; hand++) {
      schema = Schema.nextGame(nonDealerWin(schema), schema);
    }
    assert.equal(schema.Ton.name, "Alice", "no reshuffle before two full laps are up");
    assert.equal(schema.Nan.name, "Bob");
    assert.equal(schema.Shaa.name, "Cara");
    assert.equal(schema.Pei.name, "Dora");

    // The eighth pass completes the second lap and reshuffles the occupants.
    schema = Schema.nextGame(nonDealerWin(schema), schema);
    assert.equal(schema.dealerRotations, 0, "the lap clock resets at the reshuffle");
    assert.deepEqual(
      WINDS.map((position) => schema[position].name).sort(),
      ["Alice", "Bob", "Cara", "Dora"],
      "the same four players are still at the table, only their chairs may have moved",
    );
  });
});

describe("dealer scoring by seat", () => {
  // Regression: the dealer (庄家) doubles the base point, but scoring identified
  // the dealer by the hardcoded "Ton" seat while the rest of the code treats the
  // dealer as the first *occupied* seat. Players pick their own seats now, so Ton
  // is often empty -- and whenever the dealer sat elsewhere the double vanished.

  // A win of four chows and a pair, across all three suits and including
  // terminals: no hand bonus applies (not pongpong, not one-suit, not all-jiang,
  // not seven-pairs), so the base point and its dealer doubling are all that move.
  function deckWithPlainWin() {
    const tiles = [
      { suit: "Pin", value: 1 }, { suit: "Pin", value: 2 }, { suit: "Pin", value: 3 },
      { suit: "Pin", value: 4 }, { suit: "Pin", value: 5 }, { suit: "Pin", value: 6 },
      { suit: "Sou", value: 7 }, { suit: "Sou", value: 8 }, { suit: "Sou", value: 9 },
      { suit: "Man", value: 1 }, { suit: "Man", value: 2 }, { suit: "Man", value: 3 },
      { suit: "Man", value: 9 }, { suit: "Man", value: 9 },
    ];
    while (tiles.length < 136) tiles.push({ suit: "wind", value: "Pei" });
    return tiles;
  }
  const WIN_HAND = Array.from({ length: 14 }, (_, i) => i);
  // A wildcard absent from that hand, so 无癞子 doubles every payment identically
  // and drops out of any comparison.
  const WILDCARD = { suit: "dragon", value: "Haku" };

  test("the dealer-winner's double follows the dealer's seat, not the Ton chair", () => {
    // Dealer sitting in Ton -- the case the old hardcoded check happened to get right.
    const inTon = new Schema({ tiles: deckWithPlainWin(), wildcard: WILDCARD });
    inTon.Ton = { ...player("Alice"), up: [...WIN_HAND] };
    inTon.Nan = { ...player("Bob") };
    inTon.Shaa = { ...player("Cara") };
    inTon.source = "discard";
    inTon.turn = "Ton";
    inTon.previousTurn = "Nan"; // Bob fed the winning tile
    inTon.updateScores("Ton");

    // Same players and hands, shifted one seat on so the dealer sits in Nan with
    // Ton empty. The scores must come out identical -- the double is the dealer's,
    // not the chair's.
    const offTon = new Schema({ tiles: deckWithPlainWin(), wildcard: WILDCARD });
    offTon.Nan = { ...player("Alice"), up: [...WIN_HAND] };
    offTon.Shaa = { ...player("Bob") };
    offTon.Pei = { ...player("Cara") };
    offTon.source = "discard";
    offTon.turn = "Nan";
    offTon.previousTurn = "Shaa"; // Bob fed the winning tile
    offTon.updateScores("Nan");

    assert.deepEqual(offTon.scores, inTon.scores, "dealer double must not depend on the Ton seat");
    assert.ok(inTon.scores.Alice > 0, "the dealer collects");
    assert.ok(inTon.scores.Bob < inTon.scores.Cara, "the discarder pays more than the idle seat");
  });

  test("a dealer who loses pays the doubled base wherever they sit", () => {
    // Ton empty, so Nan is the dealer -- and here a losing seat. A self-draw makes
    // every other seat pay as the "discarder", so the only thing separating the
    // dealer-loser from the plain loser is the dealer double itself.
    const schema = new Schema({ tiles: deckWithPlainWin(), wildcard: WILDCARD });
    schema.Nan = { ...player("Alice") };                     // dealer, loser
    schema.Shaa = { ...player("Cara"), up: [...WIN_HAND] };  // winner (self-draw)
    schema.Pei = { ...player("Dora") };                      // non-dealer, loser
    schema.source = "front";
    schema.turn = "Shaa";
    schema.previousTurn = "Shaa";
    schema.updateScores("Shaa");

    assert.ok(
      schema.scores.Alice < schema.scores.Dora,
      "the dealer pays more than a non-dealer, even seated off Ton",
    );
  });
});

describe("winning hands", () => {
  test("an all-winds hand wins", () => {
    const schema = new Schema({ name: "r", tiles: allWindTiles() });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    schema.start();
    assert.equal(Schema.winningHand(schema, schema[schema.turn]), true);
  });

  test("a plain 13-tile hand is not a win", () => {
    const schema = new Schema({ name: "r", tiles: allWindTiles() });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    schema.start();
    // 13 tiles is 13 % 3 === 1, never a winning shape.
    assert.equal(Schema.winningHand(schema, schema.Nan), false);
  });

  // 全风 and 全将 are won on composition, with no four-melds-and-a-pair needed:
  // see the note in `winningHand`. Asserted rather than left to the comment,
  // because the code reads like a missing shape check and has been reported as
  // one -- anybody tightening it will land here first.
  describe("hands that win on what they are made of", () => {
    const T = (suit, value) => ({ suit, value });
    const W = (value) => ({ suit: "wind", value });

    // A hand of `tiles` and nothing laid down, against a wildcard it does not hold.
    const holding = (tiles, wildcard) =>
      Schema.winningHand(new Schema({ tiles, wildcard }), {
        name: "p",
        up: tiles.map((_, i) => i),
        down: [],
        discarded: [],
        exposedWildcards: [],
      });

    test("all 将 wins in an arrangement that melds into nothing", () => {
      assert.equal(
        holding(
          [
            T("Pin", 2), T("Pin", 2), T("Pin", 2),
            T("Pin", 5), T("Pin", 5), T("Pin", 5),
            T("Pin", 8), T("Pin", 8), T("Pin", 8),
            // Five tiles that form no meld and no pair between them.
            T("Sou", 2), T("Sou", 5), T("Sou", 8), T("Man", 2), T("Man", 5),
          ],
          T("Man", 9),
        ),
        true,
        "fourteen 2/5/8 tiles are out however they sit",
      );
    });

    test("all winds wins without a pair to its name", () => {
      assert.equal(
        holding(
          [
            W("Ton"), W("Ton"), W("Ton"),
            W("Nan"), W("Nan"), W("Nan"),
            W("Shaa"), W("Shaa"), W("Shaa"),
            W("Pei"), W("Pei"), W("Pei"),
            // Four triplets and two tiles that are not a pair.
            W("Ton"), W("Nan"),
          ],
          T("Man", 9),
        ),
        true,
      );
    });

    test("but ordinary tiles in that state still lose", () => {
      assert.equal(
        holding(
          [
            T("Pin", 1), T("Pin", 1), T("Pin", 1),
            T("Pin", 3), T("Pin", 3), T("Pin", 3),
            T("Pin", 4), T("Pin", 4), T("Pin", 4),
            T("Sou", 1), T("Sou", 4), T("Sou", 7), T("Man", 1), T("Man", 3),
          ],
          T("dragon", "Chun"),
        ),
        false,
        "the shape check is skipped for 全风/全将 only, not generally",
      );
    });
  });
});

describe("claiming a run", () => {
  // Taking a discard as a 吃 belongs to the player in turn, but going out on the
  // run it completes does not -- a Win outranks every other vote, whoever casts
  // it. The client leans on that: it arms the claim clock for a run that wins
  // from any seat, and only offers the plain 吃 to the seat in turn. If this ever
  // starts requiring the turn, that clock stops arming and the seat holding the
  // winning hand answers `ignore` on its own, throwing the win away in silence.
  test("a seat that is not in turn may still chow", () => {
    // Three 1-Pin, three 2-Pin, three 3-Pin, then plain filler, so whoever holds
    // the 2 and 3 can take a 1 off the table.
    const tiles = [];
    for (let i = 0; i < 3; ++i) tiles.push({ suit: "Pin", value: 1 });
    for (let i = 0; i < 3; ++i) tiles.push({ suit: "Pin", value: 2 });
    for (let i = 0; i < 3; ++i) tiles.push({ suit: "Pin", value: 3 });
    while (tiles.length < 136) tiles.push({ suit: "Man", value: 9 });

    const schema = new Schema({ name: "r", tiles });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    seat(schema, "Shaa", "Cass");
    schema.started = true;

    // Ton has discarded a 1-Pin. The turn has passed to Nan, so Shaa is the seat
    // that is emphatically not in turn.
    schema.Ton = { ...schema.Ton, up: [], down: [], discarded: [0] };
    schema.Shaa = { ...schema.Shaa, up: [3, 6], down: [], discarded: [] };
    schema.previousTurn = "Ton";
    schema.turn = "Nan";
    schema.discarded = 0;

    const message = schema.chow("Shaa", [3, 6]);

    assert.equal(message.subject, "take");
    assert.deepEqual(schema.Shaa.down, [[3, 6, 0]], "the run is melded");
    assert.equal(schema.turn, "Shaa", "and the turn follows the claim");
  });

  // Holding two or more wildcards, a regular 胡 has to be earned: declare them,
  // be one suit throughout, or owe nobody a tile. That last one is 门清, and
  // taking a tile off the table is exactly what it means not to be 门清 -- so a
  // concealed hand may not reach for the discard as its pair either.
  //
  // Held, not leaned on: the triplet below is three real 南 with nothing standing
  // in for anything, and it is refused all the same.
  test("two wildcards in hand cannot claim a discard as their pair", () => {
    const tiles = [];
    const put = (list) => list.map((t) => (tiles.push(t), tiles.length - 1));
    const schema = new Schema({ name: "r", tiles, walls: [] });

    const hand = put([
      { suit: "wind", value: "Nan" }, { suit: "wind", value: "Nan" }, { suit: "wind", value: "Nan" },
      { suit: "Man", value: 1 }, { suit: "Man", value: 2 }, { suit: "Man", value: 3 },
      { suit: "Man", value: 7 }, { suit: "Man", value: 8 }, { suit: "Man", value: 9 },
      { suit: "Sou", value: 5 },
    ]);
    const [discard] = put([{ suit: "Sou", value: 5 }]);

    schema.Nan = { name: "B", up: hand, down: [], discarded: [], ready: false, exposedWildcards: [] };
    schema.wildcard = { suit: "wind", value: "Nan" };

    const claiming = { ...schema.Nan, up: [...hand, discard] };
    assert.equal(
      Schema.winningHand(schema, claiming, discard),
      false,
      "a concealed hand is not 门清 while it is taking somebody's discard",
    );

    // Self-drawn, the same shape wins: nothing was taken, so 门清 stands.
    assert.equal(
      Schema.winningHand(schema, claiming),
      true,
      "and the identical hand is fine when nobody helped build it",
    );
  });

  test("no kong once the hand is down to its last lap", () => {
    const schema = new Schema({ name: "r", tiles: allWindTiles() });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    schema.start();

    assert.equal(schema.finalRound(), false, "a full wall is not the last lap");
    assert.doesNotThrow(() => schema.assertKongAllowed(), "and kongs are fine there");

    // Run the wall down past the threshold: the dead wall plus one tile a seat.
    schema.walls = [[[0, 1], [2, 3]], [], [], []];
    assert.equal(schema.finalRound(), true);

    // Every kong replaces from the back of the wall, so every kind is refused --
    // and refused before its own checks, so the reason given is the real one
    // rather than whichever precondition happened to fail next.
    assert.throws(() => schema.concealedKong("Alice", 0), /last lap/);
    assert.throws(() => schema.augmentedKong("Alice", 0), /last lap/);
    assert.throws(() => schema.exposedKong("Nan"), /last lap/);
  });

  test("but nobody may pick up their own discard", () => {
    const schema = new Schema({ name: "r", tiles: allWindTiles() });
    seat(schema, "Ton", "Alice");
    seat(schema, "Nan", "Bob");
    schema.started = true;
    schema.previousTurn = "Ton";
    schema.turn = "Nan";
    schema.discarded = 0;

    assert.throws(() => schema.chow("Ton", [1, 2]), /your own discard/);
  });
});
