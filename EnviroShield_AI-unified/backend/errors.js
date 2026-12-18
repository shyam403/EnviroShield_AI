/**
 * R4: small error type and consistent JSON error envelope.
 * Handlers throw AppError; the central error middleware turns it into JSON.
 */
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function errorPayload(code, message, details) {
  const payload = { error: message, code };
  if (details !== undefined) payload.details = details;
  return payload;
}

module.exports = { AppError, errorPayload };
