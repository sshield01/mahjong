import Schema, { player, eq } from "../lib/schema.js";
import { get } from "svelte/store";

// How long this seat's own claim clock runs -- the visible countdown that puts
// 想想/过 on screen and answers for the player if they never do.
const CLAIM_DURATION = 8000;

// How long a seat with nothing to decide holds the round open so that somebody
// who *does* hold a claim gets a chance to press it. Silent: no buttons appear,
// because there is no decision to make.
//
// These were one constant doing both jobs, which is why the claim countdown
// could not be shortened on its own -- every change to it also changed how long
// everyone else's turn was held up. They are separate now and happen to be
// equal; the claim clock can be set to whatever suits without touching the
// courtesy delay.
const COURTESY_DELAY = 8000;

let haClaimsHandle = null;
// The pending auto-ignore for a seat with nothing to decide, held so it can be
// cast the moment another seat acts instead of idling out its full delay.
let haClaimsFallback = null;
// Drop the pending courtesy ignore and its handle together, for the same reason
// `clearAutoDraw` drops its pair: a live handle with no fallback, or a fallback
// whose timeout has already fired, is what lets one be read as still waiting
// and cast twice.
const clearCourtesyIgnore = () => {
  window.clearTimeout(haClaimsHandle);
  haClaimsHandle = null;
  haClaimsFallback = null;
};

// A short beat before the client draws for you on a plain turn, so the tile the
// previous player discarded has a moment to land on the table before your own
// new tile pops into hand. Purely cosmetic: this draw vote pre-empts nobody (the
// round still waits for every seat, and any real claim outranks Draw), so the
// pause only affects how the sequence reads, never who wins the round. Cleared
// on the next "discard"/"draw" so it never fires against a stale position.
const AUTO_DRAW_DELAY = 500;
let autoDrawHandle = null;
// The turn player's held-back draw, kept alongside its handle so the "vote" case
// can cast it the instant another seat acts -- see the note there.
let autoDrawFallback = null;
// Drop the pending auto-draw and its handle together. The two must never drift
// apart: a live handle with no fallback (or the reverse) is what lets a fired or
// stale timeout be read as a draw still waiting and cast a second time.
const clearAutoDraw = () => {
  window.clearTimeout(autoDrawHandle);
  autoDrawHandle = null;
  autoDrawFallback = null;
};

// A meld or win claim (碰/杠/吃/胡), as opposed to a pass (过), the turn player's
// own 摸, or the discard that opened the round. Only a real claim needs another
// seat's held-back draw brought forward; an incoming pass never resolves the
// round any sooner, so reacting to it would just cut the pacing beat short.
const isClaimVote = (vote) =>
  vote && vote.method !== "Ignore" && vote.method !== "Draw" && vote.method !== "Discard";

// This seat's own claim clock, kept so it can be given back after 想想.
//
// 想想 clears the countdown's handle and leaves it cleared: nothing in the
// message loop ever restored it, so a seat that pressed it would never answer on
// its own. That is harmless while the others are still deciding -- but a round
// resolves only once every seat has answered, so once somebody actually claims,
// their 碰 sits waiting on the paused seat and looks as though the button did
// nothing. `wait()` was careful to keep 过 available for exactly this reason;
// what was missing is that nothing obliges anyone to press it.
//
// 想想 asks for a moment to think, not for a hold on the hand. Once a real claim
// has landed the table is waiting on this seat alone, so the clock comes back --
// briefly, and visibly, rather than answering for them on the spot.
const RESUME_AFTER_CLAIM = 3000;
let claimFallback = null;

const clearClaimClock = (timer) => {
  window.clearTimeout((get(timer) || {}).handle);
  claimFallback = null;
};

// Everything a vote round leaves armed: this seat's claim clock, the turn
// player's held-back draw, and a bystander's pending courtesy ignore.
//
// The first two were torn down at every message that ends a round; the third was
// not -- it was cleared in "discard" and "vote" and nowhere else, so it outlived
// a "take", a "draw" and even a "win". Nothing came of it, because `fallback`
// re-reads `currentVotes` before sending and the round it belonged to has
// resolved by then, but it is the same handle-and-fallback drift the notes above
// warn about, surviving only on a guard somewhere else. Tear all three down
// together and there is nothing to reason about.
const clearPendingVotes = (timer) => {
  clearClaimClock(timer);
  clearAutoDraw();
  clearCourtesyIgnore();
};

