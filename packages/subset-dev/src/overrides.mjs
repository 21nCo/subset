// The switch for the environment variables that only tests may use: SUBSET_APPLICATIONS_DIRS, SUBSET_TRASH_DIR and a
// SUBSET_CATALOG_URL that is not one of the catalog's own hosts. It is off, and nothing in src/ turns it on, so the
// published command ignores the two folders and refuses such a URL. The tests turn it on in their own process, and in
// the commands they start with `node --import test/test-overrides.mjs`, a file the npm package does not contain.
let allowed = false;

/** Turns the test-only variables on (tests only), or off again. */
export function allowTestOverrides(value = true) {
  allowed = value;
}

export const testOverridesAllowed = () => allowed;

/** The value of a test-only variable, or undefined when it is unset, empty or not allowed. */
export const testOverride = (env, name) => (allowed && env[name] !== '' ? env[name] : undefined);
