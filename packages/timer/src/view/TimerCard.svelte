<!--
  One timer on the board, in the board's timer style (meter, display or ring). Focusable: Space starts, pauses
  or resumes it, L takes a lap, S skips, B goes back a step and F expands it; focus stays on the card after each action. Reset and
  remove sit in the ⋯ menu and run on a second press within 3 s.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import ArrowCounterClockwiseIcon from 'phosphor-svelte/lib/ArrowCounterClockwiseIcon';
  import ArrowsOutSimpleIcon from 'phosphor-svelte/lib/ArrowsOutSimpleIcon';
  import DotsThreeIcon from 'phosphor-svelte/lib/DotsThreeIcon';
  import FlagIcon from 'phosphor-svelte/lib/FlagIcon';
  import PauseIcon from 'phosphor-svelte/lib/PauseIcon';
  import PlayIcon from 'phosphor-svelte/lib/PlayIcon';
  import SkipForwardIcon from 'phosphor-svelte/lib/SkipForwardIcon';
  import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import Menu from '@subset.dev/ui/components/Menu.svelte';
  import MenuItem from '@subset.dev/ui/components/MenuItem.svelte';
  import Pill from '@subset.dev/ui/components/Pill.svelte';
  import { confirmMenuAction } from './confirm-menu-action.svelte.js';
  import type { TimerSnapshot } from '../agent.js';
  import {
    cardModel, controlStates, focusDisplaced, focusView, isArmed, keyControl, primaryControl,
    type Armed, type ControlName, type TimerBoardCapabilities, type TimerBoardDensity, type TimerStyle
  } from './view-model.js';

  interface Props {
    /** Already re-projected at `clock`. */
    snapshot: TimerSnapshot;
    timerStyle: TimerStyle;
    capabilities: TimerBoardCapabilities;
    density: TimerBoardDensity;
    armed: Armed;
    clock: number;
    busy: boolean;
    /** The inline error for this timer's last failed action. */
    failure: string | null;
    oncontrol: (control: ControlName) => Promise<void>;
    /** Shows this timer across the whole board. */
    onexpand: () => void;
  }

  let { snapshot, timerStyle, capabilities, density, armed, clock, busy, failure, oncontrol, onexpand }: Props = $props();

  const uid = $props.id();
  let card = $state<HTMLElement>();
  let menuOpen = $state(false);

  const definition = $derived(snapshot.definition);
  const projection = $derived(snapshot.projection);
  const table = $derived(controlStates(definition, projection.status, capabilities, clock));
  const primary = $derived(primaryControl(table));
  const model = $derived(cardModel(snapshot));
  const strip = $derived(timerStyle === 'meter' ? focusView(snapshot).strip : null);
  // Running and paused interval workouts take a wide tile in the display style.
  const wide = $derived(timerStyle === 'display' && density === 'full' && definition.kind === 'interval' && (projection.status === 'running' || projection.status === 'paused'));

  const STATUS_LABELS = { idle: 'Ready', running: 'Running', paused: 'Paused', finished: 'Finished' } as const;
  const PRIMARY_LABELS = { start: 'Start', pause: 'Pause', resume: 'Resume' } as const;
  const RADIUS = 45;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

  const shortcuts = $derived([primary && 'Space', table.lap === 'enabled' && 'L', table.skip === 'enabled' && 'S', table.back === 'enabled' && 'B', 'Enter', 'F'].filter(Boolean).join(' '));
  const shortcutHelp = $derived(
    [primary && `Space to ${primary}`, table.lap === 'enabled' && 'L for a lap', table.skip === 'enabled' && 'S to skip', table.back === 'enabled' && 'B to go back a step', 'Enter or F to expand'].filter(Boolean).join(', ')
  );

  /**
   * A click anywhere on the card outside its controls row expands it, unless it ended a text selection or landed
   * on another control.
   */
  function onclick(event: MouseEvent) {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('.controls, button, a, input, select, textarea, summary')) return;
    if (window.getSelection()?.toString()) return;
    onexpand();
  }

  /** Places the "Click to expand" hint just below the pointer, so it never covers what is being pointed at. */
  function onpointermove(event: PointerEvent) {
    if (!card || event.pointerType !== 'mouse') return;
    const box = card.getBoundingClientRect();
    card.style.setProperty('--hint-x', `${Math.min(event.clientX - box.left, box.width - 8)}px`);
    card.style.setProperty('--hint-y', `${event.clientY - box.top}px`);
  }
  // Paused and finished timers show Reset on the card (beside Resume, or in place of controls a finished timer
  // cannot use); otherwise it waits in the ⋯ menu with Remove.
  const inlineReset = $derived(table.reset !== 'hidden' && (projection.status === 'paused' || projection.status === 'finished'));
  const finished = $derived(projection.status === 'finished');
  // The menu always holds Expand, so every card has one.

  /** Runs `control`; false when it could not run (busy or not enabled), so nothing happened. */
  async function act(control: ControlName): Promise<boolean> {
    if (busy || table[control] !== 'enabled') return false;
    const origin = card?.contains(document.activeElement) ? document.activeElement : null;
    await oncontrol(control);
    // A control can disappear or become disabled after its action; then focus moves to this card.
    // Focus the user moved elsewhere while the host replied stays there.
    await tick();
    if (card?.isConnected && focusDisplaced(origin, document.activeElement, document.body)) card.focus();
    return true;
  }

  function destructive(event: MouseEvent, control: 'reset' | 'remove') {
    return confirmMenuAction(event, {
      run: () => act(control),
      isArmed: () => isArmed(armed, definition.id, control, clock),
      close: () => (menuOpen = false),
      view: card
    });
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target !== card) return;
    if ((event.key === 'f' || event.key === 'F' || event.key === 'Enter') && !event.repeat) {
      event.preventDefault();
      onexpand();
      return;
    }
    // A held key acts once (`keyControl` ignores repeats), but a held Space on the card must not scroll the page.
    if (event.key === ' ') event.preventDefault();
    const control = keyControl(event, table);
    if (!control) return;
    event.preventDefault();
    void act(control);
  }

  const destructiveLabel = (control: 'reset' | 'remove') =>
    isArmed(armed, definition.id, control, clock) ? `Press again to ${control}` : control === 'reset' ? 'Reset' : 'Remove';
