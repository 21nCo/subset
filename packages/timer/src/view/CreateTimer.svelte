<!--
  Creates a timer from a preset, a duration, as a stopwatch, or from a custom interval sequence. Each
  form is validated with the operations' own schema before `create` runs.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import type { Preset } from '../model.js';
  import { BUILT_IN_PRESETS } from '../presets.js';
  import IntervalEditor from './IntervalEditor.svelte';
  import {
    createInputFrom, emptyCountdownDraft, emptyIntervalDraft, presetSummary,
    type CreateMode, type DraftErrors, type TimerBoardDensity
  } from './view-model.js';

  interface Props {
    density: TimerBoardDensity;
    busy: boolean;
    /** Built-in and saved presets, or null when the host could not list them and the built-ins stay. */
    loadPresets: () => Promise<Preset[] | null>;
    /** Runs `create`; resolves to whether it succeeded. */
    oncreate: (input: Record<string, unknown>) => Promise<boolean>;
    /** `dialog`: the form is always open and the dialog supplies the title; `inline` (default) has its own toggle. */
    variant?: 'inline' | 'dialog';
    /** Called after a timer was created. */
    oncreated?: () => void;
  }

  let { density, busy, loadPresets, oncreate, variant = 'inline', oncreated }: Props = $props();
  const uid = $props.id();

  const MODES: { id: CreateMode; label: string }[] = [
    { id: 'preset', label: 'Preset' },
    { id: 'countdown', label: 'Duration' },
    { id: 'stopwatch', label: 'Stopwatch' },
    { id: 'interval', label: 'Intervals' }
  ];

  // Compact boards, such as an inline chat card, start with the form closed.
  let open = $state(untrack(() => variant === 'dialog' || density === 'full'));
  let mode = $state<CreateMode>('preset');
  let name = $state('');
  // The built-ins show at once; the host's list, with any saved presets, replaces them once it loads.
  let presets = $state<Preset[]>([...BUILT_IN_PRESETS]);
  let presetId = $state(BUILT_IN_PRESETS[0].id);
  let presetsRequested = false;
  let countdown = $state(emptyCountdownDraft());
  let interval = $state(emptyIntervalDraft());
  let errors = $state<DraftErrors>({});
  let submitted = $state(false);

  $effect(() => {
    if (!open || presetsRequested) return;
    presetsRequested = true;
    void loadPresets().then((loaded) => {
      if (!loaded?.length) return;
      presets = loaded;
      if (!loaded.some((preset) => preset.id === presetId)) presetId = loaded[0]?.id ?? '';
    });
  });

  // Errors appear after the first submit and then follow the typing.
  $effect(() => {
    if (submitted) errors = validate().errors;
  });

  function validate(): { input: Record<string, unknown> | null; errors: DraftErrors } {
    const outcome = createInputFrom({ mode, name, presetId, countdown, interval });
    return outcome.ok ? { input: outcome.spec, errors: {} } : { input: null, errors: outcome.errors };
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    submitted = true;
    const checked = validate();
    errors = checked.errors;
    if (!checked.input || busy) return;
    if (await oncreate(checked.input)) {
      submitted = false;
      errors = {};
      name = '';
      oncreated?.();
    }
  }

</script>

