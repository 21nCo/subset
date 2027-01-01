import { tick } from 'svelte';
import { focusDisplaced } from './view-model.js';

interface Confirmation {
  run: () => Promise<boolean>;
  isArmed: () => boolean;
  close: () => void;
  view: HTMLElement | undefined;
}

/** Keeps the menu open for the first press and closes it after the second, even if the host refuses the action. */
export async function confirmMenuAction(event: MouseEvent, { run, isArmed, close, view }: Confirmation) {
  event.stopPropagation();
  if (!(await run()) || isArmed()) return;
  const hadFocus = view?.contains(document.activeElement);
  close();
  await tick();
  if (hadFocus && view?.isConnected && focusDisplaced(view, document.activeElement, document.body)) view.focus();
}
