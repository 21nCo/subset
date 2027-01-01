<!-- The browsers that may open the app. Removing one closes it there at once; it can ask again. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import AppWindowIcon from 'phosphor-svelte/lib/AppWindowIcon';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import Pill from './Pill.svelte';
  import Text from './InlineCode.svelte';
  interface Props {
    product: string;
    now: number;
    access: {
      allowed: { lasting: boolean; update: boolean } | null;
      browsers: Array<{ id: string; name: string | null; addedAt: string; lastUsedAt: string; current: boolean }>;
      removed: { text: string } | null;
      changing: boolean;
      problem: string;
      loadBrowsers: () => Promise<void>;
      drop: (which: string) => Promise<void>;
      undo: () => Promise<void>;
    };
  }
  let { access, now, product }: Props = $props();
  const others = $derived(access.browsers.filter((item) => !item.current).length);
  let sure = $state(false);
  let box = $state<HTMLElement>();
  onMount(() => { void access.loadBrowsers(); });

  const day = (time: string) => {
    const at = new Date(time);
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric',
      ...(at.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) }).format(at);
  };
  /** With the time on the same day, so that two browsers without a name can be told apart. */
  const when = (time: string) => new Date(time).toDateString() === new Date(now).toDateString()
    ? `today, ${new Intl.DateTimeFormat('en-US', { timeStyle: 'short' }).format(new Date(time))}` : day(time);

  // The button that was used is gone afterwards, so the focus goes to the one that answers or takes the change back.
  const focusOn = async (selector: string) => { await tick(); (box?.querySelector<HTMLElement>(selector) ?? box)?.focus(); };
  const ask = (next: boolean) => { sure = next; void focusOn('.all button'); };
  const drop = async (which: string) => { sure = false; await access.drop(which); await focusOn('.gone button'); };
  let undoShown = false;
  $effect(() => {
    if (undoShown && !access.removed && !box?.contains(document.activeElement)) box?.focus();
    undoShown = !!access.removed;
  });
</script>

<div class="browsers" bind:this={box} tabindex="-1" role="group" aria-label="Browsers">
  {#if access.allowed}
    <div class="all">
      <p>{sure && others > 1 ? `Remove ${others} browsers? Each has to ask again.` : others ? `These browsers can open ${product}. A removed one has to ask again.` : `Only this browser can open ${product}. Another one asks when you open the address in it.`}</p>
      {#if others > 1}
        {#if sure}<span><Button size="sm" onclick={() => ask(false)}>Keep</Button><Button size="sm" variant="danger" onclick={() => void drop('others')}>Remove {others}</Button></span>
        {:else}<Button size="sm" disabled={access.changing} onclick={() => ask(true)}>Remove all others…</Button>{/if}
      {/if}
    </div>
    <ul>
      {#each access.browsers as item (item.id)}
        <li>
          <Icon icon={AppWindowIcon} size={18} />
          <span class="who"><b>{item.name ?? 'Unnamed browser'}</b><small>{item.current ? 'In use now' : `Last used ${when(item.lastUsedAt)}`} · Allowed {when(item.addedAt)}</small></span>
          {#if item.current}<Pill>This browser</Pill>
          {:else}<Button size="sm" disabled={access.changing} aria-label={`Remove ${item.name ?? 'Unnamed browser'}, last used ${when(item.lastUsedAt)}, allowed ${when(item.addedAt)}`} onclick={() => void drop(item.id)}>Remove</Button>{/if}
        </li>
      {/each}
    </ul>
  {/if}
  <div class="gone" role="status">{#if access.removed}<span>{access.removed.text}</span><Button size="sm" onclick={() => void access.undo()}>Undo</Button>{/if}</div>
  {#if access.problem}<p role="alert">{access.problem}</p>{/if}
  {#if access.allowed && !access.allowed.lasting}
    <p><Text text={`These browsers have to ask again when ${product} stops.${access.allowed.update ? ' Update Devroll to keep them: `npm install -g devroll@latest`.' : ''}`} /></p>
  {/if}
</div>

<style>
  .browsers { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-3); padding-top: var(--ui-space-2); }
  .browsers:focus { outline: none; }
  p, ul { margin: 0; padding: 0; }
  ul { display: block; list-style: none; }
  p { color: var(--ui-color-text-secondary); text-wrap: pretty; }
  li { display: flex; align-items: center; gap: var(--ui-space-3); padding: var(--ui-space-3) 0; }
  li + li { border-top: 1px solid var(--ui-color-border-default); }
  li > :global(svg) { flex: none; color: var(--ui-color-text-muted); }
  .who { flex: 1; min-width: 0; }
  b { font-weight: var(--ui-font-weight-medium); }
  small { display: block; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  .all { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--ui-space-2) var(--ui-space-4); }
  .all p { flex: 1 1 14rem; }
  .all span { display: flex; gap: var(--ui-space-2); }
  .gone { display: flex; align-items: center; gap: var(--ui-space-3); min-height: 2rem; font-size: var(--ui-font-size-sm); }
</style>
