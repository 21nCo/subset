import { Access as BrowserAccess } from '@subset.dev/local-access/browser-access';
import type { UsageStore } from './store.svelte.js';

export { watched } from '@subset.dev/local-access/browser-access';

/** The version of the installed files, which the page itself came from. The build writes it into the page; without it nothing is compared. */
const pageVersion = () => globalThis.document?.querySelector?.<HTMLMetaElement>('meta[name="subset-usage-version"]')?.content;

export class Access extends BrowserAccess {
  constructor(store: UsageStore) {
    super({
      client: () => store.client.local!,
      fallbackCommand: 'subset usage',
      product: 'Subset Usage',
      enabled: () => !store.readonly,
      pageVersion,
      forget: () => store.forget(),
      tick: () => store.tick(),
      say: (message) => store.say(message),
      load: () => store.load(),
    });
  }
}
