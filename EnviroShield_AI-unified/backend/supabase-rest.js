const { AppError } = require('./errors');

const REQUEST_TIMEOUT_MS = 8000;

function supabaseConfig() {
  return {
    url: String(process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
    serviceKey:
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '',
    publicKey:
      process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '',
  };
}

function requireServiceKey() {
  const config = supabaseConfig();
  if (!config.url || !config.serviceKey) {
    throw new AppError(
      503,
      'SECURE_STORAGE_NOT_CONFIGURED',
      'Secure backend storage is not configured',
    );
  }
  return config;
}

/**
 * Low level Supabase REST / Auth helper. Secrets never leave the server and
 * error responses are converted into generic AppErrors by callers.
 */
async function restRequest(path, { method = 'GET', body, token, apikey, prefer } = {}) {
  const config = supabaseConfig();
  const key = apikey || config.serviceKey || config.publicKey;
  if (!config.url || !key) {
    throw new AppError(503, 'SUPABASE_NOT_CONFIGURED', 'Backend storage is not configured');
  }

  const headers = { apikey: key, Accept: 'application/json' };
  // Opaque sb_* keys travel in apikey only; legacy JWT keys also use Bearer.
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else if (!String(key).startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${config.url}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Backend storage is unavailable');
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text().catch(() => '');
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { ok: response.ok, status: response.status, data };
}

/** Service-role REST call. Requires SUPABASE_SERVICE_ROLE_KEY on the server. */
async function serviceRest(path, options = {}) {
  const config = requireServiceKey();
  return restRequest(path, {
    ...options,
    apikey: config.serviceKey,
    token: config.serviceKey,
  });
}

module.exports = { supabaseConfig, requireServiceKey, restRequest, serviceRest };
