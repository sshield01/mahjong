import Message from "../socket/message.js";
import { rulesFor, DEFAULT_RULES, classify, owedKongs } from "./rules.js";

export const WINDS = ["Ton", "Shaa", "Pei", "Nan"];
const DRAGONS = ["Chun", "Hatsu", "Haku"];
const SUITS = ["Pin", "Sou", "Man"];

const NEXT_WIND = { Ton: "Nan", Nan: "Shaa", Shaa: "Pei", Pei: "Ton" };

const TURN_ORDER = ["Ton", "Nan", "Shaa", "Pei"];

// The dealer is the first *occupied* seat in turn order. It used to be safe to
// assume that was always Ton, because seats were filled sequentially from Ton;
// now that players pick their own seat, Ton may be empty.
// Exported because the scoreboard has to reach the same answer: it recomputes
// the hand's breakdown for display, and when it decided the dealer by the Ton
// chair instead it showed an undoubled base beside a running total that had been
// doubled -- for every table where nobody happened to sit at 东.
// A seat reserved mid-hand is skipped. It holds no tiles, takes no turn and is
// scored by nobody, so it cannot be the dealer of a hand it is not in -- and
// since the search runs in turn order, a spectator taking the empty 东 chair
// would otherwise become dealer of a game already under way. The damage from
// that is not subtle: 黄庄 hands the default win to the newcomer and charges
// every real player two for it, and the dealer's own doubling goes to a seat
// that never appears in the payment loop, so it vanishes.
// Seats no longer rotate every hand; the deal is a marker that moves round the
// table instead (see `nextGame`). `schema.dealer` is that marker. Read from it
// when it is set, skipping any seat that has since emptied or is only reserved
// mid-hand, and fall back to the first occupied seat in turn order when it is
// not -- which is the very first hand, and every scoring path that never sets a
// dealer. Starting the scan at Ton with no marker reproduces the old
// first-occupied answer exactly, so existing scoring keeps working unchanged.
export function dealerSeat(schema) {
  const from = schema.dealer && NEXT_WIND[schema.dealer] ? schema.dealer : TURN_ORDER[0];
  let cur = from;
  for (let i = 0; i < WINDS.length; i++) {
    if (schema[cur] && !schema[cur].waiting) return cur;
    cur = NEXT_WIND[cur];
  }
  return undefined;
}

// The tail of the wall nobody draws from in normal play -- it is what a kong
// replaces from. Before it, every seated player gets one last draw: the 海底
// round. At a full table that is the four tiles sitting at positions 11 to 14
// counting back from the end, exactly as the rule describes; at a shorter table
// it is one apiece, so the round is always a single lap.
export const DEAD_WALL = 10;

// How many ordinary draws before the last lap the table starts showing which
// tiles it will be made of, so the end of the hand is visible coming. At a full
// table the first tile of the 海底 round is the 14th counting back from the end
// of the wall, so twelve draws of warning puts the mark on at the 26th.
export const LAST_LAP_NOTICE = 12;

// 黄庄: the wall ran down with nobody out. The dealer takes a default win worth
// this much from every other seat.
const WASH_OUT_POINTS = 2;

const HONOR_CYCLE = ["Ton", "Nan", "Shaa", "Pei", "Chun", "Hatsu", "Haku"];
const NEXT_HONOR = Object.fromEntries(HONOR_CYCLE.map((h, i) => [h, HONOR_CYCLE[(i + 1) % HONOR_CYCLE.length]]));
const HONOR_SUIT = { Ton: "wind", Nan: "wind", Shaa: "wind", Pei: "wind", Chun: "dragon", Hatsu: "dragon", Haku: "dragon" };

function nextTileType(tile) {
  if (typeof tile.value === "number") {
    return { suit: tile.suit, value: tile.value === 9 ? 1 : tile.value + 1 };
  }
  const nextValue = NEXT_HONOR[tile.value];
  return { suit: HONOR_SUIT[nextValue], value: nextValue };
}

export function player(name) {
  return {
    name,
    up: [],
    down: [],
    discarded: [],
    ready: false,
    exposedWildcards: [],
    // 癞子 and 皮 set aside by 杠 under 口口翻. Not `down`, because they are not
    // melds: a meld occupies one of the hand's four slots, and these do not.
    //
    // They have to go somewhere of their own for the arithmetic to survive.
    // Every shape test in here rests on `up.length % 3 === 2`, and an ordinary
    // kong keeps that true by taking four tiles and giving back one -- net
    // three, a whole meld. A 杠 of three 皮 would be net two and a 杠 of one
    // 癞子 net one, and either leaves the hand a length no winning shape can
    // have. Setting each aside and drawing a replacement is net nothing, so the
    // hand stays the size it was and any number of them can be konged.
    konged: [],
    waiting: false,
  };
}

function tile(suit, value) {
  return { suit, value };
}

function* four(tile) {
  for (let i = 0; i < 4; ++i) {
    yield { ...tile };
  }
}

function* suit(suit) {
  for (let i = 1; i <= 9; ++i) {
    yield* four(tile(suit, i));
  }
}

function* winds(suit) {
  for (const wind of WINDS) {
    yield* four(tile("wind", wind));
  }
}

function* dragons(suit) {
  for (const dragon of DRAGONS) {
    yield* four(tile("dragon", dragon));
  }
}

function* tiles() {
  for (const shape of SUITS) {
    yield* suit(shape);
  }
  yield* winds();
  yield* dragons();
}

// Fisher-Yates. The swap partner has to be drawn from `[0, i]` inclusive, not
// `[0, i - 1]`: excluding `i` means `array[i]` is guaranteed to change at every
// step, which is Sattolo's algorithm instead -- it produces only the cyclic
// permutations, one single 136-cycle every time, and no tile is ever left where
// the generator put it. Only (n-1)! of the n! orderings were reachable.
// (`nextGame` shuffles the seats correctly; this is the same loop, and the two
// disagreed by one character.)
function shuffle(array) {
  for (let i = array.length - 1; i > 0; --i) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = array[i];
    array[i] = array[j];
    array[j] = temp;
  }
  return array;
}

function* wall(low, high) {
  while (low < high) {
    yield [low++, low++];
  }
}

function* walls(length) {
  const size = length / 4;
  for (let start = 0; start < length; start += size) {
    yield [...wall(start, start + size)];
  }
}

const sum = (arr) => arr.reduce((a, b) => a + b);
export const eq = (a, b) => a.suit === b.suit && a.value === b.value;

function melds(a, b, c) {
  if (eq(a, b) && eq(b, c)) return true;
  if (a.suit !== b.suit || b.suit !== c.suit || typeof a.value !== "number")
    return false;
  const values = [a.value, b.value, c.value].sort();
  return values[0] === values[1] - 1 && values[1] === values[2] - 1;
}

function meldsWithWild(a, b, c, isWild) {
  const wilds = [a, b, c].filter(isWild).length;
  const normals = [a, b, c].filter((t) => !isWild(t));
  if (wilds === 3 || wilds === 2) return true;
  if (wilds === 1) {
    const [x, y] = normals;
    if (eq(x, y)) return true;
    if (x.suit === y.suit && typeof x.value === "number") {
      const diff = Math.abs(x.value - y.value);
      if (diff === 1 || diff === 2) return true;
    }
    return false;
  }
  return melds(a, b, c);
}

// Can these tiles be split into threes, every one of them a run or a triplet?
// Lifted out of `winningHand` so `eyePartner` can ask the same question -- one
// answers "does this win", the other "which tile made it win", and they must not
// drift apart.
function allMeld(tiles, isWild) {
  if (tiles.length === 0) return true;
  for (let i = 0; i < tiles.length - 2; ++i) {
    for (let j = i + 1; j < tiles.length - 1; ++j) {
      for (let k = j + 1; k < tiles.length; ++k) {
        if (meldsWithWild(tiles[i], tiles[j], tiles[k], isWild)) {
          const rest = [...tiles];
          rest.splice(k, 1);
          rest.splice(j, 1);
          rest.splice(i, 1);
          if (allMeld(rest, isWild)) return true;
        }
      }
    }
  }
  return false;
}

