// Who may call the dashboard's API. Every process on this computer can reach 127.0.0.1 and set any
// header, so the page proves it was opened by this server: the browser is opened on a URL whose
// fragment holds a one-time nonce, and the page exchanges it for a session cookie and a key.
// A browser sends the cookie to every other server on 127.0.0.1 too, whatever its port, so the page also sends
// the key, which it keeps in storage that belongs to its own origin.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_NONCES = 20;
const secret = () => randomBytes(32).toString('base64url');
// Digests have one length, so the comparison takes the same time whatever was sent.
const digest = (value) => createHash('sha256').update(value).digest();

/** The one-time codes of the links that this program opens or prints. */
export function createLinks() {
  let nonces = [];
  return {
    /** A new code. Only its digest is kept. */
    nonce() {
      const nonce = secret();
      nonces = [...nonces.slice(1 - MAX_NONCES), digest(nonce)];
      return nonce;
    },
    /** Uses up a code. False when it is not a current one. */
    use(nonce) {
      if (typeof nonce !== 'string' || !nonce) return false;
      const given = digest(nonce);
      const left = nonces.filter((item) => !timingSafeEqual(item, given));
      const found = left.length !== nonces.length;
      nonces = left;
      return found;
    },
  };
}
