import type { KnownUsageProvider } from '../index.js';
import type { ProviderInfo } from './types.js';
export type { ProviderInfo } from './types.js';
import { info as codexChatgpt } from './codex-chatgpt/info.js';
import { info as claudeCode } from './claude-code/info.js';
import { info as antigravity } from './antigravity/info.js';
import { info as cursor } from './cursor/info.js';
import { info as cursorLocal } from './cursor-local/info.js';
import { info as factoryDroid } from './factory-droid/info.js';
import { info as amp } from './amp/info.js';
import { info as devin } from './devin/info.js';
import { info as pi } from './pi/info.js';
import { info as opencode } from './opencode/info.js';
import { info as omp } from './omp/info.js';
import { info as hermes } from './hermes/info.js';
import { info as openrouter } from './openrouter/info.js';
import { info as vercelAiGateway } from './vercel-ai-gateway/info.js';
import { info as vercel } from './vercel/info.js';
import { info as xai } from './xai/info.js';
import { info as depot } from './depot/info.js';
import { info as boat } from './boat/info.js';
import { info as instabox } from './instabox/info.js';
import { info as digitalocean } from './digitalocean/info.js';
import { info as railway } from './railway/info.js';
import { info as gamma } from './gamma/info.js';
import { info as manus } from './manus/info.js';

export const catalog: Record<KnownUsageProvider, ProviderInfo> = {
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