// Can these tiles be peeled into triplets and nothing else, with `wilds`
// wildcards free to make up any shortfall?
//
// Greedy on purpose: four of a kind gives up three and leaves the fourth to be
// filled out with wildcards like any other single. Left-over wildcards have to
// come to a whole triplet between them, hence the `% 3`.
//
// This loop was written out seven times between `winningHand` and
// `computeRoundScore` -- twice to ask whether a hand wins as 碰碰胡 and five
// times to ask whether it scores as one -- with the variables renamed on each
// copy (`triplets`/`w`/`valid`, then `tr`/`ww`/`v`). Two of the seven answered
// the same question about the same hand and had to agree for the scoreboard to
// match the payout. Say it once.
function allTriplets(tiles, wilds) {
  let rest = [...tiles];
  let w = wilds;
  while (rest.length > 0) {
    const first = rest[0];
    const count = rest.filter((t) => eq(t, first)).length;
    if (count >= 3) {
      let removed = 0;
      rest = rest.filter((t) => !(eq(t, first) && ++removed <= 3));
    } else if (count + w >= 3) {
      w -= 3 - count;
      rest = rest.filter((t) => !eq(t, first));
    } else {
      return false;
    }
  }
  return w % 3 === 0;
}

// 碰碰胡's shape: one pair, triplets for the rest. `tiles` is the non-wildcard
// tiles and `wilds` how many wildcards sit beside them.
//
// Each distinct tile held twice or more is tried as the pair, and finally the
// pair made out of a wildcard -- which needs the rest to divide into threes on
// its own, since spending one wildcard on half the pair leaves the other half
// to be a real tile.
function pairAndTriplets(tiles, wilds) {
  for (let i = 0; i < tiles.length; i++) {
    // Each distinct tile once: a second look at the same one asks the same
    // question.
    if (tiles.slice(0, i).some((t) => eq(t, tiles[i]))) continue;
    if (tiles.filter((t) => eq(t, tiles[i])).length < 2) continue;
    const rest = [];
    let taken = 0;
    for (const t of tiles) {
      if (eq(t, tiles[i]) && taken < 2) {
        taken++;
        continue;
      }
      rest.push(t);
    }
    if (allTriplets(rest, wilds)) return true;
  }
  if (wilds >= 1 && tiles.length % 3 === 0 && allTriplets(tiles, wilds - 1)) {
    return true;
  }
  return false;
}

function allPairs([...tiles], wildcard) {
  const isWild = (t) => wildcard && eq(t, wildcard);
  let wilds = tiles.filter(isWild).length;
  const normals = tiles.filter((t) => !isWild(t));
  while (normals.length) {
    const tile = normals.pop();
    const index = normals.findIndex((other) => eq(tile, other));
    if (index === -1) {
      if (wilds > 0) {
        wilds--;
      } else {
        return false;
      }
    } else {
      normals.splice(index, 1);
    }
  }
  return wilds % 2 === 0;
}


export default class Schema {
  static concealed(basis, player) {
    const schema = new Schema(basis);
    if (!schema.completed) {
      const down = WINDS.map((position) => schema[position])
        .filter((player) => !!player)
        .map((player) => [
          ...player.discarded,
          ...[].concat(...player.down),
          ...(player.exposedWildcards || []),
          // Konged 癞子 and 皮 are laid out in front of their owner, so the
          // table can see them as surely as any other kong.
          ...(player.konged || []),
        ]);
      // `player` may be a spectator with no seat -- reveal nothing of their own
      // (there is no "own hand" to show) rather than treating that as an error.
      const position = schema.seatOf(player);
      const own = position ? schema[position].up : [];
      const revealed = [...own, ...[].concat(...down)];
      if (schema.indicator !== undefined) {
        revealed.push(schema.indicator);
      }

      schema.tiles = schema.tiles.map((tile, i) =>
        revealed.includes(i) ? tile : null,
      );
    }
    return schema;
  }

  // `initial` is kept for call-signature compatibility but is no longer needed:
  // laps are counted directly on `dealerRotations` rather than by watching for
  // the deal to come back round to the session's first dealer.
  static nextGame(previous, initial) {
    const basis = {
      name: previous.name,
      wind: previous.wind,
      scores: previous.scores || {},
      // Whoever runs the table stays the host.
      host: previous.host,
      dealer: previous.dealer,
      dealerRotations: previous.dealerRotations || 0,
      // A table does not change what it is playing between hands.
      rules: previous.rules,
    };
    // Seats stay put from one hand to the next -- rebuild each occupied chair
    // with the same player. What moves is the deal marker below. (Reserved
    // mid-hand seats are rebuilt too; `player()` clears the `waiting` flag, so
    // they are dealt in for this hand.)
    for (const position of WINDS) {
      if (previous[position]) basis[position] = player(previous[position].name);
    }

    const prevDealer = dealerSeat(previous);

    // 连庄: the dealer keeps the deal after winning (and after a 黄庄 default
    // win, which also leaves `turn` on the dealer). The marker does not move and
    // the lap clock does not tick -- the hand is replayed from the same chair.
    if (previous.completed && previous.turn === prevDealer) {
      basis.dealer = prevDealer;
      return new Schema(basis);
    }

    // Otherwise the deal passes to the next occupied seat round the table, and
    // that is one more hand on the lap clock.
    let nextDealer = NEXT_WIND[prevDealer];
    for (let i = 0; i < WINDS.length && !basis[nextDealer]; i++) {
      nextDealer = NEXT_WIND[nextDealer];
    }
    basis.dealer = nextDealer;
    basis.dealerRotations += 1;

    const seats = WINDS.filter((position) => basis[position]);
    const lap = seats.length || 1;

    // One full lap -- the deal has sat at every chair once -- turns the
    // prevailing wind over, the way it always has.
    if (basis.dealerRotations % lap === 0) basis.wind = NEXT_WIND[basis.wind];

    // Reshuffling seats every hand was too churny; do it once every two full
    // laps instead, then reset the clock so the next reshuffle is two laps off
    // again. Seat *positions* are kept; only who sits in them is shuffled.
    if (basis.dealerRotations % (2 * lap) === 0) {
      const names = seats.map((position) => basis[position].name);
      for (let i = names.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [names[i], names[j]] = [names[j], names[i]];
      }
      seats.forEach((position, i) => {
        basis[position] = player(names[i]);
      });
      basis.dealerRotations = 0;
    }

    return new Schema(basis);
  }

  // Does this hand win, and is this table willing to let it be declared?
  //
  // The two questions are separate and only the first used to exist. Under
  // 口口翻 a winning shape is not enough: the hand must have been opened, and
  // must be worth six 番. `winsByShape` answers the first and the ruleset
  // answers the second, so neither has to know about the other.
  //
  // Everything the client offers runs through here -- `client/src/lib` is the
  // same directory as this one -- so a rule added here reaches every button the
  // table shows without a line of client code.
  static winningHand(schema, player, eye = null) {
    if (!Schema.winsByShape(schema, player, eye)) return false;
    return rulesFor(schema).mayDeclare(schema, player, Schema.handShape(schema, player), {
      claimingDiscard: eye !== null && eye !== undefined,
    });
  }

