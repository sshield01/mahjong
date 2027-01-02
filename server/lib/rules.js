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

export const RED_DRAGON = { suit: "dragon", value: "Chun" };

// What a tile is, for the three that 口口翻 treats specially. Each tile gets
// exactly one answer, and the order matters in two cases that do arise at a
// table:
//
//   - the 癞子 is `nextTileType(indicator)` and 中 follows 北, so when 北 is
//     flipped the 癞子 *is* 红中. It is a wildcard then, and nothing else.
//   - when the flipped tile is itself a 红中, its copies are 皮.
//
// 皮 is a copy of the flipped indicator tile. Only three are ever in play, the
// fourth being the indicator, which is why they can never make an ordinary
// kong of four and need a 杠 of their own.
export function classify(schema, index) {
  const tile = schema.tiles[index];
  if (!tile) return null;
  if (schema.wildcard && eq(tile, schema.wildcard)) return "wildcard";
  const pi = schema.indicator !== undefined ? schema.tiles[schema.indicator] : null;
  if (pi && eq(tile, pi)) return "pi";
  if (eq(tile, RED_DRAGON)) return "zhong";
  return null;
}

const KONG_NAME = { wildcard: "癞子杠", pi: "皮杠", zhong: "红中杠" };
export const kongName = (schema, index) => KONG_NAME[classify(schema, index)] || "杠";

// 皮 and 红中 must be konged; the 癞子 may be. Tiles in hand that are owed a
// 杠 -- a hand holding one may neither discard nor be declared.
export function owedKongs(schema, player) {
  return player.up.filter((index) => {
    const kind = classify(schema, index);
    return kind === "pi" || kind === "zhong";
  });
}

// 癞子, 皮 and 红中 set aside by 杠, each worth a kong. Nothing is scored for
// holding one instead: 皮 and 红中 may not be held at all, and a 癞子 kept in
// hand is being used as a wildcard, which is its own reward.
export function kongedSpecials(player) {
  return (player.konged || []).length;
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

// The two 番 systems. They price a hand the same way and differ in one rule
// and two numbers -- which is the difference their names describe.
//
// 口口翻 pays for every 口 you open: each 吃 and each 碰 is its own 番. 开口翻
// pays for having opened at all, once, however many times you did it. Fewer 番
// go round under 开口翻, which is why it starts lower and caps lower, and why
// it kept producing hands that could not reach 起胡 -- the complaint that has
// largely replaced it with 口口翻.
//
// Kongs are their own 番 either way; it is 吃 and 碰 that collapse.
const KOUKOU_FAN = { minimum: 6, cap: 10, perOpening: true }; // 六番起胡, 十番封顶
const KAIKOU_FAN = { minimum: 4, cap: 7, perOpening: false }; // 四番起胡, 七番封顶

// Kept for the tests that name them, and for 口口翻, which is the ruleset they
// were written against.
const MINIMUM_FAN = KOUKOU_FAN.minimum;
const CAP_FAN = KOUKOU_FAN.cap;

const fanRules = (schema) => (rulesFor(schema) || {}).fan || KOUKOU_FAN;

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

  let openings = 0;
  for (const meld of player.down) {
    const tiles = meld.filter((t) => typeof t === "number");
    if (tiles.length >= 4) fan += FAN.kong;
    else if (tiles.length === 3) openings++;
    // A two-tile group is the pair claimed to win on, and is not a meld.
  }
  // Every 口 under 口口翻; the fact of having opened, once, under 开口翻.
  const variant = fanRules(schema);
  fan += (variant.perOpening ? openings : Math.min(openings, 1)) * FAN.chowOrPong;

  fan += hardTriplets(schema, player) * FAN.hardTriplet;

  // 皮 and 红中 are never in hand at the end -- both must be konged -- so the
  // 番 for them is the kong's, counted here. Nothing is scored for holding one.
  fan += kongedSpecials(player) * FAN.kong;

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

// Both 番 rulesets score through this. `countFan` already knows which variant
// the table is playing, so the only thing that differs here is the cap and how
// the 开口 lines are itemised.
function fanScore(schema, position, facts) {
  const variant = fanRules(schema);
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
    return Math.pow(2, Math.min(variant.cap, fan));
  }

  const lines = [{ label: "胡", value: `${FAN.win}番` }];
  let openings = 0;
  for (const meld of schema[position].down) {
    const tiles = meld.filter((t) => typeof t === "number");
    if (tiles.length >= 4) {
      lines.push({
        label: meld.includes("concealed") ? "暗杠" : "明杠",
        value: `${FAN.kong}番`,
      });
    } else if (tiles.length === 3) {
      openings++;
      // Under 口口翻 every 口 is its own line, because every 口 is its own 番.
      if (variant.perOpening) {
        lines.push({ label: "开口", value: `${FAN.chowOrPong}番` });
      }
    }
  }
  // Under 开口翻 there is one line however many times you opened, which is the
  // whole difference between the two.
  if (!variant.perOpening && openings > 0) {
    lines.push({ label: `开口x${openings}`, value: `${FAN.chowOrPong}番` });
  }
  const hard = hardTriplets(schema, schema[position]);
  for (let i = 0; i < hard; i++) lines.push({ label: "硬刻", value: `${FAN.hardTriplet}番` });
  for (const index of schema[position].konged || []) {
    lines.push({ label: kongName(schema, index), value: `${FAN.kong}番` });
  }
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

// The two 番 rulesets are the same game with one rule and two numbers between
// them, so they are built from the same description rather than written twice.
// That is the whole reason the rules became a table: 开口翻 is nine lines.
function fanRuleset(name, fan) {
  return {
    name,
    fan,
    sevenPairs: false,
    allClear: false,
    requiresOpening: true,
    // 癞子 and 皮 may be konged, one at a time and however many you hold, and
    // 皮 and 红中 must be -- neither may be sitting in hand when you discard or
    // declare, which is what makes 胡牌时手里不能有皮子 true by construction.
    specialKongs: true,
    mustKong: true,
    cap: Math.pow(2, fan.cap),
    score: fanScore,
    // Three things, all of which a 老武汉 table would wave through. No 皮 or
    // 红中 left in hand. The hand must have been opened. And it must reach the
    // 起胡 this variant asks for -- six 番 under 口口翻, four under 开口翻,
    // which is lower because fewer 番 go round when openings do not each pay.
    //
    // No 癞子 limit in either: they are priced by 硬刻, not rationed.
    mayDeclare: (schema, player, facts) => {
      if (owedKongs(schema, player).length > 0) return false;
      if (!hasOpened(player)) return false;
      return countFan(schema, player, facts) >= fan.minimum;
    },
  };
}

export const RULES = {
  classic: {
    name: "老武汉",
    sevenPairs: true,
    allClear: true,
    requiresOpening: false,
    // 老武汉 has neither rule: no 杠 of 癞子 or 皮, and no obligation to.
    specialKongs: false,
    mustKong: false,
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

  koukou: fanRuleset("口口翻", KOUKOU_FAN),
  kaikou: fanRuleset("开口翻", KAIKOU_FAN),
};

export const DEFAULT_RULES = "classic";

export function rulesFor(schema) {
  return RULES[(schema && schema.rules) || DEFAULT_RULES] || RULES[DEFAULT_RULES];
}

export { MINIMUM_FAN, CAP_FAN, FAN };
