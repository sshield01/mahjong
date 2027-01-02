<div class="container">
  <!-- Not 老武汉 any more: that is one of the two rulesets a table can pick,
       not what the app is. The name of the ruleset in play is shown in the
       lobby beside the room code, and during the hand under the prevailing
       wind. -->
  <h1 class="title">朋友一起打武汉麻将</h1>
  <h2 class="subtitle">Wuhan Mahjong with Friends</h2>
  <slot />
</div>

<style>
  .container {
    margin: clamp(20px, 8vh, 100px) clamp(16px, 5vw, 100px);
  }

  .title, .subtitle {
    font-family: var(--font-chinese);
    text-align: center;
    margin: 0;
  }

  .title {
    font-size: clamp(24pt, 6vw, 48pt);
  }

  .subtitle {
    font-size: clamp(14pt, 3vw, 24pt);
  }
</style>