  // What the hand is, in the terms the rulesets price: the patterns that make it
  // a 大胡 and the circumstances it was won in.
  //
  // Deliberately leaner than `handFacts`, which needs a seated position and
  // re-asks `winningHand` to settle 无癞子 -- asking that from inside the win
  // check would not terminate.
  static handShape(schema, player) {
    const isWild = (t) => schema.wildcard && eq(t, schema.wildcard);
    const tiles = player.up.map((t) => schema.tiles[t]).filter(Boolean);
    const downTiles = player.down
      .flat()
      .filter((t) => typeof t === "number")
      .map((t) => schema.tiles[t])
      .filter(Boolean);
    const allTiles = [...tiles, ...downTiles];
    const nonWild = allTiles.filter((t) => !isWild(t));

    const held = [...player.up, ...player.down.flat(), ...(player.exposedWildcards || [])]
      .filter((t) => typeof t === "number");

    return {
      isPongpong: Schema.winsByShape(schema, player, null, { pongpongOnly: true }),
      isAllSameKind:
        nonWild.length === 0 || nonWild.every((t) => t.suit === nonWild[0].suit),
      isAllJiang: nonWild.every(
        (t) => typeof t.value === "number" && [2, 5, 8].includes(t.value),
      ),
      isAllWinds: nonWild.every((t) => t.suit === "wind"),
      isFinalDraw: !!schema.finalDraw,
      isKongBloom: schema.source === "back",
      isFourWildcards:
        !!schema.wildcard &&
        held.filter((t) => schema.tiles[t] && eq(schema.tiles[t], schema.wildcard)).length >= 4,
    };
  }

  static winsByShape(schema, player, eye = null, { pongpongOnly = false } = {}) {
    const rules = rulesFor(schema);
    const isWild = (t) => schema.wildcard && eq(t, schema.wildcard);

    const hand = player.up;

    if (hand.length % 3 !== 2) return false;

    const tiles = hand.map((tile) => schema.tiles[tile]);

    const downTiles = player.down.flat()
      .filter((t) => typeof t === "number")
      .map((t) => schema.tiles[t]);
    const allTiles = [...tiles, ...downTiles];

    function allSameKind() {
      const nonWild = allTiles.filter((t) => !isWild(t));
      if (nonWild.length === 0) return true;
      const suit = nonWild[0].suit;
      return nonWild.every((t) => t.suit === suit);
    }

    // 全风 and 全将 win on what the hand is made of, not on how it is arranged:
    // collect nothing but winds, or nothing but 2/5/8, and the hand is out --
    // no four-melds-and-a-pair required. Deliberate, and checked before any
    // shape test for that reason. It reads like a missing `allMeld` call and has
    // been reported as one; it is the house rule.
    //
    // So a 全将 collector can declare on fourteen 2/5/8 tiles in any order
    // whatever, which is reachable on purpose rather than by freak deal -- 36 of
    // the 136 tiles qualify. That is the rule working, not a hole in it.
    //
    // (`every` on an empty list is true, so a hand of nothing but wildcards
    // would pass both. Unreachable: `allTiles` counts the melds too, so it never
    // gets below fourteen, and only four copies of the wildcard exist.)
    const nonWildAll = allTiles.filter((t) => !isWild(t));
    if (!pongpongOnly && nonWildAll.every((t) => t.suit === "wind")) return true;

    if (!pongpongOnly && nonWildAll.every((t) => typeof t.value === "number" && [2, 5, 8].includes(t.value))) return true;

    function pongpong() {
      const downValid = player.down.every((meld) => {
        const meldTiles = meld.filter((t) => typeof t === "number").map((t) => schema.tiles[t]);
        return meldTiles.length >= 3 && meldTiles.every((t) => eq(t, meldTiles[0]));
      });
      if (!downValid) return false;
      const nonWild = tiles.filter((t) => !isWild(t));
      return pairAndTriplets(nonWild, tiles.length - nonWild.length);
    }

    if (pongpong()) return true;
    // Asked only about 碰碰胡, that is the whole answer.
    if (pongpongOnly) return false;

    // 七对 is not a hand under 口口翻.
    if (rules.sevenPairs && hand.length === 14) {
      if (allPairs(tiles, schema.wildcard)) {
        return true;
      }
    }

    // Two or more wildcards in hand, and the hand has to earn them: declare them,
    // be one suit throughout, or owe nobody a tile. 全风, 全将, 碰碰胡 and 七对 are
    // already gone above -- exempt by shape, discard or no discard.
    //
    // 门清 is not exempt that way, because taking a tile off the table is exactly
    // what it means not to be 门清. An empty `down` was the whole test, and that
    // holds for a meld but not for the pair: a win claimed on the discard is
    // checked before `eyes()` moves that pair into `down`, so a hand sitting on
    // two wildcards read as concealed at the one moment it was reaching for
    // someone else's tile. `eye` is set precisely then. The scoring already drew
    // this line -- its own 门清 is `down.length === 0 && isSelfDraw`.
    //
    // Counted by wildcards *held*, not wildcards leaned on: a hand can hold three
    // 南 as a plain triplet and still not claim a pair off the table.
    // How many 癞子 a hand may lean on is a question about whether the table
    // will accept the hand, not about whether the tiles meld -- the two
    // rulesets answer it very differently -- so it lives in `mayDeclare` with
    // the rest of the permission checks. This function is now only ever asked
    // "do these tiles make a winning hand", which is also what makes it safe
    // for `handShape` to call.

    function validEye(tile) {
      if (isWild(tile)) return true;
      if (allSameKind()) return typeof tile.value === "number";
      return typeof tile.value === "number" && [2, 5, 8].includes(tile.value);
    }

    // `eye` is a tile index, and index 0 is a perfectly good tile -- a plain
    // truthiness check silently dropped the constraint whenever the claimed tile
    // happened to be the first in the deck, accepting hands that do not use it
    // as the pair.
    if (eye !== null && eye !== undefined) {
      if (!validEye(schema.tiles[eye])) return false;
      // The eye is the claimed tile plus one partner out of the hand: another
      // copy of it, or a wildcard standing in for one.
      //
      // This used to collect the tiles that merely *matched* and drop the first
      // two of them, which is not the same thing: with a spare copy and a
      // wildcard both in hand it removed those two and left the claimed tile
      // itself to be melded. A hand that wins outright by pairing the claimed
      // tile was refused on that alone -- and, since the unconstrained check
      // still saw the win, the table paused for a claim that could not be made.
      return Schema.eyePartner(schema, player, eye) !== undefined;
    } else {
      for (let i = 0; i < tiles.length; i++) {
        if (!validEye(tiles[i])) continue;
        for (let j = i + 1; j < tiles.length; j++) {
          if (!eq(tiles[i], tiles[j]) && !isWild(tiles[i]) && !isWild(tiles[j])) continue;
          if (isWild(tiles[i]) && !isWild(tiles[j]) && !validEye(tiles[j])) continue;
          const remaining = [...tiles];
          remaining.splice(j, 1);
          remaining.splice(i, 1);
          if (allMeld(remaining, isWild)) return true;
        }
      }
      return false;
    }
  }

  // Which tile in `player`'s hand pairs with the claimed tile `eye` to leave a
  // hand that melds? Returns that tile, or undefined when no arrangement singles
  // one out -- a 七对 win, say, where the pair is simply the seventh pair and the
  // rest never melds into threes at all.
  //
  // `winningHand` only answers yes or no; `eyes()` has to move a specific tile
  // into the meld, so it asks here instead of assuming.
  //
  // Real copies are tried before wildcards. A wildcard is at least as flexible
  // as the tile it stands in for, so whenever pairing with one wins, pairing
  // with a real copy wins too -- which leaves the wildcard where it is more
  // interesting to look at, inside a meld.
  static eyePartner(schema, player, eye) {
    const isWild = (tile) => schema.wildcard && eq(tile, schema.wildcard);
    const eyeTile = schema.tiles[eye];
    const rest = player.up.filter((tile) => tile !== eye);
    const matches = rest.filter((tile) => eq(eyeTile, schema.tiles[tile]));
    const wildcards = rest.filter(
      (tile) => !eq(eyeTile, schema.tiles[tile]) && isWild(schema.tiles[tile]),
    );
    for (const candidate of [...matches, ...wildcards]) {
      const remaining = rest
        .filter((tile) => tile !== candidate)
        .map((tile) => schema.tiles[tile]);
      if (allMeld(remaining, isWild)) return candidate;
    }
    return undefined;
  }