// Does this seat hold a claim on the tile currently on the table? Exported for
// the tests: this is what arms the claim clock, and getting it wrong is silent --
// a seat with no clock casts its automatic vote and the claim is gone before
// anyone sees a button.
export function hasActions(schema, myWind) {
  if (!myWind) return false; // a spectator has no hand to act with
  if (!schema.discarded && schema.discarded !== 0) return false;
  if (schema.previousTurn === myWind) return false;
  // Tiles this client isn't allowed to see are null, so every read here has to
  // tolerate that. A throw would escape the handler's `for(;;)` loop and kill
  // this client's message processing for good -- indistinguishable from a freeze.
  const discard = schema.tiles[schema.discarded];
  if (!discard) return false;
  const isWild = (t) => t && schema.wildcard && eq(t, schema.wildcard);
  if (isWild(discard)) return false;
  const hand = schema[myWind].up;
  const handTiles = hand.map(t => schema.tiles[t]).filter(Boolean);
  const matching = handTiles.filter(t => eq(t, discard));
  if (matching.length >= 2) return true;
  // The runs this discard could complete. Worked out for every seat, not just
  // the one in turn: taking the tile as a 吃 is the turn player's privilege, but
  // *winning* on it is not, and the server agrees -- `chow` refuses only your own
  // discard, and a Win vote outranks everything else in the round.
  const runPartners = (() => {
    if (typeof discard.value !== 'number') return [];
    const ofSuit = hand.filter(t => {
      const info = schema.tiles[t];
      return info && info.suit === discard.suit && !isWild(info);
    });
    const at = (value) => ofSuit.find(t => schema.tiles[t].value === value);
    const [below2, below1, above1, above2] = [
      at(discard.value - 2), at(discard.value - 1),
      at(discard.value + 1), at(discard.value + 2),
    ];
    return [[below2, below1], [below1, above1], [above1, above2]]
      .filter(pair => pair.every(t => typeof t === 'number'));
  })();

  if (schema.turn === myWind && runPartners.length > 0) return true;

  // A hand that goes out on the run itself. This used to hang off the turn check
  // above, on the reasoning that a chow win was covered by it -- but off-turn
  // that check never runs, so a win completed by a run was seen by nobody. The
  // table offered the 胡 (Tiles.svelte builds those offers for any seat) while
  // the clock never armed: no 想想, no 过, the discard not claimable from the big
  // tile, and this client voting the win away.
  for (const tiles of runPartners) {
    const withRun = { ...schema[myWind] };
    withRun.up = hand.filter(t => !tiles.includes(t));
    withRun.down = [...schema[myWind].down, [...tiles, schema.discarded]];
    try {
      if (Schema.winningHand(schema, withRun)) return true;
    } catch (e) {}
  }

  const playerObj = { ...schema[myWind] };
  playerObj.up = [...hand, schema.discarded];
  // The last shape left: the discard taken as the eye pair. Deliberately the
  // eye-constrained question -- asking the unconstrained one reported claims that
  // were never on offer, such as a hand winning by putting the discard in a
  // triplet beside a wildcard, which nothing can meld. Off-turn that merely
  // raised 想想/过 for an impossible claim; on your own turn it suppressed the
  // automatic vote, and the table sat waiting on a player with no button to press.
  try {
    if (Schema.winningHand(schema, playerObj, schema.discarded)) return true;
  } catch (e) {}
  return false;
}

