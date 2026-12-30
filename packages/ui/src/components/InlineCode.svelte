<!-- Plain text with `code` spans for variable names and commands. A name is never broken: it moves to the next line whole, with the full stop or comma after it, and one longer than the line ends in an ellipsis with the full name on hover. -->
<script lang="ts">
  let { text }: { text: string } = $props();
  /** `code` spans and bare VARIABLE_NAMES, each with the punctuation that follows. */
  const NAME = /`([^`]+)`([.,;:]?)|([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)([.,;:]?)/g;
  const parts = $derived.by(() => { const out: Array<{ text: string; name?: 'code' | 'var'; after?: string }> = []; let at = 0; for (const found of text.matchAll(NAME)) { if (found.index > at) out.push({ text: text.slice(at, found.index) }); out.push(found[1] ? { text: found[1], name: 'code', after: found[2] } : { text: found[3], name: 'var', after: found[4] }); at = found.index + found[0].length; } if (at < text.length) out.push({ text: text.slice(at) }); return out; });
</script>

{#each parts as part}{#if part.name}<span class="keep"><span class={part.name} data-ui-tip={part.text}>{part.text}</span>{part.after}</span>{:else}{part.text}{/if}{/each}

<style>
  .keep { display: inline-flex; max-width: 100%; vertical-align: bottom; } .keep > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .code { font-family: var(--ui-usage-mono, monospace); font-size: .92em; }
</style>