  constructor(basis = {}) {
    this.name = basis.name;

    for (const position of WINDS) {
      this[position] = basis[position];
    }

    this.wind = basis.wind || "Ton";
    this.turn = basis.turn || "Ton";
    this.previousTurn = basis.previousTurn || "Ton";
    // Which seat holds the deal, and how many hands the marker has moved since
    // the seats were last shuffled. Both ride along so a reloading client and
    // the next hand agree on where the deal sits and when the table reshuffles.
    this.dealer = basis.dealer;
    this.dealerRotations = basis.dealerRotations || 0;
    this.started = basis.started || false;
    this.completed = basis.completed || false;
    this.roll = basis.roll;
    this.drawn = basis.drawn;
    this.source = basis.source;
    this.discarded = basis.discarded;
    // Won on a tile from the 海底 round, and ended with nobody out. Both ride
    // along so a reloading client and the scoreboard can tell what happened.
    this.finalDraw = basis.finalDraw || false;
    this.washedOut = basis.washedOut || false;
    // How the finished hand was scored, itemised. Rides along so a client that
    // reconnects to a completed hand -- or reloads one from the state file --
    // still has the breakdown to show.
    this.breakdown = basis.breakdown;

    // Which ruleset this table plays by. It rides on the schema rather than
    // being held beside it, which is what makes the rest of this cheap: the
    // room is written to disk as the schema, `nextGame` carries it to the next
    // hand, and the client rebuilds `new Schema(...)` from what the server
    // sends -- so the same rules are in force on both sides with nothing sent
    // to say so. A room saved before rulesets existed has no field here and
    // gets the classic rules it was played under.
    this.rules = basis.rules || DEFAULT_RULES;

    this.tiles = basis.tiles || shuffle([...tiles()]);
    this.walls = basis.walls || [...walls(this.tiles.length)];
    this.indicator = basis.indicator;
    this.wildcard = basis.wildcard;
    this.scores = basis.scores || {};
    // Whoever sat down first. They alone get the start button, so the table
    // doesn't need every player to ready up individually.
    this.host = basis.host;
  }

  hasSpace() {
    return WINDS.some((position) => !this[position]);
  }

  hasPlayer(name) {
    return WINDS.some(
      (position) => this[position] && this[position].name === name,
    );
  }

  // Like `playerWind`, but returns `undefined` instead of throwing when `name`
  // isn't seated -- for call sites that need to tolerate an unseated viewer
  // (spectators) rather than treat it as an invalid/forbidden action.
  seatOf(name) {
    return WINDS.find(
      (position) => this[position] && this[position].name === name,
    );
  }

  playerWind(name) {
    const position = this.seatOf(name);
    if (!position) {
      // The room is `name` on the schema; there has never been a `game` field,
      // so this read `... in game undefined` every time it fired.
      throw new Error(`No player ${name} in game ${this.name}`);
    }
    return position;
  }

  start() {
    this.assertStarted(false);
    this.started = true;
    this.roll = [
      Math.floor(Math.random() * 6) + 1,
      Math.floor(Math.random() * 6) + 1,
      Math.floor(Math.random() * 6) + 1,
    ];

    let [wall, stack] = this.nextDraw();
    // Deal from the dealer round the table, so the deal marker `nextGame` moved
    // is who plays first this hand. With no marker yet -- the very first hand --
    // `dealerSeat` returns the first occupied seat, the same seat the old
    // TURN_ORDER filter began at. Record it so scoring and the next hand read
    // the same dealer.
    const dealer = dealerSeat(this) || TURN_ORDER.find((position) => this[position]);
    this.dealer = dealer;
    const winds = [];
    if (dealer) {
      let seat = dealer;
      do {
        if (this[seat]) winds.push(seat);
        seat = NEXT_WIND[seat];
      } while (seat !== dealer);
    }
    // The 14th tile goes to winds[0], so the turn must point there too. Without
    // this, `turn` keeps its "Ton" default -- and if nobody took the Ton seat it
    // names an empty seat, so no client ever has `myTurn` and the game freezes
    // before the first discard.
    this.turn = winds[0];
    this.previousTurn = winds[0];
    for (let i = 0; i < 3; ++i) {
      for (const position of winds) {
        for (let j = 0; j < 2; ++j) {
          if (stack >= this.walls[wall].length) {
            stack %= this.walls[wall].length;
            wall = (wall + 1) % 4;
          }

          const tiles = this.walls[wall][stack].splice(0, 2);
          this[position].up.push(...tiles);
          stack += 1;
        }
      }
    }

    for (const position of winds) {
      if (stack >= this.walls[wall].length) {
        stack %= this.walls[wall].length;
        wall = (wall + 1) % 4;
      }

      const tile = this.walls[wall][stack].pop();
      this[position].up.push(tile);
      if (this.walls[wall][stack].length === 0) {
        stack += 1;
      }
    }

    // Every other wall access above wraps when `stack` runs off the end; this one
    // did not, so whenever dealing happened to finish on the last stack of a wall
    // -- which depends on the dice roll -- the deal crashed on `undefined.pop()`.
    // Step to the next tile that actually exists before taking the 14th.
    for (let guard = 0; guard <= this.walls.length * this.walls[wall].length; ++guard) {
      if (stack >= this.walls[wall].length) {
        stack %= this.walls[wall].length;
        wall = (wall + 1) % 4;
      }
      if (this.walls[wall][stack] && this.walls[wall][stack].length > 0) break;
      stack += 1;
    }

    const draw = this.walls[wall][stack].pop();
    this.drawn = draw;
    this.source = "front";
    this[winds[0]].up.push(draw);

    const [indWall, indStack] = this.reverseDraw();
    this.indicator = this.walls[indWall][indStack].pop();
    this.wildcard = nextTileType(this.tiles[this.indicator]);
  }

  addPlayer(name, position) {
    if (!WINDS.includes(position)) {
      throw new Error(`${position} is not a valid seat.`);
    }
    if (this[position]) {
      throw new Error(`That seat is already taken.`);
    }
    if (this.hasPlayer(name)) {
      throw new Error(`${name} already has a seat.`);
    }
    this[position] = player(name);
    // Sitting down mid-hand reserves the chair rather than joining the hand: the
    // deal has happened and there are no tiles to give out. They are visible at
    // the table straight away, and every turn, claim and scoring path skips a
    // `waiting` seat, so the hand in progress plays exactly as it would have.
    // `nextGame()` rebuilds each seat with `player(name)`, which clears the flag
    // -- that is what deals them in for the following hand.
    //
    // Refusing the seat outright was the alternative, and used to be what
    // happened; it meant a spectator had to be watching at the moment a hand
    // ended to get a chair at all.
    this[position].waiting = this.started && !this.completed;
    if (!this.host) {
      this.host = name;
    }
    // `host` rides along so every client learns who owns the start button, and
    // `waiting` because a client rebuilds the seat from this message alone. Left
    // out, every screen in the room counted a mid-hand arrival as playing: the
    // 海底 affordance is sized off `activePlayers()`, so it marked the wrong
    // tiles and warned a draw early for everybody, and the newcomer's own client
    // thought the hand was theirs to act in.
    return new Message("addPlayer", {
      position,
      name,
      host: this.host,
      waiting: this[position].waiting,
    });
  }

