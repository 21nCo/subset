<!--
  One timer on the board, in the board's timer style (meter, display or ring). Focusable: Space starts, pauses
  or resumes it, L takes a lap, S skips and F expands it; focus stays on the card after each action. Reset and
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

  const shortcuts = $derived([primary && 'Space', table.lap === 'enabled' && 'L', table.skip === 'enabled' && 'S', 'F'].filter(Boolean).join(' '));
  const shortcutHelp = $derived(
    [primary && `Space to ${primary}`, table.lap === 'enabled' && 'L for a lap', table.skip === 'enabled' && 'S to skip', 'F to expand'].filter(Boolean).join(', ')
  );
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

  async function destructive(control: 'reset' | 'remove') {
    const ran = await act(control);
    // An ignored press (the card is busy) and a first press, which only arms it, keep the menu open. Otherwise the
    // menu closes, and focus that was on its item moves to the card rather than to the page.
    if (!ran || isArmed(armed, definition.id, control, clock)) return;
    const inMenu = card?.contains(document.activeElement) ?? false;
    menuOpen = false;
    await tick();
    if (inMenu && card?.isConnected && focusDisplaced(card, document.activeElement, document.body)) card.focus();
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target !== card) return;
    if ((event.key === 'f' || event.key === 'F') && !event.repeat) {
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
          onclick={() => {
            menuOpen = false;
            onexpand();
          }}
        >
          Expand
        </MenuItem>
        {#if table.reset !== 'hidden' && !inlineReset}
          <MenuItem icon={ArrowCounterClockwiseIcon} tone={isArmed(armed, definition.id, 'reset', clock) ? 'danger' : 'neutral'} disabled={table.reset === 'disabled'} onclick={() => destructive('reset')}>
            {destructiveLabel('reset')}
          </MenuItem>
        {/if}
        {#if table.remove !== 'hidden'}
          <MenuItem icon={TrashIcon} tone="danger" onclick={() => destructive('remove')}>{destructiveLabel('remove')}</MenuItem>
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
    <IconButton icon={ArrowsOutSimpleIcon} label="Expand {definition.name}" hint="Expand (F)" variant="ghost" size="sm" class="expand-button" onclick={onexpand} />
  </header>
{/snippet}

{#snippet nextLine()}
  {#if model.next}
    <span class="next"><span class="dot" data-phase={model.next.phase} aria-hidden="true"></span>Next {model.next.label} · {model.next.duration}</span>
  {:else if model.lastStep}
    <span class="next">Last step</span>
  {/if}
{/snippet}

<!-- The card takes focus and its own shortcuts (Space, L, S, F), as the board's keyboard contract requires. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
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
      <span class="time" role="timer">{model.time}</span>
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
        <span class="time" role="timer">{model.time}</span>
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
  .card:focus-visible { outline: none; box-shadow: var(--ui-focus-ring); }
  /* Paused: the time in the muted text colour (still 3:1 for large text) and a faded arc. */
  .card[data-status='paused'] .time { color: var(--ui-color-text-muted); }
  .card[data-status='paused'] .arc { opacity: 0.55; }
  .compact { padding: var(--ui-space-3); gap: var(--ui-space-2); }
  header { display: flex; align-items: center; gap: var(--ui-space-2); min-height: 1.875rem; }
  /* The expand button shows on hover, and while focus is in the card so keyboard users can reach it; on touch
     screens, which cannot hover, it always shows. The ⋯ menu and F also expand. */
  .card :global(.expand-button) { opacity: 0; transition: opacity 120ms ease; }
  .card:hover :global(.expand-button),
  .card:focus-within :global(.expand-button) { opacity: 1; }
  @media (hover: none) {
    .card :global(.expand-button) { opacity: 1; }
  }
  h3 { flex: 1; margin: 0; font-size: var(--ui-font-size-md); font-weight: var(--ui-font-weight-medium); overflow-wrap: anywhere; }
  .time { font-variant-numeric: tabular-nums; letter-spacing: -0.02em; line-height: 1; }
  .label { font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-secondary); overflow-wrap: anywhere; }
  .label.step { color: var(--phase-text); }
  .next { display: inline-flex; align-items: center; gap: var(--ui-space-1); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--phase); flex: none; }
  /* Controls sit at the bottom of the card, so they line up across a row of equal-height cards. */
  .controls { display: flex; align-items: center; gap: var(--ui-space-2); margin-top: auto; }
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
  @container (min-width: 31rem) {
    .wide { grid-column: span 2; }
      .wide .time { font-size: 7.5rem; }
  }
  .display-readout { display: grid; gap: var(--ui-space-1); }
  .style-display .label { font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-bold); letter-spacing: 0.12em; text-transform: uppercase; }
  .style-display .time { font-size: 4rem; font-weight: var(--ui-font-weight-medium); letter-spacing: -0.04em; }
  .compact.style-display .time { font-size: 3rem; }
  .style-display .meta { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .edge { position: absolute; left: 0; right: 0; bottom: 0; height: 4px; overflow: hidden; border-radius: 0 0 var(--ui-radius-panel) var(--ui-radius-panel); background: var(--ui-color-surface-sunken); }
  .edge span { display: block; height: 100%; background: var(--phase); }

  /* Ring: a progress ring with the time beside the name, label and controls. */
  .ring-layout { flex: 1; display: flex; align-items: center; gap: var(--ui-space-4); }
  .dial { position: relative; width: 6.5rem; aspect-ratio: 1; flex: none; display: grid; place-items: center; }
  .compact .dial { width: 5rem; }
  .dial svg { position: absolute; inset: 0; transform: rotate(-90deg); }
  .dial circle { fill: none; stroke-width: 4; }
  .track { stroke: var(--ui-color-surface-sunken); }
  .arc { stroke: var(--phase); stroke-linecap: round; transition: stroke-dashoffset 250ms linear; }
  .style-ring .time { position: relative; font-size: 1.5rem; font-weight: var(--ui-font-weight-medium); }
  .ring-side { flex: 1; align-self: stretch; min-width: 0; display: flex; flex-direction: column; gap: var(--ui-space-1); }
  .style-ring .label { font-size: var(--ui-font-size-lg); font-weight: var(--ui-font-weight-bold); }
  .style-ring .meta { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .style-ring .meta:empty { display: none; }
  .style-ring .next { font-size: var(--ui-font-size-sm); }
  .style-ring .controls { padding-top: var(--ui-space-1); }

  .error { margin: 0; color: var(--ui-color-danger-text); }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) {
    .arc { transition: none; }
  }
</style>
