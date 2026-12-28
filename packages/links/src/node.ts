// The Node entry, `@subset.dev/links/node`: the same fetchers, which check each address a hostname resolves to and
// connect to those same addresses, so a DNS answer cannot change between the check and the connection. It is the only
// module that may import Node built-ins; the main entry never imports it.
import dns from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { LookupFunction } from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip } from 'node:zlib';
import { isBlockedAddress } from './address.js';
import type { LinkDetailsV1 } from './details.js';
import {
  fetchLinkDetails as fetchDetails,
  fetchResource as fetchBytes,
  LinkFetchError,
  type FetchedResource,
  type FetchFunction,
  type FetchLinkDetailsOptions,
  type FetchResourceOptions
} from './fetch.js';

/** The options of the main entry except `fetch` and `resolveHost`, which this entry supplies. */
export type NodeFetchLinkDetailsOptions = Omit<FetchLinkDetailsOptions, 'fetch' | 'resolveHost'>;
export type NodeFetchResourceOptions = Omit<FetchResourceOptions, 'fetch' | 'resolveHost'>;

/**
 * A `lookup` for Node sockets: resolves with `dns.lookup` and fails with a `blocked_address` `LinkFetchError` when any
 * address is blocked. The socket connects to the addresses it hands over, with no second resolution. It also fits
 * another client, such as undici's `new Agent({ connect: { lookup: checkedLookup } })`; Node calls no lookup for an IP
 * address in a URL, so such a client must check those itself with `isBlockedAddress`.
 */
export const checkedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
    } else if (addresses.length === 0) {
      callback(new LinkFetchError('network', `${hostname} did not resolve to any address`), []);
    } else if (addresses.some(({ address }) => isBlockedAddress(address))) {
      callback(new LinkFetchError('blocked_address', `${hostname} resolves to a private or reserved address`), []);
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

/** `fetchLinkDetails` of the main entry, checking the address of every connection. */
export function fetchLinkDetails(input: string | URL, options: NodeFetchLinkDetailsOptions = {}): Promise<LinkDetailsV1> {
  return fetchDetails(input, { ...options, ...CHECKED });
}

/** `fetchResource` of the main entry, checking the address of every connection. */
export function fetchResource(input: string | URL, options: NodeFetchResourceOptions = {}): Promise<FetchedResource> {
  return fetchBytes(input, { ...options, ...CHECKED });
}

// One GET without following redirects. Not exported: it relies on the fetcher having checked an IP address in the URL.
const checkedFetch: FetchFunction = (input, init) =>
  new Promise((resolve, reject) => {
    const options: RequestOptions = {
      // A new connection each time: a shared agent could reuse a socket opened without the check.
      agent: false,
      lookup: checkedLookup,
      headers: { ...(init.headers as Record<string, string>), 'accept-encoding': 'gzip, br' },
      signal: init.signal ?? undefined
    };
    const receive = (message: IncomingMessage) => {
      try {
        resolve(toResponse(message, input));
      } catch (error) {
        message.destroy();
        reject(error);
      }
    };
    const request = input.startsWith('https:') ? httpsRequest(input, options, receive) : httpRequest(input, options, receive);
    request.on('error', (error) => {
      // The lookup knows only the hostname; name the URL as every other refusal does.
      reject(error instanceof LinkFetchError ? new LinkFetchError(error.code, error.message, { url: input }) : error);
    });
    request.end();
  });

// `resolveHost` is false because `checkedLookup` checks the addresses when the connection is made.
const CHECKED = { fetch: checkedFetch, resolveHost: false } as const;

function toResponse(message: IncomingMessage, url: string): Response {
  // A connection lost while nobody is reading must not become an uncaught error; the next read reports it.
  message.on('error', () => {});
  const status = message.statusCode ?? 0;
  // `Response` cannot hold a status outside this range, which some servers send.
  if (status < 200 || status > 599) throw new LinkFetchError('http_status', `The server answered ${status}`, { status, url });
  const headers = new Headers();
  for (let index = 0; index < message.rawHeaders.length; index += 2) headers.append(message.rawHeaders[index], message.rawHeaders[index + 1]);
  if (status === 204 || status === 205 || status === 304) {
    message.destroy();
    return new Response(null, { status, headers });
  }
  return new Response(webStream(decoded(message, headers.get('content-encoding'))), { status, headers });
}

function decoded(message: IncomingMessage, contentEncoding: string | null): Readable {
  const encoding = contentEncoding?.trim().toLowerCase() || 'identity';
  if (encoding === 'identity') return message;
  const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() : undefined;
  if (!decoder) throw new Error(`The response encoding ${encoding} is not supported`);
  decoder.on('error', () => {});
  // Destroys each stream when the other fails or is cancelled.
  pipeline(message, decoder, () => {});
  return decoder;
}

/** Reads `body` only as the consumer asks, so nothing past the fetcher's limit is buffered, and closes the connection on cancel. */
function webStream(body: Readable): ReadableStream<Uint8Array<ArrayBuffer>> {
  const chunks = body[Symbol.asyncIterator]();
  return new ReadableStream(
    {
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      cancel() {
        body.destroy();
      }
    },
    { highWaterMark: 0 }
  );
}