  removePlayer(name) {
    const position = this.playerWind(name);
    // A hand under way cannot give up a seat that is holding tiles. A seat only
    // reserved for the next hand is not part of it, though, so letting that one
    // go costs the table nothing -- and without the exception a spectator who
    // sat down and then closed the tab threw on the way out, from the middle of
    // the disconnect path.
    if (!this[position].waiting) {
      this.assertStarted(false);
    }
    delete this[position];
    if (this.host === name) {
      // Hand the start button to whoever is still here, or to the next arrival.
      const heir = WINDS.map((wind) => this[wind]).find((player) => !!player);
      this.host = heir ? heir.name : undefined;
    }
    return new Message("removePlayer", { position, host: this.host });
  }

  seatedPlayers() {
    return WINDS.map((position) => this[position]).filter((player) => !!player);
  }

  activePlayers() {
    return this.seatedPlayers().filter((player) => !player.waiting);
  }

  assertStarted(started) {
    if (this.started !== started) {
      throw new Error(
        `The game ${this.name} has ${started ? "not" : "already"} started.`,
      );
    }
  }

  // How many tiles are still sitting in the wall.
  tilesRemaining() {
    return this.walls.reduce(
      (total, wall) => total + wall.reduce((n, stack) => n + stack.length, 0),
      0,
    );
  }

  // Is the wall down to its last lap? Everything left beyond the dead wall is
  // one final draw per seated player, taken without discarding.
  finalRound() {
    return this.tilesRemaining() <= DEAD_WALL + this.activePlayers().length;
  }

  // A kong replaces from the back of the wall, and once the hand is down to its
  // last lap that is the only part left standing -- the 海底 round is counted out
  // of what remains in front of it, so spending a tile from behind moves the end
  // of the hand while it is being reached. No kong from here on: the last lap is
  // dealt as it stands.
  assertKongAllowed() {
    if (this.finalRound()) {
      throw new Error("No kong on the last lap.");
    }
  }

  // Everything still in the wall, in the order it will come off it: forward from
  // the break, and top tile first within each stack. Kongs eat the far end, so
  // the tail of this is the dead wall.
  drawOrder() {
    const order = [];
    if (this.roll === undefined) return order;
    let wall = 3 - ((sum(this.roll) + 2) % 4);
    let stack = sum(this.roll) + 1;
    const stacks = this.walls.reduce((n, w) => n + w.length, 0);
    for (let n = 0; n < stacks; n++) {
      if (stack >= this.walls[wall].length) {
        stack %= this.walls[wall].length;
        wall = (wall + 1) % 4;
      }
      const tiles = this.walls[wall][stack];
      for (let i = tiles.length - 1; i >= 0; i--) order.push(tiles[i]);
      stack += 1;
    }
    return order;
  }

  // Which tiles the 海底 round will be drawn from, and how many ordinary draws
  // are still to come before it starts.
  lastLap() {
    const order = this.drawOrder();
    const end = Math.max(0, order.length - DEAD_WALL);
    const start = Math.max(0, end - this.activePlayers().length);
    return { tiles: order.slice(start, end), drawsAway: start };
  }

  // 黄庄. Nobody got out, so the dealer takes a default win and every other seat
  // pays them a flat WASH_OUT_POINTS -- no hand bonuses, no doublings, no cap.
  // Leaving `turn` on the dealer is also what keeps the deal with them, since
  // `nextGame` reads `turn === dealer` as a 连庄 and holds the deal marker still.
  washOut() {
    const position = dealerSeat(this);
    this.completed = true;
    this.washedOut = true;
    this.turn = position;
    delete this.discarded;

    // `dealerSeat` finds nobody when every chair is empty or only reserved for
    // the next hand, and then there is no seat to take the default win and none
    // to pay it: the hand just ends. This used to read `.name` straight off an
    // undefined seat, which threw from inside the 海底 round -- the one place
    // that cannot field an exception, since it plays itself out to the end
    // without waiting on anybody.
    const dealer = position ? this[position] : undefined;
    let total = 0;
    if (dealer) {
      const winner = dealer.name;
      if (!this.scores[winner]) this.scores[winner] = 0;
      for (const wind of WINDS) {
        if (!this[wind] || this[wind].waiting || wind === position) continue;
        const loser = this[wind].name;
        if (!this.scores[loser]) this.scores[loser] = 0;
        this.scores[loser] -= WASH_OUT_POINTS;
        total += WASH_OUT_POINTS;
      }
      this.scores[winner] += total;
    }

    // 黄庄 has no hand to lay out, so there is nothing to itemise. The scoreboard
    // prints its own flat two-a-head summary for this ending; the empty shape is
    // here so `breakdown` is always present once a hand has finished.
    this.breakdown = {
      lines: [],
      losers: [],
      winnerTotal: total,
      dealer: dealer && dealer.name,
    };

    return new Message("win", {
      position,
      reveal: this.tiles,
      washedOut: true,
      kong: false,
      scores: this.scores,
      breakdown: this.breakdown,
    });
  }

  draw(position) {
    if (position !== this.turn || this.drawn !== undefined) {
      // `name` is not a variable here -- this used to throw ReferenceError and
      // bury whatever actually went wrong.
      throw new Error(`It is not ${position}'s turn to draw.`);
    }
    const [wall, stack] = this.nextDraw();
    const tile = this.walls[wall][stack].pop();
    this.drawn = tile;
    this.source = "front";
    delete this.discarded;
    this[position].up.push(tile);
    return [new Message("draw", { tile, wall, stack }), this.tiles[tile]];
  }

  exposeWildcard(player) {
    const position = this.playerWind(player);
    if (position !== this.turn) {
      throw new Error("It is not your turn.");
    }
    if (this.drawn === undefined) {
      throw new Error("You must draw first.");
    }
    if (!this.wildcard || !eq(this.tiles[this.drawn], this.wildcard)) {
      throw new Error("The drawn tile is not a wildcard.");
    }
    if (this[position].down.length === 0) {
      throw new Error("You must have exposed melds to expose a wildcard.");
    }
    const wildcardCount = this[position].up
      .filter((t) => eq(this.tiles[t], this.wildcard)).length;
    if (wildcardCount < 2) {
      throw new Error("You must have at least 2 wildcards to expose one.");
    }
    if (!this[position].exposedWildcards) this[position].exposedWildcards = [];
    this[position].exposedWildcards.push(this.drawn);
    return new Message("exposeWildcard", { position, tile: this.drawn, reveal: this.tiles[this.drawn] });
  }

  pong(position) {
    if (position === this.previousTurn) {
      throw new Error("You may not pick up your own discard.");
    }
    if (this.wildcard && eq(this.tiles[this.discarded], this.wildcard)) {
      throw new Error("Wildcard tiles cannot be used in pong.");
    }
    const hand = this[position].up;
    const discard = this.tiles[this.discarded];

    const matching = hand.filter((tile) => eq(this.tiles[tile], discard));
    if (matching.length < 2) {
      throw new Error("You must have two matching tiles to pong.");
    }
    hand.splice(hand.indexOf(matching[0]), 1);
    hand.splice(hand.indexOf(matching[1]), 1);
    const tiles = [matching[0], matching[1], this.discarded];
    this[position].down.push(tiles);
    this[this.previousTurn].discarded.pop();
    this.turn = position;
    this.drawn = this.discarded;
    this.source = "discard";
    delete this.discarded;
    const reveal = matching
      .slice(0, 2)
      .map((index) => [index, this.tiles[index]]);
    return new Message("take", { position, tiles, reveal });
  }

