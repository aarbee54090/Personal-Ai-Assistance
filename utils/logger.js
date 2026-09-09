// Minimal logger wrapper so log calls are consistent and easy to swap
// for a real logging library (pino/winston) later.
module.exports = {
  info: (...args) => console.log('[info]', ...args),
  warn: (...args) => console.warn('[warn]', ...args),
  error: (...args) => console.error('[error]', ...args),
};
