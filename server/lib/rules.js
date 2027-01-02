// The two rulesets this table can be played under, and everything that differs
// between them.
//
// `classic` is what the app has always done -- the 老武汉 variant it was written
// for -- and it is the default, so a room that says nothing plays exactly as it
// did before rulesets existed. `koukou` is 口口翻, which is not a handful of
// extra bonuses on top: it scores in 番 rather than points, requires a player to
// have opened before they may win at all, and drops two hand types.
//
// Numbers live here as literals on purpose. The sources for 口口翻 disagree with
// each other on several values -- it varies by platform and by table -- so the
// ones below are the most commonly described, and correcting any of them should
// be editing a number in this file rather than hunting through the scorer.
//
// Every value has since been checked against how this table actually plays,
// including the three the sources would not settle: 庄家 (which they do not
// mention at all), 自摸 charging every seat rather than none, and what 皮子 and
// 红中 are worth. Two of those were wrong on the first pass and are fixed.

import { eq } from "./schema.js";

// ---------------------------------------------------------------------------
// Shared reading of a finished hand
// ---------------------------------------------------------------------------

// Everything taken from somebody else sits in `down`. A meld of three or more
// tiles that is not marked "concealed" was claimed in the open: 吃, 碰, 明杠, or
// a 碰 later augmented into a kong. A concealed kong is not an opening, and
// neither is the two-tile pair recorded when a win is claimed on the eyes.
//
// Kongs of the wildcard need no special case here: `exposedKong` and
// `concealedKong` both refuse one outright.
export function hasOpened(player) {
  return player.down.some(
    (meld) =>
      meld.filter((t) => typeof t === "number").length >= 3 &&
      !meld.includes("concealed"),
  );
}

// 癞子 sitting in the concealed hand. Counted there and not among the melds,
// because both rulesets are asking what the player is leaning on to finish,
// and a wildcard already folded into a 碰 was spent long ago.
export function wildcardsInHand(schema, player) {
  if (!schema.wildcard) return 0;
  return player.up.filter(
    (t) => schema.tiles[t] && eq(schema.tiles[t], schema.wildcard),
  ).length;
}

// 皮子 and 红中, the two tiles 口口翻 pays for simply having.
//
// 皮子 is the tile that was flipped to find the 癞子 -- `schema.indicator` --
// so copies of that same tile in hand are 皮. Three of them can be, the fourth
// being the flipped one itself. 红中 is just 红中.
//
// Both are 默认为杠, "a kong by default": you are credited without needing four
// of them. The sources price that at one 番 each and list it separately from
// 明杠/暗杠/癞子杠 at two, so that is what is used here rather than a kong's
// worth.
//
// Counted in the concealed hand, like 硬刻 and for the same reason: a tile
// already folded into a meld has earned its 番 as that meld.
//
// Each tile is classified once, which matters in two cases that do arise. The
// 癞子 is `nextTileType(indicator)`, and next after 北 is 中 -- so on a table
// where 北 was flipped, 红中 *is* the 癞子, and is scored as one rather than
// twice over. And if the flipped tile is itself a 红中 then those copies are
// 皮, which is why 皮 is tested first.
export function specialTiles(schema, player) {
  const RED_DRAGON = { suit: "dragon", value: "Chun" };
  const pi =
    schema.indicator !== undefined ? schema.tiles[schema.indicator] : null;
  let piCount = 0;
  let zhongCount = 0;
  for (const index of player.up) {
    const tile = schema.tiles[index];
    if (!tile) continue;
    if (schema.wildcard && eq(tile, schema.wildcard)) continue;
    if (pi && eq(tile, pi)) {
      piCount++;
      continue;
    }
    if (eq(tile, RED_DRAGON)) zhongCount++;
  }
  return { pi: piCount, zhong: zhongCount };
}

