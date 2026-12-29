<!-- Adding an account in two steps on one page: pick from a searchable list by kind, then say how Subset reads it, beside what it will be able to read. -->
<script lang="ts">
  import NavItem from '@subset.dev/ui/components/NavItem.svelte'; import { onDestroy, tick, untrack } from 'svelte'; import ArrowLeftIcon from 'phosphor-svelte/lib/ArrowLeftIcon'; import CheckIcon from 'phosphor-svelte/lib/CheckIcon'; import MinusIcon from 'phosphor-svelte/lib/MinusIcon'; import PlusIcon from 'phosphor-svelte/lib/PlusIcon';
  import Button from '@subset.dev/ui/components/Button.svelte'; import Icon from '@subset.dev/ui/components/Icon.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte'; import TextField from '@subset.dev/ui/components/TextField.svelte';
  import Mark from './Mark.svelte'; import SetupFields from './SetupFields.svelte'; import { CATEGORIES, MEASURES, setupProviders, type Category, type Measure } from './model.js'; import { SetupForm, type UsageStore } from './store.svelte.js';
  let { store, done }: { store: UsageStore; done: (provider: string) => void } = $props();
  const form = untrack(() => new SetupForm(store, store.addProvider)); const ALL: Measure[] = ['quota', 'credit', 'spend', 'cap', 'plan'];
  let kind = $state<Category | 'all'>(untrack(() => store.addKind ?? 'all'));
  const match = $derived(setupProviders.filter((item) => item.name.toLowerCase().includes(form.query.trim().toLowerCase()))); const groups = $derived(CATEGORIES.filter((item) => kind === 'all' || item.id === kind).map((item) => ({ ...item, inside: match.filter((entry) => entry.category === item.id) })).filter((item) => item.inside.length));
  const kinds = $derived([{ id: 'all' as const, name: 'All providers', count: match.length }, ...CATEGORIES.map((item) => ({ id: item.id, name: item.name, count: match.filter((entry) => entry.category === item.id).length }))]);
  const have = (id: string) => store.visible.filter((account) => account.provider === id).length;
  const NOUN: Record<Measure, string> = { quota: 'quotas', credit: 'credits', spend: 'spend', cap: 'budgets', plan: 'plan' };
  const reads = (supports: Measure[]) => { const words = ALL.filter((item) => supports.includes(item)).map((item) => NOUN[item]); const text = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? ''; return text.charAt(0).toUpperCase() + text.slice(1); };
  const ready = $derived(form.ready && (form.signins.find((item) => item.value === form.draft.value)?.ask !== 'folder' || !!form.draft.folder.trim()));
  const checked = $derived('gives' in form.check && Array.isArray(form.check.gives) ? form.check.gives : null);
  const checkName: Record<Measure, string> = { quota: 'quota', credit: 'credit', spend: 'spend', cap: 'budget', plan: 'entitlement' };
  /** Each step starts at the top: the list's scroll position means nothing on the form. */
  let heading = $state<HTMLHeadingElement>(); let list = $state<HTMLDivElement>();
  const choose = async (id: string) => { form.choose(id); await tick(); heading?.focus({ preventScroll: true }); scrollTo({ top: 0 }); };
  const back = async () => { form.draft.provider = ''; form.reset(); await tick(); list?.querySelector('input')?.focus({ preventScroll: true }); scrollTo({ top: 0 }); };
  /** The phone's row of kinds fades at a side that has more, so it reads as something to swipe. */
  let row = $state<HTMLElement>(); let before = $state(false); let after = $state(false); const edges = () => { if (!row) return; before = row.scrollLeft > 4; after = row.scrollLeft + row.clientWidth < row.scrollWidth - 4; }; $effect(edges);
  let active = true;
  onDestroy(() => { active = false; });
  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (ready && await form.submit() && active && store.page === 'add') done(form.draft.provider);
  }
</script>

