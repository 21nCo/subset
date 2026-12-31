<script lang="ts" module>
  export { UsageStore } from './store.svelte.js';
</script>
<script lang="ts">
  import { untrack } from 'svelte'; import { addressOf, spotAt, type Place } from './address.js'; import { provideBars } from './bars.js';
  import ArrowLeftIcon from 'phosphor-svelte/lib/ArrowLeftIcon'; import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon'; import CaretRightIcon from 'phosphor-svelte/lib/CaretRightIcon'; import CloudIcon from 'phosphor-svelte/lib/CloudIcon'; import CoinsIcon from 'phosphor-svelte/lib/CoinsIcon'; import CpuIcon from 'phosphor-svelte/lib/CpuIcon'; import CubeIcon from 'phosphor-svelte/lib/CubeIcon'; import GearSixIcon from 'phosphor-svelte/lib/GearSixIcon'; import HourglassMediumIcon from 'phosphor-svelte/lib/HourglassMediumIcon'; import HouseIcon from 'phosphor-svelte/lib/HouseIcon'; import KeyIcon from 'phosphor-svelte/lib/KeyIcon'; import ListIcon from 'phosphor-svelte/lib/ListIcon'; import PlusIcon from 'phosphor-svelte/lib/PlusIcon'; import SquaresFourIcon from 'phosphor-svelte/lib/SquaresFourIcon'; import TerminalWindowIcon from 'phosphor-svelte/lib/TerminalWindowIcon';
  import { innerWidth } from 'svelte/reactivity/window';
  import type { Appearance } from '@subset.dev/ui';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte'; import Tooltips from '@subset.dev/ui/components/Tooltips.svelte'; import Button from '@subset.dev/ui/components/Button.svelte'; import Dialog from '@subset.dev/ui/components/Dialog.svelte'; import Icon from '@subset.dev/ui/components/Icon.svelte'; import IconButton from '@subset.dev/ui/components/IconButton.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte';
  import ShownMenu from './ShownMenu.svelte'; import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon'; import Compare from './Compare.svelte'; import AccountDialog from './AccountDialog.svelte'; import Empty from './Empty.svelte'; import Look from './Look.svelte'; import Mark from './Mark.svelte'; import NotShown from './NotShown.svelte'; import Problem from './Problem.svelte'; import Glance from './Glance.svelte'; import ResetsDialog from './ResetsDialog.svelte'; import TrendDialog from './TrendDialog.svelte'; import { sorted } from './order.js'; import { columns, columnsOf } from './tiles.js'; import Filters from './Filters.svelte'; import Loading from './Loading.svelte'; import Notices from './Notices.svelte'; import GithubLogoIcon from 'phosphor-svelte/lib/GithubLogoIcon'; import { tick } from 'svelte'; import { prefersReducedMotion } from 'svelte/motion'; import ProviderCard from './ProviderCard.svelte'; import BrandMark from '../BrandMark.svelte'; import LimitRows from './LimitRows.svelte'; import RunningOut from './RunningOut.svelte'; import Settings from './Settings.svelte'; import SideMenu, { type Entry } from './SideMenu.svelte'; import SpendBar from './SpendBar.svelte'; import SpendPage from './SpendPage.svelte'; import AccountsPage from './AccountsPage.svelte'; import AddAccount from './AddAccount.svelte'; import Figures from './Figures.svelte'; import Status from './Status.svelte';
  import { amount, balance, CATEGORIES, categoryName, dateIn, dollars, endsLater, eventsFor, exact, groupByProvider, headlines, limits, linkOf, SITES, pack, mainCredit, nameOf, outdated, provider, representatives, shown as asShown, stamp, STATE, totals, undated, usd, type Account, type Category, type Group, percentText } from './model.js'; import type { UsageStore } from './store.svelte.js';
  import AllHidden from './AllHidden.svelte';
  import Uncounted from './Uncounted.svelte';
  import { focusPageHeading } from './focus.js';
  let { store, appearance = $bindable(), agent = false }: { store: UsageStore; appearance: Appearance; agent?: boolean } = $props();
  provideBars({ get style() { return store.bars; } }); $effect(() => store.remember());
  const KIND = { coding: TerminalWindowIcon, sandbox: CubeIcon, hosting: CloudIcon, ai: CpuIcon, saas: SquaresFourIcon };
  const TOP: Entry[] = [{ id: 'home', name: 'Home', icon: HouseIcon }, { id: 'runs-out', name: 'Running out', icon: HourglassMediumIcon }, { id: 'spend', name: 'Spend', icon: CoinsIcon }]; const FOOT: Entry[] = [{ id: 'accounts', name: 'Accounts', icon: KeyIcon }, { id: 'settings', name: 'Settings', icon: GearSixIcon }];
  /** The page the address names. The agent view sits inside a chat and has no address of its own. */ const start = untrack(() => agent ? null : spotAt(location.hash)); untrack(() => { if (start?.add && !store.readonly) { store.addKind = start.addKind; store.addProvider = start.addProvider; store.page = 'add'; } });
  let place = $state<Place>(start?.place ?? 'home'); let open = $state<string | null>(start?.open ?? null); let look = $state(false); let menu = $state(false); let cards = $derived(!agent); let folded = $state<boolean | null>(null); let looks = $state(false); let sheet = $state(false); /** Settings opens over the page you are on. */ let settings = $state(false); /** The widths of the whole view and of the page beside the menu. */ let full = $state(0); let stage = $state(0); /** What the filter row is set to: a provider, the pinned accounts, or everything. */ let only = $state<string | null>(null);
  // Keep the initial skeleton until the first local read includes both histories.
  let painted = $state(false);
  $effect(() => { if (!store.first && !store.busy) painted = true; });
  const width = $derived(innerWidth.current ?? 1440); const phone = $derived(!agent && width < 640); const compact = $derived(agent || phone); const rail = $derived(folded ?? width < 1100);
  /** The open page's name in the menu, for when no account gives it one. */ const pageName = $derived([...TOP, ...FOOT].find((entry) => entry.id === place)?.name ?? 'Home');
  const groups = $derived(groupByProvider(store.visible)); const group = $derived(groups.find((item) => item.provider.id !== 'unknown' && item.provider.id === open) ?? null);
  const category = $derived(CATEGORIES.find((item) => item.id === place));
  const byPlace = (account: Account) => !category || provider(account.provider).category === place; const passes = (account: Account) => !only || (only === 'pinned' ? !!account.pinned : account.provider === only);
  /** What the page is about right now: its kind of provider and the chosen filter, in the chosen order. The summary follows it too. */
  const scope = $derived(sorted(representatives(store.visible.filter((account) => byPlace(account) && passes(account))), store.order, store.history, store.now)); const sum = $derived(totals(scope)); const all = $derived(totals(store.visible));
  const grouped = (accounts: Account[]) => accounts.reduce<Group[]>((list, account) => { const at = list.find((item) => item.provider.id === account.provider); if (at) at.accounts.push(account); else list.push({ provider: provider(account.provider), accounts: [account] }); return list; }, []);
  const few = $derived(compact ? 3 : 5); const next = $derived(eventsFor(scope, 28).filter((event) => event.kind !== 'quota')); const near = $derived(limits(scope, store.percent).filter((row) => row.used >= 70 || row.early));
  const byCategory = $derived(CATEGORIES.map((item) => ({ ...item, groups: groups.filter((entry) => entry.provider.category === item.id), spend: all.categories.find((entry) => entry.id === item.id)!.spend })).filter((item) => item.groups.length)); const kind = $derived(byCategory.find((item) => item.id === place) ?? null);
  const hiddenHere = $derived(store.hiddenOnes.filter((account) => open ? account.provider === open : byPlace(account) && passes(account)));
  const gone = $derived.by(() => {
    if (place === 'accounts' || !store.hiddenOnes.length) return null;
    const hiddenOnPage = store.hiddenOnes.filter((account) => open ? account.provider === open : byPlace(account));
    if ((open && !group || category && !kind && !open) && hiddenOnPage.length) {
      return { name: open ? provider(open).name : category!.name, all: false, accounts: hiddenOnPage };
    }
    if (store.managedAccounts.some((account) => !account.hidden)) return null;
    return { name: agent ? 'Usage' : TOP.find((entry) => entry.id === place)?.name ?? 'Home', all: true, accounts: store.hiddenOnes };
  });
  async function openAccounts() {
    to('accounts');
    await tick();
    focusPageHeading();
  }
  async function showAgain(accounts: Account[]) {
    const opener = document.activeElement;
    await store.show(accounts.map((account) => account.id));
    await tick();
    if (opener && !opener.isConnected && document.activeElement === document.body) focusPageHeading();
  }
  const sections = $derived([{ items: TOP }, { label: 'What you pay for', items: byCategory.map((item) => ({ id: item.id, name: item.name, icon: KIND[item.id] })) }]);
  const leaveAccounts = (next: string) => {
    if (next !== 'accounts' && place === 'accounts' && store.detail?.hidden) store.detailId = null;
  };
  const to = (id: string) => { menu = false; if (id === 'settings') { settings = true; return; } leaveAccounts(id); open = null; look = false; only = null; place = id as Place; store.page = 'usage'; scrollTo({ top: 0 }); };
  const address = $derived(agent ? null : addressOf({ place, open, add: store.page === 'add', addKind: store.addKind, addProvider: store.addProvider })); let written = false;
  $effect(() => { if (address !== null && !store.access.gate && !location.hash.startsWith('#session=') && address !== location.hash) history[written ? 'pushState' : 'replaceState'](history.state, '', location.pathname + location.search + address); written = true; });
  /** The browser's Back and Forward, and an address typed by hand. */
  const follow = () => { if (agent || location.hash.startsWith('#session=')) return; const spot = spotAt(location.hash); leaveAccounts(spot.place); menu = settings = sheet = look = false; only = null; place = spot.place; open = spot.open; if (spot.add && !store.readonly) { store.addKind = spot.addKind; store.addProvider = spot.addProvider; store.page = 'add'; } else store.page = 'usage'; };
  const openLook = () => { settings = false; sheet = true; };
  const toProvider = (id: string) => { to(provider(id).category); open = id; };
  const here = $derived(store.page === 'add' ? store.addKind ?? 'accounts' : place);
  const typing = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest('input, select, textarea, dialog, [contenteditable]');
  const onkey = (event: KeyboardEvent) => { if (!agent && !store.busy && !event.repeat && !event.defaultPrevented && event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey && !event.altKey && store.page === 'usage' && !typing(event.target)) void store.refresh(); };
  /** One line per provider in the full list: a figure (what is spent, left or used) and, apart from it, how many accounts to check. */
  const figure = (whole: Group): string => { const item = store.groupOnCard({ ...whole, accounts: whole.accounts.filter((account) => !account.sameAsId && !outdated(account)) });
    const used = Math.max(0, ...item.accounts.flatMap((account) => account.quota?.map((window) => window.used) ?? [])); if (item.provider.category === 'coding' && used) return `Fullest quota ${percentText(asShown(used, store.lookOf('coding').percent))}${store.lookOf('coding').percent === 'left' ? ' left' : ''}`;
    const spend = totals(item.accounts); if (spend.readers) return `${usd(spend.spend)} this period`;
    const credit = item.accounts.flatMap((account) => {
      const main = mainCredit(account);
      return main ? [{ ...main, amount: dollars(account) ?? main.amount }] : [];
    }); const some = credit.length && credit.length < item.accounts.length ? ` in ${credit.length} of ${item.accounts.length}` : '';
    if (credit.length && credit.every((entry) => entry.unit === credit[0].unit && entry.amount >= 0)) { const all = amount(credit.reduce((total, entry) => total + entry.amount, 0), credit[0].unit); return `${credit[0].unit === 'credits' ? all.replace('credits', credit[0].label.toLowerCase()) : all} left${some}`; } return credit.length === 1 ? balance(credit[0]) : '';
  };
  const check = (item: Group): { text: string; tone: string } | null => { const list = item.accounts.filter((account) => !['ok', 'loading'].includes(account.state)); return list.length ? { text: item.accounts.length === 1 ? STATE[list[0].state].label : `${list.length} of ${item.accounts.length} to check`, tone: list.some((account) => STATE[account.state].tone === 'bad') ? 'bad' : 'warn' } : item.accounts.every((account) => account.state === 'loading') ? { text: 'Reading', tone: 'muted' } : null; };
  const rest = $derived(endsLater(scope, 28).length + undated(scope).reduce((n, account) => n + account.credits.length, 0) + Math.max(0, next.length - few));
  /** Cards sit on one grid of equal columns, so a provider with one account is never wider than its neighbours. */
  const shown = $derived(store.order === 'default' ? groupByProvider(scope) : grouped(scope)); const shownKinds = $derived(CATEGORIES.map((item) => ({ ...item, groups: shown.filter((entry) => entry.provider.category === item.id), spend: sum.categories.find((entry) => entry.id === item.id)!.spend })).filter((item) => item.groups.length)); const synced = $derived(store.syncedAt);
  /** Goes to an account's card and lights it up for a moment. The agent view has no such page, so it opens the account. */
  const jump = async (account: Account) => { if (agent) return store.open(account.id); const at = provider(account.provider).category; if (place !== at || open || (only && !passes(account))) to(at); await tick(); store.flash = account.id; document.getElementById(`account-${account.id}`)?.scrollIntoView({ block: 'center', behavior: prefersReducedMotion.current ? 'auto' : 'smooth' }); setTimeout(() => { if (store.flash === account.id) store.flash = null; }, 1600); };
  const dialogAccount = (id: string | null) => place === 'accounts' && !agent ? store.find(id) : store.visible.find((account) => account.id === id);
  const detail = $derived(dialogAccount(store.detailId));
  const resets = $derived(dialogAccount(store.resetsId));
  const trend = $derived(dialogAccount(store.trendId));
  /** The columns of the cards. They are counted from the window's width without the space around the page, taken as it is in Comfortable, so that the density never changes them. */
  const wide = $derived((stage || 1280) - (agent ? 0 : 64)); const narrow = $derived(full > 0 && full <= 640); const colsOf = (kind: Category | null, brief: boolean) => narrow ? 1 : columns(wide, store.lookOf(kind).tileSize, brief);
  const spanOf = (item: Group, cols: number) => narrow ? 1 : columnsOf(item.accounts.length, cols);
  /** The filtered cards have the size of their kind. Pinned accounts of several kinds share one grid, so they have the size for all kinds. */ const oneKind = $derived(shownKinds.length === 1 ? shownKinds[0].id : null);
