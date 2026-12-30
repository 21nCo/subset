<!-- How Subset reads the account: a sign-in, collector, a pasted key, or the name of a variable. -->
<script lang="ts">
  import CheckCircleIcon from 'phosphor-svelte/lib/CheckCircleIcon'; import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon'; import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon'; import WarningCircleIcon from 'phosphor-svelte/lib/WarningCircleIcon';
  import Icon from '@subset.dev/ui/components/Icon.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte'; import SegmentedControl from '@subset.dev/ui/components/SegmentedControl.svelte'; import Switch from '@subset.dev/ui/components/Switch.svelte'; import TextField from '@subset.dev/ui/components/TextField.svelte'; import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import KeyField from './KeyField.svelte'; import KeyNeed from './KeyNeed.svelte'; import KeyNote from './KeyNote.svelte'; import type { PlaceWords } from './place.js';
  import { keyNeed, keyWord, MEASURES, nameOf, programOf, secondHint, type Measure, type Method } from './model.js'; import type { SetupForm } from './store.svelte.js'; import { setVariable } from '../providers/set-variable.js';
  let { form, words, part = 'all', keep }: { form: SetupForm; words: PlaceWords; part?: 'all' | 'source' | 'name' | 'check'; /** Adds the key without a check. */ keep?: () => void } = $props();
  const names: Record<Method, string> = { key: 'Key', env: 'Environment variable', signin: 'Local sign-in' };
  const item = $derived(form.item!);
  const picked = $derived(form.signins.find((option) => option.value === form.draft.value));
  const secondReads = $derived((Object.keys(item.needs) as Measure[]).filter((measure) => item.needs[measure] === 'Second key').map((measure) => MEASURES[measure].toLowerCase()).join(', '));
  /** The form for a variable, opened although this computer keeps keys. */
  const advanced = $derived(form.keeps && form.draft.method === 'env');
  const first = $derived(form.fields[0]?.slot);
  const second = $derived(keyNeed(item.id).second);
  const sameName = (name: string) => form.teams.filter((team) => team.name === name).length > 1;
</script>

