/** How to set a variable so that Subset sees it. The form and the README both show it. */
export const setVariable = (name: string) => ({
  line: `export ${name}="your key"`,
  steps: ['In the terminal where you start Subset, run', 'To keep it, add the same line to ~/.zshrc on macOS or ~/.bashrc on Linux.',
    'Then start Subset again from that terminal. Enter only the variable name in the form, never the key.'],
});
