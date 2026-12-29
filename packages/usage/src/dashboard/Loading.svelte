<!-- Grey shapes while the first read runs, in place of "no accounts yet". -->
<script lang="ts">const cards = [0, 1, 2, 3, 4, 5];</script>
<div class="wait" aria-busy="true" role="status" aria-label="Loading accounts"><div class="three">{#each { length: 3 } as _}<span class="box low"></span>{/each}</div><div class="three">{#each cards as card (card)}<span class="box"><i style="width:40%"></i><i style="width:70%"></i><i class="bar"></i><i style="width:55%"></i><i class="bar"></i></span>{/each}</div></div>

<style>
  .wait { display: grid; gap: var(--ui-space-5); } .three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--ui-space-3); } .box { display: grid; align-content: start; gap: .875rem; min-height: 9rem; padding: var(--ui-space-4); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } .low { min-height: 5rem; } i { height: .75rem; border-radius: .25rem; background: var(--ui-color-surface-sunken); animation: pulse 1.4s ease-in-out infinite; } .bar { height: 1rem; } @keyframes pulse { 50% { opacity: .45; } } @media (prefers-reduced-motion: reduce) { i { animation: none; } } @container (max-width: 760px) { .three { grid-template-columns: minmax(0, 1fr); } .three .box:nth-child(n + 4) { display: none; } }
</style>
