<!--
  The hint shown beside whatever the pointer rests on or the keyboard focuses. Mount it once, inside `ui-root`; any
  element then gets a hint with `data-ui-tip="…"` (line breaks are kept). Text cut off with an ellipsis shows in full
  without any attribute. It also takes over `title` attributes, so
  IconButton's own hint looks the same; without this component they stay the browser's. Escape, a press or scrolling
  hides it. It sits in the top layer, above dialogs, and never takes the pointer.
-->
<script lang="ts">
  const TARGET = '[data-ui-tip], [title]';
  const DELAY = 450;
  /** Moving from one hint to the next within this time shows the next one at once. */
  const WARM = 300;
  const GAP = 6;
  const EDGE = 8;

  const id = $props.id();
  let tip = $state<HTMLElement>();
  let text = $state('');
  let target: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hiddenAt = -Infinity;
  let described = false;

  function read(element: HTMLElement) {
    const title = element.getAttribute('title');
    if (title !== null) {
      // The browser would show its own hint as well.
      element.removeAttribute('title');
      element.dataset.uiTip = title;
    }
    return element.dataset.uiTip ?? '';
  }

  const isCut = (element: Element) => element.scrollWidth > element.clientWidth && getComputedStyle(element).textOverflow === 'ellipsis';

  /** The cut-off text under the pointer, or in the focused control, unless something nearer has a hint of its own. */
  function cutText(from: Element, hinted: Element | null, focused: boolean) {
    if (focused) return hinted ? null : [...from.querySelectorAll<HTMLElement>('*')].find(isCut) ?? null;
    for (let element: Element | null = from; element && element !== hinted; element = element.parentElement) {
      if (element instanceof HTMLElement && isCut(element)) return element;
    }
    return null;
  }

  function hide() {
    clearTimeout(timer);
    if (tip?.matches(':popover-open')) {
      tip.hidePopover();
      hiddenAt = performance.now();
    }
    if (described) target?.removeAttribute('aria-describedby');
    described = false;
    target = null;
  }

  function show() {
    if (!tip || !target?.isConnected) return hide();
    tip.textContent = text;
    tip.showPopover();
    const at = target.getBoundingClientRect();
    const own = tip.getBoundingClientRect();
    const above = at.top - own.height - GAP;
    tip.style.top = `${above >= EDGE ? above : Math.min(at.bottom + GAP, innerHeight - own.height - EDGE)}px`;
    tip.style.left = `${Math.max(EDGE, Math.min(at.left + at.width / 2 - own.width / 2, innerWidth - own.width - EDGE))}px`;
    if (target.matches(':focus') && target.dataset.uiTip && target.getAttribute('aria-label') !== text && !target.hasAttribute('aria-describedby')) {
      target.setAttribute('aria-describedby', id);
      described = true;
    }
  }

  function enter(event: Event, wait: number) {
    const from = event.target instanceof Element ? event.target : null;
    const hinted = from?.closest<HTMLElement>(TARGET) ?? null;
    const cut = from && cutText(from, hinted, event.type === 'focusin');
    const next = cut ?? hinted;
    if (next === target) return;
    hide();
    if (!next) return;
    text = cut ? cut.innerText.trim() : read(next);
    if (!text) return;
    target = next;
    timer = setTimeout(show, performance.now() - hiddenAt < WARM ? 0 : wait);
  }
</script>

<svelte:window
  onpointerover={(event) => { if (event.pointerType !== 'touch') enter(event, DELAY); }}
  onpointerdown={hide}
  onfocusin={(event) => { if (event.target instanceof Element && event.target.matches(':focus-visible')) enter(event, 0); }}
  onfocusout={hide}
  onkeydown={(event) => { if (event.key === 'Escape') hide(); }}
  onscrollcapture={hide}
/>
<svelte:document onpointerleave={hide} />

<div class="ui-tooltip" role="tooltip" popover="manual" {id} bind:this={tip}></div>

<style>
  .ui-tooltip { position: fixed; inset: auto; box-sizing: border-box; width: max-content; max-width: min(20rem, calc(100vw - 1rem)); margin: 0; padding: var(--ui-space-1) var(--ui-space-2); font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-regular); line-height: 1.45; text-align: left; white-space: pre-line; overflow-wrap: anywhere; color: var(--ui-color-text-primary); background: var(--ui-color-surface-overlay); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-control); box-shadow: var(--ui-shadow-overlay); pointer-events: none; }
</style>
