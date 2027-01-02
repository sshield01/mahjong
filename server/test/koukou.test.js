// 口口翻, the second ruleset. Everything here is about where it differs from
// 老武汉; that the classic rules still behave as they always did is the job of
// the rest of the suite, which runs unchanged because `classic` is the default.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import Schema from "../lib/schema.js";
import {
  rulesFor,
  countFan,
  hasOpened,
  specialTiles,
  MINIMUM_FAN,
  CAP_FAN,
} from "../lib/rules.js";

const T = (suit, value) => ({ suit, value });

// A two-seat table whose tiles are whatever the test names. `down` melds are
// given as arrays of tiles; a trailing "exposed"/"concealed" string is kept.
function table(rules) {
  const tiles = [];
  const put = (list) =>
    list.map((t) => {
      if (typeof t === "string") return t;
      tiles.push(t);
      return tiles.length - 1;
    });
  const schema = new Schema({ name: "r", tiles, walls: [], rules });
  const seat = (position, name, { up = [], down = [] } = {}) => {
    schema[position] = {
      name,
      up: put(up),
      down: down.map(put),
      discarded: [],
      ready: false,
      exposedWildcards: [],
      waiting: false,
    };
    return schema[position];
  };
  return { schema, seat };
}

// Four melds and a pair, with three of them laid down -- two 碰 and a 明杠 --
// so the hand is opened and comfortably past 起胡.
const openedWin = (rules) => {
  const { schema, seat } = table(rules);
  seat("Ton", "W", {
    up: [T("Sou", 6), T("Sou", 6), T("Sou", 6), T("Man", 5), T("Man", 5)],
    down: [
      [T("Pin", 1), T("Pin", 1), T("Pin", 1)],
      [T("Pin", 3), T("Pin", 3), T("Pin", 3)],
      [T("Sou", 4), T("Sou", 4), T("Sou", 4), T("Sou", 4), "exposed"],
    ],
  });
  seat("Nan", "L", { up: [] });
  schema.started = true;
  schema.turn = "Ton";
  schema.previousTurn = "Nan";
  schema.dealer = "Ton";
  schema.source = "front";
  return schema;
};

// The same shape with nothing laid down at all.
const concealedWin = (rules) => {
  const { schema, seat } = table(rules);
  seat("Ton", "W", {
    up: [
      T("Pin", 1), T("Pin", 1), T("Pin", 1),
      T("Pin", 3), T("Pin", 3), T("Pin", 3),
      T("Sou", 4), T("Sou", 4), T("Sou", 4),
      T("Sou", 6), T("Sou", 6), T("Sou", 6),
      T("Man", 5), T("Man", 5),
    ],
  });
  seat("Nan", "L", { up: [] });
  schema.started = true;
  schema.turn = "Ton";
  schema.previousTurn = "Nan";
  schema.dealer = "Ton";
  schema.source = "front";
  return schema;
};

// One 吃 down and runs in hand: a winning shape worth very little.
const cheapWin = (rules) => {
  const { schema, seat } = table(rules);
  seat("Ton", "W", {
    up: [
      T("Sou", 4), T("Sou", 5), T("Sou", 6),
      T("Sou", 7), T("Sou", 8), T("Sou", 9),
      T("Man", 2), T("Man", 3), T("Man", 4),
      T("Man", 5), T("Man", 5),
    ],
    down: [[T("Pin", 1), T("Pin", 2), T("Pin", 3)]],
  });
  seat("Nan", "L", { up: [] });
  schema.started = true;
  schema.turn = "Ton";
  schema.previousTurn = "Nan";
  schema.dealer = "Ton";
  schema.source = "front";
  return schema;
};