  exposedKong(position) {
    this.assertKongAllowed();
    if (position === this.previousTurn) {
      throw new Error("You may not pick up your own discard.");
    }
    if (this.wildcard && eq(this.tiles[this.discarded], this.wildcard)) {
      throw new Error("Wildcard tiles cannot be used in kong.");
    }
    const hand = this[position].up;
    const discard = this.tiles[this.discarded];

    const matching = hand.filter((tile) => eq(this.tiles[tile], discard));
    if (matching.length < 3) {
      throw new Error("You must have three matching tiles to kong.");
    }
    hand.splice(hand.indexOf(matching[0]), 1);
    hand.splice(hand.indexOf(matching[1]), 1);
    hand.splice(hand.indexOf(matching[2]), 1);
    const tiles = [
      matching[0],
      matching[1],
      matching[2],
      this.discarded,
      "exposed",
    ];
    this[position].down.push(tiles);
    this[this.previousTurn].discarded.pop();
    this.turn = position;
    const [wall, stack] = this.reverseDraw();
    this.drawn = this.walls[wall][stack].pop();
    this.source = "back";
    this[position].up.push(this.drawn);
    delete this.discarded;
    const reveal = matching.map((index) => [index, this.tiles[index]]);
    return [
      new Message("take", { position, tiles, wall, stack, reveal }),
      [this.drawn, this.tiles[this.drawn]],
    ];
  }

  concealedKong(player, tile) {
    this.assertKongAllowed();
    const position = this.playerWind(player);
    if (position !== this.turn) {
      throw new Error("It is not your turn.");
    }
    const tileInfo = this.tiles[tile];
    if (this.wildcard && eq(tileInfo, this.wildcard)) {
      throw new Error("Wildcard tiles cannot be used in kong.");
    }
    const matching = this[position].up.filter((tile) =>
      eq(this.tiles[tile], tileInfo),
    );
    if (matching.length !== 4) {
      throw new Error("You must have four matching tiles to kong.");
    }
    for (const tile of matching) {
      this[position].up.splice(this[position].up.indexOf(tile), 1);
    }
    const tiles = [...matching, "concealed"];
    this[position].down.push(tiles);
    const [wall, stack] = this.reverseDraw();
    this.drawn = this.walls[wall][stack].pop();
    this.source = "back";
    this[position].up.push(this.drawn);
    const reveal = matching.map((index) => [index, this.tiles[index]]);
    return [
      new Message("kong", { position, tiles, wall, stack, reveal }),
      [this.drawn, this.tiles[this.drawn]],
    ];
  }

  augmentedKong(player, tile) {
    this.assertKongAllowed();
    const position = this.playerWind(player);
    if (position !== this.turn) {
      throw new Error("It is not your turn.");
    }

    const tileInfo = this.tiles[tile];
    if (this.wildcard && eq(tileInfo, this.wildcard)) {
      throw new Error("Wildcard tiles cannot be used in kong.");
    }
    const matching = this[position].down.findIndex((meld) => {
      if (meld.length !== 3) {
        return false;
      }
      return meld
        .map((tile) => this.tiles[tile])
        .every((info) => eq(tileInfo, info));
    });
    if (matching === -1) {
      throw new Error("You do not have a pong to augment.");
    }
    this[position].up.splice(this[position].up.indexOf(tile), 1);
    this[position].down[matching].push(tile, "exposed");

    const [wall, stack] = this.reverseDraw();
    this.drawn = this.walls[wall][stack].pop();
    this.source = "back";
    this[position].up.push(this.drawn);

    const reveal = [[tile, tileInfo]];
    return [
      new Message("kong", {
        position,
        tiles: [tile, "exposed"],
        meld: matching,
        wall,
        stack,
        reveal,
      }),
      [this.drawn, this.tiles[this.drawn]],
    ];
  }

  // Which tiles in hand may be konged as 癞子 or 皮. Empty under 老武汉, which
  // has neither rule.
  //
  // 皮 is a copy of the flipped indicator tile. Only three are ever in play,
  // the fourth being the indicator itself, so there is no way to hold four and
  // make an ordinary kong of them -- which is why they need a 杠 of their own
  // rather than simply being allowed through the existing one.
  specialKongs(position) {
    if (!rulesFor(this).specialKongs) return [];
    const seat = this[position];
    if (!seat) return [];
    return seat.up.filter((index) => !!classify(this, index));
  }

  // 癞子杠 / 皮杠 / 红中杠. One tile at a time: it leaves the hand, a
  // replacement comes off the back of the wall, and the hand is the size it
  // was. Drawing from the back is what every kong does here and is what makes
  // 杠上开花 possible on the tile that follows.
  specialKong(player, tile) {
    this.assertKongAllowed();
    const position = this.playerWind(player);
    if (position !== this.turn) {
      throw new Error("It is not your turn.");
    }
    if (!this.specialKongs(position).includes(tile)) {
      throw new Error("That tile cannot be konged.");
    }
    const seat = this[position];
    seat.up.splice(seat.up.indexOf(tile), 1);
    if (!seat.konged) seat.konged = [];
    seat.konged.push(tile);

    const [wall, stack] = this.reverseDraw();
    this.drawn = this.walls[wall][stack].pop();
    this.source = "back";
    seat.up.push(this.drawn);

    // Shaped like the other kongs: `reveal` is a list of [index, tile] pairs,
    // and the replacement's own pair is added for its owner alone.
    return [
      new Message("specialKong", {
        position,
        tile,
        wall,
        stack,
        reveal: [[tile, this.tiles[tile]]],
      }),
      [this.drawn, this.tiles[this.drawn]],
    ];
  }

  // 皮 and 红中 may not be kept. A hand holding one cannot discard, and
  // `mayDeclare` will not let it win either, which together make
  // 胡牌时手里不能有皮子 true by construction rather than by a check at the end.
  // The 癞子 is not owed a 杠: konging one is a choice.
  assertNothingOwedAKong(position) {
    if (!rulesFor(this).mustKong) return;
    if (owedKongs(this, this[position]).length > 0) {
      throw new Error("You must kong your 皮 and 红中 first.");
    }
  }

  chow(position, matching) {
    if (position === this.previousTurn) {
      throw new Error("You may not pick up your own discard.");
    }
    if (this.wildcard && eq(this.tiles[this.discarded], this.wildcard)) {
      throw new Error("Wildcard tiles cannot be used in chow.");
    }

    if (matching.length !== 2) {
      throw new Error("You must choose two tiles to chow with.");
    }
    const hand = this[position].up;
    for (const tile of matching) {
      if (!hand.includes(tile)) {
        throw new Error("You do not own these tiles.");
      }
      if (this.wildcard && eq(this.tiles[tile], this.wildcard)) {
        throw new Error("Wildcard tiles cannot be used in chow.");
      }
      hand.splice(hand.indexOf(tile), 1);
    }
    const tiles = [...matching, this.discarded];
    this[position].down.push(tiles);
    this[this.previousTurn].discarded.pop();
    this.turn = position;
    this.drawn = this.discarded;
    this.source = "discard";
    delete this.discarded;
    const reveal = matching.map((index) => [index, this.tiles[index]]);
    return new Message("take", { position, tiles, reveal });
  }

