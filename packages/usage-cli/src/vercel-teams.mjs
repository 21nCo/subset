// The teams a pasted Vercel token can read, so that nobody has to look up a team ID.
import { catalog } from '@subset.dev/usage-core/providers/catalog';
import { cleanLabel } from '@subset.dev/usage-core/measures';
import { prepareRequests } from '@subset.dev/usage-core/providers/request';

const PROVIDERS = ['vercel', 'vercel-ai-gateway'];
const call = { id: 'teams', method: 'GET', url: 'https://api.vercel.com/v2/teams', query: { limit: '100' }, keySlot: 'team', auth: { header: 'Authorization', scheme: 'Bearer' } };

/**
 * `profile` names the token's variable or reference in its slot `team`, and `env` holds the token.
 * @returns {Promise<Array<{ id: string, name: string }> | null>} null when the token may not list teams, or on any failure.
 */
export async function vercelTeams(profile, { env, fetch } = {}) {
  if (!PROVIDERS.includes(profile.provider)) return null;
  const { scopeField, ...info } = catalog[profile.provider];
  const credentials = info.credentials.filter(({ slot }) => slot === 'team').map((field) => ({ ...field, required: true }));
  const { scope, ...account } = profile;
  const { context } = prepareRequests({ info: { ...info, credentials }, calls: [call] }, account, { env, fetch });
  const answer = await context.request('teams');
  if (!answer.ok || !Array.isArray(answer.json?.teams)) return null;
  const teams = answer.json.teams.filter((team) => typeof team?.id === 'string' && new RegExp(scopeField.pattern).test(team.id))
    .map((team) => ({ id: team.id, name: cleanLabel(typeof team.name === 'string' ? team.name : typeof team.slug === 'string' ? team.slug : '') || team.id }));
  return teams.length ? teams : null;
}