<svelte:window onresize={edges} />
{#if form.item}{@const item = form.item}<div class="form"><form class="panel" onsubmit={add}><header><Mark id={item.id} size={40} tile /><div><h2 tabindex="-1" bind:this={heading}>{item.name}</h2><p>Reads {item.reads}</p></div></header><fieldset class="body" aria-label="Account setup" disabled={form.busy}><SetupFields {form} /></fieldset>
    <footer><Button variant="ghost" icon={ArrowLeftIcon} disabled={form.busy} onclick={back}>All providers</Button><Button type="submit" variant="primary" disabled={!ready}>{form.busy ? 'Checking…' : 'Check and add'}</Button></footer></form>
    <aside><h3>What Subset can read</h3><ul>{#each ALL as measure (measure)}{@const yes = checked ? checked.includes(checkName[measure]) : item.supports.includes(measure) && item.needs?.[measure] !== 'Not yet'}<li class:no={!yes}><Icon icon={yes ? CheckIcon : MinusIcon} size={14} weight="bold" /><span>{MEASURES[measure]}</span><small>{checked && yes ? '' : !item.supports.includes(measure) ? 'Not offered' : item.needs?.[measure] ?? (checked ? 'Not read' : '')}</small></li>{/each}</ul></aside></div>
{:else}<div class="pick"><nav aria-label="Kinds of provider" bind:this={row} onscroll={edges} class:before class:after>{#each kinds as item (item.id)}<NavItem name={item.name} meta={String(item.count)} look="fill" current={kind === item.id} aria-current={kind === item.id ? 'true' : undefined} onclick={(event) => { kind = item.id; event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' }); }} />{/each}</nav>
    <div class="plist" bind:this={list}><TextField label="Find a provider" hideLabel placeholder="Find a provider" bind:value={form.query} />
      {#each groups as group (group.id)}<section><h2>{group.name}</h2><ul>{#each group.inside as item (item.id)}<li><ListButton onclick={() => choose(item.id)}><Mark id={item.id} size={36} tile /><span class="what"><b>{item.name}</b><small>{reads(item.supports)}</small></span>{#if have(item.id)}<small class="have">{have(item.id)} added</small>{/if}<span class="add">Add<Icon icon={PlusIcon} size={14} /></span></ListButton></li>{/each}</ul></section>{:else}<p>{form.query ? `No provider called “${form.query}”.` : 'No provider of this kind yet.'}</p>{/each}</div></div>{/if}

<style>
  h2 { font-size: var(--ui-font-size-md); } p, small { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } p { font-size: var(--ui-font-size-sm); }
  .pick { display: grid; grid-template-columns: 12rem minmax(0, 1fr); gap: var(--ui-space-8); align-items: start; } nav { position: sticky; top: var(--ui-space-6); display: grid; gap: 2px; }
  .plist, .plist section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-2); } .plist { gap: var(--ui-space-5); } .plist ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr)); gap: var(--ui-space-2) var(--ui-space-3); }
  .plist li > :global(button) { height: 100%; gap: var(--ui-space-3); padding: var(--ui-space-3); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } .plist li > :global(button:hover) { border-color: var(--ui-color-border-strong); } .what { flex: 1; min-width: 0; } .what b { display: block; font-size: var(--ui-font-size-md); font-weight: var(--ui-font-weight-medium); } .have { white-space: nowrap; } .add { display: inline-flex; align-items: center; gap: .25rem; height: 1.75rem; padding: 0 var(--ui-space-2); font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-canvas); }
  .form { display: grid; grid-template-columns: minmax(0, 34rem) minmax(14rem, 18rem); gap: var(--ui-space-6); align-items: start; } .panel, aside { border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } .panel header { display: flex; align-items: center; gap: var(--ui-space-3); padding: var(--ui-space-4) var(--ui-space-5); border-bottom: 1px solid var(--ui-color-border-default); } .panel h2 { font-size: var(--ui-font-size-lg); } .body { padding: var(--ui-space-5); } footer { display: flex; justify-content: space-between; gap: var(--ui-space-2); padding: var(--ui-space-3) var(--ui-space-5) var(--ui-space-3) var(--ui-space-2); border-top: 1px solid var(--ui-color-border-default); }
  .body { border: 0; margin: 0; min-width: 0; }
  /* The kit fades a disabled button; on dark surfaces its label then stops being readable. */
  footer :global(.ui-button.primary:disabled) { opacity: 1; color: var(--ui-color-text-secondary); background: var(--ui-color-surface-sunken); border-color: var(--ui-color-border-default); } footer :global([aria-disabled='true']) { cursor: progress; }
  aside { padding: var(--ui-space-4) var(--ui-space-5); } h3 { padding-bottom: var(--ui-space-2); font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); } aside li { display: flex; align-items: center; gap: var(--ui-space-2); padding: .375rem 0; font-size: var(--ui-font-size-sm); } aside li :global(svg) { flex: none; color: var(--ui-color-success-text); } aside li span { flex: 1; } .no, .no :global(svg) { color: var(--ui-color-text-muted) !important; }
  @container (max-width: 860px) { .pick, .form { grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-4); } nav { --l: 0rem; --r: 0rem; position: static; display: flex; overflow-x: auto; margin: 0 calc(var(--ui-space-4) * -1); padding: 0 var(--ui-space-3); scrollbar-width: none; mask-image: linear-gradient(to right, transparent, #000 var(--l), #000 calc(100% - var(--r)), transparent); } nav.before { --l: 4rem; } nav.after { --r: 4rem; } .pick nav > :global(.ui-nav-item) { flex: none; width: auto; } }
  @container (max-width: 640px) { .have { display: none; } }
</style>