describe("choosing a ruleset", () => {
  test("classic is what a room gets when it says nothing", () => {
    assert.equal(new Schema({}).rules, "classic");
    assert.equal(rulesFor(new Schema({})).name, "老武汉");
    assert.equal(rulesFor(new Schema({ rules: "koukou" })).name, "口口翻");
    // A room saved before rulesets existed deserves the rules it was played by.
    assert.equal(rulesFor({}).name, "老武汉");
    assert.equal(rulesFor(undefined).name, "老武汉");
    assert.equal(rulesFor({ rules: "nonsense" }).name, "老武汉");
  });

  test("a table does not change rules between hands", () => {
    const schema = openedWin("koukou");
    schema.completed = true;
    assert.equal(Schema.nextGame(schema, schema).rules, "koukou");
  });
});

describe("开口: you must have opened to win", () => {
  test("a concealed hand cannot be declared", () => {
    assert.equal(
      Schema.winningHand(concealedWin("koukou"), concealedWin("koukou").Ton),
      false,
      "nothing was ever claimed, so there is no 开口",
    );
  });

  test("the same hand is a fine win under 老武汉", () => {
    const schema = concealedWin("classic");
    assert.equal(Schema.winningHand(schema, schema.Ton), true);
  });

  test("a 碰 opens, a 暗杠 does not", () => {
    const { schema, seat } = table("koukou");
    const concealedKong = seat("Ton", "K", {
      up: [],
      down: [[T("Pin", 1), T("Pin", 1), T("Pin", 1), T("Pin", 1), "concealed"]],
    });
    assert.equal(hasOpened(concealedKong), false, "a kong nobody supplied");

    const { seat: seat2 } = table("koukou");
    const ponged = seat2("Ton", "P", {
      up: [],
      down: [[T("Pin", 1), T("Pin", 1), T("Pin", 1)]],
    });
    assert.equal(hasOpened(ponged), true);
  });

  test("the pair claimed to win on is not an opening", () => {
    const { seat } = table("koukou");
    const eyesOnly = seat("Ton", "E", {
      up: [],
      down: [[T("Man", 5), T("Man", 5)]],
    });
    assert.equal(hasOpened(eyesOnly), false, "two tiles are not a meld");
  });
});

describe("起胡: six 番 before you may go out", () => {
  test("a cheap hand is refused", () => {
    const schema = cheapWin("koukou");
    const fan = countFan(schema, schema.Ton, Schema.handShape(schema, schema.Ton));
    assert.ok(fan < MINIMUM_FAN, `this hand is only worth ${fan}番`);
    assert.equal(Schema.winningHand(schema, schema.Ton), false);
  });

  test("the same hand wins under 老武汉, which has no threshold", () => {
    const schema = cheapWin("classic");
    assert.equal(Schema.winningHand(schema, schema.Ton), true);
  });

  test("an opened hand worth enough is allowed", () => {
    const schema = openedWin("koukou");
    const fan = countFan(schema, schema.Ton, Schema.handShape(schema, schema.Ton));
    assert.ok(fan >= MINIMUM_FAN, `worth ${fan}番`);
    assert.equal(Schema.winningHand(schema, schema.Ton), true);
  });
});

