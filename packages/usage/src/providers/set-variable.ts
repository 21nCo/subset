/** How to set a variable so that Subset sees it. The form and the README both show it. The key is pasted, never typed into the command, so it stays out of the shell history. */
export const setVariable = (name: string) => ({
  line: `read -rs ${name} && export ${name}`,
  steps: ['If Subset is running, stop it with Ctrl-C in its terminal. In that terminal, run',
    'Paste the key and press Enter. Nothing is shown, and the variable lives only in this terminal.',
    'Start Subset again from this terminal. Enter only the variable name in the form, never the key.'],
});