</script>

{#snippet tiles(list: Group[], kind: Category | null, brief = false)}{@const cols = colsOf(kind, brief)}<div class="grid" style={`--cols:${cols}`}>{#each pack(list, cols, (item) => spanOf(item, cols)) as entry (entry.provider.id)}{@const span = spanOf(entry, cols)}<div class="cell" style={`grid-column:span ${span}`}><ProviderCard group={entry} per={span} {store} {agent} {brief} go={toProvider} /></div>{/each}</div>{/snippet}
{#snippet arrow(from: string, go: () => void)}<IconButton icon={ArrowLeftIcon} label={`Back to ${from}`} variant="ghost" class="back" onclick={go} />{/snippet}
{#snippet name(account: Account, more = '')}{#if account.state !== 'newer'}<Mark id={account.provider} size={16} />{/if}<span class="t">{account.state === 'newer' ? '' : provider(account.provider).name} <em>{nameOf(account)}{more}</em></span>{/snippet}
{#snippet more(text: string, id: string)}{#if !agent}<TextLink variant="quiet" icon={CaretRightIcon} class="more" onclick={() => to(id)}>{text}</TextLink>{/if}{/snippet}
{#snippet left(count: number)}{#if count}<Uncounted {count} go={agent ? undefined : openAccounts} />{/if}{/snippet}
{#snippet fresh()}{#if synced !== null}<span class="sync" data-ui-tip={exact(synced)}>{store.busy ? 'Refreshing…' : `Refreshed ${stamp(synced)}`}</span>{#if !phone}<IconButton icon={ArrowClockwiseIcon} label="Refresh" disabled={store.busy} aria-keyshortcuts="r" variant="ghost" onclick={() => void store.refresh()} />{/if}{/if}{/snippet}
{#snippet list()}{#each byCategory as item (item.id)}<section class="list"><h2>{item.name}</h2><ul>{#each item.groups as entry (entry.provider.id)}{#if entry.provider.id === 'unknown'}{#each entry.accounts as account (account.id)}<li><ListButton onclick={() => store.open(account.id)}><span class="t">{nameOf(account)}</span><Status {account} /></ListButton></li>{/each}{:else}{@const look = check(entry)}<li><ListButton onclick={() => toProvider(entry.provider.id)}><Mark id={entry.provider.id} size={28} tile /><span class="t">{entry.provider.name}<small>{entry.accounts.map(nameOf).join(', ')}</small></span><span class="say"><span>{figure(entry)}</span>{#if look}<span class={`t-${look.tone} hot`}>{look.text}</span>{/if}</span><Icon icon={CaretRightIcon} size={14} /></ListButton></li>{/if}{/each}</ul></section>{/each}{/snippet}

<svelte:window onkeydown={onkey} onpopstate={follow} />
<div class="density" data-ui-density={store.density}>
<div class="home" class:agent bind:clientWidth={full}>
  {#if !agent && !phone}<div class="side"><div class="pin"><SideMenu {sections} foot={store.readonly ? FOOT.slice(0, 1) : FOOT} {here} go={to} {rail} fold={() => { folded = !rail; }} /></div></div>{/if}
  <main bind:clientWidth={stage}>
    {#if phone}<div class="mobile"><IconButton icon={ListIcon} label="Menu" variant="ghost" onclick={() => { menu = true; }} /><BrandMark size={24} /><b>Usage</b>{#if synced !== null}<IconButton icon={ArrowClockwiseIcon} label="Refresh" disabled={store.busy} aria-keyshortcuts="r" variant="ghost" onclick={() => void store.refresh()} />{/if}</div>{/if}
    <Notices {store} {agent} />
    {#if store.page === 'add' && !agent && !store.readonly}{@const from = store.addKind ? categoryName(store.addKind) : 'Accounts'}{@const go = () => to(store.addKind ?? 'accounts')}<header>{@render arrow(from, go)}<div><h1>Add an account</h1></div></header>{#key store.addProvider}<AddAccount {store} done={(id) => toProvider(id)} />{/key}
    {:else if store.first || (store.busy && !painted && !agent)}<header><h1>{agent ? 'Usage' : 'Home'}</h1></header><Loading />
    {:else if gone}
      {@const hiddenAccounts = gone.accounts}
      <header>
        {#if open}
          {@const kindOf = provider(open).category}
          {@render arrow(agent ? 'Home' : categoryName(kindOf), () => to(agent ? 'home' : kindOf))}
          <Mark id={open} size={40} tile />
        {/if}
        <div><h1>{gone.name}</h1></div>
      </header>
      <AllHidden all={gone.all} name={gone.name} count={gone.accounts.length} agent={agent || store.readonly}
        show={() => showAgain(hiddenAccounts)} go={openAccounts} />
    {:else if !store.managedAccounts.length && !store.leftOut && !store.error}{#if pageName !== 'Home' && !agent}<header><h1>{pageName}</h1></header>{/if}<Empty {store} {agent} {place} />
    {:else if !store.managedAccounts.length}<header><h1>{agent ? 'Usage' : pageName}</h1>{@render fresh()}</header>
    {:else if group}{@const from = agent ? 'Home' : categoryName(group.provider.category)}{@const go = () => to(agent ? 'home' : group.provider.category)}<header>{@render arrow(from, go)}<Mark id={group.provider.id} size={40} tile /><div><h1>{group.provider.name}{#if check(group)}{@const state = check(group)!}<span class={`pill t-${state.tone}`}>{state.text}</span>{/if}</h1>{#if linkOf(group)}{@const link = linkOf(group)!}<p class="lead"><TextLink href={link.href} icon={ArrowSquareOutIcon} data-ui-tip={link.tip}>{link.text}</TextLink></p>{/if}{@render left(hiddenHere.length)}</div>{@render fresh()}{#if !agent && !store.readonly}<ShownMenu {group} {store} size="md" />{/if}{#if !agent && !store.readonly}<Button icon={PlusIcon} onclick={() => store.add(group.provider.id)}>Add another</Button>{/if}</header>
      <Figures label={`${group.provider.name} at a glance`} items={headlines(group, store.lookOf(group.provider.category).percent)} />{#each group.accounts.filter((account) => account.waitsFor) as account (account.id)}<Problem {account} named={group.accounts.length > 1} />{/each}<Compare {group} {store} tip={false} />
    {:else if place === 'runs-out'}<header><div><h1>Running out</h1>{@render left(hiddenHere.length)}</div>{@render fresh()}</header><RunningOut {store} />
    {:else if place === 'spend'}<header><div><h1>Spend</h1>{@render left(hiddenHere.length)}</div>{@render fresh()}</header><SpendPage {store} />
    {:else if kind}{@const count = kind.groups.reduce((total, entry) => total + entry.accounts.length, 0)}<header><div><h1>{kind.name}</h1><p class="lead">{kind.spend ? `${usd(kind.spend)} spent this period. ` : ''}{kind.groups.length} {kind.groups.length === 1 ? 'provider' : 'providers'}, {count} {count === 1 ? 'account' : 'accounts'}.</p>{@render left(hiddenHere.length)}</div>{@render fresh()}{#if !agent && !store.readonly}<Button variant="primary" icon={PlusIcon} onclick={() => { store.add(null, kind.id); scrollTo({ top: 0 }); }}>Add account</Button>{/if}</header>
      <Filters groups={kind.groups} {store} kind={kind.id} bind:only />
      {@render tiles(shown, category?.id ?? oneKind)}
    {:else if place === 'accounts'}<header><div><h1>Accounts</h1><p class="lead">{store.keys.available ? `Subset reads each account through a sign-in, a key or a cloud CLI profile. Keys stay in ${store.keys.words.store}.` : 'Subset reads each account through a sign-in, a variable’s name or a cloud CLI profile. It never saves keys.'}</p></div>{#if !agent && !store.readonly}<Button variant="primary" icon={PlusIcon} onclick={() => store.add()}>Add account</Button>{/if}</header>
      <AccountsPage {store} bind:look />
    {:else}<header><h1>{agent ? 'Usage' : 'Home'}</h1>{@render fresh()}{#if !agent && !store.readonly}<Button variant="primary" icon={PlusIcon} onclick={() => store.add()}>Add account</Button>{/if}</header>
      <Filters {groups} {store} bind:only />
      <div class="top"><div>
        <section class="card spend"><header><h2>Spend this period</h2>{@render more('Spend', 'spend')}</header><p class="big">{sum.readers ? usd(sum.spend) : 'Not reported'}</p><SpendBar totals={sum} /><p class="fine">{sum.readers === 1 ? '1 account' : `${sum.readers} accounts, each in its own billing period`}. Not included: {sum.left}.</p>{@render left(hiddenHere.length)}</section>
        <section class="card"><header><h2>Needs a look{#if sum.attention.length}<span class="count">{sum.attention.length}</span>{/if}</h2>{@render more('Accounts', 'accounts')}</header><ul>{#each sum.attention.slice(0, looks ? 50 : few) as account (account.id)}<li><ListButton onclick={() => store.open(account.id)}>{@render name(account)}<Status {account} times={false} /></ListButton></li>{:else}<li class="fine">Every account was read.</li>{/each}</ul>{#if sum.attention.length > few}<Button size="sm" variant="ghost" onclick={() => { if (agent) looks = !looks; else { to('accounts'); look = true; } }}>{looks ? 'Show fewer' : `Show all ${sum.attention.length}`}</Button>{/if}</section>
      </div><div>
        <section class="card"><header><h2>Next four weeks</h2>{@render more('Running out', 'runs-out')}</header><ul class="dated">{#each next.slice(0, few) as event (event.key)}<li><ListButton onclick={() => store.open(event.account.id)}><span class={`when t-${event.tone}`} class:hot={event.days <= 10}>{event.kind === 'owed' ? 'Now' : event.estimate ? event.text : dateIn(event.days)}</span>{@render name(event.account)}<span class="fine kind">{event.kind === 'owed' ? 'Below zero' : event.estimate ? 'Estimate' : event.text.replace(/ \w+ \d+$/, '')}</span><b>{event.estimate ? usd(dollars(event.account)!) : balance(event.credit!)}</b></ListButton></li>{:else}<li class="fine">No credits run out in the next four weeks.</li>{/each}</ul>{#if rest}<p class="fine">{rest === 1 ? '1 more balance ends later or has no known end' : `${rest} more balances end later or have no known end`}.</p>{/if}</section>
        <section class="card"><header><h2>Close to the limit</h2>{@render more('Running out', 'runs-out')}</header>{#if near.length}<LimitRows percent={store.percent} rows={near.slice(0, few)} open={(id) => store.open(id)} />{:else}<p class="fine">Every budget and quota has room.</p>{/if}</section>
      </div><Glance accounts={scope} {store} go={jump} /></div>
      {#if only}{@render tiles(shown, category?.id ?? oneKind)}
      {:else if phone}{@render list()}
      {:else if !cards && store.visible.length}<div><Button onclick={() => { cards = true; }}>Show all {store.visible.length} accounts</Button></div>
      {:else}{#each shownKinds as item (item.id)}<section class="cat"><header><h2>{#if agent}{item.name}{:else}<TextLink variant="quiet" icon={CaretRightIcon} iconSize={14} onclick={() => to(item.id)}>{item.name}</TextLink>{/if}</h2>{#if item.spend}<span class="fine">{usd(item.spend)} this period</span>{/if}</header>{@render tiles(item.groups, item.id, true)}</section>{/each}{/if}
    {/if}
    {#if store.page !== 'add'}<NotShown count={store.leftOut} />{/if}
    {#if store.visible.length && !gone && store.page !== 'add' && place !== 'accounts'}<p class="fine note">Usage, limits, balances and reset times are reported by each provider, or worked out by Subset where the account’s window says so; left is 100% minus used. Pace, run-out times, days left, window start and the dollar value of credits are estimates.</p>{/if}
    {#if !agent && !store.first}<footer class="site"><span>Built at <a href={SITES.maker} target="_blank" rel="noopener noreferrer">21n.co</a></span><i aria-hidden="true">·</i><span data-ui-tip="Not live yet">usage.subset.dev</span><i aria-hidden="true">·</i><a href={SITES.code} target="_blank" rel="noopener noreferrer"><Icon icon={GithubLogoIcon} size={15} weight="fill" />Star on GitHub</a></footer>{/if}
  </main>
</div>
{#if !agent && menu}<Dialog title="Usage" placement="start" width="17rem" open onclose={() => { menu = false; }}>{#snippet lead()}<BrandMark size={24} />{/snippet}<SideMenu {sections} foot={store.readonly ? FOOT.slice(0, 1) : FOOT} {here} go={to} /></Dialog>{/if}
{#if !agent && !store.readonly && settings}<Dialog title="Settings" width="44rem" open onclose={() => { settings = false; }}><Settings {store} bind:appearance {phone} look={openLook} /></Dialog>{/if}
{#if !agent && !store.readonly && sheet}<div class="beside"><Dialog title="Appearance" placement="end" width="23rem" open onclose={() => { sheet = false; }}><Look {store} bind:appearance /></Dialog></div>{/if}
{#if trend && trend.state !== 'newer'}<TrendDialog account={trend} {store} />{/if}
{#if resets && resets.state !== 'newer'}<ResetsDialog account={resets} {store} readonly={agent || store.readonly} />{/if}
{#if detail}{#key detail.id}<AccountDialog account={detail} {store} {agent} {phone} />{/key}{/if}
<Tooltips />
</div>

<style>
  .density { display: contents; }
  .home { display: grid; grid-template-columns: auto minmax(0, 1fr); min-height: 100dvh; } .home.agent { display: block; min-height: 0; } .side { border-right: 1px solid var(--ui-color-border-default); background: var(--ui-color-surface-raised); } .pin { position: sticky; top: 0; height: 100dvh; } .mobile { display: flex; align-items: center; gap: var(--ui-space-2); margin: 0 calc(var(--ui-space-2) * -1); }
  main { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-5); align-content: start; box-sizing: border-box; width: 100%; max-width: 80rem; margin: 0 auto; padding: var(--ui-space-6) var(--ui-space-8) var(--ui-space-8); min-width: 0; } .agent main { padding: 0; } main > :global(*) { min-width: 0; }
  /* The app stays clear and changes behind the sheet. */ .beside :global(dialog)::backdrop { background: transparent; }
  main > header { display: flex; align-items: center; gap: var(--ui-space-3); min-height: 2.5rem; } /* The title row stays while the page scrolls, as today's top bar does. */ .home:not(.agent) main > header { position: sticky; top: 0; z-index: 8; margin: calc(var(--ui-space-3) * -1) calc(var(--ui-space-1) * -1); padding: var(--ui-space-3) var(--ui-space-1); background: var(--ui-color-surface-canvas); } main > header > h1, main > header > div { flex: 1; } h1 { font-size: 1.375rem; } h2 { font-size: var(--ui-font-size-lg); } em { font-style: normal; color: var(--ui-color-text-muted); }
  main > header > :global(.back) { margin: 0 calc(var(--ui-space-1) * -1) 0 calc(var(--ui-space-2) * -1); }
  .sync, .fine, small { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } .lead { color: var(--ui-color-text-secondary); } .big { font-size: 2.5rem; font-weight: var(--ui-font-weight-bold); line-height: 1.05; letter-spacing: -.025em; } .hot { color: var(--tone-text); }
  .top { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--ui-space-4); } .top > div:not(:global(.glance)) { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr; gap: var(--ui-space-4); }
  .card { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-2); align-content: start; justify-items: start; padding: var(--ui-space-4) var(--ui-space-5); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } .card > :global(*) { width: 100%; box-sizing: border-box; } .card > :global(button) { width: auto; margin-left: -.8125rem; } .card > header { display: flex; align-items: center; justify-content: space-between; min-height: 1.5rem; } .card h2 { font-size: var(--ui-font-size-md); } .spend { gap: var(--ui-space-3); }
  .card > :global(ul) { width: calc(100% + var(--ui-space-4)); margin: 0 calc(var(--ui-space-2) * -1); } .card li > :global(button) { font-size: var(--ui-font-size-sm); } .card li.fine { padding: var(--ui-space-2); } .card li b { font-weight: var(--ui-font-weight-medium); min-width: 4.5rem; text-align: right; } .when { flex: 0 0 5.25rem; color: var(--ui-color-text-muted); } .when.hot { color: var(--tone-text); }
  .card :global(.more) { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); } .card :global(.more:hover) { color: var(--ui-color-text-primary); }
  .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .t small { display: block; overflow: hidden; text-overflow: ellipsis; }
  .cat { display: grid; gap: var(--ui-space-3); margin-top: var(--ui-space-3); } .cat > header { display: flex; align-items: baseline; justify-content: space-between; } .grid { display: grid; grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); gap: var(--ui-space-3); } .cell { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); } .cell > :global(*) { min-width: 0; display: flex; flex-direction: column; }
  main > header h1:has(.pill) { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem var(--ui-space-3); } .pill { display: inline-block; padding: .125rem .5rem; vertical-align: middle; font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-medium); letter-spacing: 0; color: var(--tone-text); border-radius: var(--ui-radius-pill); background: color-mix(in srgb, var(--tone) 14%, var(--ui-color-surface-canvas)); } .count { margin-left: var(--ui-space-2); font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-muted); }
  .list { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-1); } .list h2 { display: flex; align-items: center; gap: var(--ui-space-2); font-size: var(--ui-font-size-md); } .list ul { border-top: 1px solid var(--ui-color-border-default); } .list li { border-bottom: 1px solid var(--ui-color-border-subtle); } .list li > :global(button) { gap: var(--ui-space-3); padding-block: .5rem; border-radius: 0; } .say { flex: 0 0 22rem; display: grid; grid-template-columns: 1fr 9rem; gap: var(--ui-space-3); font-size: var(--ui-font-size-sm); }
  .top > :global(.glance) { gap: var(--ui-space-4); } .note { max-width: 60rem; text-wrap: pretty; } .site { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--ui-space-2); padding-top: var(--ui-space-4); border-top: 1px solid var(--ui-color-border-subtle); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); } .site a { display: inline-flex; align-items: center; gap: .25rem; color: var(--ui-color-text-secondary); text-decoration: none; border-radius: 2px; } .site a:hover { color: var(--ui-color-text-primary); text-decoration: underline; text-underline-offset: 3px; } .site i { font-style: normal; }
  @container (min-width: 1280px) { .top .kind { display: none; } } @container (max-width: 1279px) { .top { grid-template-columns: repeat(2, minmax(0, 1fr)); } .top > :global(.glance) { grid-column: 1 / -1; } }
  @container (max-width: 1100px) { main { padding-inline: var(--ui-space-6); } } @container (max-width: 980px) { .top { grid-template-columns: minmax(0, 1fr); } }
  @container (max-width: 640px) { .home { display: block; } main { padding: var(--ui-space-2) var(--ui-space-4) var(--ui-space-6); } .mobile { position: sticky; top: 0; z-index: 8; background: var(--ui-color-surface-canvas); } .mobile b { flex: 1; } .home:not(.agent) main > header { position: static; margin: 0; padding: 0; } main > header { flex-wrap: wrap; } main > header > div:has(.lead, :global(.uncounted)) { display: contents; } main > header h1 { flex: 1; } main > header :is(.lead, :global(.uncounted)) { order: 8; flex: 1 0 100%; margin-top: calc(var(--ui-space-2) * -1); font-size: var(--ui-font-size-sm); } .card { padding: var(--ui-space-4); } .agent main { padding: 0; } .list li > :global(button) { flex-wrap: wrap; } .say { flex: 0 1 auto; display: grid; grid-template-columns: auto; gap: 0; justify-items: end; } .kind:not(.estimate) { display: none; } .card li b { min-width: 0; } main > header .sync { order: 9; flex-basis: 100%; } }
  @container (max-width: 460px) { main > header:has(> :global(.back)) > :global(.ui-button) { order: 8; } }
</style>
