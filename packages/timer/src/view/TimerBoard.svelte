<!--
  The Timer board, view ID `subset.timer.board@1`. It renders the timers in `result`, re-projects them
  from their timestamps every 250 ms and runs every change through `actions.invoke`. It never fetches:
  each host supplies its own transport. After each change it reads the board through `list`; the pure
  reconciler in `view-model.ts` (`actionIssued`, `replySettled`, `readIssued`, `readSettled`,
  `hostArrived`, `boardView`, `nextRead`) owns what the replies, those reads and the host's `result` show,
  and when the board reads again.
-->
<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import type { Preset } from '../model.js';
  import type { OperationName } from '../operations.js';
  import PaletteIcon from 'phosphor-svelte/lib/PaletteIcon';
  import PlusIcon from 'phosphor-svelte/lib/PlusIcon';
  import QuestionIcon from 'phosphor-svelte/lib/QuestionIcon';
  import { appearanceAttributes } from '@subset.dev/ui';
  import AppearancePanel from '@subset.dev/ui/components/AppearancePanel.svelte';
  import AppearanceRow from '@subset.dev/ui/components/AppearanceRow.svelte';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import Dialog from '@subset.dev/ui/components/Dialog.svelte';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import SegmentedControl from '@subset.dev/ui/components/SegmentedControl.svelte';
  import CreateElsewhere from './CreateElsewhere.svelte';
  import CreateTimer from './CreateTimer.svelte';
  import TimerCard from './TimerCard.svelte';
  import TimerFocus from './TimerFocus.svelte';
  import {
    REFRESH_MS, TIMER_STYLES, TIMER_STYLE_LABELS, actionIssued, boardAppearance, boardView, cancelsRepeat, emptyBoardState, failureText, focusDisplaced, formatClockTime, hostArrived,
    nextRead, pickAnnouncements, pressDestructive, readBoardResult, readIssued, readPresets, readSettled, readsAfter, replySettled, reproject,
    type ActionFailure, type AnnouncedStates, type Armed, type ControlName, type TimerBoardAppearance, type TimerBoardProps
  } from './view-model.js';

  let { result, actions, stale = false, now = Date.now, capabilities, density, appearance: hostAppearance, onappearancechange, onexpandedchange, pageKeys = false, settings }: TimerBoardProps & { settings?: Snippet } = $props();
  const uid = $props.id();
  const titleId = `${uid}-title`;

  const read = $derived(readBoardResult(result));
  // The board's own reads and the changes they have not yet confirmed; see `boardView`.
  let known = $state.raw(emptyBoardState());
  const board = $derived(read.ok ? boardView(read.result, known) : null);
  let clock = $state(untrack(() => now()));
  // While the result is stale nobody can say what the timers do now, so they stand where they were.
  let heldAt = $state<number | null>(null);
  $effect(() => { heldAt = stale ? untrack(now) : null; });
  const updatedAt = $derived(heldAt ?? board?.observedAt ?? 0);
  const projected = $derived(board ? board.timers.map((timer) => reproject(timer, heldAt ?? clock)) : []);

  let failure = $state<ActionFailure | null>(null);
  let busy = $state<Record<string, boolean>>({});
  let armed = $state<Armed>(null);
  let listElement = $state<HTMLElement>();
  let boardElement = $state<HTMLElement>();
  // The timer shown across the whole board, if any; it returns to the grid when that timer is removed.
  let expandedId = $state<string | null>(null);
  const expanded = $derived(expandedId === null ? null : (projected.find((timer) => timer.definition.id === expandedId) ?? null));
  let createOpen = $state(false);
  let createDialogGeneration = 0;
  let appearanceOpen = $state(false);
  let appearanceByPointer = $state(false);
  let appearanceTrigger: HTMLButtonElement | undefined;
  let helpOpen = $state(false);
  // Only the fields the person changed here override the host's appearance, so a host that changes another
  // field later (the MCP App's theme) still takes effect. Every change goes to the host to keep.
  let chosen = $state<Partial<TimerBoardAppearance>>({});
  const appearance = $derived(boardAppearance({ ...hostAppearance, ...chosen }));
  function changeAppearance(change: Partial<TimerBoardAppearance>) {
    chosen = { ...chosen, ...change };
    onappearancechange?.(boardAppearance({ ...hostAppearance, ...chosen }));
  }

  async function expand(timerId: string) {
    armed = null;
    expandedId = timerId;
    onexpandedchange?.(true);
  }

  /** Back to the grid, with focus on the card that was expanded. */
  async function collapse() {
    const id = expandedId;
    expandedId = null;
    onexpandedchange?.(false);
    await tick();
    const card = id ? listElement?.querySelector<HTMLElement>(`[data-timer-id="${CSS.escape(id)}"]`) : null;
    (card ?? listElement)?.focus();
  }

  /** In the expanded view, shows the previous or next timer of the board (no wrapping). */
  function step(delta: -1 | 1) {
    const index = projected.findIndex((timer) => timer.definition.id === expandedId);
    const next = projected[index + delta];
    if (index < 0 || !next) return;
    armed = null;
    expandedId = next.definition.id;
  }

  /**
   * Arrow keys move focus between cards: Left and Right to the previous and next card, Up and Down a row at a time,
   * Home and End to the first and last. Only when a card itself has focus, so controls and menus keep their keys.
   */
  // The card that last had focus, so the arrows pick up where the person left off.
  let lastCardId: string | null = null;

  /**
   * Arrow keys anywhere on the page move between cards, as long as focus is on a card, on the board itself or
   * nowhere in particular (the page after a load or a mouse click). Fields, buttons, menus and dialogs keep their
   * own keys. The first press with no card focused picks the last card used, else the first.
   */
  function onwindowkeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !listElement) return;
    // ? opens Help from anywhere on a page the board owns, or with focus in the board; not from a field or a dialog.
    if (event.key === '?') {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const ours = pageKeys || Boolean(boardElement?.contains(document.activeElement));
      if (ours && !target?.closest('input, textarea, select, [contenteditable]') && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        helpOpen = true;
      }
      return;
    }
    if (expandedId !== null) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const active = document.activeElement as HTMLElement | null;
    const onCard = Boolean(active?.matches('[data-timer-id]') && listElement.contains(active));
    const onBoard = active === listElement || active === boardElement;
    // Focus on the page itself counts only where the board owns the page (`pageKeys`: the standalone page and
    // the MCP App), so an embedding page keeps its own arrow-key scrolling.
    const onPage = pageKeys && (!active || active === document.body || active === document.documentElement);
    const idle = onBoard || onPage;
    if (!onCard && !idle) return;
    const cards = [...listElement.querySelectorAll<HTMLElement>('[data-timer-id]')];
    if (!cards.length) return;
    event.preventDefault();
    if (!onCard) {
      const remembered = cards.find((card) => card.dataset.timerId === lastCardId);
      const start = remembered ?? (event.key === 'End' ? cards[cards.length - 1] : cards[0]);
      start.focus();
      start.scrollIntoView({ block: 'nearest' });
      return;
    }
    moveFrom(cards, cards.indexOf(active as HTMLElement), event.key);
  }

  /**
   * The card `key` leads to from `cards[index]`, by where the cards are on screen (the Display style packs wide
   * tiles out of document order): Left and Right follow reading order, Up and Down go to the nearest card in the
   * row above or below, Home and End to the first and last in reading order.
   */
  function moveFrom(cards: HTMLElement[], index: number, key: string) {
    const boxes = cards.map((card) => ({ card, box: card.getBoundingClientRect() }));
    const reading = [...boxes].sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left);
    const from = boxes[index];
    const at = reading.indexOf(from);
    let next: HTMLElement | undefined;
    if (key === 'Home') next = reading[0]?.card;
    else if (key === 'End') next = reading[reading.length - 1]?.card;
    else if (key === 'ArrowLeft') next = reading[Math.max(0, at - 1)]?.card;
    else if (key === 'ArrowRight') next = reading[Math.min(reading.length - 1, at + 1)]?.card;
    else {
      const down = key === 'ArrowDown';
      const centre = from.box.left + from.box.width / 2;
      const candidates = boxes.filter(({ box }) => (down ? box.top >= from.box.bottom - 1 : box.bottom <= from.box.top + 1));
      if (!candidates.length) return;
      const rowTop = down ? Math.min(...candidates.map(({ box }) => box.top)) : Math.max(...candidates.map(({ box }) => box.top));
      const row = candidates.filter(({ box }) => Math.abs(box.top - rowTop) < 2);
      const distance = ({ box }: { box: DOMRect }) => (centre >= box.left && centre <= box.right ? 0 : Math.min(Math.abs(centre - box.left), Math.abs(centre - box.right)));
      next = row.sort((a, b) => distance(a) - distance(b))[0]?.card;
    }
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
  }

  $effect(() => {
    // The expanded timer was removed (here or elsewhere): show the grid again.
    if (expandedId !== null && board && !expanded) untrack(() => void collapse());
  });

  onMount(() => {
    const interval = setInterval(() => (clock = now()), REFRESH_MS);
    return () => clearInterval(interval);
  });

  // One polite live region. Its text changes only on a step change, pause, resume, finish or a failed
  // action; re-keying it lets a repeated message ("Tabata paused.") be spoken again.
  let announced: AnnouncedStates | null = null;
  let sequence = 0;
  let announcement = $state({ text: '', sequence });
  const announce = (text: string) => (announcement = { text, sequence: ++sequence });
  $effect(() => {
    const { messages, states } = pickAnnouncements(announced, projected);
    announced = states;
    if (messages.length) announce(messages.join(' '));
  });

  /** What `invoke` gave back; a thrown or rejected call becomes its error. */
  async function invoke(operation: OperationName, input: Record<string, unknown>): Promise<unknown> {
    try {
      return await actions.invoke(operation, input);
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  function openCreateDialog() {
    createDialogGeneration++;
    createOpen = true;
  }

  function fail(next: ActionFailure) {
    failure = next;
    // The open New timer dialog announces its own inline alert.
    if (!createOpen || !isCreateFailure(next)) announce(failureText(next));
  }

  /** Runs one operation; resolves to its result, or null when it failed, which shows inline and is announced. */
  async function run(operation: OperationName, input: Record<string, unknown>, timerId: string | null): Promise<Record<string, unknown> | null> {
    const key = timerId ?? operation;
    if (busy[key]) return null;
    busy[key] = true;
    const issue = actionIssued(known);
    known = issue.state;
    const outcome = await invoke(operation, input);
    busy[key] = false;
    const settled = replySettled(known, operation, timerId, outcome, issue.issued);
    known = settled.state;
    if (readsAfter(operation, outcome)) void refresh();
    else drain();
    if (!settled.outcome.ok) {
      fail(settled.outcome.failure);
      return null;
    }
    if (failure && (failure.timerId === timerId || failure.timerId === null)) failure = null;
    return settled.outcome.result;
  }

  // Each new host result is recorded, so later actions and reads come after it.
  $effect(() => {
    const host = read;
    untrack(() => {
      if (!host.ok) return;
      known = hostArrived(known, host.result);
      drain();
    });
  });

  /** Issues the one read the reconciler asks for, if any (see `nextRead`); called after every event. */
  function drain() {
    if (read.ok && nextRead(read.result, known)) void refresh();
  }

  /** Reads the host's board, which retires the changes the base then comes after. */
  async function refresh(): Promise<void> {
    const issue = readIssued(known);
    known = issue.state;
    const outcome = await invoke('list', {});
    const settled = readSettled(known, issue.issued, outcome);
    known = settled.state;
    // An ignored read (a later-issued one already succeeded) neither fails nor clears a List failure.
    if (settled.failure) {
      // It does not replace an action's failure still shown, such as the refused change it followed.
      if (failure?.operation === 'list' || !failure) fail(settled.failure);
    } else if (settled.taken && failure?.operation === 'list') {
      failure = null;
    }
    drain();
  }

  async function control(timerId: string, name: ControlName): Promise<void> {
    // Where focus was when the action started, if on this timer's card.
    const origin = listElement?.contains(document.activeElement) ? document.activeElement : null;
    if (name === 'reset' || name === 'remove') {
      const at = now();
      // The label follows `clock`; move it to the press so "Press again" shows at once.
      clock = at;
      const press = pressDestructive(armed, timerId, name, at);
      armed = press.armed;
      if (!press.run) return;
    } else {
      armed = null;
    }
    const removed = (await run(name, { id: timerId }, timerId)) !== null && name === 'remove';
    if (removed) {
      // The card is gone; keep focus inside the board, unless the user has moved it elsewhere.
      await tick();
      if (focusDisplaced(origin, document.activeElement, document.body)) listElement?.focus();
    }
  }

  async function loadPresets(): Promise<Preset[] | null> {
    const listed = await run('presets.list', {}, null);
    return listed && readPresets(listed);
  }

  // The New timer window covers the board, so what went wrong there shows inside it, until it closes.
  const isCreateFailure = (item: ActionFailure | null) => item?.operation === 'create' || item?.operation === 'presets.list';
  const createFailure = $derived(createOpen && failure && isCreateFailure(failure) ? failureText(failure) : null);
  const boardFailure = $derived(failure && !createFailure && !projected.some((timer) => timer.definition.id === failure?.timerId) ? failure : null);
</script>

<!-- Cancels a held Enter's repeated clicks and submits on every control (`cancelsRepeat`). -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<svelte:window onkeydown={onwindowkeydown} />

<section
  bind:this={boardElement}
  class="board ui-root"
  class:appearance-by-pointer={appearanceByPointer}
  class:compact={density === 'compact'}
  {...appearanceAttributes(appearance)}
  data-timer-style={appearance.timerStyle}
  aria-labelledby={titleId}
  onkeydown={(event) => {
    appearanceByPointer = false;
    if (cancelsRepeat(event)) event.preventDefault();
  }}
>
  {#snippet lastUpdated()}
    {#if board && (stale || failure?.operation === 'list')}
      <p class="observed">Last updated <time datetime={new Date(updatedAt).toISOString()}>{formatClockTime(updatedAt)}</time></p>
    {/if}
  {/snippet}

  <header class="board-header" class:hidden={expanded !== null}>
    <div class="title">
      <h2 id={titleId}>Timers</h2>
      {#if !expanded}{@render lastUpdated()}{/if}
    </div>
    <div class="actions">
      <IconButton icon={QuestionIcon} label="Help" variant="ghost" onclick={() => (helpOpen = true)} />
      <IconButton icon={PaletteIcon} label="Appearance" variant="ghost" class="appearance-trigger" onclick={(event) => {
        appearanceTrigger = event.currentTarget;
        appearanceByPointer = event.detail > 0;
        appearanceOpen = true;
      }} />
      {#if capabilities.create && read.ok && density === 'full'}
        <Button variant="primary" icon={PlusIcon} onclick={openCreateDialog}>New timer</Button>
      {/if}
    </div>
  </header>

  <div class="sr-only" aria-live="polite" aria-atomic="true">
    {#key announcement.sequence}<p>{announcement.text}</p>{/key}
  </div>

  {#if !read.ok}
    <p class="error">This timer data could not be read ({read.message}).</p>
  {:else}
    {#if boardFailure}
      <p class="error">{failureText(boardFailure)}</p>
    {/if}

    {#if expanded}
      {@render lastUpdated()}
      <TimerFocus
        snapshot={expanded}
        timerStyle={appearance.timerStyle}
        {capabilities}
        {clock}
        busy={busy[expanded.definition.id] ?? false}
        failure={failure?.timerId === expanded.definition.id ? failureText(failure) : null}
        {armed}
        oncontrol={(name) => control(expanded.definition.id, name)}
        oncollapse={collapse}
        onstep={step}
        {pageKeys}
        hasPrevious={projected[0]?.definition.id !== expanded.definition.id}
        hasNext={projected.at(-1)?.definition.id !== expanded.definition.id}
      />
    {/if}

    <div
      class="list"
      class:hidden={expanded !== null}
      bind:this={listElement}
      tabindex="-1"
      onfocusin={(event) => {
        const card = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-timer-id]');
        if (card) lastCardId = card.dataset.timerId ?? null;
      }}
    >
      {#each projected as snapshot (snapshot.definition.id)}
        <TimerCard
          {snapshot}
          timerStyle={appearance.timerStyle}
          {capabilities}
          {density}
          {armed}
          {clock}
          busy={busy[snapshot.definition.id] ?? false}
          failure={failure?.timerId === snapshot.definition.id ? failureText(failure) : null}
          oncontrol={(name) => control(snapshot.definition.id, name)}
          onexpand={() => expand(snapshot.definition.id)}
        />
      {:else}
        <div class="empty">
          <p>No timers yet.</p>
          {#if capabilities.create && density === 'full'}
            <Button variant="primary" icon={PlusIcon} onclick={openCreateDialog}>New timer</Button>
          {/if}
        </div>
      {/each}
    </div>

    {#if capabilities.create && density === 'full'}
      <Dialog title="New timer" bind:open={createOpen} onclose={() => { if (isCreateFailure(failure)) failure = null; }}>
        <CreateTimer
          {density}
          variant="dialog"
          busy={busy.create ?? false}
          failure={createFailure}
          {loadPresets}
          oncreate={async (input) => {
            const generation = createDialogGeneration;
            const result = await run('create', input, null);
            return result !== null && generation === createDialogGeneration && createOpen;
          }}
          oncreated={() => (createOpen = false)}
        />
        <div class="elsewhere-gap"><CreateElsewhere /></div>
      </Dialog>
    {:else if capabilities.create}
      <!-- Out of the way while a timer is expanded: that view fills the frame, and a host sizes the frame to all of it. -->
      <div class:hidden={expanded !== null}>
        <CreateTimer
          {density}
          busy={busy.create ?? false}
          {loadPresets}
          oncreate={async (input) => (await run('create', input, null)) !== null}
        />
      </div>
    {/if}
  {/if}

  <Dialog title="Help" bind:open={helpOpen} width="38rem">
    <div class="help">
      <section>
        <h3>Create timers</h3>
        <p>Use <strong>New timer</strong> on this board, or create them from the command line or an agent:</p>
        <CreateElsewhere variant="plain" />
      </section>
      <section>
        <h3>Keyboard</h3>
        <dl>
          <dt><kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Move between timers (Home and End: first and last)</dd>
          <dt><kbd>Space</kbd></dt><dd>Start, pause or resume the focused timer</dd>
          <dt><kbd>S</kbd></dt><dd>Skip to the next step</dd>
          <dt><kbd>B</kbd></dt><dd>Go back to the start of the step, or to the step before in its first 2 seconds</dd>
          <dt><kbd>L</kbd></dt><dd>Take a lap (stopwatches and lap countdowns)</dd>
          <dt><kbd>Enter</kbd> <kbd>F</kbd></dt><dd>Expand the timer to fill the board (or click the card)</dd>
          <dt><kbd>←</kbd> <kbd>→</kbd> <kbd>Enter</kbd></dt><dd>In the expanded view: move between its controls, and run the one in focus</dd>
          <dt><kbd>Esc</kbd></dt><dd>Back to all timers, or close a menu or dialog</dd>
          <dt><kbd>?</kbd></dt><dd>Open this help</dd>
        </dl>
        <p>Reset and Remove ask for a second press within 3 seconds. Timers keep running when this page is closed.</p>
      </section>
    </div>
  </Dialog>

  <AppearancePanel
    bind:open={appearanceOpen}
    openedByPointer={appearanceByPointer}
    onclose={() => appearanceTrigger?.focus({ preventScroll: true })}
    appearance={{ family: appearance.family, mode: appearance.mode }}
    onchange={(next) => changeAppearance(next.family !== appearance.family ? { family: next.family } : { mode: next.mode })}
  >
    {#snippet rows()}
      <AppearanceRow label="Timer style">
        <SegmentedControl
          label="Timer style"
          hideLabel
          options={TIMER_STYLES.map((style) => ({ value: style, label: TIMER_STYLE_LABELS[style] }))}
          value={appearance.timerStyle}
          onchange={(timerStyle) => changeAppearance({ timerStyle })}
        />
      </AppearanceRow>
    {/snippet}
    {@render settings?.()}
  </AppearancePanel>
</section>

<style>
  .appearance-by-pointer :global(.appearance-trigger:focus) { outline: none; box-shadow: none; }
  .board {
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-4);
    padding: var(--ui-space-5);
    border-radius: var(--ui-radius-panel);
  }
  .compact { padding: var(--ui-space-2); gap: var(--ui-space-2); }
  /*
    Phase colours come from the scheme: work in the accent, rest in the success tone, prep and cooldown in the
    secondary tone. --phase fills, --phase-text is phase-coloured text, --on-phase is text on a --phase fill and
    --phase-tint a light wash. Cards, the expanded view and their parts set data-phase.
  */
  /* Countdowns and stopwatches have no phase: they use the accent. A finished workout ('done') is muted. */
  .board {
    --phase: var(--ui-color-accent-solid);
    --phase-text: var(--ui-color-accent-text);
    --on-phase: var(--ui-color-accent-contrast);
  }
  /* Faint enough that every text colour keeps its contrast on it in every scheme (schemes.test.mjs in @subset.dev/ui). */
  .board,
  .board :global([data-phase]) { --phase-tint: color-mix(in srgb, var(--phase) 8%, var(--ui-color-surface-raised)); }
  .board :global([data-phase='done']) {
    --phase: var(--ui-color-text-secondary);
    --phase-text: var(--ui-color-text-secondary);
    --on-phase: var(--ui-color-surface-raised);
    --phase-tint: var(--ui-color-surface-sunken);
  }
  .board :global([data-phase='work']) { --phase: var(--ui-color-accent-solid); --phase-text: var(--ui-color-accent-text); --on-phase: var(--ui-color-accent-contrast); }
  .board :global([data-phase='rest']) { --phase: var(--ui-color-success-solid); --phase-text: var(--ui-color-success-text); --on-phase: var(--ui-color-success-contrast); }
  .board :global([data-phase='prep']),
  .board :global([data-phase='cooldown']) { --phase: var(--ui-color-secondary-solid); --phase-text: var(--ui-color-secondary-text); --on-phase: var(--ui-color-secondary-contrast); }
  .board-header { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-2); }
  .title { display: flex; align-items: baseline; gap: var(--ui-space-3); flex-wrap: wrap; }
  h2 { margin: 0; font-size: var(--ui-font-size-lg); font-weight: var(--ui-font-weight-bold); }
  .observed { margin: 0; font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); font-variant-numeric: tabular-nums; }
  .actions { display: flex; align-items: center; gap: var(--ui-space-2); }
  .hidden { display: none !important; }
  .empty {
    grid-column: 1 / -1;
    display: grid;
    justify-items: center;
    gap: var(--ui-space-3);
    padding: var(--ui-space-8) var(--ui-space-4);
    color: var(--ui-color-text-secondary);
    border: 1px dashed var(--ui-color-border-default);
    border-radius: var(--ui-radius-panel);
  }
  .empty p { margin: 0; }
  /* Every card is as tall as the tallest: rows share one height and cards stretch to fill them. */
  /* A size container, so a wide Display tile spans two columns only when two fit (TimerCard). */
  .list { container: timer-list / inline-size; display: grid; gap: var(--ui-space-3); align-items: stretch; grid-auto-rows: 1fr; grid-template-columns: repeat(auto-fill, minmax(min(17rem, 100%), 1fr)); }
  [data-timer-style='display'] .list { grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr)); grid-auto-flow: dense; }
  [data-timer-style='ring'] .list { grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr)); }
  .compact .list { grid-template-columns: 1fr; grid-auto-rows: auto; }
  .list:focus-visible { outline: 2px solid transparent; box-shadow: var(--ui-focus-ring); }
  .elsewhere-gap { margin-top: var(--ui-space-4); }
  .help { display: grid; gap: var(--ui-space-5); }
  .help section { display: grid; gap: var(--ui-space-3); }
  .help h3 { margin: 0; font-size: var(--ui-font-size-md); font-weight: var(--ui-font-weight-bold); }
  .help p { margin: 0; color: var(--ui-color-text-secondary); }
  .help dl { margin: 0; display: grid; grid-template-columns: max-content 1fr; gap: var(--ui-space-2) var(--ui-space-4); align-items: baseline; }
  .help dd { margin: 0; color: var(--ui-color-text-secondary); }
  kbd { display: inline-block; min-width: 1.5rem; padding: 0.125rem 0.375rem; text-align: center; font: inherit; font-size: var(--ui-font-size-sm); border: 1px solid var(--ui-color-border-default); border-bottom-width: 2px; border-radius: var(--ui-radius-control); background: var(--ui-color-surface-raised); color: var(--ui-color-text-primary); }
  .error { margin: 0; color: var(--ui-color-danger-text); }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
