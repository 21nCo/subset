import { loginAdapter } from '../present.js';
import { info } from './info.js';

export const adapter = loginAdapter(info, ['chatgpt', 'claude', 'opencode-go']);