  eyes(position, kong) {
    if (position === this.previousTurn) {
      throw new Error("You may not pick up your own discard.");
    }
    const discard = this.tiles[this.discarded];
    const player = { ...this[position] };
    player.up = [...player.up, this.discarded];
    if (!Schema.winningHand(this, player, this.discarded)) {
      throw new Error("You may not pick up eyes if it does not win the game.");
    }
    const tile = this.discarded;
    // Take the partner the win actually needs, when the melds pick one out.
    let partner = Schema.eyePartner(this, player, this.discarded);
    if (partner === undefined) {
      // Nothing in the melds singles one out -- a 七对 win lands here, where the
      // pair is simply the seventh pair. Any match will do, and a real copy is
      // preferred over spending the wildcard on it.
      partner = this[position].up.find((tile) => eq(this.tiles[tile], discard));
      if (partner === undefined && this.wildcard) {
        partner = this[position].up.find((tile) =>
          eq(this.tiles[tile], this.wildcard),
        );
      }
    }
    if (partner === undefined) {
      throw new Error("You have nothing to pair that tile with.");
    }
    const [leftEye] = this[position].up.splice(
      this[position].up.indexOf(partner),
      1,
    );

    this[this.previousTurn].discarded.pop();
    const eyes = [leftEye, this.discarded];
    this[position].down.push(eyes);
    this.drawn = this.discarded;
    this.source = "discard";
    this.turn = position;
    delete this.discarded;
    this.completed = true;
    if (kong) {
      // stealing someone's kong to win is worth points, so we have to watch for it specifically
      this.source = "kong";
    }
    this.updateScores(position);
    return new Message("win", { position, eyes, reveal: this.tiles, kong, scores: this.scores, breakdown: this.breakdown });
  }

  // Everything true of the finished hand, read once. The rulesets disagree
  // about what these are worth but not about what they are, so the reading
  // lives here and the pricing lives in `rules.js`.
  handFacts(position) {
    const winner = this[position];
    const allTiles = [...winner.up, ...winner.down.flat()]
      .filter((t) => typeof t === "number")
      .map((t) => this.tiles[t]);

    // The dealer (庄家) doubles the base point, but the dealer is the first
    // *occupied* seat in turn order, not necessarily Ton -- seats are chosen
    // freely now, so Ton may be empty. Comparing against a hardcoded "Ton" lost
    // the dealer double for every table where the dealer sat elsewhere.
    const dealer = dealerSeat(this);
    const isDealer = position === dealer;
    const isSelfDraw = this.source === "front" || this.source === "back";
    const isFinalDraw = !!this.finalDraw;
    // 杠上开花: won on the replacement tile drawn after making a kong. Every kong
    // -- concealed, augmented or claimed from a discard -- replaces from the back
    // of the wall and marks the draw "back", and nothing else does, so that is
    // exactly the flower on the kong.
    const isKongBloom = this.source === "back";

    const isPongpong = (() => {
      const isW = (t) => this.wildcard && eq(t, this.wildcard);
      const hasPairInDown = winner.down.some((meld) => {
        const meldTiles = meld.filter((t) => typeof t === "number");
        return meldTiles.length === 2;
      });
      const downValid = winner.down.every((meld) => {
        const meldTiles = meld
          .filter((t) => typeof t === "number")
          .map((t) => this.tiles[t]);
        return (meldTiles.length >= 3 && meldTiles.every((t) => eq(t, meldTiles[0]))) ||
          meldTiles.length === 2;
      });
      if (!downValid) return false;
      const handTiles = winner.up.map((t) => this.tiles[t]);
      const nonWild = handTiles.filter((t) => !isW(t));
      const wilds = handTiles.length - nonWild.length;

      if (hasPairInDown) {
        // The pair is already down -- a win claimed on the eyes -- so the hand
        // itself has to be triplets the whole way.
        if (allTriplets(nonWild, wilds)) return true;
        // Unless that pair is not the one 碰碰胡 wants: a hand can claim the
        // discard as its eyes and still be better read with some other pair at
        // the centre. Fold the claimed pair back in and ask for the whole shape.
        const pairMeld = winner.down.find((meld) => {
          const mt = meld.filter((t) => typeof t === "number");
          return mt.length === 2;
        });
        const pairTiles = pairMeld.filter((t) => typeof t === "number").map((t) => this.tiles[t]);
        const combined = [...handTiles, ...pairTiles];
        const combinedNonWild = combined.filter((t) => !isW(t));
        return pairAndTriplets(combinedNonWild, combined.length - combinedNonWild.length);
      }

      return pairAndTriplets(nonWild, wilds);
    })();

    const isAllClear = winner.down.length === 0 && isSelfDraw;
    // 全求人: the hand was built entirely out of other people's tiles, with
    // nothing but the eyes held back.
    //
    // Counting `down.length >= 4` did not say that. `down` holds more than melds
    // claimed from others: `eyes()` records the claimed pair there as a two-tile
    // group, and a concealed kong sits there too though nobody else supplied it.
    // Three claimed melds plus a claimed pair came to four and scored 全求人 with
    // a self-made triplet still sitting in the hand.
    //
    // Ask the hand instead. Everything taken from somebody is in `down`, so if
    // nothing but the eyes remains in `up`, nothing was built alone -- and that
    // holds however the melds are shaped, pair in `down` or not.
    const isAllFromOthers =
      !isSelfDraw &&
      winner.up.length <= 2 &&
      winner.down.every((meld) => !meld.includes("concealed"));
    const isAllPairs = (() => {
      const allIndices = [...winner.up, ...winner.down.flat().filter((t) => typeof t === "number")];
      if (allIndices.length !== 14) return false;
      if (winner.down.length > 1) return false;
      return allPairs(
        allIndices.map((t) => this.tiles[t]),
        this.wildcard,
      );
    })();
    const nonWildTiles = allTiles.filter((t) => !(this.wildcard && eq(t, this.wildcard)));
    const isAllJiang = nonWildTiles.every(
      (t) => typeof t.value === "number" && [2, 5, 8].includes(t.value),
    );
    const isAllWinds = nonWildTiles.every((t) => t.suit === "wind");
    const isAllSameKind = (() => {
      const nonWild = allTiles.filter((t) => !(this.wildcard && eq(t, this.wildcard)));
      if (nonWild.length === 0) return true;
      const suit = nonWild[0].suit;
      return nonWild.every((t) => t.suit === suit);
    })();
    const hasNoWildcard = (() => {
      if (!this.wildcard) return true;
      if (!allTiles.some((t) => eq(t, this.wildcard))) return true;
      // Ask the same hand that was just validated. `eyes()` records the claimed
      // pair as a two-tile group in `down`, which leaves `up` one short of the
      // 3n+2 shape `winningHand` will even look at -- so this re-check answered
      // "no" for every discard-pair win, no matter what the wildcards were
      // doing, and 无癞子 was never awarded on one. Fold that pair back in.
      const pair = winner.down.find((meld) => meld.length === 2);
      const restored = pair
        ? {
            ...winner,
            up: [...winner.up, ...pair],
            down: winner.down.filter((meld) => meld !== pair),
          }
        : winner;
      const noWildSchema = { ...this, wildcard: null };
      // The shape question only. Whether the table would *let* this be declared
      // is a different matter and already settled by the time a hand is being
      // scored -- re-asking it here would mean a 口口翻 hand that had not opened
      // could not be 无癞子 either, which is nonsense.
      return Schema.winsByShape(noWildSchema, restored);
    })();
    // 四癞子 -- the winning hand holds all four copies of the wildcard, wherever
    // they ended up: in hand, folded into a meld, or set aside by 亮.
    const isFourWildcards = (() => {
      if (!this.wildcard) return false;
      const held = [
        ...winner.up,
        ...winner.down.flat(),
        ...(winner.exposedWildcards || []),
      ].filter((t) => typeof t === "number");
      return held.filter((t) => eq(this.tiles[t], this.wildcard)).length >= 4;
    })();
    const kongCount = winner.down.filter((meld) => meld.length >= 5).length;
    const pairsFourOfAKind = (() => {
      if (!isAllPairs) return 0;
      const nonWild = allTiles.filter((t) => !(this.wildcard && eq(t, this.wildcard)));
      const counts = {};
      for (const t of nonWild) {
        const key = t.suit + '|' + t.value;
        counts[key] = (counts[key] || 0) + 1;
      }
      return Object.values(counts).filter((c) => c === 4).length;
    })();

    return {
      isDealer,
      isSelfDraw,
      isFinalDraw,
      isKongBloom,
      isPongpong,
      isAllClear,
      isAllFromOthers,
      isAllPairs,
      isAllJiang,
      isAllWinds,
      isAllSameKind,
      hasNoWildcard,
      isFourWildcards,
      kongCount,
      pairsFourOfAKind,
    };
  }

