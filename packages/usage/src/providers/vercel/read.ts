import { keyAdapter, notBuilt } from '../account.js';
import { calls } from './calls.js';
import { info } from './info.js';

export const adapter = keyAdapter(info, calls, 360 * 60_000, notBuilt);
