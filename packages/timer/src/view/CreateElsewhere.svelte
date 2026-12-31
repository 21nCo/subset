<!--
  How to create timers without this board: the `subset timer` command, and agents using its skill or MCP server.
  Shown in the New timer dialog and on an empty board. Each command can be copied; where the clipboard is not
  available (some agent hosts), the command's text is selected for copying by hand.
-->
<script lang="ts">
  import CheckIcon from 'phosphor-svelte/lib/CheckIcon';
  import CopyIcon from 'phosphor-svelte/lib/CopyIcon';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';

  /** `collapsible` (the New timer dialog) folds it under a summary; `plain` (the Help dialog) shows it as is. */
  let { variant = 'collapsible' }: { variant?: 'collapsible' | 'plain' } = $props();

  const COMMANDS = [
    { label: 'Install the Subset command once (requires Node.js 22.13 or later)', command: 'npm install -g subset.dev' },
    { label: 'A countdown', command: 'subset timer start 25m --name "Tea"' },
    { label: 'A preset (tabata, emom, hiit, pomodoro, amrap)', command: 'subset timer start tabata' },
    { label: 'A workout of named steps, with rests between them', command: 'subset timer start interval --step "Squats:40s" --step "Lunges:40s" --rest 20s' },
    { label: 'A workout from JSON (use --file workout.json to read a file)', command: `subset timer start --file - <<'JSON'
{"kind":"interval","rounds":1,"segments":[{"label":"Squats","phase":"work","durationMs":40000}]}
JSON` },
    { label: 'Your timers', command: 'subset timer list' }
  ];
  const AGENT_SETUP = [
    { label: 'Agents that run shell commands: add the bundled skill to their skills folder', command: 'subset timer skill path' },
    { label: 'Agents that use MCP: add this server to the host', command: 'subset timer mcp' }
  ];

  let copied = $state<string | null>(null);
  let resetCopied: ReturnType<typeof setTimeout> | undefined;

  async function copy(command: string, code: HTMLElement | null) {
    try {
      await navigator.clipboard.writeText(command);
      copied = command;
      clearTimeout(resetCopied);
      resetCopied = setTimeout(() => (copied = null), 1500);
    } catch {
      // No clipboard here: select the text so it can be copied by hand.
      if (!code) return;
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }
</script>

{#snippet commandRow(item: { label: string; command: string })}
  <li>
    <span class="label">{item.label}</span>
    <span class="row">
      <code>{item.command}</code>
      <IconButton
        icon={copied === item.command ? CheckIcon : CopyIcon}
        label={copied === item.command ? 'Copied' : `Copy: ${item.command}`}
        hint={copied === item.command ? 'Copied' : 'Copy'}
        variant="ghost"
        size="sm"
        onclick={(event) => copy(item.command, (event.currentTarget as HTMLElement).previousElementSibling as HTMLElement | null)}
      />
    </span>
  </li>
{/snippet}

{#snippet content()}
  <div class="body">
    <p>Timers made anywhere show here: the board, the <code>subset timer</code> command and agents all use the same timers on this computer, and they keep running after a command or an agent's turn ends.</p>
    <ul>
      {#each COMMANDS as item (item.command)}{@render commandRow(item)}{/each}
    </ul>
    <p class="heading">Ask an agent</p>
    <p>Ask in your own words, for example <q>start a 15-minute standing HIIT with 40-second exercises and 20-second rests</q>. The agent writes the workout and starts it, then tells you the timer's id and when it ends. Set it up once:</p>
    <ul>
      {#each AGENT_SETUP as item (item.command)}{@render commandRow(item)}{/each}
    </ul>
    <p class="hint">Run <code>subset timer --help</code> for every command and option.</p>
  </div>
{/snippet}

{#if variant === 'plain'}
  <div class="elsewhere plain">{@render content()}</div>
{:else}
  <details class="elsewhere">
    <summary>From the command line or an agent</summary>
    {@render content()}
  </details>
{/if}

<style>
  .elsewhere {
    border: 1px solid var(--ui-color-border-subtle);
    border-radius: var(--ui-radius-panel);
    background: var(--ui-color-surface-canvas);
  }
  summary {
    padding: var(--ui-space-3) var(--ui-space-4);
    font-weight: var(--ui-font-weight-medium);
    cursor: pointer;
    border-radius: var(--ui-radius-panel);
  }
  .body {
    display: grid;
    gap: var(--ui-space-3);
    padding: 0 var(--ui-space-4) var(--ui-space-4);
    color: var(--ui-color-text-secondary);
    font-size: var(--ui-font-size-sm);
  }
  p { margin: 0; }
  .heading { margin-top: var(--ui-space-2); font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-primary); font-size: var(--ui-font-size-md); }
  ul { margin: 0; padding: 0; list-style: none; display: grid; gap: var(--ui-space-3); }
  li { display: grid; gap: var(--ui-space-1); }
  .label { color: var(--ui-color-text-secondary); }
  .row { display: flex; align-items: center; gap: var(--ui-space-2); min-width: 0; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--ui-font-size-sm);
    color: var(--ui-color-text-primary);
  }
  .row code {
    flex: 1;
    min-width: 0;
    padding: var(--ui-space-2) var(--ui-space-3);
    border-radius: var(--ui-radius-control);
    background: var(--ui-color-surface-sunken);
    /* Long commands wrap rather than scroll, so they read in full. */
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .plain { border: none; background: none; }
  .plain .body { padding: 0; }
  .hint { color: var(--ui-color-text-muted); }
</style>