export default async function handler(
  schema,
  { socket, store, timer, selection, selectionSets, currentVotes, absent },
) {
  store.set(new Schema(schema));
  for (;;) {
    const message = await socket.recv();

    const schema = new Schema(get(store));
    switch (message.subject) {
      case "addPlayer": {
        const { position, name, host, waiting } = message.body;
        schema[position] = player(name);
        // Someone sitting down mid-hand has reserved the chair, not joined the
        // hand. `player()` starts everyone off active, so without this the seat
        // counts towards `activePlayers()` on every screen and the table is
        // measured against a player who is not in it.
        schema[position].waiting = !!waiting;
        if (host !== undefined) schema.host = host;
        store.set(schema);
        break;
      }
      case "removePlayer": {
        const { position, host } = message.body;
        delete schema[position];
        // The host may have just left, handing the start button to someone else.
        schema.host = host;
        store.set(schema);
        break;
      }
      case "hostChanged": {
        schema.host = message.body.host;
        store.set(schema);
        break;
      }
      case "playerDisconnected": {
        absent.update((names) => new Set(names).add(message.body.name));
        break;
      }
      case "playerConnected": {
        absent.update((names) => {
          const next = new Set(names);
          next.delete(message.body.name);
          return next;
        });
        break;
      }
      case "playerReady": {
        // Someone asked for another game. Keyed by name rather than seat, since
        // seats rotate between games and a client still on the scoreboard is
        // holding the previous game's layout.
        const seat = schema.seatOf(message.body.name);
        if (seat && schema[seat]) {
          schema[seat].ready = true;
          store.set(schema);
        }
        break;
      }
      // The host changed which rules the table will play by. Arrives as a whole
      // schema, like "start", because the ruleset rides on it -- and once the
      // store holds it, every `winningHand` this client asks is already obeying
      // the new rules, since the rules live in the schema the question is asked
      // about. Nothing else has to be told.
      case "rules": {
        store.set(new Schema(message.body));
        break;
      }
      case "start": {
        // A fresh hand owes nothing to the last one. Anything still armed when
        // the next game begins can only fire into it.
        clearPendingVotes(timer);
        timer.set(null);
        store.set(new Schema(message.body));
        break;
      }
      case "discard": {
        clearPendingVotes(timer);
        timer.set(null);
        const { position, tile, reveal, hasClaims } = message.body;
        currentVotes.set({ [position]: { method: "Discard", priority: 0 } });
        schema.tiles[tile] = reveal;
        const index = schema[position].up.indexOf(tile);
        schema[position].up.splice(index, 1);
        schema[position].discarded.push(tile);
        schema.discarded = tile;
        delete schema.drawn;
        schema.nextTurn();
        store.set(schema);
        const myWind = schema.seatOf(socket.name);
        if (myWind && !schema[myWind].waiting && position !== myWind) {
          // Fallback vote if I never act: draw on my own turn, otherwise ignore.
          // This must stay a real vote (never a bare "ignore" for the turn player) since
          // `Draw` is the one vote the server always knows how to resolve.
          const fallback = () => {
            if (get(currentVotes)[myWind]) return;
            const action = schema.turn === myWind ? "draw" : "ignore";
            socket.send(action).catch(() => {});
          };
          // Away means away. Every branch below is about giving a player time to
          // decide, and the one for your own turn hands the table over to you
          // and waits indefinitely -- which is the last thing to do for someone
          // who has said they are not here. Answer at once and let the server
          // play the seat.
          if (get(absent).has(socket.name)) {
            fallback();
            break;
          }

          // Held for the "vote" case: whichever branch below runs, if a real claim
          // arrives from another seat while this one still has not answered, this
          // is what eventually answers for it. See the note there.
          claimFallback = fallback;

          const iHaveClaim = hasActions(schema, myWind);
          if (schema.turn === myWind && iHaveClaim) {
            // My turn and a real choice of my own (chow/pong/win): no auto-vote,
            // no clock. I act through the table -- click the wall to draw, or the
            // discard to claim it.
          } else if (schema.turn === myWind) {
            // My turn but nothing to weigh, so vote Draw even when someone else
            // holds a claim. It pre-empts nobody: the round still waits for every
            // seat, and Pong/Kong/Win outrank Draw at resolution. Waiting on
            // `hasClaims` here just stalled the round -- the pong could not
            // complete until I manually clicked the wall.
            //
            // A short beat first, though, so the discard that just landed is
            // readable before the draw pulls the table on -- casting it instantly
            // made the board jump. `fallback` re-checks the vote before sending,
            // so acting manually in the meantime simply pre-empts this.
            //
            // The callback clears the pair on its way through: a fired timeout
            // still leaves a truthy handle behind, and the "vote" case below
            // takes that as a draw still waiting and casts it a second time.
            autoDrawFallback = fallback;
            autoDrawHandle = window.setTimeout(() => {
              clearAutoDraw();
              fallback();
            }, AUTO_DRAW_DELAY);
          } else if (iHaveClaim) {
            // My own claim. `timer.set` is what makes 想想/过 appear, so this is
            // the one case that gets a visible, pausable countdown.
            timer.set({
              start: Date.now(),
              paused: false,
              duration: CLAIM_DURATION,
              handle: window.setTimeout(fallback, CLAIM_DURATION),
            });
          } else if (hasClaims) {
            // Someone else may claim, but I have nothing to decide. Delay my
            // auto-vote so their claim isn't cut off -- deliberately a bare
            // setTimeout rather than `timer.set`, so no buttons appear on a seat
            // with no decision to make.
            //
            // The delay is only there to hold the round open until a claimer has
            // had the chance to act. Once any of them actually votes (the "vote"
            // case brings this forward), there is nothing left to wait for, so
            // the pending ignore is kept here to be cast the moment that happens
            // rather than idling out the full duration -- which otherwise made a
            // claim that resolved instantly still sit for the remaining seconds.
            haClaimsFallback = fallback;
            haClaimsHandle = window.setTimeout(fallback, COURTESY_DELAY);
          } else {
            // Nobody has any claim on this discard -- keep things moving.
            fallback();
          }
        }
        break;
      }
      case "draw": {
        clearPendingVotes(timer);
        selectionSets.set([]);
        selection.set(new Set());
        timer.set(null);
        const { tile, wall, stack, reveal } = message.body;
        if (reveal) {
          schema.tiles[tile] = reveal;
        }
        schema.walls[wall][stack].pop();
        schema[schema.turn].up.push(tile);
        schema.drawn = tile;
        schema.source = "front";
        delete schema.discarded;
        store.set(schema);
        break;
      }
      case "take": {
        clearPendingVotes(timer);
        selectionSets.set([]);
        selection.set(new Set());
        timer.set(null);
        const { position, wall, stack, tiles, reveal } = message.body;
        schema[position].down.push(tiles);
        schema[schema.previousTurn].discarded.pop();
        for (const [index, tile] of reveal) {
          schema.tiles[index] = tile;
        }
        for (const tile of tiles) {
          const index = schema[position].up.indexOf(tile);
          if (index !== -1) schema[position].up.splice(index, 1);
        }
        if (wall !== undefined && stack !== undefined) {
          schema.drawn = schema.walls[wall][stack].pop();
          schema[position].up.push(schema.drawn);
          schema.source = "back";
        } else {
          schema.drawn = schema.discarded;
          schema.source = "discard";
        }
        delete schema.discarded;
        schema.turn = position;
        store.set(schema);
        break;
      }
      // 癞子杠 / 皮杠. The tile goes aside rather than into `down` -- it is not
      // a meld and must not take a meld's place -- and a replacement comes off
      // the back, so the hand is the size it was. Everyone pops the same stack;
      // only its owner was told what the replacement is.
      case "specialKong": {
        clearPendingVotes(timer);
        timer.set(null);
        const { position, tile, wall, stack, reveal } = message.body;
        for (const [index, info] of reveal) {
          if (info) schema.tiles[index] = info;
        }
        const held = schema[position].up.indexOf(tile);
        if (held !== -1) schema[position].up.splice(held, 1);
        if (!schema[position].konged) schema[position].konged = [];
        schema[position].konged.push(tile);
        schema.drawn = schema.walls[wall][stack].pop();
        schema.source = "back";
        schema[position].up.push(schema.drawn);
        store.set(schema);
        break;
      }
      case "kong": {
        // A concealed or augmented kong is taken on your own turn, after the
        // draw, so the round before it has already resolved and there should be
        // nothing armed. "Should be" is the reason to say it: this is the one
        // board-changing message that tore nothing down.
        clearPendingVotes(timer);
        timer.set(null);
        const { position, wall, stack, tiles, meld, reveal } = message.body;
        if (meld === undefined) {
          schema[position].down.push(tiles);
        } else {
          schema[position].down[meld].push(...tiles);
        }
        for (const [index, tile] of reveal) {
          schema.tiles[index] = tile;
        }
        for (const tile of tiles) {
          const index = schema[position].up.indexOf(tile);
          if (index !== -1) schema[position].up.splice(index, 1);
        }
        schema.drawn = schema.walls[wall][stack].pop();
        schema.source = "back";
        schema[position].up.push(schema.drawn);
        store.set(schema);
        break;
      }
      case "vote": {
        const { position, vote } = message.body;
        currentVotes.update((votes) => ({ ...votes, [position]: vote }));
        // A seat waiting only to keep the round open (the `hasClaims` branch of
        // "discard") was giving claimers time to act. Someone just did, so there
        // is no longer anything to wait for -- cast the pending ignore now rather
        // than making everyone sit out the rest of the delay. Priority 0 means it
        // can only ever resolve a round every claimer has already answered, so
        // bringing it forward cuts nobody off.
        if (haClaimsFallback) {
          const pending = haClaimsFallback;
          clearCourtesyIgnore();
          pending();
        }
        // The turn player's draw is held back purely for pacing (AUTO_DRAW_DELAY),
        // and it pre-empts nobody -- Draw is the lowest priority at resolution. But
        // a round only resolves once *every* seat has voted, and a 碰/杠 is not a
        // win, so it cannot resolve the round on its own: it sits waiting on the
        // turn player's still-pending draw. A real claim just landed, so bring that
        // draw forward now instead of stalling out the delay (or, if the turn player
        // held a claim so no auto-draw was armed, until they manually drew) -- which
        // is what made a pressed 碰/杠 do nothing until the next player drew.
        //
        // Only for a claim, though. A bystander's auto-过 arrives here too, and it
        // never resolves the round any sooner -- reacting to it would just cut the
        // pacing beat short in the ordinary flow where nobody claims at all.
        if (isClaimVote(vote) && autoDrawHandle) {
          const pendingDraw = autoDrawFallback;
          clearAutoDraw();
          if (pendingDraw) pendingDraw();
        }

        // The other half of the same stall, and the larger half. A round resolves
        // only once every seat has answered, so a claim that has landed is waiting
        // on whoever has not -- and two seats can sit there with no clock running
        // at all, never answering by themselves:
        //
        //   - the turn player holding a claim of their own, who is given no clock
        //     and no auto-vote on purpose, because the table is theirs to take;
        //   - anyone who pressed 想想, which stops their countdown and nothing
        //     ever started it again.
        //
        // Both are right while the table is still deciding. Neither is right once
        // somebody has actually claimed: from that moment the round is waiting on
        // this seat alone, and the other player's 碰 looks as though the button
        // did nothing -- until the turn player happens to draw, which is what
        // finally resolves it.
        //
        // So: give this seat a clock. Short, and visibly running rather than
        // silent, so the decision comes due in front of the player instead of
        // being answered for them.
        if (isClaimVote(vote) && claimFallback) {
          const mine = schema.seatOf(socket.name);
          const clock = get(timer);
          const idle = !clock || clock.paused;
          if (mine && idle && !get(currentVotes)[mine]) {
            const resume = claimFallback;
            // `clock` is null for the turn player, who was never given one.
            window.clearTimeout((clock || {}).handle);
            timer.set({
              start: Date.now(),
              paused: false,
              duration: RESUME_AFTER_CLAIM,
              handle: window.setTimeout(resume, RESUME_AFTER_CLAIM),
            });
          }
        }
        break;
      }
      case "exposeWildcard": {
        const { position, tile, reveal } = message.body;
        if (reveal) schema.tiles[tile] = reveal;
        if (!schema[position].exposedWildcards) schema[position].exposedWildcards = [];
        schema[position].exposedWildcards.push(tile);
        store.set(schema);
        break;
      }
      case "win": {
        clearPendingVotes(timer);
        selectionSets.set([]);
        selection.set(new Set());
        timer.set(null);
        const { position, eyes, reveal, kong, scores, washedOut, finalDraw, breakdown } = message.body;
        schema.turn = position;
        schema.tiles = reveal;
        schema.completed = true;
        // How the hand was scored, itemised by the same code that did the
        // scoring. The scoreboard prints this rather than deriving it a second
        // time from the finished hand, which is what used to drift.
        schema.breakdown = breakdown;
        // 黄庄 has no winning hand to lay out, and 海底捞 adds a bonus line --
        // the scoreboard needs to know which ending this was.
        schema.washedOut = !!washedOut;
        schema.finalDraw = !!finalDraw;
        if (scores) schema.scores = scores;
        if (eyes !== undefined) {
          for (const tile of eyes) {
            const index = schema[position].up.indexOf(tile);
            if (index !== -1) schema[position].up.splice(index, 1);
          }
          schema[position].down.push(eyes);
          schema[schema.previousTurn].discarded.pop();
          schema.source = "discard";
        }
        if (kong) {
          schema.source = "kong";
        }
        delete schema.discarded;
        store.set(schema);
        break;
      }
      default:
        console.warn(`Message went unhandled!`);
    }
  }
}