</script>

{#snippet controls(size: 'sm' | 'md')}
  <div class="controls" role="group" aria-label="{definition.name} controls">
    {#if !finished}
    <IconButton
      icon={primary === 'pause' ? PauseIcon : PlayIcon}
      weight="fill"
      variant="primary"
      {size}
      label={primary ? PRIMARY_LABELS[primary] : 'Start'}
      hint={primary ? `${PRIMARY_LABELS[primary]} (Space)` : undefined}
      disabled={!primary || busy}
      class="phase-button"
      onclick={() => primary && act(primary)}
    />
    {#if table.skip !== 'hidden'}
      <IconButton icon={SkipForwardIcon} weight="fill" {size} label="Skip" hint="Skip (S)" disabled={table.skip === 'disabled' || busy} onclick={() => act('skip')} />
    {/if}
    {#if table.lap !== 'hidden'}
      <IconButton icon={FlagIcon} {size} label="Lap" hint="Lap (L)" disabled={table.lap === 'disabled' || busy} onclick={() => act('lap')} />
    {/if}
    {/if}
    {#if inlineReset}
      <Button
        icon={ArrowCounterClockwiseIcon}
        size={size === 'md' ? 'md' : 'sm'}
        variant={isArmed(armed, definition.id, 'reset', clock) ? 'danger' : finished ? 'primary' : 'secondary'}
        disabled={table.reset === 'disabled' || busy}
        onclick={() => act('reset')}
      >
        {destructiveLabel('reset')}
      </Button>
    {/if}
    <span class="spacer"></span>
      <Menu icon={DotsThreeIcon} label="More actions for {definition.name}" placement="above" size="sm" bind:open={menuOpen}>
        <MenuItem
          icon={ArrowsOutSimpleIcon}
          onclick={onexpand}
        >
          Expand
        </MenuItem>
        {#if table.reset !== 'hidden' && !inlineReset}
          <MenuItem icon={ArrowCounterClockwiseIcon} tone={isArmed(armed, definition.id, 'reset', clock) ? 'danger' : 'neutral'} disabled={table.reset === 'disabled'} onclick={(event) => destructive(event, 'reset')}>
            {destructiveLabel('reset')}
          </MenuItem>
        {/if}
        {#if table.remove !== 'hidden'}
          <MenuItem icon={TrashIcon} tone="danger" onclick={(event) => destructive(event, 'remove')}>{destructiveLabel('remove')}</MenuItem>
        {/if}
      </Menu>
  </div>
{/snippet}

{#snippet header()}
  <header>
    <h3 id="{uid}-name">{definition.name}</h3>
    {#if projection.status === 'running'}
      <span class="sr-only">{STATUS_LABELS.running}</span>
    {:else}
      <Pill tone={projection.status === 'finished' ? 'success' : 'neutral'}>{STATUS_LABELS[projection.status]}</Pill>
    {/if}
  </header>
{/snippet}

{#snippet nextLine()}
  {#if model.next}
    <span class="next"><span class="dot" data-phase={model.next.phase} aria-hidden="true"></span>Next {model.next.label} · {model.next.duration}</span>
  {:else if model.lastStep}
    <span class="next">Last step</span>
  {/if}
{/snippet}

<!-- The card takes focus and its own shortcuts (Space, L, S, B, F), as the board's keyboard contract requires. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<article
  bind:this={card}
  class="card style-{timerStyle}"
  class:compact={density === 'compact'}
  class:wide
  data-timer-id={definition.id}
  data-phase={model.phase}
  data-status={projection.status}
  tabindex="0"
  aria-labelledby="{uid}-name"
  aria-describedby="{uid}-keys{failure ? ` ${uid}-error` : ''}"
  aria-keyshortcuts={shortcuts || undefined}
  aria-busy={busy}
  {onkeydown}
  {onclick}
  {onpointermove}
>
  {#if timerStyle === 'meter'}
    {@render header()}
    <div class="meter-readout">
      <span class="time" role="timer">{model.time}</span>
      <span class="label" class:step={model.isStep}>{model.label}</span>
    </div>
    {#if strip}
      <div class="segments" aria-hidden="true">
        {#each strip as mark (mark.index)}<span class={mark.mark} data-phase={mark.phase}></span>{/each}
      </div>
    {:else if model.progress !== null}
      <div class="bar" aria-hidden="true"><span style:width="{model.progress * 100}%"></span></div>
    {/if}
    <div class="meta">
      <span>{[model.position, model.totalRemaining && `${model.totalRemaining} left`, model.detail].filter(Boolean).join(' · ')}</span>
      {@render nextLine()}
    </div>
    {@render controls('sm')}
  {:else if timerStyle === 'display'}
    {@render header()}
    <div class="display-readout">
      <span class="label" class:step={model.isStep}>{model.label}</span>
      <span class="time" style:--time-length={model.time.length} role="timer">{model.time}</span>
      <span class="meta">{[model.position, model.detail, model.next && `Next ${model.next.label} ${model.next.duration}`].filter(Boolean).join(' · ')}</span>
    </div>
    {@render controls('md')}
    {#if model.progress !== null}<div class="edge" aria-hidden="true"><span style:width="{model.progress * 100}%"></span></div>{/if}
  {:else}
    <div class="ring-layout">
      <div class="dial">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle class="track" cx="50" cy="50" r={RADIUS} />
          {#if model.progress !== null}
            <circle class="arc" cx="50" cy="50" r={RADIUS} stroke-dasharray={CIRCUMFERENCE} stroke-dashoffset={CIRCUMFERENCE * (1 - model.progress)} />
          {/if}
        </svg>
        <span class="time" class:long-time={model.time.length >= 7} style:--time-length={model.time.length} role="timer">{model.time}</span>
      </div>
      <div class="ring-side">
        {@render header()}
        <span class="label" class:step={model.isStep}>{model.label}</span>
        <span class="meta">{[model.position, model.detail].filter(Boolean).join(' · ')}</span>
        {@render nextLine()}
        {@render controls('sm')}
      </div>
    </div>
  {/if}

  <p class="sr-only" id="{uid}-keys">{shortcutHelp ? `Keys: ${shortcutHelp}.` : ''}</p>
  {#if failure}
    <p class="error" id="{uid}-error">{failure}</p>
  {/if}
</article>

<style>
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-3);
    padding: var(--ui-space-4) var(--ui-space-5);
    background: var(--ui-color-surface-raised);
    border: 1px solid var(--ui-color-border-subtle);
    border-radius: var(--ui-radius-panel);
    box-shadow: var(--ui-shadow-raised);
    /* No overflow clipping: the ⋯ menu opens above the controls and may extend past a short card. */
    min-width: 0;
  }
  .card:focus-visible { outline: 2px solid transparent; box-shadow: var(--ui-focus-ring); }
  /* Paused: the time in the muted text colour (still 3:1 for large text) and a faded arc. */
  .card[data-status='paused'] .time { color: var(--ui-color-text-muted); }
  /* In a ring an hour or more is set too small to count as large text. */
  .card[data-status='paused'] .long-time { color: var(--ui-color-text-secondary); }
  .card[data-status='paused'] .arc { opacity: 0.55; }
  .compact { padding: var(--ui-space-3); gap: var(--ui-space-2); }
  header { display: flex; align-items: center; gap: var(--ui-space-2); min-height: 1.875rem; }
  /* The whole card expands on click (its controls row aside), shown by a full-screen cursor (Phosphor's
     ArrowsOutSimple; zoom-in where a host blocks data: images). The ⋯ menu, Enter and F also expand. */
  .card { cursor: url(data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20width%3D%2724%27%20height%3D%2724%27%20viewBox%3D%270%200%20256%20256%27%3E%3Cpath%20d%3D%27M216%2C48V96a8%2C8%2C0%2C0%2C1-16%2C0V67.31l-50.34%2C50.35a8%2C8%2C0%2C0%2C1-11.32-11.32L188.69%2C56H160a8%2C8%2C0%2C0%2C1%2C0-16h48A8%2C8%2C0%2C0%2C1%2C216%2C48ZM106.34%2C138.34%2C56%2C188.69V160a8%2C8%2C0%2C0%2C0-16%2C0v48a8%2C8%2C0%2C0%2C0%2C8%2C8H96a8%2C8%2C0%2C0%2C0%2C0-16H67.31l50.35-50.34a8%2C8%2C0%2C0%2C0-11.32-11.32Z%27%20fill%3D%27black%27%20stroke%3D%27white%27%20stroke-width%3D%2724%27%20paint-order%3D%27stroke%27%20stroke-linejoin%3D%27round%27%2F%3E%3C%2Fsvg%3E) 12 12, zoom-in; }
  .controls { cursor: default; }
  /* A "Click to expand" hint after a short hover anywhere but the controls row (decorative: the keyboard help
     names Enter and F, and the ⋯ menu has Expand). */
  .card::after {
    content: 'Click to expand';
    position: absolute;
    top: calc(var(--hint-y, 0px) + 22px);
    left: var(--hint-x, 50%);
    transform: translate(-50%, -2px);
    z-index: 1;
    padding: 0.25rem 0.5rem;
    font-size: var(--ui-font-size-xs);
    font-weight: var(--ui-font-weight-medium);
    white-space: nowrap;
    color: var(--ui-color-surface-raised);
    background: var(--ui-color-text-primary);
    border-radius: var(--ui-radius-control);
    box-shadow: var(--ui-shadow-raised);
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease, transform 120ms ease;
  }
  .card:hover:not(:has(.controls:hover))::after {
    opacity: 1;
    transform: translate(-50%, 0);
    transition-delay: 700ms;
  }
  @media (hover: none) {
    .card::after { display: none; }
  }
  h3 { flex: 1; margin: 0; font-size: var(--ui-font-size-md); font-weight: var(--ui-font-weight-medium); overflow-wrap: anywhere; }
  .time { font-variant-numeric: tabular-nums; line-height: 1; }
  .label { font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-secondary); overflow-wrap: anywhere; }
  .label.step { color: var(--phase-text); }
  .next { display: inline-flex; align-items: center; gap: var(--ui-space-1); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--phase); flex: none; }
  /* Controls sit at the bottom of the card, so they line up across a row of equal-height cards. */
  .controls { display: flex; align-items: center; flex-wrap: wrap; gap: var(--ui-space-2); margin-top: auto; }
  .spacer { flex: 1; }
  .controls :global(.phase-button) { background: var(--phase); border-color: var(--phase); color: var(--on-phase); }

  /* Meter (the Usage family): time and label on one line, a segmented step meter, a meta line. */
  .meter-readout { display: flex; align-items: baseline; gap: var(--ui-space-3); flex-wrap: wrap; }
  .style-meter .time { font-size: 2.75rem; font-weight: var(--ui-font-weight-light); }
  .compact.style-meter .time { font-size: 2rem; }
  .style-meter .label { font-size: var(--ui-font-size-lg); }
  .segments { display: flex; gap: 3px; height: 0.5rem; }
  .segments span { flex: 1; border-radius: 2px; background: var(--ui-color-surface-sunken); }
  .segments span[data-phase='rest'] { flex: 0.6; }
  .segments .done { background: var(--ui-color-border-strong); }
  .segments .current { background: var(--phase); }
  .bar { height: 0.5rem; border-radius: 3px; background: var(--ui-color-surface-sunken); overflow: hidden; }
  .bar span { display: block; height: 100%; background: var(--phase); }
  .style-meter .meta { display: flex; justify-content: space-between; gap: var(--ui-space-3); flex-wrap: wrap; font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .style-meter .controls { padding-top: var(--ui-space-3); border-top: 1px solid var(--ui-color-border-subtle); }

  /* Display: large digits, the phase as an uppercase label, a progress edge along the bottom. */
  .style-display { padding-bottom: var(--ui-space-5); background: linear-gradient(180deg, var(--phase-tint), transparent 65%), var(--ui-color-surface-raised); }
  /* Two columns only where the board fits two (the list is a size container): on a phone the tile stays one wide. */
  @container timer-list (min-width: 31rem) {
    .wide { grid-column: span 2; }
    .style-display.wide .label { font-size: var(--ui-font-size-xl); letter-spacing: 0.02em; text-transform: none; }
    .style-display.wide .time { font-size: min(7.5rem, calc(192cqi / var(--time-length))); }
  }
  /* A size container: a long time shrinks to the width of its card. */
  .display-readout { container-type: inline-size; display: grid; gap: var(--ui-space-1); }
  .style-display .label { font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-bold); letter-spacing: 0.12em; text-transform: uppercase; }
  .style-display .time { font-size: min(4rem, calc(192cqi / var(--time-length))); font-weight: var(--ui-font-weight-medium); }
  .compact.style-display .time { font-size: min(3rem, calc(192cqi / var(--time-length))); }
  .style-display .meta { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .edge { position: absolute; left: 0; right: 0; bottom: 0; height: 4px; overflow: hidden; border-radius: 0 0 var(--ui-radius-panel) var(--ui-radius-panel); background: var(--ui-color-surface-sunken); }
  .edge span { display: block; height: 100%; background: var(--phase); }

  /* Ring: a progress ring with the time beside the name, label and controls. */
  .ring-layout { flex: 1; display: flex; align-items: center; gap: var(--ui-space-4); }
  .dial { position: relative; container-type: inline-size; width: 6.5rem; aspect-ratio: 1; flex: none; display: grid; place-items: center; }
  .compact .dial { width: 5rem; }
  .dial svg { position: absolute; inset: 0; transform: rotate(-90deg); }
  .dial circle { fill: none; stroke-width: 4; }
  .track { stroke: var(--ui-color-surface-sunken); }
  .arc { stroke: var(--phase); stroke-linecap: round; transition: stroke-dashoffset 250ms linear; }
  .style-ring .time { position: relative; font-size: min(1.5rem, 28cqi); font-weight: var(--ui-font-weight-medium); }
  .style-ring .long-time { font-size: min(1.5rem, calc(120cqi / var(--time-length))); }
  /* In a dial this small every time is under 24px, too small to count as large text. */
  @container (max-width: 5.35rem) { .card[data-status='paused'] .time { color: var(--ui-color-text-secondary); } }
  .ring-side { flex: 1; align-self: stretch; min-width: 0; display: flex; flex-direction: column; gap: var(--ui-space-1); }
  .style-ring .label { font-size: var(--ui-font-size-lg); font-weight: var(--ui-font-weight-bold); }
  .style-ring .meta { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .style-ring .meta:empty { display: none; }
  .style-ring .next { font-size: var(--ui-font-size-sm); }
  .style-ring .controls { padding-top: var(--ui-space-1); }
  @container (max-width: 25rem) {
    .ring-layout { gap: var(--ui-space-2); }
    .dial { width: clamp(4rem, 24cqi, 6.5rem); }
    .style-ring .controls { column-gap: var(--ui-space-1); }
    .style-ring .spacer { display: none; }
    .style-ring .controls > :global(.ui-menu) { margin-inline-start: auto; }
  }

  .error { margin: 0; color: var(--ui-color-danger-text); }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) {
    .arc { transition: none; }
  }
</style>
