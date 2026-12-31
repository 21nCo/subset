// Lets this process use the test-only environment variables (src/overrides.mjs): imported by the test helpers, and
// loaded with `node --import` before src/cli.mjs by the tests and CI steps that run the real command.
import { allowTestOverrides } from '../src/overrides.mjs';

allowTestOverrides();
