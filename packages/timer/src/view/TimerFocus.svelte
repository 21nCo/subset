<!--
  One timer across the whole board, in the board's timer style:
  - meter: a large readout beside the whole step list;
  - display: the current phase's colour fills the view, with very large digits and what comes next;
  - ring: a large ring with the step and time inside, beside an "Up next" list.
  Escape or the collapse button returns to the board. Space starts, pauses or resumes, L takes a lap, S skips
  and B goes back a step, wherever focus is inside the view.
-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import ArrowsInSimpleIcon from 'phosphor-svelte/lib/ArrowsInSimpleIcon';
  import FlagIcon from 'phosphor-svelte/lib/FlagIcon';
  import PauseIcon from 'phosphor-svelte/lib/PauseIcon';
  import PlayIcon from 'phosphor-svelte/lib/PlayIcon';
  import SkipBackIcon from 'phosphor-svelte/lib/SkipBackIcon';
  import SkipForwardIcon from 'phosphor-svelte/lib/SkipForwardIcon';
  import ArrowCounterClockwiseIcon from 'phosphor-svelte/lib/ArrowCounterClockwiseIcon';
  import CaretLeftIcon from 'phosphor-svelte/lib/CaretLeftIcon';
  import CaretRightIcon from 'phosphor-svelte/lib/CaretRightIcon';
  import DotsThreeIcon from 'phosphor-svelte/lib/DotsThreeIcon';
  import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import Menu from '@subset.dev/ui/components/Menu.svelte';
  import MenuItem from '@subset.dev/ui/components/MenuItem.svelte';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import { confirmMenuAction } from './confirm-menu-action.svelte.js';
  import type { TimerSnapshot } from '../agent.js';
  import {
    cardModel, controlStates, focusDisplaced, focusView, formatRemaining, isArmed, keyControl, primaryControl,
    type Armed, type ControlName, type TimerBoardCapabilities, type TimerStyle
  } from './view-model.js';

  interface Props {
    /** Already re-projected at `clock`. */
    snapshot: TimerSnapshot;
    timerStyle: TimerStyle;
    capabilities: TimerBoardCapabilities;
    clock: number;
    busy: boolean;
    failure: string | null;
    armed: Armed;
    oncontrol: (control: ControlName) => Promise<void>;
    oncollapse: () => void;
    /** Shows the previous (-1) or next (1) timer of the board instead; Left and Right arrows. */
    onstep: (delta: -1 | 1) => void;
    /** Whether the board has a timer before and after this one. */
    hasPrevious: boolean;
    hasNext: boolean;
    /** The board owns the page (TimerBoardProps.pageKeys): keys count with focus on the page itself too. */
    pageKeys: boolean;
  }

  let { snapshot, timerStyle, capabilities, clock, busy, failure, armed, oncontrol, oncollapse, onstep, hasPrevious, hasNext, pageKeys }: Props = $props();
  let menuOpen = $state(false);
  const destructiveLabel = (control: 'reset' | 'remove') =>
    isArmed(armed, definition.id, control, clock) ? `Press again to ${control}` : control === 'reset' ? 'Reset' : 'Remove';

  const uid = $props.id();
  let view = $state<HTMLElement>();

  const definition = $derived(snapshot.definition);
  const projection = $derived(snapshot.projection);
  const table = $derived(controlStates(definition, projection.status, capabilities, clock));
  const primary = $derived(primaryControl(table));
  const model = $derived(cardModel(snapshot));
  const focus = $derived(focusView(snapshot));
  const remainingSteps = $derived(focus.list.filter((entry) => entry.mark !== 'done'));
  const STATUS_LABELS = { idle: 'Ready', running: 'Running', paused: 'Paused', finished: 'Finished' } as const;
  const PRIMARY_LABELS = { start: 'Start', pause: 'Pause', resume: 'Resume' } as const;
  const subtitle = $derived([STATUS_LABELS[projection.status], model.position, model.totalRemaining && `${model.totalRemaining} left`].filter(Boolean).join(' · '));
  const RADIUS = 47;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

  onMount(() => {
    // Focus the view itself, not a button: Space on a focused button presses it, and Space here means start/pause.
    view?.focus();
  });

  /**
   * Left and Right move focus along the controls row (Enter, or Space, then runs the focused control). From
   * anywhere else the first press lands on the main control (start, pause or resume), else the first one.
   */
  function moveControl(delta: -1 | 1) {
    const buttons = [...(view?.querySelectorAll<HTMLButtonElement>('.controls button:not(:disabled)') ?? [])];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = index < 0 ? (buttons.find((button) => button.classList.contains('primary-control')) ?? buttons[0]) : buttons[Math.min(buttons.length - 1, Math.max(0, index + delta))];
    next.focus();
  }

  /** Moves to the previous or next timer, keeping focus in the view if the button pressed becomes disabled. */
  async function stepTo(delta: -1 | 1) {
    const origin = view?.contains(document.activeElement) ? document.activeElement : null;
    onstep(delta);
    await tick();
    if (view?.isConnected && focusDisplaced(origin, document.activeElement, document.body)) view.focus();
  }

  async function act(control: ControlName): Promise<boolean> {
    if (busy || table[control] !== 'enabled') return false;
    const origin = view?.contains(document.activeElement) ? document.activeElement : null;
    await oncontrol(control);
    // A control disabled while the host answers, or gone once the timer finishes, would drop focus to the page
    // and with it the view's keys; focus goes back to that control if it is usable again, else to the collapse
    // button. Focus the person moved elsewhere meanwhile stays.
    await tick();
    if (view?.isConnected && focusDisplaced(origin, document.activeElement, document.body)) {
      const back = origin instanceof HTMLButtonElement && origin.isConnected && !origin.disabled ? origin : view;
      back.focus();
    }
    return true;
  }

  /**
   * The expanded view's keys, on the window so they work wherever focus is (after a click anywhere, for example):
   * Escape, Space, L, S, B, and Left/Right along the controls. A field, an open dialog (Help, Appearance, New timer) and Space on a
   * focused button keep the key, and a key another handler already took (a menu's Escape) is left alone.
   */
  function onkeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    // Keys belong to the view when focus is in it, or, where the board owns the page, on the page itself; an
    // embedding page keeps them otherwise.
    const active = document.activeElement;
    const onPage = !active || active === document.body || active === document.documentElement;
    if (!view?.contains(active) && !(pageKeys && onPage)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      // An open menu closes first (Safari can leave focus outside it); the next Escape collapses.
      if (menuOpen) menuOpen = false;
      else oncollapse();
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !menuOpen) {
      event.preventDefault();
      moveControl(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    // Space presses a focused button only when the person reached it with the keyboard; a button left focused by a
    // mouse click (or none) gets start, pause or resume.
    if (event.key === ' ' && (target?.matches('.laps') || (target instanceof HTMLButtonElement && target.matches(':focus-visible')))) return;
    const control = keyControl(event, table);
    if (event.key === ' ') event.preventDefault();
    if (!control) return;
    event.preventDefault();
    void act(control);
  }
</script>

<svelte:window {onkeydown} />

{#snippet controls()}
  <div class="controls" role="group" aria-label="{definition.name} controls">
    {#if table.lap !== 'hidden'}
      <IconButton icon={FlagIcon} size="lg" label="Lap" hint="Lap (L)" disabled={table.lap === 'disabled' || busy} onclick={() => act('lap')} />
    {/if}
    {#if table.back !== 'hidden'}
      <IconButton icon={SkipBackIcon} weight="fill" size="lg" label="Back" hint="Back (B)" disabled={table.back === 'disabled' || busy} onclick={() => act('back')} />
    {/if}
    <IconButton
      icon={primary === 'pause' ? PauseIcon : PlayIcon}
      weight="fill"
      variant="primary"
      size="lg"
      class="phase-button primary-control"
      label={primary ? PRIMARY_LABELS[primary] : 'Start'}
      hint={primary ? `${PRIMARY_LABELS[primary]} (Space)` : undefined}
      disabled={!primary || busy}
      onclick={() => primary && act(primary)}
    />
    {#if table.skip !== 'hidden'}
      <IconButton icon={SkipForwardIcon} weight="fill" size="lg" label="Skip" hint="Skip (S)" disabled={table.skip === 'disabled' || busy} onclick={() => act('skip')} />
    {/if}
    {#if table.reset !== 'hidden'}
      <Button
        icon={ArrowCounterClockwiseIcon}
        class="reset-control"
        variant={isArmed(armed, definition.id, 'reset', clock) ? 'danger' : 'secondary'}
        disabled={table.reset === 'disabled' || busy}
        onclick={() => act('reset')}
      >
        {destructiveLabel('reset')}
      </Button>
    {/if}
    {#if table.remove !== 'hidden'}
      <Menu icon={DotsThreeIcon} label="More actions for {definition.name}" placement="above" bind:open={menuOpen}>
        <MenuItem
          icon={TrashIcon}
          tone="danger"
          disabled={busy}
          onclick={(event) => confirmMenuAction(event, {
            run: () => act('remove'),
            isArmed: () => isArmed(armed, definition.id, 'remove', clock),
            close: () => (menuOpen = false),
            view
          })}
        >
          {destructiveLabel('remove')}
        </MenuItem>
      </Menu>
    {/if}
  </div>
{/snippet}

{#snippet stepList(caption: string, entries: typeof focus.list)}
  <div class="steps">
    <span class="caption">{caption}</span>
    <ol>
      {#each entries as entry (entry.index)}
        <li class={entry.mark} data-phase={entry.phase}>
          <span class="dot" aria-hidden="true"></span>
          <span class="name">{entry.label}</span>
          <span class="len">{formatRemaining(entry.durationMs)}</span>
          {#if entry.mark === 'current'}<span class="sr-only">(now)</span>{:else if entry.mark === 'done'}<span class="sr-only">(done)</span>{/if}
        </li>
      {/each}
    </ol>
  </div>
{/snippet}

{#snippet lapList()}
  <div class="steps">
    <span class="caption">Laps</span>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard access to the whole scrolling list) -->
    <ol class="laps" tabindex="0" aria-label="Laps">
      {#each model.laps as lap (lap.number)}
        <li><span class="name">Lap {lap.number}</span><span class="len">{lap.elapsed}</span></li>
      {/each}
    </ol>
  </div>
{/snippet}

{#snippet strip()}
  {#if focus.strip}
    <div class="strip" aria-hidden="true">
      {#each focus.strip as mark (mark.index)}<span class={mark.mark} data-phase={mark.phase}></span>{/each}
    </div>
  {:else if focus.overall !== null}
    <div class="bar" aria-hidden="true"><span style:width="{focus.overall * 100}%"></span></div>
  {/if}
{/snippet}

<!-- A mouse click on a control hands focus back to the view, so Space stays start/pause (see onclick below). -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<section
  bind:this={view}
  tabindex="-1"
  onclick={(event) => {
    // A pointer click (detail > 0) on a control, not a keyboard press and not inside the ⋯ menu (moving focus would
    // close it), leaves the view focused instead of that button.
    const target = event.target instanceof Element ? event.target : null;
    if (event.detail > 0 && target?.closest('button') && !target.closest('.ui-menu')) void tick().then(() => view?.focus());
  }}
  class="focus style-{timerStyle}"
  data-phase={model.phase}
  data-status={projection.status}
  aria-labelledby="{uid}-name"
  aria-busy={busy}
>
  <header>
    <div>
      <h3 id="{uid}-name">{definition.name}</h3>
      <p class="sub">{subtitle}</p>
    </div>
    <div class="nav">
      <IconButton icon={CaretLeftIcon} label="Previous timer" hint="Previous timer" variant="ghost" disabled={!hasPrevious} onclick={() => stepTo(-1)} />
      <IconButton icon={CaretRightIcon} label="Next timer" hint="Next timer" variant="ghost" disabled={!hasNext} onclick={() => stepTo(1)} />
      <span>
        <IconButton icon={ArrowsInSimpleIcon} label="Back to all timers" hint="Back to all timers (Esc)" variant="ghost" onclick={oncollapse} />
      </span>
    </div>
  </header>

  {#if timerStyle === 'meter'}
    <div class="meter-body">
      <div class="readout-panel">
        <p class="label" class:step={model.isStep}>{model.label}</p>
        <p class="time" style:--time-length={model.time.length} role="timer">{model.time}</p>
        {#if model.detail}<p class="detail">{model.detail}</p>{/if}
        <div class="bottom">
          {@render strip()}
          {@render controls()}
        </div>
      </div>
      {#if remainingSteps.length}{@render stepList('Workout', focus.list)}{:else if model.laps.length}{@render lapList()}{/if}
    </div>
  {:else if timerStyle === 'display'}
    <div class="display-body" class:without-steps={!remainingSteps.length}>
      <div class="display-readout">
        <!-- The phase above the step's own name, unless the name is just the phase ("Rest"). -->
        {#if model.isStep && model.label.toLowerCase() !== model.phase}<p class="label">{model.phase}</p>{/if}
        <p class="step-name">{model.label}</p>
        <p class="time" style:--time-length={model.time.length} role="timer">{model.time}</p>
        {#if model.detail}<p class="detail">{model.detail}</p>{/if}
      </div>
      {#if model.laps.length}{@render lapList()}{/if}
      <div class="display-foot">
        {@render controls()}
        <div class="grow">{@render strip()}</div>
        {#if focus.upcoming.length}
          <div class="upnext">
            <span class="caption">Up next</span>
            <span class="first">{focus.upcoming[0].label} <span class="len">{formatRemaining(focus.upcoming[0].durationMs)}</span></span>
            {#if focus.upcoming[1]}<span class="then">then {focus.upcoming[1].label} {formatRemaining(focus.upcoming[1].durationMs)}</span>{/if}
          </div>
        {/if}
      </div>
    </div>
  {:else}
    <div class="ring-body">
      <div class="ring-stage">
        <div class="dial">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle class="track" cx="50" cy="50" r={RADIUS} />
            {#if model.progress !== null}
              <circle class="arc" cx="50" cy="50" r={RADIUS} stroke-dasharray={CIRCUMFERENCE} stroke-dashoffset={CIRCUMFERENCE * (1 - model.progress)} />
            {/if}
          </svg>
          <div class="dial-text">
            <p class="label" class:step={model.isStep}>{model.label}</p>
            <p class="time" class:long-time={model.time.length >= 7} style:--time-length={model.time.length} role="timer">{model.time}</p>
            {#if model.detail}<p class="detail">{model.detail}</p>{/if}
          </div>
        </div>
        {@render controls()}
      </div>
      {#if remainingSteps.length}{@render stepList('Up next', remainingSteps)}{:else if model.laps.length}{@render lapList()}{/if}
    </div>
  {/if}

  {#if failure}<p class="error">{failure}</p>{/if}
</section>

<style>
  .focus:focus:not(:focus-visible) { outline: none; }
  .focus {
    position: relative;
    box-sizing: border-box;
    min-height: max(28rem, calc(100dvh - 9rem));
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-5);
    padding: var(--ui-space-6);
    color: var(--ui-color-text-primary);
    background: var(--ui-color-surface-raised);
    border: 1px solid var(--ui-color-border-subtle);
    border-radius: var(--ui-radius-panel);
  }
  /* Paused: the time in the muted text colour (on the Display fill it keeps --on-phase; the subtitle says Paused). */
  .focus:not(.style-display)[data-status='paused'] .time { color: var(--ui-color-text-muted); }
  .focus[data-status='paused'] .arc { opacity: 0.55; }
  header { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--ui-space-3); }
  .nav { display: flex; align-items: center; gap: var(--ui-space-1); }
  h3 { margin: 0; font-size: var(--ui-font-size-lg); font-weight: var(--ui-font-weight-bold); }
  .sub { margin: 2px 0 0; color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  p { margin: 0; }
  .time { font-variant-numeric: tabular-nums; line-height: 0.95; }
  .label { font-weight: var(--ui-font-weight-bold); color: var(--ui-color-text-secondary); overflow-wrap: anywhere; }
  .label.step { color: var(--phase-text); }
  .detail { color: var(--ui-color-text-secondary); font-variant-numeric: tabular-nums; }
  .controls { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: var(--ui-space-3); }
  .controls :global(.phase-button) { background: var(--phase); border-color: var(--phase); color: var(--on-phase); }
  .controls :global(.primary-control) { width: 4.5rem; height: 4.5rem; }
  .controls :global(.reset-control) { height: 3rem; border-radius: var(--ui-radius-panel); }
  /* On the phase fill the label keeps --on-phase at full contrast: outlined, not tinted. */
  .style-display .controls :global(.reset-control) { background: transparent; border: 2px solid currentColor; color: inherit; }
  .caption { font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-medium); letter-spacing: 0.08em; text-transform: uppercase; color: var(--ui-color-text-secondary); }

  .strip { display: flex; gap: 3px; height: 0.625rem; }
  .strip span { flex: 1; border-radius: 3px; background: var(--ui-color-surface-sunken); }
  .strip span[data-phase='rest'] { flex: 0.6; }
  .strip .done { background: var(--ui-color-border-strong); }
  .strip .current { background: var(--phase); flex: 2.5; }
  .bar { height: 0.625rem; border-radius: 3px; background: var(--ui-color-surface-sunken); overflow: hidden; }
  .bar span { display: block; height: 100%; background: var(--phase); }

  .steps { display: flex; flex-direction: column; gap: var(--ui-space-2); min-width: 0; }
  .steps ol { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; overflow: auto; }
  .laps:focus-visible { outline: 2px solid transparent; box-shadow: var(--ui-focus-ring); }
  .steps li { display: flex; align-items: center; gap: var(--ui-space-3); padding: var(--ui-space-2) var(--ui-space-3); border-radius: var(--ui-radius-control); font-variant-numeric: tabular-nums; }
  .steps .name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .steps .len { color: var(--ui-color-text-secondary); }
  .steps .done .name { color: var(--ui-color-text-muted); text-decoration: line-through; }
  .steps .current { background: var(--phase-tint); }
  .steps .current .name { font-weight: var(--ui-font-weight-bold); color: var(--phase-text); }
  .steps li[data-phase='rest']:not(.current) .name { color: var(--ui-color-text-secondary); }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; flex: none; background: var(--phase); }
  .done .dot { background: var(--ui-color-border-strong); }

  /* Meter: readout panel beside the whole step list. */
  .meter-body { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr) minmax(16rem, 22rem); gap: var(--ui-space-5); min-height: 0; }
  .readout-panel { container-type: inline-size; display: flex; flex-direction: column; gap: var(--ui-space-2); padding: var(--ui-space-6); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-canvas); }
  .style-meter .label { font-size: clamp(1.75rem, 4.5vw, 3.5rem); }
  .style-meter .time { font-size: min(clamp(5rem, 16vw, 13rem), calc(155cqi / var(--time-length))); font-weight: var(--ui-font-weight-light); }
  .readout-panel .bottom { margin-top: auto; display: flex; flex-direction: column; gap: var(--ui-space-5); }
  .style-meter .steps { padding: var(--ui-space-3); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-canvas); max-height: calc(100dvh - 14rem); }

  /* Display: the phase colour fills the view. */
  .style-display { background: var(--phase); color: var(--on-phase); border-color: transparent; }
  .style-display[data-phase=''],
  .style-display:not([data-phase]) { background: var(--ui-color-surface-raised); color: var(--ui-color-text-primary); }
  /* Text on the phase fill uses --on-phase at full strength (dimming it would fall below 4.5:1); hierarchy comes
     from size and weight. */
  .style-display .detail,
  .style-display .sub,
  .style-display .caption,
  .style-display .len,
  .style-display .then { color: inherit; }
  /* A failure sits on a surface panel, where the danger text colour is readable. */
  .style-display .error { align-self: flex-start; padding: var(--ui-space-2) var(--ui-space-3); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-raised); }
  .style-display :global(.ui-icon-button) { background: color-mix(in srgb, currentColor 14%, transparent); border-color: transparent; color: inherit; }
  .style-display .controls :global(.phase-button) { background: var(--on-phase); color: var(--phase); }
  .display-body { flex: 1; display: flex; flex-direction: column; justify-content: space-between; gap: var(--ui-space-5); }
  .display-readout { container-type: inline-size; display: flex; flex-direction: column; gap: var(--ui-space-1); }
  .style-display .label { color: inherit; font-size: var(--ui-font-size-xl); letter-spacing: 0.16em; text-transform: uppercase; }
  .step-name { font-size: clamp(2.5rem, 7vw, 5.5rem); font-weight: var(--ui-font-weight-bold); line-height: 1; overflow-wrap: anywhere; }
  .style-display .time { font-size: min(clamp(6rem, 22vw, 17rem), calc(155cqi / var(--time-length))); font-weight: var(--ui-font-weight-medium); margin-top: var(--ui-space-3); }
  .style-display .steps { max-height: max(8rem, calc(100dvh - 27rem)); }
  .display-foot { display: flex; align-items: center; gap: var(--ui-space-5); flex-wrap: wrap; }
  .display-foot .grow { flex: 1; min-width: 12rem; }
  .style-display .strip span { background: color-mix(in srgb, currentColor 22%, transparent); }
  .style-display .strip .done { background: color-mix(in srgb, currentColor 70%, transparent); }
  .style-display .strip .current,
  .style-display .bar span { background: currentColor; }
  .style-display .bar { background: color-mix(in srgb, currentColor 22%, transparent); }
  .upnext { display: flex; flex-direction: column; gap: 2px; padding: var(--ui-space-3) var(--ui-space-4); border-radius: var(--ui-radius-panel); border: 2px solid currentColor; min-width: 14rem; font-variant-numeric: tabular-nums; }
  .upnext .first { font-size: var(--ui-font-size-xl); font-weight: var(--ui-font-weight-bold); }
  .upnext .first .len { font-weight: var(--ui-font-weight-regular); }

  /* Ring: a large ring beside the upcoming steps. */
  .ring-body { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr) minmax(16rem, 22rem); gap: var(--ui-space-6); align-items: center; }
  .ring-stage { container-type: inline-size; display: flex; flex-direction: column; align-items: center; gap: var(--ui-space-5); }
  .dial { position: relative; container-type: inline-size; width: min(100%, 60vmin, 30rem); aspect-ratio: 1; display: grid; place-items: center; }
  .dial svg { position: absolute; inset: 0; transform: rotate(-90deg); }
  .dial circle { fill: none; stroke-width: 2.5; }
  .track { stroke: var(--ui-color-surface-sunken); }
  .arc { stroke: var(--phase); stroke-linecap: round; transition: stroke-dashoffset 250ms linear; }
  .dial-text { position: relative; display: flex; flex-direction: column; align-items: center; gap: var(--ui-space-2); text-align: center; max-width: 75%; }
  .style-ring .label { font-size: clamp(1.25rem, 3.5vw, 2.25rem); }
  .style-ring .time { font-size: clamp(3.5rem, 11vmin, 7.5rem); font-weight: var(--ui-font-weight-light); }
  .style-ring .long-time { font-size: min(clamp(3.5rem, 11vmin, 7.5rem), calc(120cqi / var(--time-length))); }
  .style-ring .steps { align-self: stretch; padding: var(--ui-space-3); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-canvas); max-height: calc(100dvh - 14rem); }

  @media (min-width: 761px) {
    /* Keep the controls at the same height when the Ring shares its row with steps. */
    .ring-body:has(.steps) .dial { margin-block: max(0px, calc((min(60vmin, 30rem) - 100cqi) / 2)); }
    .ring-body:has(.steps) .time { font-size: min(clamp(3.5rem, 11vmin, 7.5rem), calc(120cqi / var(--time-length))); }
    .meter-body:not(:has(.steps)),
    .ring-body:not(:has(.steps)) { grid-template-columns: minmax(0, 1fr); }
    .meter-body:not(:has(.steps)) .readout-panel,
    .display-body.without-steps .display-readout { text-align: center; }
    .meter-body:not(:has(.steps)) .bottom { width: min(100%, 44rem); align-self: center; }
    .display-body.without-steps .display-foot { flex-direction: column; }
    .display-body.without-steps .grow { flex: none; width: min(100%, 44rem); }
    .display-body.without-steps .grow:empty { display: none; }
  }
  @media (max-width: 760px) {
    .focus { padding: var(--ui-space-4); }
    .meter-body,
    .ring-body { grid-template-columns: 1fr; }
  }
  .error { color: var(--ui-color-danger-text); text-align: center; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) {
    .arc { transition: none; }
  }
</style>
