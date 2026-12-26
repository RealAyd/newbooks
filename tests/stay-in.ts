/**
 * Runs before every test file. Nothing a test does may leave this machine, whatever it forgot to stand in for: a real service would
 * be sent made-up records, or answer differently from one day to the next. A test that needs a service starts the stand-in for it.
 */
const real = globalThis.fetch;
globalThis.fetch = async (to, how) => {
  const url = new URL(to instanceof Request ? to.url : String(to));
  if (/^https?:$/.test(url.protocol) && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`A test tried to reach ${url.host}. Start the stand-in for it instead.`);
  return real(to, how);
};
