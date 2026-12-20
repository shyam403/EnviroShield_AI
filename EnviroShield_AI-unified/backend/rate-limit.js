const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

function envInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function createLimiter({ windowMs = 60000, max, accountAware = false }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: true,
    legacyHeaders: false,
    // Account-aware when the user is already authenticated, otherwise the
    // client IP. Forwarded headers are used only when TRUST_PROXY_HOPS is set.
    keyGenerator: (req) =>
      accountAware && req.user && req.user.id
        ? `user:${req.user.id}`
        : ipKeyGenerator(req.ip || '127.0.0.1'),
    skip: (req) =>
      req.method === 'OPTIONS' ||
      (req.originalUrl && req.originalUrl.startsWith('/api/health')),
    handler: (req, res) => {
      res.status(429).json({
        error: 'Too many requests. Please try again later.',
        code: 'RATE_LIMITED',
      });
    },
    validate: { xForwardedForHeader: false },
  });
}

/** All R4 limits are configurable through environment variables. */
function createLimiters() {
  const minute = 60000;
  return {
    general: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_GENERAL_MAX', 300),
    }),
    telemetry: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_TELEMETRY_MAX', 240),
    }),
    auth: createLimiter({
      windowMs: envInt('RATE_LIMIT_AUTH_WINDOW_MS', minute),
      max: envInt('RATE_LIMIT_AUTH_MAX', 10),
    }),
    sos: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_SOS_MAX', 10),
      accountAware: true,
    }),
    location: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_LOCATION_MAX', 30),
      accountAware: true,
    }),
    profile: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_PROFILE_MAX', 20),
      accountAware: true,
    }),
    admin: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_ADMIN_MAX', 60),
      accountAware: true,
    }),
    audit: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_AUDIT_MAX', 30),
      accountAware: true,
    }),
    control: createLimiter({
      windowMs: minute,
      max: envInt('RATE_LIMIT_CONTROL_MAX', 30),
      accountAware: true,
    }),
  };
}

module.exports = { createLimiters, envInt };
