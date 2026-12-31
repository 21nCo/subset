<!-- What a browser sees until it is allowed. It shows nothing about the accounts, and only asks: the answer is given in a window of the system, never on this page. -->
<script lang="ts">
  import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon';
  import type { Snippet } from 'svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import Text from './InlineCode.svelte';

  interface Props {
    product: string;
    description: string;
    startCommand?: string;
    mark: Snippet;
    access: {
      gate: { step: string; number?: string; retryAt?: string } | null;
      about: { platform: string; version?: string } | null;
      name: string;
      inText: string;
      command: string;
      asking: boolean;
      ask: () => Promise<void>;
      cancel: () => void;
      showAgain: () => Promise<void>;
    };
    now: number;
    /** The page was let in before: it says that the program no longer knows this browser. */
    again?: boolean;
  }
  let { access, product, description, startCommand, mark, now, again = false }: Props = $props();

  const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const step = $derived(access.gate?.step ?? 'ask');
  const computer = $derived(access.about?.platform === 'mac' ? 'your Mac' : 'your computer');
  const Computer = $derived(computer[0].toUpperCase() + computer.slice(1));
  /** Whole minutes until this browser may ask again after three refusals. */
  const minutes = $derived(Math.max(0, Math.ceil((Date.parse(access.gate?.retryAt ?? '') - now) / 60_000)) || 0);
  const pause = $derived(minutes ? `You can ask again in ${NUMBERS[minutes - 1] ?? minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` : 'You can ask again now.');
  /** The ends that are not a yes. `again` names the button; without it there is none. */
  const end = $derived.by((): { title: string; text: string; again?: string } | null => {
    switch (step) {
      case 'no': return { title: 'This browser wasn’t allowed', text: `Don’t Allow was chosen on ${computer}. To use this browser after all, ask again.`, again: 'Ask again' };
      case 'late': return { title: `Nobody answered on ${computer}`, text: `The window closed after two minutes. Ask again when you are at ${computer}.`, again: 'Ask again' };
      case 'paused': return { title: 'This browser wasn’t allowed three times', text: pause, again: minutes ? undefined : 'Ask again' };
      case 'full': return { title: 'Too many browsers are waiting', text: 'Try again in a minute.', again: 'Ask again' };
      case 'unavailable': return { title: `${Computer} can’t show a window now`, text: `Run \`${access.command} serve --no-open\` and open the link it prints in this browser.` };
      case 'failed': return { title: `${product} doesn’t answer`, text: `If it has stopped, run \`${startCommand ?? access.command}\` in the terminal. It starts again and opens in your default browser.`, again: 'Try again' };
      case 'other-version': return { title: `${access.about?.version ? 'Another' : 'An older'} version is still running`, text: product + ' was updated, but the program from before the update still runs. Stop it with `Ctrl-C` in its window, then start it again.', again: 'Try again' };
      default: return null;
    }
  });
  // The button that was used is gone in the next state, so the focus goes to its title.
  let card = $state<HTMLElement>();
  let before: string | undefined;
  $effect(() => {
    if (before && before !== step && (!document.activeElement || document.activeElement === document.body)) {
      const heading = card?.querySelector('h1');
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    }
    before = step;
  });
</script>

<main class="gate"><div class="card" bind:this={card}>
  <div class="mark">{@render mark()}<b>{product}</b></div>
  {#if step === 'ask'}
    {#if access.about}
      <h1>{access.name} {again ? 'has to be allowed again' : 'isn’t allowed yet'}</h1>
      {#if again}
        <p>{product} no longer knows this browser. It may have been started again. Press the button, then choose Allow when {computer} asks. After that, this browser can {description}.</p>
      {:else}
        <p>{Computer} asks whether you want that. Choose Allow there, and {access.inText} can {description}.</p>
      {/if}
      <Button variant="primary" disabled={access.asking} onclick={() => void access.ask()}>Use this browser</Button>
    {/if}
  {:else if step === 'waiting'}
    <h1>Choose Allow on {computer}</h1>
    <p>A window there asks about {access.inText}. Check that it shows this code:</p>
    <p class="code"><span aria-hidden="true">{access.gate?.number}</span><span class="spoken">Code {[...access.gate?.number ?? ''].join(' ')}</span></p>
    <p class="wait" role="status"><span><Icon icon={ArrowClockwiseIcon} size={16} weight="bold" /></span>Waiting for your answer. The window closes after two minutes.</p>
    <div class="act"><Button size="sm" onclick={() => void access.showAgain()}>Show the window again</Button><Button size="sm" variant="ghost" onclick={() => access.cancel()}>Cancel</Button></div>
  {:else if step === 'queued'}
    <h1>Another browser is waiting for an answer</h1>
    <p role="status">Answer the window on {computer} first. Yours opens after that.</p>
    <div class="act"><Button size="sm" onclick={() => access.cancel()}>Cancel</Button></div>
  {:else if end}
    <h1>{end.title}</h1>
    <p role="alert"><Text text={end.text} /></p>
    {#if end.again}<Button variant="primary" disabled={access.asking} onclick={() => step === 'other-version' ? location.reload() : void access.ask()}>{end.again}</Button>{/if}
  {/if}
</div></main>

<style>
  .gate { box-sizing: border-box; min-height: 100dvh; display: grid; place-items: center; padding: var(--ui-space-4); }
  .card { box-sizing: border-box; width: 100%; max-width: 25rem; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-4); padding: var(--ui-space-8); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); }
  .mark { display: flex; align-items: center; gap: var(--ui-space-2); }
  .mark b { font-weight: var(--ui-font-weight-medium); }
  h1, p { margin: 0; }
  h1 { font-size: var(--ui-font-size-xl); font-weight: var(--ui-font-weight-bold); }
  p { color: var(--ui-color-text-secondary); text-wrap: pretty; }
  .code { padding: var(--ui-space-3); text-align: center; font-size: 2.5rem; line-height: 1.2; font-weight: var(--ui-font-weight-bold); letter-spacing: .12em; text-indent: .12em; color: var(--ui-color-text-primary); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-sunken); }
  .spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .wait { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--ui-space-2); font-size: var(--ui-font-size-sm); }
  .wait span { display: flex; height: 1.125rem; align-items: center; animation: spin .9s linear infinite; }
  .act { display: flex; flex-wrap: wrap; gap: var(--ui-space-2); }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .wait span { animation: none; } }
</style>
