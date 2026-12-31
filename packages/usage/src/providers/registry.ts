import type { KnownUsageProvider } from '../index.js';
import { adapter as codexChatgpt } from './codex-chatgpt/read.js';
import { adapter as claudeCode } from './claude-code/read.js';
import { adapter as antigravity } from './antigravity/read.js';
import { adapter as cursor } from './cursor/read.js';
import { adapter as cursorLocal } from './cursor-local/read.js';
import { adapter as factoryDroid } from './factory-droid/read.js';
import { adapter as amp } from './amp/read.js';
import { adapter as devin } from './devin/read.js';
import { adapter as pi } from './pi/read.js';
import { adapter as opencode } from './opencode/read.js';
import { adapter as omp } from './omp/read.js';
import { adapter as hermes } from './hermes/read.js';
import { adapter as openrouter } from './openrouter/read.js';
import { adapter as vercelAiGateway } from './vercel-ai-gateway/read.js';
import { adapter as vercel } from './vercel/read.js';
import { adapter as xai } from './xai/read.js';
import { adapter as depot } from './depot/read.js';
import { adapter as boat } from './boat/read.js';
import { adapter as instabox } from './instabox/read.js';
import { adapter as digitalocean } from './digitalocean/read.js';
import { adapter as railway } from './railway/read.js';
import { adapter as gamma } from './gamma/read.js';
import { adapter as manus } from './manus/read.js';

export const registry = {
  'codex-chatgpt': codexChatgpt,
  'claude-code': claudeCode,
  antigravity,
  cursor,
  'cursor-local': cursorLocal,
  'factory-droid': factoryDroid,
  amp,
  devin,
  pi,
  opencode,
  omp,
  hermes,
  openrouter,
  'vercel-ai-gateway': vercelAiGateway,
  vercel,
  xai,
  depot,
  boat,
  instabox,
  digitalocean,
  railway,
  gamma,
  manus,
};

export function adapterFor(id: unknown) {
  return typeof id === 'string' && Object.hasOwn(registry, id) ? registry[id as KnownUsageProvider] : undefined;
}