{#snippet scope()}{#if form.scopeField}<TextField label={form.scopeField.label} required={form.scopeField.required} optional={!form.scopeField.required} mono bind:value={form.draft.scope} oninput={() => form.reset()} hint={form.scopeHelp} error={form.scopeError} />{/if}{/snippet}

<div class="fields">
  {#if part === 'all' || part === 'source'}
    {#if form.methods.length > 1}<SegmentedControl label="Read it with" options={form.methods.map((value) => ({ value, label: names[value] }))} value={advanced ? 'key' : form.draft.method} onchange={(value) => form.method(value)} />{/if}
    {#if form.draft.method === 'signin'}
      {#if form.needsLocal}<p class="note">Turn on local sign-ins in Settings to read this sign-in.</p>{/if}
      {#if form.signins.length}<fieldset><legend>Which sign-in</legend>{#each form.signins as option (option.value)}{@const on = form.draft.value === option.value}<ListButton selected={on} aria-pressed={on} disabled={!!option.usedBy} onclick={() => { form.draft.value = option.value; form.draft.folder = ''; form.reset(); }}><span class="way">{option.text}{#if option.from}<small>{option.from}</small>{/if}</span>{#if option.usedBy}<small>Used by {option.usedBy}</small>{/if}</ListButton>{/each}</fieldset>
        {#if picked?.ask === 'folder'}<TextField label="Folder" mono required bind:value={form.draft.folder} oninput={() => form.reset()} maxlength={1024} placeholder={`~/.${item.name.toLowerCase()}-work`} hint="The CLAUDE_CONFIG_DIR you start that account with." />{:else if picked?.ask === 'browser'}<p class="note">Subset opens {item.name} in your browser and keeps this sign-in in a folder of its own. {picked.note ?? ''}</p>{:else}<p class="note">Subset only reads it.</p>{/if}
      {:else if !form.needsLocal}<p class="note">Uses {item.reads} already on this computer.{form.canInstall && form.draft.install ? '' : ' Subset only reads it.'}</p>{/if}
    {:else if form.draft.method === 'key'}
      <KeyNeed {item} />
      <KeyField label={`${item.name} ${keyWord(item.id)}`} word={keyWord(item.id)} bind:value={form.draft.keys[first]} focus busy={form.busy} change={() => form.typed(first)} settled={() => void form.lookUp()}
        hint={form.again ? 'Not saved yet.' : `Kept only in ${words.store}.`} error={form.keyError(first)} />
      {#if second}
        <div class="second">
          <KeyField label={second.name} word={second.word} optional bind:value={form.draft.keys[second.slot]} busy={form.busy} change={() => form.typed(second.slot)} settled={() => void form.lookUp()}
            hint={secondHint(second)} error={form.keyError(second.slot)} />
          <TextLink variant="accent" href={second.url} icon={ArrowSquareOutIcon}>Make the {second.word} at {second.from}</TextLink>
        </div>
      {/if}
      {#if form.teams.length > 1}
        <fieldset><legend>Which team</legend>{#each form.teams as team (team.id)}{@const on = form.draft.scope === team.id}<ListButton selected={on} aria-pressed={on} onclick={() => { form.draft.scope = team.id; form.reset(); }}><span class="way">{team.name}{#if sameName(team.name)}<small>{team.id}</small>{/if}</span></ListButton>{/each}</fieldset>
      {:else if form.teams.length}<p class="note" role="status">Team: {form.teams[0].name}</p>
      {:else}{@render scope()}{/if}
      {#if form.teams.length && form.check.stop?.fail === 'id'}<p class="note error" role="alert">{form.check.text}</p>{/if}
    {/if}
    {#if form.keeps && form.draft.method !== 'signin'}<p class="advanced"><TextLink variant="quiet" aria-expanded={advanced} onclick={() => form.method(advanced ? 'key' : 'env')}>Advanced: use a variable</TextLink></p>{/if}
    {#if form.draft.method === 'env'}
      {@const variable = setVariable(form.fields[0].suggestedEnv)}
      {#if !form.keeps}<p class="store">This computer has no safe place where Subset can keep a key. Put the key in a variable, and enter the variable’s name here.</p><KeyNeed {item} lead="You need" />{/if}
      {#if item.getKey}<div class="how"><strong>Get the key</strong>
        <ol>{#each item.getKey.steps as step (step)}<li>{step}</li>{/each}</ol>
        <p class="links">{#if form.keeps}<TextLink variant="accent" href={item.getKey.url}>Make the {keyWord(item.id)} at {item.name}</TextLink>{/if}{#if item.docs}<TextLink href={item.docs}>Provider documentation</TextLink>{/if}</p></div>{/if}
      <div class="how"><strong>Set the variable</strong>
        <ol><li>{variable.steps[0]} <code class="line">{variable.line}</code></li>{#each variable.steps.slice(1) as step (step)}<li>{step}</li>{/each}</ol></div>
      {#each form.fields as field, index (field.slot)}
        {@const found = form.found(field.slot)}
        {#if found.length}<fieldset><legend>Set on this computer</legend>
          {#each found as option (option.value)}{@const on = form.draft.credentials[field.slot] === option.value}<ListButton selected={on} aria-pressed={on} onclick={() => form.pick(field.slot, option.value)}><code class:used={!!option.usedBy} data-ui-tip={option.value}>{option.value}</code>{#if option.usedBy}<small>Used by {option.usedBy}</small>{/if}</ListButton>{/each}</fieldset>{/if}
        <TextField label={index ? 'Second variable name' : 'Variable name'} optional={!field.required && index > 0} required={field.required} mono bind:value={form.draft.credentials[field.slot]} oninput={() => form.reset()} onpaste={(event) => form.paste(field.slot, event)} ondrop={(event) => event.preventDefault()} maxlength={128} placeholder={field.suggestedEnv}
          hint={`${field.label}. ${!field.required && index > 0 && secondReads ? `Adds ${secondReads} readings. ` : ''}The name only. Subset reads the key when it needs it and never saves it.`} error={form.fieldError(field.slot)} />
        {#if field.alsoAllows}<p class="note">{field.alsoAllows}</p>{/if}
      {/each}
      {@render scope()}
      {#if item.docs && !item.getKey && form.keeps}<p class="note"><TextLink href={item.docs}>Provider documentation</TextLink></p>{/if}
      {#if form.variablesError}<p class="note error" role="alert">{form.variablesError}</p>{/if}
    {/if}
    {#if form.factory && !form.needsLocal}<TextField label="Home folder" optional mono bind:value={form.draft.folder} oninput={() => form.reset()} maxlength={1024} placeholder="~" hint="Use a separate home per account, started with FACTORY_HOME_OVERRIDE." />{/if}
    {#if form.canInstall}<div class="collector"><p class="note"><strong>Install the collector</strong><br />Adding the account then writes a status line command into {programOf(item.id)}’s settings file, so that it passes its numbers to Subset. Your existing status line keeps working.</p><Switch label="Install the collector" bind:checked={form.draft.install} disabled={form.busy} /></div>{/if}
  {/if}
  {#if part === 'all' || part === 'name'}<TextField label="Account name" optional bind:value={form.draft.name} oninput={() => form.reset()} maxlength={80} placeholder="Client work" hint={form.siblings.length ? `Shown beside ${form.siblings.map(nameOf).join(', ')}.` : 'Shown wherever this account appears.'} />{/if}
  {#if (part === 'all' || part === 'check') && form.draft.method === 'key'}
    {#if form.check.state === 'checking'}<KeyNote text={form.check.text} />{:else if form.again}<KeyNote fail={form.check.stop?.fail} text={form.check.text} anyway={keep} />{/if}
  {:else if (part === 'all' || part === 'check') && form.check.state !== 'idle'}
    {@const failed = form.check.state === 'missing' || form.check.state === 'refused'}
    <p class={`check ${form.check.state}`} class:error={failed} role={failed ? 'alert' : 'status'}><span class:spin={form.check.state === 'checking'}><Icon icon={failed ? WarningCircleIcon : form.check.state === 'ok' ? CheckCircleIcon : ArrowClockwiseIcon} size={16} weight="bold" /></span>{form.check.text}</p>
  {/if}
</div>

<style>
  .fields { display: grid; gap: var(--ui-space-4); }
  fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: 1px; } legend { padding: 0 0 var(--ui-space-1); font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
  code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--n-mono); font-size: var(--ui-font-size-sm); } small, .note { color: var(--ui-color-text-secondary); font-size: var(--ui-font-size-sm); overflow-wrap: anywhere; }
  .how { display: grid; gap: var(--ui-space-1); color: var(--ui-color-text-secondary); font-size: var(--ui-font-size-sm); overflow-wrap: anywhere; } .how strong { color: var(--ui-color-text-primary); font-weight: var(--ui-font-weight-medium); }
  ol { margin: 0; padding-left: 1.25rem; list-style: decimal; display: grid; gap: var(--ui-space-1); } .links { display: flex; flex-wrap: wrap; gap: var(--ui-space-1) var(--ui-space-3); } .line { white-space: normal; color: var(--ui-color-text-primary); }
  .used { color: var(--ui-color-text-muted); } .way { flex: 1; min-width: 0; overflow-wrap: anywhere; } .way small { display: block; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  .second { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; gap: var(--ui-space-1); font-size: var(--ui-font-size-sm); } .second > :global(:first-child) { width: 100%; }
  .store { padding: var(--ui-space-3); border-radius: var(--ui-radius-control); font-size: var(--ui-font-size-sm); background: var(--ui-color-surface-sunken); } .advanced { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); }
  .collector { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-2); }
  .check { display: flex; align-items: center; gap: var(--ui-space-2); padding: var(--ui-space-3); border-radius: var(--ui-radius-control); font-size: var(--ui-font-size-sm); background: var(--ui-color-surface-sunken); overflow-wrap: break-word; } .check span { flex: none; display: flex; }
  .ok { background: color-mix(in srgb, var(--ui-color-success-solid) 14%, var(--ui-color-surface-canvas)); } .ok span { color: var(--ui-color-success-text); }
  .error, .error span { color: var(--ui-color-danger-text); }
  .spin { animation: spin .9s linear infinite; } @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
</style>
