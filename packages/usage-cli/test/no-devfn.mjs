// Preloaded by the tests that are not about the plain name: Devroll is not there, so `serve` uses http://127.0.0.1
// and nothing of this computer's Devroll is asked or changed.
import { register } from 'node:module';

register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === '@devroll/dev/proxy/attach') throw Object.assign(new Error('Devroll is not used in this test'), { code: 'ERR_MODULE_NOT_FOUND' });
  return next(specifier, context);
}`)}`);