describe("counting 番", () => {
  test("melds, 硬刻 and the hand itself all pay", () => {
    const schema = openedWin("koukou");
    const shape = Schema.handShape(schema, schema.Ton);
    // 胡牌 1 + 碰 1 + 碰 1 + 明杠 2 + 硬刻 1 (the 6索 in hand) + 碰碰胡 2
    assert.equal(countFan(schema, schema.Ton, shape), 8);
  });

  test("a triplet already laid down is not also a 硬刻", () => {
    const schema = openedWin("koukou");
    // Three 碰/杠 are down and exactly one triplet is in hand, so if laid-down
    // melds were counted twice this would come out higher.
    const shape = Schema.handShape(schema, schema.Ton);
    const withoutHand = { ...schema.Ton, up: [] };
    assert.equal(
      countFan(schema, schema.Ton, shape) - countFan(schema, withoutHand, shape),
      1,
      "the hand contributes exactly its one 硬刻",
    );
  });

  test("the breakdown is itemised in 番", () => {
    const schema = openedWin("koukou");
    const { lines } = schema.computeRoundScore("Ton");
    const labels = lines.map((l) => l.label);
    assert.ok(labels.includes("胡"));
    assert.ok(labels.includes("明杠"));
    assert.ok(labels.includes("硬刻"));
    assert.ok(labels.includes("碰碰胡"));
    assert.ok(
      lines.every((l) => /番|\(/.test(l.value)),
      "every line is priced in 番",
    );
    assert.ok(!labels.includes("门清"), "门清 is not a hand here");
    assert.ok(!labels.includes("七对"), "nor 七对");
  });
});

// 皮子 is a copy of the tile that was flipped to find the 癞子; 红中 is 红中.
// Both are 默认为杠 -- credited without needing four of them -- and the sources
// price that at one 番 each, listed apart from the two a real kong is worth.
describe("皮子 and 红中", () => {
  // The flipped tile is 1筒, so the 癞子 is 2筒 and 皮子 are the other 1筒.
  const withIndicator = (hand, indicatorTile = T("Pin", 1)) => {
    const { schema, seat } = table("koukou");
    const tiles = [];
    const put = (list) =>
      list.map((t) => {
        if (typeof t === "string") return t;
        tiles.push(t);
        return tiles.length - 1;
      });
    seat("Ton", "W", {
      up: hand,
      down: [
        [T("Sou", 4), T("Sou", 4), T("Sou", 4)],
        [T("Sou", 6), T("Sou", 6), T("Sou", 6)],
      ],
    });
    seat("Nan", "L", { up: [] });
    // Put the flipped tile in the deck and point `indicator` at it, exactly as
    // `start()` does.
    schema.tiles.push(indicatorTile);
    schema.indicator = schema.tiles.length - 1;
    schema.wildcard = T("Pin", 2);
    schema.started = true;
    schema.turn = "Ton";
    schema.previousTurn = "Nan";
    schema.dealer = "Ton";
    schema.source = "front";
    return schema;
  };

  const fanOf = (schema) =>
    countFan(schema, schema.Ton, Schema.handShape(schema, schema.Ton));

  // Counting, asked of `specialTiles` directly. Comparing whole hands is the
  // wrong instrument for this: an earlier version added a tile to one hand and
  // took the difference, which changed `up` to a length that is not a winning
  // shape at all, so the hand quietly lost 碰碰胡 and the delta came out
  // negative.
  test("counts copies of the flipped tile, and 红中", () => {
    const schema = withIndicator([
      T("Pin", 1), T("Pin", 1), T("dragon", "Chun"), T("Man", 5), T("Man", 5),
    ]);
    assert.deepEqual(specialTiles(schema, schema.Ton), { pi: 2, zhong: 1 });
  });

  test("a 癞子 is not also counted as 红中", () => {
    // 北 flipped makes the 癞子 红中: 中 follows 北 in the honour cycle.
    const schema = withIndicator([T("dragon", "Chun"), T("Man", 5), T("Man", 5)]);
    schema.wildcard = T("dragon", "Chun");
    assert.deepEqual(
      specialTiles(schema, schema.Ton),
      { pi: 0, zhong: 0 },
      "on this table it is a wildcard, and wildcards are scored as wildcards",
    );
  });

  test("a flipped 红中 makes its copies 皮子, counted once each", () => {
    const schema = withIndicator(
      [T("dragon", "Chun"), T("dragon", "Chun"), T("Man", 5), T("Man", 5)],
      T("dragon", "Chun"),
    );
    assert.deepEqual(
      specialTiles(schema, schema.Ton),
      { pi: 2, zhong: 0 },
      "皮 first, so neither tile is paid for twice",
    );
  });

  // And that the count reaches the score. Both hands are a triplet plus the
  // eyes, so they are the same shape and the same 硬刻 -- the only difference
  // is which three tiles the triplet is made of.
  test("three 皮子 are worth three 番 more than three ordinary tiles", () => {
    const special = withIndicator([
      T("Pin", 1), T("Pin", 1), T("Pin", 1), T("Man", 5), T("Man", 5),
    ]);
    const ordinary = withIndicator([
      T("Sou", 9), T("Sou", 9), T("Sou", 9), T("Man", 5), T("Man", 5),
    ]);
    assert.equal(Schema.winsByShape(special, special.Ton), true, "sanity: both win");
    assert.equal(Schema.winsByShape(ordinary, ordinary.Ton), true);
    assert.equal(fanOf(special) - fanOf(ordinary), 3);

    const labels = special.computeRoundScore("Ton").lines.map((l) => l.label);
    assert.equal(labels.filter((l) => l === "皮子").length, 3, "itemised one by one");
  });

  test("and three 红中 likewise", () => {
    const special = withIndicator([
      T("dragon", "Chun"), T("dragon", "Chun"), T("dragon", "Chun"),
      T("Man", 5), T("Man", 5),
    ]);
    const ordinary = withIndicator([
      T("Sou", 9), T("Sou", 9), T("Sou", 9), T("Man", 5), T("Man", 5),
    ]);
    assert.equal(fanOf(special) - fanOf(ordinary), 3);
    const labels = special.computeRoundScore("Ton").lines.map((l) => l.label);
    assert.equal(labels.filter((l) => l === "红中").length, 3);
  });
});

describe("paying out", () => {
  test("a loser pays two to the power of the 番", () => {
    const schema = openedWin("koukou");
    schema.source = "discard";
    const { calcLoserScore } = schema.computeRoundScore("Ton");
    // 8番 for the hand, +1 for the dealer winning it.
    assert.equal(calcLoserScore(false, false, 0), Math.pow(2, 9));
  });

  test("点炮 costs the seat that fed it one more 番 than the rest", () => {
    const schema = openedWin("koukou");
    schema.source = "discard";
    const { calcLoserScore } = schema.computeRoundScore("Ton");
    const fed = calcLoserScore(false, true, 0);
    const bystander = calcLoserScore(false, false, 0);
    assert.equal(fed, bystander * 2, "one more 番 is one more doubling");
  });

  // Nobody fed a self-drawn tile, so everybody is charged as though they had.
  // Asserted through `updateScores` rather than by calling `calcLoserScore`
  // with made-up arguments: it is `updateScores` that decides who counts as
  // having fed the tile, and on 自摸 its answer is everyone.
  test("自摸 charges every other seat, not none of them", () => {
    const fourUp = () => {
      const schema = openedWin("koukou");
      for (const [wind, name] of [["Shaa", "X"], ["Pei", "Y"]]) {
        schema[wind] = {
          name, up: [], down: [], discarded: [],
          ready: false, exposedWildcards: [], waiting: false,
        };
      }
      return schema;
    };

    const drawn = fourUp();
    drawn.source = "front"; // 自摸
    const selfDraw = drawn.updateScores("Ton");

    assert.equal(selfDraw.losers.length, 3, "all three pay");
    const paid = selfDraw.losers.map((l) => l.rawScore);
    assert.ok(
      paid.every((p) => p === paid[0]),
      "and each of them the same, there being no discarder among them",
    );
    assert.deepEqual(
      selfDraw.losers.map((l) => l.reasons.join()),
      ["被自摸", "被自摸", "被自摸"],
      "which is what 被自摸 on every row means",
    );

    // The same hand taken off a discard: only the seat that threw it pays the
    // extra, so the table's total is lower than when it was self-drawn.
    const fed = fourUp();
    fed.source = "discard";
    const discarded = fed.updateScores("Ton");

    assert.ok(
      selfDraw.winnerTotal > discarded.winnerTotal,
      `自摸 should collect more in total (${selfDraw.winnerTotal} vs ${discarded.winnerTotal})`,
    );
  });

  // The scoreboard prints the raw figure beside the payment only when they
  // differ, which is its way of showing a hand that out-scored the cap. That
  // used to be written as `rawScore > 30` -- the 老武汉 cap by hand -- so under
  // 口口翻 it printed on nearly every hand, including "-1024 (1024)" where
  // nothing had been capped at all.
  test("the raw figure differs from the payment only when the cap bit", () => {
    const capped = openedWin("koukou");
    const { losers } = capped.updateScores("Ton");
    assert.equal(
      losers[0].rawScore,
      losers[0].payment,
      "口口翻 applies 封顶 inside the 番 count, so nothing is clipped afterwards",
    );

    // 老武汉 caps a big hand at 30 and keeps the raw score to show for it.
    const classic = openedWin("classic");
    const big = classic.updateScores("Ton");
    assert.ok(
      big.losers[0].rawScore > big.losers[0].payment,
      "which is the case the display is for",
    );
    assert.equal(big.losers[0].payment, 30);
  });

  test("封顶 stops at ten 番", () => {
    const schema = openedWin("koukou");
    const { calcLoserScore } = schema.computeRoundScore("Ton");
    // Enough kongs on the loser's side to run far past the cap.
    assert.equal(calcLoserScore(true, true, 8), Math.pow(2, CAP_FAN));
    schema.updateScores("Ton");
    assert.ok(
      Math.abs(schema.scores.L) <= Math.pow(2, CAP_FAN),
      "and the payment honours it",
    );
  });
});

describe("七对 and 门清 are not hands here", () => {
  const sevenPairs = (rules) => {
    const { schema, seat } = table(rules);
    seat("Ton", "W", {
      up: [
        T("Pin", 1), T("Pin", 1), T("Pin", 2), T("Pin", 2),
        T("Pin", 3), T("Pin", 3), T("Pin", 4), T("Pin", 4),
        T("Sou", 7), T("Sou", 7), T("Sou", 9), T("Sou", 9),
        T("Man", 6), T("Man", 6),
      ],
    });
    seat("Nan", "L", { up: [] });
    schema.started = true;
    schema.turn = "Ton";
    schema.previousTurn = "Nan";
    schema.dealer = "Ton";
    schema.source = "front";
    return schema;
  };

  test("七对 wins under 老武汉", () => {
    const schema = sevenPairs("classic");
    assert.equal(Schema.winningHand(schema, schema.Ton), true);
  });

  // Asserted against `winsByShape` rather than `winningHand`, which is the only
  // way to see this rule at all. 七对 holds all fourteen tiles in hand, so its
  // `down` is empty by construction and 开口 refuses it whatever the ruleset
  // says about pairs -- a test on `winningHand` passes with the rule removed.
  //
  // The rule is kept even though 开口 already covers it: it states the
  // intention, and it is what would still hold if 开口 were ever relaxed.
  test("and is not a shape at all under 口口翻", () => {
    const koukou = sevenPairs("koukou");
    const classic = sevenPairs("classic");
    assert.equal(Schema.winsByShape(classic, classic.Ton), true);
    assert.equal(Schema.winsByShape(koukou, koukou.Ton), false);
  });

  test("and is refused a second time for never having opened", () => {
    const schema = sevenPairs("koukou");
    assert.equal(hasOpened(schema.Ton), false);
    assert.equal(Schema.winningHand(schema, schema.Ton), false);
  });
});

// 口口翻 does not sort hands into 大胡 and 小胡 -- that is the older system it
// replaced, and it is where the "小胡 may hold one 癞子, 大胡 any number" rule
// belongs. Counting everything in 番 is the whole idea, so there is no category
// left for a 癞子 limit to attach to, and this ruleset has none.
//
// 老武汉 keeps its own rule, which was never about 大胡 in the first place.
describe("癞子 are priced, not rationed", () => {
  // Two 明杠 and a 吃 are 5番, plus 胡牌 makes 6, so 起胡 is satisfied and the
  // wildcards are the only thing left that could refuse the hand.
  //
  // An earlier version of this built a hand that was not a winning shape at
  // all, and "cannot win" passed for the wrong reason entirely.
  const smallHandWith = (hand) => {
    const { schema, seat } = table("koukou");
    seat("Ton", "W", {
      up: hand,
      down: [
        [T("Pin", 1), T("Pin", 1), T("Pin", 1), T("Pin", 1), "exposed"],
        [T("Pin", 3), T("Pin", 3), T("Pin", 3), T("Pin", 3), "exposed"],
        [T("Sou", 4), T("Sou", 5), T("Sou", 6)],
      ],
    });
    seat("Nan", "L", { up: [] });
    schema.wildcard = T("dragon", "Chun");
    schema.started = true;
    schema.turn = "Ton";
    schema.previousTurn = "Nan";
    schema.dealer = "Ton";
    schema.source = "front";
    return schema;
  };

  const ONE_WILDCARD = [T("Man", 5), T("Man", 5), T("Sou", 7), T("Sou", 8), T("dragon", "Chun")];
  const TWO_WILDCARDS = [T("Man", 5), T("Man", 5), T("Sou", 7), T("dragon", "Chun"), T("dragon", "Chun")];

  test("the fixture is a winning shape worth enough either way", () => {
    for (const hand of [ONE_WILDCARD, TWO_WILDCARDS]) {
      const schema = smallHandWith(hand);
      assert.equal(Schema.winsByShape(schema, schema.Ton), true, "it melds");
      const shape = Schema.handShape(schema, schema.Ton);
      assert.ok(
        !shape.isPongpong && !shape.isAllSameKind,
        "and is the ordinary sort of hand the older rules would have capped at one 癞子",
      );
      assert.ok(
        countFan(schema, schema.Ton, shape) >= MINIMUM_FAN,
        "and clears 起胡, so a 癞子 rule is the only thing that could refuse it",
      );
    }
  });

  test("one is fine", () => {
    const schema = smallHandWith(ONE_WILDCARD);
    assert.equal(Schema.winningHand(schema, schema.Ton), true);
  });

  test("so are two, in a hand that is nothing special", () => {
    const schema = smallHandWith(TWO_WILDCARDS);
    assert.equal(
      Schema.winningHand(schema, schema.Ton),
      true,
      "no 大胡/小胡 split means no limit to hang on either side of it",
    );
  });

  test("and in a hand of nothing but triplets", () => {
    const { schema, seat } = table("koukou");
    seat("Ton", "W", {
      up: [
        T("Sou", 6), T("Sou", 6), T("Sou", 6),
        T("dragon", "Chun"), T("dragon", "Chun"),
      ],
      down: [
        [T("Pin", 1), T("Pin", 1), T("Pin", 1)],
        [T("Pin", 3), T("Pin", 3), T("Pin", 3)],
        [T("Sou", 4), T("Sou", 4), T("Sou", 4)],
      ],
    });
    seat("Nan", "L", { up: [] });
    schema.wildcard = T("dragon", "Chun");
    schema.started = true;
    schema.turn = "Ton";
    schema.previousTurn = "Nan";
    schema.dealer = "Ton";
    schema.source = "front";

    const shape = Schema.handShape(schema, schema.Ton);
    assert.ok(shape.isPongpong, "sanity: 碰碰胡");
    assert.equal(
      Schema.winningHand(schema, schema.Ton),
      true,
      "which is not a separate class of hand here, just one worth more 番",
    );
  });

  test("老武汉 does count them, by a rule of its own", () => {
    // Two wildcards, opened, mixed suits -- refused there too, but for the
    // older reason: not concealed, not one suit, not declared.
    const { schema, seat } = table("classic");
    seat("Ton", "W", {
      up: TWO_WILDCARDS,
      down: [
        [T("Pin", 1), T("Pin", 1), T("Pin", 1), T("Pin", 1), "exposed"],
        [T("Pin", 3), T("Pin", 3), T("Pin", 3), T("Pin", 3), "exposed"],
        [T("Sou", 4), T("Sou", 5), T("Sou", 6)],
      ],
    });
    seat("Nan", "L", { up: [] });
    schema.wildcard = T("dragon", "Chun");
    schema.started = true;
    schema.turn = "Ton";
    schema.previousTurn = "Nan";
    schema.dealer = "Ton";
    schema.source = "front";
    assert.equal(Schema.winningHand(schema, schema.Ton), false);
  });
});