<section class="create" class:dialog={variant === 'dialog'} aria-labelledby={variant === 'inline' ? `${uid}-title` : undefined}>
  {#if variant === 'inline'}
    <h3 id="{uid}-title">
      <button type="button" class="toggle" aria-expanded={open} aria-controls={open ? `${uid}-form` : undefined} onclick={() => (open = !open)}>New timer</button>
    </h3>
  {/if}
  {#if open}
    <form id="{uid}-form" onsubmit={submit} novalidate>
      <fieldset class="modes">
        <legend>Create from</legend>
        {#each MODES as option (option.id)}
          <label class="mode"><input type="radio" name="{uid}-mode" value={option.id} bind:group={mode} />{option.label}</label>
        {/each}
      </fieldset>

      <label class="field">
        Name (optional)
        <input type="text" bind:value={name} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? `${uid}-name-error` : undefined} />
        {#if errors.name}<span class="error" id="{uid}-name-error">{errors.name}</span>{/if}
      </label>

      {#if mode === 'preset'}
        <label class="field">
          Preset
          <select bind:value={presetId} aria-invalid={Boolean(errors.preset)} aria-describedby={errors.preset ? `${uid}-preset-error` : undefined}>
            {#each presets as preset (preset.id)}
              <option value={preset.id}>{preset.name} · {presetSummary(preset.timer)}</option>
            {/each}
          </select>
          {#if errors.preset}<span class="error" id="{uid}-preset-error">{errors.preset}</span>{/if}
        </label>
      {:else if mode === 'countdown'}
        <div class="row">
          <label class="field">
            Duration
            <input
              type="text"
              placeholder="5:00"
              bind:value={countdown.duration}
              aria-invalid={Boolean(errors.duration)}
              aria-describedby={errors.duration ? `${uid}-duration-error` : undefined}
            />
            {#if errors.duration}<span class="error" id="{uid}-duration-error">{errors.duration}</span>{/if}
          </label>
          <div class="options">
            <label class="check"><input type="checkbox" bind:checked={countdown.lapsEnabled} />Laps</label>
            <label class="check"><input type="checkbox" bind:checked={countdown.sound} />Sound</label>
          </div>
        </div>
      {:else if mode === 'interval'}
        <IntervalEditor bind:draft={interval} {errors} />
      {/if}

      <button type="submit" class="submit" disabled={busy}>Add timer</button>
    </form>
  {/if}
</section>

<style>
  .create {
    container-type: inline-size;
    border-top: 1px solid var(--ui-color-border-default);
    padding-top: 8px;
  }
  .create.dialog {
    border-top: none;
    padding-top: 0;
  }
  h3 {
    margin: 0;
    font-size: 1em;
  }
  form {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    margin-top: 8px;
  }
  fieldset {
    border: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  legend {
    color: var(--ui-color-text-secondary);
    margin-bottom: 4px;
  }
  .mode,
  .check {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .dialog .modes {
    gap: 4px;
    padding: 4px;
    border-radius: 12px;
    background: var(--ui-color-surface-sunken);
  }
  .dialog legend {
    float: left;
    width: 100%;
    margin-bottom: 6px;
  }
  .dialog .mode {
    position: relative;
    flex: 1;
    justify-content: center;
    padding: 6px 10px;
    border-radius: 9px;
    cursor: pointer;
    color: var(--ui-color-text-secondary);
  }
  .dialog .mode input {
    position: absolute;
    opacity: 0;
    inset: 0;
    margin: 0;
    cursor: pointer;
  }
  .dialog .mode:has(input:checked) {
    background: var(--ui-color-surface-raised);
    color: var(--ui-color-text-primary);
    font-weight: 600;
    box-shadow: var(--ui-shadow-raised);
  }
  .dialog .mode:has(input:focus-visible) {
    outline: 2px solid var(--ui-color-accent-solid);
    outline-offset: 1px;
  }
  .field {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    color: var(--ui-color-text-secondary);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ui-space-3, 12px);
    align-items: flex-end;
  }
  .row > .field {
    flex-shrink: 0;
  }
  .options {
    display: flex;
    gap: var(--ui-space-3, 12px);
  }
  @container (max-width: 30rem) {
    .modes {
      gap: var(--ui-space-2, 8px) var(--ui-space-3, 12px);
    }
    /* Two per row while they fit, one per row when they don't; a label never shrinks below its text. */
    .mode {
      flex: 1 1 40%;
    }
    .row > .field {
      flex-basis: 100%;
      min-width: 0;
    }
    .row input[type='text'] {
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
    }
  }
  select {
    max-width: 100%;
  }
  input[type='text'],
  select,
  button {
    font: inherit;
    color: var(--ui-color-text-primary);
    background: var(--ui-color-surface-raised);
    border: 1px solid var(--ui-color-border-default);
    border-radius: var(--ui-radius-control);
    padding: 4px 8px;
  }
  input[aria-invalid='true'],
  select[aria-invalid='true'] {
    border-color: var(--ui-color-danger-text);
  }
  input:focus-visible,
  select:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--ui-color-accent-solid);
    outline-offset: 1px;
  }
  .toggle {
    font-weight: 600;
  }
  .dialog input[type='text'],
  .dialog select {
    padding: 8px 10px;
    border-radius: var(--ui-radius-control);
  }
  .dialog form {
    gap: 14px;
    margin-top: 0;
  }
  .dialog .submit {
    justify-self: end;
    padding: 8px 18px;
    border-radius: 999px;
    color: var(--ui-color-accent-contrast);
  }
  .submit {
    justify-self: start;
    background: var(--ui-color-accent-solid);
    border-color: var(--ui-color-accent-solid);
    color: var(--ui-color-accent-contrast);
    font-weight: 600;
  }
  .submit:disabled {
    opacity: 0.5;
  }
  .error {
    color: var(--ui-color-danger-text);
  }
</style>
