import type { KeyStore } from './client.js';

/** What the computer that keeps the keys, and its key store, are called. Every such word on the page comes from here. */
export interface PlaceWords {
  store: string; computer: string; password: string;
  /** The key store, where the sentence has already said whose it is. */
  short: string;
  /** The key that starts a shortcut. */
  command: string;
}
const computer = { computer: 'your computer', password: 'your password', command: 'Ctrl' };
const WORDS: Record<KeyStore['platform'], PlaceWords> = {
  mac: { store: 'your Mac’s Keychain', short: 'the Keychain', computer: 'your Mac', password: 'your Mac password', command: 'Cmd' },
  windows: { ...computer, store: 'Windows Credential Manager', short: 'Credential Manager' },
  linux: { ...computer, store: 'your computer’s key store', short: 'the key store' },
};
/** The words for Linux are true on every computer, so they also stand while the platform is not known. */
export const placeWords = (platform?: KeyStore['platform']): PlaceWords => WORDS[platform ?? 'linux'] ?? WORDS.linux;

/** A locked store can still keep a key: it asks for the password first. */
export const canKeep = (store: KeyStore | null) => !!store && (store.ok || store.reason === 'locked');

/**
 * This computer as the page knows it, for the functions that have no store at hand. Plain, like the clock:
 * whoever changes it has the accounts worked out again.
 */
export const here = {
  words: placeWords(),
  /** Known to keep keys. Until then no text sends anyone to a field for a key. */
  keeps: false,
  /** Accounts whose variable was refused when its key was copied, and when: they count as refused until a later read works. */
  refused: new Map<string, number>(),
};
export function settle(store: KeyStore) {
  here.words = placeWords(store.platform);
  here.keeps = canKeep(store);
}