  // How the hand is priced, which is the half the rulesets disagree about.
  // Both scorers return the same shape -- `isSelfDraw`, a `calcLoserScore` and
  // the itemised `lines` -- so everything downstream, the scoreboard included,
  // is indifferent to which one ran.
  computeRoundScore(position) {
    return rulesFor(this).score(this, position, this.handFacts(position));
  }

  // Settles the hand and records how it was settled. The breakdown rides on the
  // schema so it survives a reconnect and the state file, and goes out with the
  // "win" message so the scoreboard can print what was actually scored rather
  // than working it out again.
  updateScores(position) {
    const { isSelfDraw, calcLoserScore, lines } = this.computeRoundScore(position);
    const winnerName = this[position].name;
    if (!this.scores[winnerName]) this.scores[winnerName] = 0;

    const losers = [];
    let winnerTotal = 0;
    for (const wind of WINDS) {
      if (this[wind] && !this[wind].waiting && wind !== position) {
        const isLoserDealer = wind === dealerSeat(this);
        const isLoserDiscarder = isSelfDraw || wind === this.previousTurn;
        const loserKongCount = this[wind].down.filter((meld) => meld.length >= 5).length;
        const rawScore = calcLoserScore(isLoserDealer, isLoserDiscarder, loserKongCount);
        // Nobody pays more than the ruleset's cap, however big the hand -- 30
        // under 老武汉, 封顶 at 2^10 under 口口翻. The raw figure travels too, so
        // the scoreboard can show what was earned beside what was paid.
        const payment = Math.min(rulesFor(this).cap, rawScore);
        const name = this[wind].name;
        if (!this.scores[name]) this.scores[name] = 0;
        this.scores[name] -= payment;
        winnerTotal += payment;

        // These sit beside a loser's name, so they are written from that seat's
        // side. 放炮 already was -- it is what the player who fed the tile did.
        // 自摸 was not: that is the winner's doing, and every loser pays the same
        // multiplier for it, so each of them was being labelled with somebody
        // else's achievement. 被自摸 says what happened to them.
        //
        // 庄家 is not here. Dealing is a property of the seat for the whole hand,
        // not something that happened in it, and the panel badges the dealer's
        // row -- naming it again in a list of causes says it twice.
        const reasons = [];
        if (isLoserDiscarder) reasons.push(isSelfDraw ? "被自摸" : "放炮");
        if (loserKongCount > 0) reasons.push(`杠x${loserKongCount}`);
        losers.push({ name, payment, rawScore, reasons });
      }
    }
    this.scores[winnerName] += winnerTotal;

    // Who was dealing, by name, so the panel can mark that row whichever side of
    // the result it fell on -- the dealer may have won or lost.
    const dealer = this[dealerSeat(this)];
    this.breakdown = { lines, losers, winnerTotal, dealer: dealer && dealer.name };
    return this.breakdown;
  }

  win(player, kong = false) {
    const position = this.playerWind(player);
    if (position !== this.turn) {
      throw new Error("You can only win on your own turn.");
    }
    if (!Schema.winningHand(this, this[position])) {
      throw new Error("You do not have a valid winning hand");
    }
    this.completed = true;
    if (kong) {
      this.source = "kong";
    }
    this.updateScores(position);
    return new Message("win", {
      position, reveal: this.tiles, kong,
      finalDraw: this.finalDraw,
      scores: this.scores,
      breakdown: this.breakdown,
    });
  }

  // Could `position` win by claiming the currently pending discard (any shape:
  // eyes, chow, or pong)? Used to decide whether a vote round can resolve a win
  // immediately rather than waiting on other seats whose votes could never
  // outrank it.
  couldWin(position) {
    if (this.discarded === undefined) return false;
    const discard = this.tiles[this.discarded];
    if (this.wildcard && eq(discard, this.wildcard)) return false;
    const playerObj = { ...this[position], up: [...this[position].up, this.discarded] };
    return Schema.winningHand(this, playerObj);
  }

  discard(name, tile) {
    const position = this.playerWind(name);
    if (position !== this.turn || this.discarded !== undefined) {
      throw new Error(`It is not ${name}'s turn to discard.`);
    }
    if (this.wildcard && eq(this.tiles[tile], this.wildcard)) {
      throw new Error("Wildcard tiles cannot be discarded.");
    }
    this.assertNothingOwedAKong(position);
    const tileIndex = this[position].up.indexOf(tile);
    if (tileIndex === -1) {
      throw new Error(`Player ${name} does not hold tile ${tile}`);
    }
    this[position].up.splice(tileIndex, 1);
    this[position].discarded.push(tile);
    this.discarded = tile;
    delete this.drawn;
    this.nextTurn();
    const discard = this.tiles[tile];
    const isWild = this.wildcard && eq(discard, this.wildcard);
    let hasPongClaims = false;
    if (!isWild) {
      for (const wind of WINDS) {
        if (!this[wind] || this[wind].waiting || wind === position) continue;
        const hand = this[wind].up.map((t) => this.tiles[t]);
        if (hand.filter((t) => eq(t, discard)).length >= 2) { hasPongClaims = true; break; }
        const playerObj = { ...this[wind], up: [...this[wind].up, tile] };
        // Don't force `tile` as the eye here: that only detects a win where the
        // discard completes the pair, missing a win where it completes a run (chow).
        if (Schema.winningHand(this, playerObj)) { hasPongClaims = true; break; }
      }
    }
    return new Message("discard", { position, tile, reveal: discard, hasClaims: hasPongClaims });
  }

  nextTurn() {
    this.previousTurn = this.turn;
    do {
      this.turn = NEXT_WIND[this.turn];
    } while (!this[this.turn] || this[this.turn].waiting);
  }

  votePriority() {
    return [
      this.turn,
      NEXT_WIND[this.turn],
      NEXT_WIND[NEXT_WIND[this.turn]],
      NEXT_WIND[NEXT_WIND[NEXT_WIND[this.turn]]],
    ];
  }

  nextDraw() {
    if (this.walls.every((wall) => wall.every((stack) => stack.length === 0))) {
      throw new Error("There are no more tiles to be drawn.");
    }
    let wall = 3 - ((sum(this.roll) + 2) % 4);
    let stack = sum(this.roll) + 1;
    for (;;) {
      if (stack >= this.walls[wall].length) {
        stack %= this.walls[wall].length;
        wall = (wall + 1) % 4;
      }
      if (this.walls[wall][stack].length !== 0) {
        break;
      }
      stack += 1;
    }
    return [wall, stack];
  }

  reverseDraw() {
    if (this.walls.every((wall) => wall.every((stack) => stack.length === 0))) {
      throw new Error("There are no more tiles to be drawn.");
    }
    let wall = 3 - ((sum(this.roll) + 2) % 4);
    let stack = sum(this.roll);
    for (;;) {
      if (stack >= this.walls[wall].length) {
        stack %= this.walls[wall].length;
        wall = (wall + 1) % 4;
      }
      if (stack < 0) {
        wall = (wall + 3) % 4;
        stack = this.walls[wall].length - 1;
      }
      if (this.walls[wall][stack].length !== 0) {
        break;
      }
      stack -= 1;
    }
    return [wall, stack];
  }
}
