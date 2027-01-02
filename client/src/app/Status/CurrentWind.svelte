<script>
  export let wind;
  // Which ruleset is in force. It is chosen in the lobby and shown on the room
  // line there, but that line belongs to the seat list and the seat list is
  // gone once the deal happens -- so during the hand itself, the part that
  // matters, nothing said which game this was. It sits under the prevailing
  // wind because that is the other standing fact about the table.
  export let rules = 'classic';

  const CHARACTER = {
    Pei: '北',
    Nan: '南',
    Shaa: '西',
    Ton: '东',
  };

  const RULE_NAME = { classic: '老武汉', koukou: '口口翻', kaikou: '开口翻' };
</script>

<div class="wind">
  <span class="character">{CHARACTER[wind]}</span>
  <span class="rules">{RULE_NAME[rules] || RULE_NAME.classic}</span>
</div>

<style>
  .wind {
    position: fixed;
    top: 0;
    right: 0;
    padding: clamp(12px, 3vw, 32px);
    color: white;
    font-family: var(--font-chinese);
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.1;
  }

  .character {
    font-size: clamp(16pt, 4vw, 24pt);
  }

  /* Quiet: it changes once a session at most, and the wind above it is the
     thing worth reading at a glance. */
  .rules {
    font-size: clamp(7pt, 1.6vw, 9pt);
    opacity: 0.55;
  }
</style>
