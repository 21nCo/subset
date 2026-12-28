// Preloaded by the tests that are not about the plain name: DevFn is not there, so `serve` uses http://127.0.0.1
// and nothing of this computer's DevFn is asked or changed.
import { register } from 'node:module';

register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === '@devfn/proxy/attach') throw Object.assign(new Error('DevFn is not used in this test'), { code: 'ERR_MODULE_NOT_FOUND' });
  return next(specifier, context);
}`)}`);
