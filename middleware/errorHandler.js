// Bad input (schema validation, malformed ids, oversized uploads) is the
// caller's mistake -- report it as 4xx instead of a generic 500.
function statusFor(err) {
  if (err.status) return err.status;
  if (err.name === 'ValidationError' || err.name === 'CastError') return 400;
  if (err.code === 'LIMIT_FILE_SIZE') return 413;
  if (err.name === 'MulterError') return 400;
  return 500;
}

module.exports = function errorHandler(err, req, res, next) {
  console.error(err);
  res.status(statusFor(err)).json({ error: err.message || 'Internal server error' });
};