// 硬刻: a triplet of three identical tiles held in hand and made without leaning
// on a wildcard, as opposed to one a 癞子 completed.
//
// Counted in the concealed hand only. A triplet already laid down earns its 番
// as the 碰 or 杠 that put it there, and paying twice for the same three tiles
// is the one reading of 硬刻 that is certainly wrong.
export function hardTriplets(schema, player) {
  const isWild = (t) => schema.wildcard && eq(t, schema.wildcard);
  const tiles = player.up.map((t) => schema.tiles[t]).filter(Boolean);
  const counts = new Map();
  for (const tile of tiles) {
    if (isWild(tile)) continue;
    const key = `${tile.suit}|${tile.value}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let found = 0;
  for (const n of counts.values()) found += Math.floor(n / 3);
  return found;
}

// ---------------------------------------------------------------------------
// 口口翻
// ---------------------------------------------------------------------------

// Per-meld 番. A kong is worth more than a 碰 whichever kind it is.
const FAN = {
  win: 1, // 胡牌
  chowOrPong: 1, // 吃 / 碰
  kong: 2, // 明杠 / 暗杠 / 癞子杠
  hardTriplet: 1, // 硬刻
  pi: 1, // 皮子 -- a copy of the flipped indicator tile
  zhong: 1, // 红中
  discarder: 1, // 点炮 on a discard, and every seat on 自摸 -- see `calcLoserScore`
  dealer: 1, // 庄家. The sources do not mention it; confirmed as correct for
  //         // this table, and it mirrors the double `classic` has always
  //         // given the dealer.
  pongpong: 2, // 碰碰胡
  oneSuit: 2, // 清一色
  allJiang: 2, // 全将
  allWinds: 2, // 全风
  finalDraw: 1, // 海底捞
  kongBloom: 1, // 杠上开花
  fourWildcards: 2, // 四癞子
};

const MINIMUM_FAN = 6; // 六番起胡
const CAP_FAN = 10; // 十番封顶 -- 2^10 = 1024

// What the hand is worth on its own, before anyone's seat is taken into
// account. This is the figure 起胡 is measured against: your hand has to be
// worth six 番 before you are allowed to go out with it, and whether somebody
// else happened to discard into you is not a property of your hand.
//
// Takes a player object rather than a seat, because `winningHand` asks this
// about hypothetical hands -- the ones the client builds to decide which
// buttons to offer -- which are never seated anywhere.
export function countFan(schema, player, facts) {
  let fan = FAN.win;

  for (const meld of player.down) {
    const tiles = meld.filter((t) => typeof t === "number");
    if (tiles.length >= 4) fan += FAN.kong;
    else if (tiles.length === 3) fan += FAN.chowOrPong;
    // A two-tile group is the pair claimed to win on, and is not a meld.
  }

  fan += hardTriplets(schema, player) * FAN.hardTriplet;

  const special = specialTiles(schema, player);
  fan += special.pi * FAN.pi + special.zhong * FAN.zhong;

  if (facts) {
    if (facts.isPongpong) fan += FAN.pongpong;
    if (facts.isAllSameKind) fan += FAN.oneSuit;
    if (facts.isAllJiang) fan += FAN.allJiang;
    if (facts.isAllWinds) fan += FAN.allWinds;
    if (facts.isFinalDraw) fan += FAN.finalDraw;
    if (facts.isKongBloom) fan += FAN.kongBloom;
    if (facts.isFourWildcards) fan += FAN.fourWildcards;
  }

  return fan;
}

// There is no 大胡 or 小胡 here, and that is the point of 口口翻: hands are not
// sorted into two kinds that score by different rules, they are all counted in
// 番. The sources that cap 癞子 at one for 小胡 and let 大胡 hold any number are
// describing the older system, where the split exists.
//
// So this ruleset has no wildcard limit at all -- there is no category left to
// hang one on. It does not need one either: 硬刻 pays a 番 for a triplet made
// without a 癞子, which prices leaning on them instead of forbidding it, and
// there are only four in the deck.

function koukouScore(schema, position, facts) {
  const handFan = countFan(schema, schema[position], facts);

  function calcLoserScore(isLoserDealer, isLoserDiscarder, loserKongCount) {
    let fan = handFan;
    // The 番 for feeding the winning tile. On a discard that is the discarder
    // alone; on 自摸 nobody fed it and everybody is charged as though they had,
    // which is the whole point of drawing it yourself.
    //
    // `isLoserDiscarder` already says exactly that -- it is
    // `isSelfDraw || wind === previousTurn` -- so both cases come out of the
    // one flag, the same way 老武汉 has always applied its own multiplier.
    if (isLoserDiscarder) fan += FAN.discarder;
    if (isLoserDealer || facts.isDealer) fan += FAN.dealer;
    fan += loserKongCount * FAN.kong;
    return Math.pow(2, Math.min(CAP_FAN, fan));
  }

  const lines = [{ label: "胡", value: `${FAN.win}番` }];
  for (const meld of schema[position].down) {
    const tiles = meld.filter((t) => typeof t === "number");
    if (tiles.length >= 4) {
      lines.push({
        label: meld.includes("concealed") ? "暗杠" : "明杠",
        value: `${FAN.kong}番`,
      });
    } else if (tiles.length === 3) {
      lines.push({ label: "开口", value: `${FAN.chowOrPong}番` });
    }
  }
  const hard = hardTriplets(schema, schema[position]);
  for (let i = 0; i < hard; i++) lines.push({ label: "硬刻", value: `${FAN.hardTriplet}番` });
  const special = specialTiles(schema, schema[position]);
  for (let i = 0; i < special.pi; i++) lines.push({ label: "皮子", value: `${FAN.pi}番` });
  for (let i = 0; i < special.zhong; i++) lines.push({ label: "红中", value: `${FAN.zhong}番` });
  if (facts.isPongpong) lines.push({ label: "碰碰胡", value: `${FAN.pongpong}番` });
  if (facts.isAllSameKind) lines.push({ label: "清一色", value: `${FAN.oneSuit}番` });
  if (facts.isAllJiang) lines.push({ label: "全将", value: `${FAN.allJiang}番` });
  if (facts.isAllWinds) lines.push({ label: "全风", value: `${FAN.allWinds}番` });
  if (facts.isFinalDraw) lines.push({ label: "海底捞", value: `${FAN.finalDraw}番` });
  if (facts.isKongBloom) lines.push({ label: "杠上开花", value: `${FAN.kongBloom}番` });
  if (facts.isFourWildcards) lines.push({ label: "四癞子", value: `${FAN.fourWildcards}番` });
  // The hand's own 番, with no figure in money beside it. It used to carry
  // `2^番`, which read as the amount and was not: what each seat actually pays
  // has 庄家 and 点炮/自摸 added on top, so the total said 256 directly above a
  // payment of 1024. The payments are listed underneath and speak for
  // themselves; this line is the hand.
  lines.push({ label: "合计", value: `${handFan}番` });

  return { isSelfDraw: facts.isSelfDraw, calcLoserScore, lines };
}

// ---------------------------------------------------------------------------
// 老武汉 (the rules this app was written for)
// ---------------------------------------------------------------------------

function classicScore(schema, position, facts) {
  function calcLoserScore(isLoserDealer, isLoserDiscarder, loserKongCount) {
    let base = 1;
    if (isLoserDealer || facts.isDealer) base *= 2;
    if (isLoserDiscarder) base *= 2;
    let score = base;
    if (facts.isPongpong && !facts.isAllPairs) score += 5;
    if (facts.isAllClear) score += 5;
    if (facts.isAllFromOthers) score += 5;
    if (facts.isAllPairs) score += 10;
    if (facts.isAllJiang) score += 10;
    if (facts.isAllWinds) score += 10;
    if (facts.isAllSameKind) score += 10;
    // 海底捞 -- taken on a tile from the wall's last lap.
    if (facts.isFinalDraw) score += 10;
    // 杠上开花 -- taken on the replacement tile a kong drew.
    if (facts.isKongBloom) score += 10;
    if (facts.hasNoWildcard) score *= 2;
    for (let i = 0; i < facts.kongCount + loserKongCount; i++) score *= 2;
    for (let i = 0; i < facts.pairsFourOfAKind; i++) score *= 2;
    // 四癞子 is added on top of the finished score rather than folded into the
    // doublings above. The 30-point cap in updateScores still applies to the
    // total, so a big hand does not escape it by holding four wildcards.
    if (facts.isFourWildcards) score += 10;
    return score;
  }

  // The same flags again, named for the player. Built here rather than on the
  // scoreboard because the scoreboard used to derive all of this a second time
  // from the finished hand, and a second derivation drifts: 无癞子 went missing
  // on claimed wins, 杠上开花 had to be added twice, the dealer's double was
  // looked up by the wrong seat, and a chair reserved mid-hand was billed for a
  // hand it never played. Every one of those showed a breakdown that disagreed
  // with the totals printed underneath it, and every one was found by somebody
  // reading the screen. Say it once, where the scoring is.
  const lines = [{ label: "胡", value: "1" }];
  if (facts.isPongpong && !facts.isAllPairs) lines.push({ label: "碰碰胡", value: "+5" });
  if (facts.isAllClear) lines.push({ label: "门清", value: "+5" });
  if (facts.isAllFromOthers) lines.push({ label: "全求人", value: "+5" });
  if (facts.isAllPairs) lines.push({ label: "七对", value: "+10" });
  if (facts.isAllJiang) lines.push({ label: "全将", value: "+10" });
  if (facts.isAllWinds) lines.push({ label: "全风", value: "+10" });
  if (facts.isAllSameKind) lines.push({ label: "清一色", value: "+10" });
  if (facts.isFinalDraw) lines.push({ label: "海底捞", value: "+10" });
  if (facts.isKongBloom) lines.push({ label: "杠上开花", value: "+10" });
  for (let i = 0; i < facts.kongCount; i++) lines.push({ label: "杠", value: "x2" });
  for (let i = 0; i < facts.pairsFourOfAKind; i++) lines.push({ label: "豪华", value: "x2" });
  if (facts.hasNoWildcard) lines.push({ label: "无癞子", value: "x2" });
  // Last, so the itemised breakdown reads in the order it is scored: this +10
  // lands on top of the doublings above, not inside them.
  if (facts.isFourWildcards) lines.push({ label: "四癞子", value: "+10" });

  return { isSelfDraw: facts.isSelfDraw, calcLoserScore, lines };
}

// ---------------------------------------------------------------------------

export const RULES = {
  classic: {
    name: "老武汉",
    sevenPairs: true,
    allClear: true,
    requiresOpening: false,
    cap: 30,
    score: classicScore,
    // The only thing standing between a winning shape and a win: two or more
    // 癞子 have to be earned -- declared with 亮, one suit throughout, or owing
    // nobody a tile.
    //
    // 门清 is not exempt that way, because taking a tile off the table is
    // exactly what it means not to be 门清. A win claimed on the discard is
    // checked before `eyes()` moves that pair into `down`, so a hand sitting on
    // two 癞子 read as concealed at the one moment it was reaching for somebody
    // else's tile; `claimingDiscard` is set precisely then.
    mayDeclare: (schema, player, facts, { claimingDiscard } = {}) => {
      if (wildcardsInHand(schema, player) < 2) return true;
      if ((player.exposedWildcards || []).length > 0) return true;
      if (player.down.length === 0 && !claimingDiscard) return true;
      return facts.isAllSameKind;
    },
  },

  koukou: {
    name: "口口翻",
    sevenPairs: false,
    allClear: false,
    requiresOpening: true,
    cap: Math.pow(2, CAP_FAN),
    score: koukouScore,
    // Two things, both of which a 老武汉 table would wave through: the hand
    // must have been opened, and it must be worth six 番. No 癞子 limit -- see
    // the note above; they are priced by 硬刻, not rationed.
    mayDeclare: (schema, player, facts) =>
      hasOpened(player) && countFan(schema, player, facts) >= MINIMUM_FAN,
  },
};

export const DEFAULT_RULES = "classic";

export function rulesFor(schema) {
  return RULES[(schema && schema.rules) || DEFAULT_RULES] || RULES[DEFAULT_RULES];
}

export { MINIMUM_FAN, CAP_FAN, FAN };
