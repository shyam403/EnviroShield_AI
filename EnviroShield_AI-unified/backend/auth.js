const { AppError } = require('./errors');
const { supabaseConfig, restRequest } = require('./supabase-rest');
const { auditBestEffort } = require('./audit');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Database role -> application role.
 * Existing database values stay owner/viewer so current RLS and functions keep
 * working. API/UI consumers see the R4 names: owner = Admin, viewer = Citizen.
 */
function mapRoleToAppRole(dbRole) {
  return dbRole === 'owner' || dbRole === 'admin' ? 'admin' : 'citizen';
}

function mapAppRoleToDbRole(appRole) {
  if (appRole === 'admin') return 'owner';
  if (appRole === 'citizen') return 'viewer';
  return null;
}

function decodeJwtPayload(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  return payload;
}

/**
 * Verifies expiry locally first, then asks Supabase Auth to verify the token
 * signature and return the account. A role or user id sent by the client is
 * never trusted.
 */
async function verifySupabaseToken(token) {
  const payload = decodeJwtPayload(token);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp)) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  if (exp <= nowSeconds) {
    throw new AppError(401, 'TOKEN_EXPIRED', 'Authentication token has expired');
  }
  if (payload.nbf !== undefined && Number(payload.nbf) > nowSeconds + 5) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is not valid yet');
  }

  const config = supabaseConfig();
  const key = config.publicKey || config.serviceKey;
  if (!config.url || !key) {
    throw new AppError(503, 'AUTH_NOT_CONFIGURED', 'Authentication verification is not configured');
  }

  const response = await restRequest('/auth/v1/user', {
    method: 'GET',
    apikey: key,
    token,
  });

  if (response.status === 401 || response.status === 403) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  if (!response.ok || !response.data || typeof response.data.id !== 'string') {
    throw new AppError(503, 'AUTH_UNAVAILABLE', 'Authentication service is unavailable');
  }
  if (payload.sub && response.data.id !== payload.sub) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  if (!UUID_RE.test(response.data.id)) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  return {
    id: response.data.id,
    email: typeof response.data.email === 'string' ? response.data.email : null,
    token,
  };
}

async function fetchProfile(userId, userToken) {
  const config = supabaseConfig();
  const path = `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,email,role,created_at&limit=1`;
  let response;
  if (config.serviceKey) {
    response = await restRequest(path, { apikey: config.serviceKey });
  } else if (config.publicKey && userToken) {
    // RLS on profiles lets a signed-in account read only its own profile.
    response = await restRequest(path, { apikey: config.publicKey, token: userToken });
  } else {
    throw new AppError(503, 'PROFILE_UNAVAILABLE', 'Profile lookup is unavailable');
  }
  if (!response.ok) {
    throw new AppError(503, 'PROFILE_UNAVAILABLE', 'Profile lookup is unavailable');
  }
  const row = Array.isArray(response.data) ? response.data[0] : null;
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    email: typeof row.email === 'string' ? row.email : null,
    role: typeof row.role === 'string' ? row.role : null,
    created_at: row.created_at || null,
  };
}

function extractBearerToken(req) {
  const header = req.headers && req.headers.authorization;
  if (!header || typeof header !== 'string') {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  }
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/.exec(header.trim());
  if (!match) {
    throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid');
  }
  return match[1];
}

/**
 * Express middleware: verifies the Bearer token and loads the role from the
 * database-backed profiles table.
 */
async function authenticateUser(req, res, next) {
  try {
    const token = extractBearerToken(req);
    const account = await verifySupabaseToken(token);
    const profile = await fetchProfile(account.id, token);
    const dbRole = profile ? profile.role : null;
    req.user = {
      id: account.id,
      email: (profile && profile.email) || account.email || null,
      role: mapRoleToAppRole(dbRole),
      dbRole,
      createdAt: profile ? profile.created_at : null,
      token,
    };
    next();
  } catch (error) {
    next(error);
  }
}

/** Express middleware factory: returns HTTP 403 for a wrong role. */
function authorizeRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      void auditBestEffort({
        userId: req.user.id,
        action: 'auth.access_denied',
        resourceType: 'endpoint',
        resourceId: `${req.method} ${req.baseUrl || ''}${req.path || ''}`.slice(0, 128),
        status: 'denied',
        metadata: { role: req.user.role },
      });
      return next(
        new AppError(403, 'FORBIDDEN', 'You do not have permission to access this resource'),
      );
    }
    next();
  };
}

const requireAdmin = authorizeRole('admin');

module.exports = {
  UUID_RE,
  mapRoleToAppRole,
  mapAppRoleToDbRole,
  decodeJwtPayload,
  verifySupabaseToken,
  fetchProfile,
  authenticateUser,
  authorizeRole,
  requireAdmin,
};
