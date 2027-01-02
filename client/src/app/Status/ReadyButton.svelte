<script>
  import context from '../../game/context.js';

  const { socket, store, myName } = context();

  const MINIMUM_PLAYERS = 2;

  // Only the host sees this, so it is the single control that starts the table --
  // no per-player ready step.
  $: seated = ['Ton', 'Nan', 'Shaa', 'Pei'].filter(position => $store[position]).length;
  $: enough = seated >= MINIMUM_PLAYERS;

  let starting = false;
  let error = null;

  // Which rules the table plays by, settled before the deal because it changes
  // what a win is, not just what one pays. Only the host chooses; everybody
  // sees the answer on the room line, so nobody sits down to the wrong game.
  const RULESETS = [
    { id: 'classic', label: '老武汉', note: '七对、门清，满三十封顶' },
    { id: 'koukou', label: '口口翻', note: '口口计番，六番起胡，十番封顶' },
    { id: 'kaikou', label: '开口翻', note: '开口计一番，四番起胡，七番封顶' },
  ];
  $: chosen = $store.rules || 'classic';

  let changing = false;
  async function choose(id) {
    if (id === chosen || changing || starting) return;
    changing = true;
    error = null;
    try {
      await socket.send('setRules', { rules: id });
    } catch (e) {
      error = typeof e === 'string' ? e : (e && e.message) || 'Could not change the rules.';
    } finally {
      changing = false;
    }
  }

  async function start() {
    if (!enough || starting) return;
    starting = true;
    error = null;
    try {
      await socket.send('startGame');
    } catch (e) {
      error = typeof e === 'string' ? e : (e && e.message) || 'Could not start.';
    } finally {
      starting = false;
    }
  }
</script>

<div class="rules" role="radiogroup" aria-label="规则">
  {#each RULESETS as ruleset}
    <button
      class="rule {chosen === ruleset.id ? 'chosen' : ''}"
      role="radio"
      aria-checked={chosen === ruleset.id}
      disabled={changing || starting}
      on:click={() => choose(ruleset.id)}
    >
      <span class="rule-name">{ruleset.label}</span>
      <span class="rule-note">{ruleset.note}</span>
    </button>
  {/each}
</div>

<button class='button' disabled={!enough || starting} on:click={start}>
  {#if error}
    {error}
  {:else if enough}
    开始
  {:else}
    等待玩家入座
  {/if}
</button>

<style>
  /* Directly above the start button, because it is the other half of the same
     decision and the last moment it can be made. */
  .rules {
    position: fixed;
    left: 50%;
    bottom: clamp(78px, 11vh, 112px);
    transform: translateX(-50%);
    display: flex;
    gap: 8px;
  }

  .rule {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 6px 14px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    border-radius: 14px;
    background: rgba(0, 0, 0, 0.6);
    color: rgba(255, 255, 255, 0.65);
    font-family: var(--font-chinese);
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s, color 0.15s;
  }

  .rule-name {
    font-size: clamp(11pt, 3vw, 13pt);
  }

  .rule-note {
    font-size: clamp(7pt, 2vw, 9pt);
    opacity: 0.7;
  }

  .rule:not(:disabled):hover {
    color: white;
    border-color: rgba(255, 255, 255, 0.4);
  }

  .rule.chosen {
    background: rgba(45, 85, 55, 0.9);
    border-color: var(--green);
    color: white;
  }

  .rule:focus-visible {
    outline: 2px solid var(--green);
    outline-offset: 2px;
  }

  .rule:disabled {
    cursor: default;
  }

  .button {
    position: fixed;
    left: 50%;
    bottom: clamp(20px, 5vh, 50px);
    width: min(300px, 70vw);
    height: 50px;
    transform: translateX(-50%);

    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 28px;
    background: rgba(0, 0, 0, 0.7);
    font-family: var(--font-chinese);
    font-size: clamp(14pt, 4vw, 16pt);
    color: white;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }

  /* Enabled it is the primary action of the lobby, so it earns the accent on
     hover rather than the dark pill it wears at rest -- and press feedback it
     had none of before. */
  .button:not(:disabled):hover {
    background: rgba(45, 85, 55, 0.9);
    border-color: var(--green);
  }

  .button:not(:disabled):active {
    transform: translateX(-50%) translateY(1px);
  }

  .button:focus-visible {
    outline: 2px solid var(--green);
    outline-offset: 2px;
  }

  .button:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>
