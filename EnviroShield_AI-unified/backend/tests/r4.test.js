/**
 * R4 backend tests: authentication, role authorization, input validation,
 * location privacy, rate limiting, audit trail and error handling.
 *
 * Runs the real backend/server.js against a local mock Supabase HTTP server
 * (Auth + REST), so no network credentials or real personal data are used.
 * Live Supabase checks are documented separately in documentation/R4-RBAC-SECURITY.md.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const backendDir = path.resolve(__dirname, '..');
const SERVICE_KEY = 'test-service-key-r4';
const PUBLIC_KEY = 'test-publishable-key-r4';
const SECRET_LEAK_MARKER = 'super-secret-db-pass';

const USERS = {
  admin: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@example.test',
    role: 'owner',
  },
  citizenA: {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'citizen.a@example.test',
    role: 'viewer',
  },
  citizenB: {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'citizen.b@example.test',
    role: 'viewer',
  },
  citizenC: {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'citizen.c@example.test',
    role: 'viewer',
  },
  target: {
    id: '55555555-5555-4555-8555-555555555555',
    email: 'target@example.test',
    role: 'viewer',
  },
};

const COORDS_A = { lat: 20.2723456, lng: 85.8123456 };
const COORDS_B = { lat: 21.1111111, lng: 86.2222222 };

function base64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function makeToken(user, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: user.id,
    email: user.email,
    role: 'authenticated',
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
  return `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(payload)}.mock-signature`;
}

function createMockSupabase() {
  const state = {
    tokens: new Map(),
    profiles: new Map(Object.values(USERS).map((u) => [u.id, { ...u, created_at: nowIso() }])),
    audits: [],
    locations: new Map(),
    locationHistory: [],
    sos: [],
    userProfiles: new Map(),
    failNextRest: null,
    authCalls: 0,
    restCalls: [],
  };

  const tokens = {
    admin: makeToken(USERS.admin),
    citizenA: makeToken(USERS.citizenA),
    citizenB: makeToken(USERS.citizenB),
    citizenC: makeToken(USERS.citizenC),
    target: makeToken(USERS.target),
    expiredA: makeToken(USERS.citizenA, { exp: Math.floor(Date.now() / 1000) - 60 }),
    badToken: `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({
      sub: USERS.citizenA.id,
      email: USERS.citizenA.email,
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.not-a-real-signature`,
  };
  for (const [name, token] of Object.entries(tokens)) {
    if (name === 'expiredA' || name === 'badToken') continue;
    const user = USERS[name];
    state.tokens.set(token, { id: user.id, email: user.email });
  }

  function send(res, status, body, headers = {}) {
    const text = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      ...headers,
    });
    res.end(text);
  }

  function readBody(req) {
    return new Promise((resolve) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        if (!raw) return resolve(undefined);
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(raw);
        }
      });
    });
  }

  function recordHistory(row) {
    const previous = state.locationHistory[state.locationHistory.length - 1];
    const lastForUser = [...state.locationHistory].reverse().find((h) => h.user_id === row.user_id);
    if (
      !previous ||
      !lastForUser ||
      lastForUser.latitude !== row.latitude ||
      lastForUser.longitude !== row.longitude
    ) {
      state.locationHistory.push({
        id: `hist-${state.locationHistory.length + 1}`,
        user_id: row.user_id,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy_m: row.accuracy_m ?? null,
        source: row.source,
        recorded_at: nowIso(),
      });
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const method = req.method || 'GET';
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const apikey = req.headers.apikey || '';

    if (url.pathname === '/auth/v1/user') {
      state.authCalls += 1;
      const user = state.tokens.get(bearer);
      if (!user) return send(res, 401, { code: 'bad_jwt', message: 'invalid JWT' });
      return send(res, 200, { id: user.id, email: user.email, aud: 'authenticated' });
    }

    if (url.pathname.startsWith('/rest/v1/')) {
      state.restCalls.push({ method, path: `${url.pathname}?${url.searchParams.toString()}` });
      if (!apikey) return send(res, 401, { message: 'No API key found in request' });
      if (state.failNextRest) {
        const failure = state.failNextRest;
        state.failNextRest = null;
        return send(res, failure.status, failure.body);
      }
      const table = url.pathname.slice('/rest/v1/'.length);
      const body = await readBody(req);

      if (table === 'profiles') {
        const idFilter = url.searchParams.get('id');
        const eqId = idFilter && idFilter.startsWith('eq.') ? idFilter.slice(3) : null;
        if (method === 'GET') {
          if (eqId) {
            const profile = state.profiles.get(eqId);
            return send(res, 200, profile ? [profile] : []);
          }
          const rows = [...state.profiles.values()].sort((a, b) =>
            String(a.email).localeCompare(String(b.email)),
          );
          return send(res, 200, rows);
        }
        if (method === 'PATCH' && eqId) {
          const existing = state.profiles.get(eqId);
          if (!existing) return send(res, 200, []);
          const updated = { ...existing, ...(body && typeof body === 'object' ? body : {}) };
          state.profiles.set(eqId, updated);
          return send(res, 200, [updated]);
        }
        return send(res, 405, { message: 'method not allowed' });
      }

      if (table === 'security_audit_logs') {
        if (method === 'POST') {
          const row = {
            id: `audit-${state.audits.length + 1}`,
            ...(body || {}),
          };
          state.audits.push(row);
          return send(res, 201, undefined);
        }
        if (method === 'GET') {
          let rows = [...state.audits];
          const action = url.searchParams.get('action');
          if (action && action.startsWith('eq.')) {
            rows = rows.filter((r) => r.action === action.slice(3));
          }
          const status = url.searchParams.get('status');
          if (status && status.startsWith('eq.')) {
            rows = rows.filter((r) => r.status === status.slice(3));
          }
          const userId = url.searchParams.get('user_id');
          if (userId && userId.startsWith('eq.')) {
            rows = rows.filter((r) => r.user_id === userId.slice(3));
          }
          rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
          const offset = Number(url.searchParams.get('offset') || 0);
          const limit = Number(url.searchParams.get('limit') || 50);
          return send(res, 200, rows.slice(offset, offset + limit));
        }
        return send(res, 405, { message: 'method not allowed' });
      }

      if (table === 'user_locations') {
        const userIdFilter = url.searchParams.get('user_id');
        const eqId =
          userIdFilter && userIdFilter.startsWith('eq.') ? userIdFilter.slice(3) : null;
        if (method === 'POST' && body && body.user_id) {
          const existing = state.locations.get(body.user_id);
          const saved = {
            ...(existing || {}),
            ...body,
            id: existing?.id || body.id || `loc-${state.locations.size + 1}`,
            created_at: existing?.created_at || body.created_at || nowIso(),
            updated_at: nowIso(),
          };
          state.locations.set(body.user_id, saved);
          recordHistory(saved);
          return send(res, 201, [saved]);
        }
        if (method === 'GET') {
          const rows = eqId
            ? state.locations.has(eqId)
              ? [state.locations.get(eqId)]
              : []
            : [...state.locations.values()];
          return send(res, 200, rows);
        }
        if (method === 'PATCH' && eqId) {
          const existing = state.locations.get(eqId);
          if (!existing) return send(res, 200, []);
          const updated = { ...existing, ...(body || {}), updated_at: nowIso() };
          state.locations.set(eqId, updated);
          recordHistory(updated);
          return send(res, 200, [updated]);
        }
        return send(res, 405, { message: 'method not allowed' });
      }

      if (table === 'sos_events') {
        if (method === 'POST' && body) {
          const saved = { ...body, id: body.id || `sos-${state.sos.length + 1}` };
          state.sos.push(saved);
          return send(res, 201, [saved]);
        }
        if (method === 'GET') {
          const userIdFilter = url.searchParams.get('user_id');
          const eqId =
            userIdFilter && userIdFilter.startsWith('eq.') ? userIdFilter.slice(3) : null;
          const rows = eqId ? state.sos.filter((row) => row.user_id === eqId) : state.sos;
          return send(res, 200, rows);
        }
        return send(res, 405, { message: 'method not allowed' });
      }

      if (table === 'user_profiles') {
        if (method === 'POST' && body && body.user_id) {
          const existing = state.userProfiles.get(body.user_id);
          const saved = {
            ...(existing || {}),
            ...body,
            created_at: existing?.created_at || body.created_at || nowIso(),
            updated_at: nowIso(),
          };
          state.userProfiles.set(body.user_id, saved);
          return send(res, 201, [saved]);
        }
        if (method === 'GET') {
          const userIdFilter = url.searchParams.get('user_id');
          const eqId =
            userIdFilter && userIdFilter.startsWith('eq.') ? userIdFilter.slice(3) : null;
          const rows = eqId
            ? state.userProfiles.has(eqId)
              ? [state.userProfiles.get(eqId)]
              : []
            : [...state.userProfiles.values()];
          return send(res, 200, rows);
        }
        if (method === 'PATCH') {
          const userIdFilter = url.searchParams.get('user_id');
          const eqId =
            userIdFilter && userIdFilter.startsWith('eq.') ? userIdFilter.slice(3) : null;
          const existing = eqId ? state.userProfiles.get(eqId) : null;
          if (!existing) return send(res, 200, []);
          const updated = { ...existing, ...(body || {}), updated_at: nowIso() };
          state.userProfiles.set(eqId, updated);
          return send(res, 200, [updated]);
        }
        return send(res, 405, { message: 'method not allowed' });
      }

      return send(res, 404, { message: 'unknown table' });
    }

    return send(res, 404, { message: 'mock route not found' });
  });

  return { server, state, tokens };
}

function nowIso() {
  return new Date().toISOString();
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      srv.close(() => resolve(address.port));
    });
  });
}

let mock;
let child;
let backendUrl;
let childOutput = '';
let dbPath;

async function waitForHealth(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // server still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Backend did not become healthy. Output: ${childOutput.slice(0, 2000)}`);
}

async function api(pathname, { method = 'GET', token, body, rawBody, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (token) finalHeaders.Authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) {
    finalHeaders['Content-Type'] = finalHeaders['Content-Type'] || 'application/json';
    payload = rawBody;
  } else if (body !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${backendUrl}${pathname}`, {
    method,
    headers: finalHeaders,
    body: payload,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, body: json, text, headers: response.headers };
}

function assertErrorShape(result) {
  assert.ok(result.body && typeof result.body === 'object', `expected JSON error: ${result.text}`);
  assert.equal(typeof result.body.error, 'string');
  assert.equal(typeof result.body.code, 'string');
}

test.before(async () => {
  mock = createMockSupabase();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  const backendPort = await getFreePort();
  dbPath = path.join(os.tmpdir(), `enviroshield-r4-test-${process.pid}-${Date.now()}.db`);
  backendUrl = `http://127.0.0.1:${backendPort}`;

  child = spawn(process.execPath, ['server.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ENVIROSHIELD_TEST_SHUTDOWN: '1',
      PORT: String(backendPort),
      SQLITE_DB_PATH: dbPath,
      SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      SUPABASE_PUBLISHABLE_KEY: PUBLIC_KEY,
      CORS_ORIGINS: 'http://localhost:8080',
      RATE_LIMIT_GENERAL_MAX: '1000',
      RATE_LIMIT_TELEMETRY_MAX: '1000',
      RATE_LIMIT_AUTH_MAX: '100',
      RATE_LIMIT_SOS_MAX: '3',
      RATE_LIMIT_LOCATION_MAX: '100',
      RATE_LIMIT_PROFILE_MAX: '100',
      RATE_LIMIT_ADMIN_MAX: '100',
      RATE_LIMIT_AUDIT_MAX: '100',
      RATE_LIMIT_CONTROL_MAX: '100',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    childOutput += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    childOutput += chunk.toString();
  });

  await waitForHealth(backendUrl);
});

test.after(async () => {
  if (child) {
    try {
      await fetch(`${backendUrl}/api/__test__/shutdown`, { method: 'POST' });
    } catch {
      // ignore if already stopped
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (mock) await new Promise((resolve) => mock.server.close(resolve));
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // ignore missing temp file
    }
  }
});

/* ------------------------------------------------------------------ */
/* AUTHENTICATION                                                      */
/* ------------------------------------------------------------------ */

test('1. valid citizen token authenticates and maps database viewer to Citizen', async () => {
  const me = await api('/api/me', { token: mock.tokens.citizenA });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, USERS.citizenA.id);
  assert.equal(me.body.user.role, 'citizen');
  assert.equal(me.body.user.db_role, 'viewer');
  assert.equal(me.body.user.email, USERS.citizenA.email);

  const login = await api('/api/auth/login', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: {},
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.recorded, true);
  const loginAudit = mock.state.audits.find(
    (row) => row.action === 'auth.login' && row.user_id === USERS.citizenA.id,
  );
  assert.ok(loginAudit, 'successful login audit row must exist');
  assert.equal(loginAudit.status, 'success');
});

test('2. valid admin token authenticates and maps database owner to Admin', async () => {
  const me = await api('/api/me', { token: mock.tokens.admin });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'admin');
  assert.equal(me.body.user.db_role, 'owner');
});

test('3. invalid credentials / invalid signature token are rejected with 401', async () => {
  const res = await api('/api/me', { token: mock.tokens.badToken });
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'INVALID_TOKEN');
  assertErrorShape(res);
});

test('4. expired token is rejected with 401 TOKEN_EXPIRED before profile access', async () => {
  const authCallsBefore = mock.state.authCalls;
  const res = await api('/api/me', { token: mock.tokens.expiredA });
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'TOKEN_EXPIRED');
  // Local expiry check stops the request before Supabase Auth is called.
  assert.equal(mock.state.authCalls, authCallsBefore);
});

test('5. missing token is rejected with 401 UNAUTHENTICATED', async () => {
  const res = await api('/api/me');
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'UNAUTHENTICATED');
  assertErrorShape(res);
});

/* ------------------------------------------------------------------ */
/* AUTHORIZATION                                                       */
/* ------------------------------------------------------------------ */

test('6. citizen can access citizen endpoints (account, profile, own location, SOS)', async () => {
  const me = await api('/api/me', { token: mock.tokens.citizenA });
  assert.equal(me.status, 200);

  const before = await api('/api/location/me', { token: mock.tokens.citizenA });
  assert.equal(before.status, 200);
  assert.equal(before.body.location, null);

  const saved = await api('/api/location/me', {
    method: 'PUT',
    token: mock.tokens.citizenA,
    body: { latitude: COORDS_A.lat, longitude: COORDS_A.lng, accuracy_m: 12, is_shared: true },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.location.is_shared, true);
  assert.equal(saved.body.location.user_id, USERS.citizenA.id);

  const sos = await api('/api/sos', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: { latitude: COORDS_A.lat, longitude: COORDS_A.lng },
  });
  assert.equal(sos.status, 201);
  assert.equal(sos.body.sos.status, 'recorded');
  assert.equal(sos.body.sos.has_fix, true);
});

test('7. citizen accessing admin-only endpoints receives HTTP 403', async () => {
  const users = await api('/api/admin/users', { token: mock.tokens.citizenA });
  assert.equal(users.status, 403);
  assert.equal(users.body.code, 'FORBIDDEN');
  assertErrorShape(users);

  const logs = await api('/api/admin/audit-logs', { token: mock.tokens.citizenA });
  assert.equal(logs.status, 403);
  assert.equal(logs.body.code, 'FORBIDDEN');

  const manual = await api('/api/sensors/manual', { method: 'POST', token: mock.tokens.citizenA });
  assert.equal(manual.status, 403);
  assert.equal(manual.body.code, 'FORBIDDEN');

  const control = await api('/api/control', { method: 'POST', token: mock.tokens.citizenA });
  assert.equal(control.status, 403);

  const role = await api(`/api/admin/users/${USERS.citizenA.id}/role`, {
    method: 'PATCH',
    token: mock.tokens.citizenA,
    body: { role: 'admin' },
  });
  assert.equal(role.status, 403);
  assert.equal(mock.state.profiles.get(USERS.citizenA.id).role, 'viewer');
});

test('8. admin accessing authorized endpoints succeeds', async () => {
  const users = await api('/api/admin/users', { token: mock.tokens.admin });
  assert.equal(users.status, 200);
  assert.ok(Array.isArray(users.body.users));
  assert.ok(users.body.users.some((u) => u.id === USERS.citizenA.id && u.role === 'citizen'));
  assert.ok(users.body.users.some((u) => u.id === USERS.admin.id && u.role === 'admin'));

  const manual = await api('/api/sensors/manual', { method: 'POST', token: mock.tokens.admin });
  assert.equal(manual.status, 200);
  assert.equal(manual.body.status, 'ok');
});

test('9. citizen self-promotion is blocked with 403 and role never changes', async () => {
  const viaProfile = await api('/api/profile/me', {
    method: 'PATCH',
    token: mock.tokens.citizenA,
    body: { role: 'admin' },
  });
  assert.equal(viaProfile.status, 403);
  assert.equal(viaProfile.body.code, 'ROLE_CHANGE_FORBIDDEN');
  assert.equal(mock.state.profiles.get(USERS.citizenA.id).role, 'viewer');

  const viaIsAdmin = await api('/api/profile/me', {
    method: 'PATCH',
    token: mock.tokens.citizenA,
    body: { full_name: 'A', is_admin: true },
  });
  assert.equal(viaIsAdmin.status, 403);
  assert.equal(mock.state.profiles.get(USERS.citizenA.id).role, 'viewer');

  const viaAdminRoute = await api(`/api/admin/users/${USERS.citizenA.id}/role`, {
    method: 'PATCH',
    token: mock.tokens.citizenA,
    body: { role: 'admin' },
  });
  assert.equal(viaAdminRoute.status, 403);
});

test('10. citizen cannot access another citizen protected data', async () => {
  const savedB = await api('/api/location/me', {
    method: 'PUT',
    token: mock.tokens.citizenB,
    body: { latitude: COORDS_B.lat, longitude: COORDS_B.lng, is_shared: false },
  });
  assert.equal(savedB.status, 200);

  const other = await api(`/api/location/${USERS.citizenB.id}`, {
    token: mock.tokens.citizenA,
  });
  assert.equal(other.status, 403);
  assert.equal(other.body.code, 'FORBIDDEN');

  // An admin also has no default access to precise private coordinates.
  const adminOther = await api(`/api/location/${USERS.citizenB.id}`, {
    token: mock.tokens.admin,
  });
  assert.equal(adminOther.status, 403);
  assert.equal(adminOther.body.code, 'FORBIDDEN');

  const own = await api(`/api/location/${USERS.citizenA.id}`, {
    token: mock.tokens.citizenA,
  });
  assert.equal(own.status, 200);
  assert.equal(own.body.location.user_id, USERS.citizenA.id);
});

/* ------------------------------------------------------------------ */
/* LOCATION & VALIDATION                                               */
/* ------------------------------------------------------------------ */

test('11. invalid latitude is rejected with 400 VALIDATION_ERROR', async () => {
  for (const latitude of [91, -91, '20.5', null]) {
    const res = await api('/api/location/me', {
      method: 'PUT',
      token: mock.tokens.citizenA,
      body: { latitude, longitude: 85.8 },
    });
    assert.equal(res.status, 400, `latitude=${latitude} must be rejected`);
    assert.equal(res.body.code, 'VALIDATION_ERROR');
    assertErrorShape(res);
  }
  const sos = await api('/api/sos', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: { latitude: 95, longitude: 85.8 },
  });
  assert.equal(sos.status, 400);
});

test('12. invalid longitude is rejected with 400 VALIDATION_ERROR', async () => {
  for (const longitude of [181, -181, '85.8', null]) {
    const res = await api('/api/location/me', {
      method: 'PUT',
      token: mock.tokens.citizenA,
      body: { latitude: 20.5, longitude },
    });
    assert.equal(res.status, 400, `longitude=${longitude} must be rejected`);
    assert.equal(res.body.code, 'VALIDATION_ERROR');
  }
});

test('13. citizen cannot read another citizen private location', async () => {
  const res = await api(`/api/location/${USERS.citizenB.id}`, {
    token: mock.tokens.citizenA,
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'FORBIDDEN');
});

test('14. private coordinates are not returned in unauthorized responses', async () => {
  const res = await api(`/api/location/${USERS.citizenB.id}`, {
    token: mock.tokens.citizenA,
  });
  assert.equal(res.status, 403);
  for (const forbidden of [String(COORDS_B.lat), String(COORDS_B.lng), '21.1111', '86.2222']) {
    assert.ok(!res.text.includes(forbidden), `unauthorized response leaked ${forbidden}`);
  }
  // Denied access audit rows must not contain coordinates.
  const denied = mock.state.audits.filter((row) => row.action === 'location.access_denied');
  assert.ok(denied.length >= 1);
  const serialized = JSON.stringify(denied);
  assert.ok(!serialized.includes('21.1111'));
  assert.ok(!serialized.includes('86.2222'));
});

test('15. sensitive coordinates are never written to logs or audit metadata', async () => {
  const auditSerialized = JSON.stringify(mock.state.audits);
  assert.ok(!auditSerialized.includes('20.2723456'));
  assert.ok(!auditSerialized.includes('85.8123456'));
  assert.ok(!auditSerialized.includes('21.1111111'));
  assert.ok(!auditSerialized.includes('86.2222222'));
  assert.ok(!childOutput.includes('20.2723456'));
  assert.ok(!childOutput.includes('85.8123456'));
  assert.ok(!childOutput.includes('21.1111111'));
  assert.ok(!childOutput.includes('86.2222222'));

  const shareAudit = mock.state.audits.find(
    (row) => row.action === 'location.share_enabled' && row.user_id === USERS.citizenA.id,
  );
  assert.ok(shareAudit, 'location sharing activation must be audited');
  assert.deepEqual(shareAudit.metadata, { shared: true });
  assert.ok(!JSON.stringify(mock.state.sos).includes('undefined')); // SOS stored with coordinates for owner only
  const sosAudit = mock.state.audits.find((row) => row.action === 'sos.activate');
  assert.ok(sosAudit);
  assert.deepEqual(sosAudit.metadata, { has_fix: true });
});

/* ------------------------------------------------------------------ */
/* RATE LIMITING                                                       */
/* ------------------------------------------------------------------ */

test('16. requests within the configured limit work', async () => {
  for (let i = 0; i < 3; i += 1) {
    const res = await api('/api/sos', {
      method: 'POST',
      token: mock.tokens.citizenC,
      body: {},
    });
    assert.equal(res.status, 201, `request ${i + 1} within limit must pass`);
  }
});

test('17. requests exceeding the limit return 429 and the backend stays operational', async () => {
  const limited = await api('/api/sos', {
    method: 'POST',
    token: mock.tokens.citizenC,
    body: {},
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'RATE_LIMITED');
  assertErrorShape(limited);

  const health = await api('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  assert.equal(health.body.backend, 'online');
});

/* ------------------------------------------------------------------ */
/* AUDIT TRAIL                                                         */
/* ------------------------------------------------------------------ */

test('18. critical actions create audit records (role change, sharing, SOS, profile)', async () => {
  const roleChange = await api(`/api/admin/users/${USERS.target.id}/role`, {
    method: 'PATCH',
    token: mock.tokens.admin,
    body: { role: 'admin' },
  });
  assert.equal(roleChange.status, 200);
  assert.equal(roleChange.body.changed, true);
  assert.equal(roleChange.body.user.role, 'admin');
  assert.equal(mock.state.profiles.get(USERS.target.id).role, 'owner');

  const actions = new Set(mock.state.audits.map((row) => row.action));
  for (const expected of [
    'auth.login',
    'role.change',
    'location.share_enabled',
    'sos.activate',
  ]) {
    assert.ok(actions.has(expected), `missing audit action ${expected}`);
  }

  const failedLogin = await api('/api/auth/login-failed', { method: 'POST', body: {} });
  assert.equal(failedLogin.status, 200);
  const failedRow = mock.state.audits.find((row) => row.action === 'auth.login_failed');
  assert.ok(failedRow);
  assert.equal(failedRow.status, 'failure');
  assert.equal(failedRow.user_id, null);

  const logout = await api('/api/auth/logout', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: {},
  });
  assert.equal(logout.status, 200);
  assert.ok(
    mock.state.audits.some(
      (row) => row.action === 'auth.logout' && row.user_id === USERS.citizenA.id,
    ),
  );

  const profile = await api('/api/profile/me', {
    method: 'PATCH',
    token: mock.tokens.citizenA,
    body: { full_name: 'Citizen A', blood_group: 'O+' },
  });
  assert.equal(profile.status, 200);
  const profileAudit = mock.state.audits.find(
    (row) => row.action === 'profile.update' && row.user_id === USERS.citizenA.id,
  );
  assert.ok(profileAudit);
  assert.ok(!JSON.stringify(profileAudit.metadata).includes('Citizen A'));
});

test('19. audit record contains correct user, UTC time and action', async () => {
  const roleAudit = mock.state.audits.find((row) => row.action === 'role.change');
  assert.ok(roleAudit);
  assert.equal(roleAudit.user_id, USERS.admin.id);
  assert.equal(roleAudit.resource_type, 'user');
  assert.equal(roleAudit.resource_id, USERS.target.id);
  assert.equal(roleAudit.status, 'success');
  assert.equal(roleAudit.metadata.previous_role, 'citizen');
  assert.equal(roleAudit.metadata.new_role, 'admin');
  assert.ok(typeof roleAudit.created_at === 'string' && roleAudit.created_at.endsWith('Z'));
  const createdMs = Date.parse(roleAudit.created_at);
  assert.ok(Number.isFinite(createdMs));
  assert.ok(Math.abs(Date.now() - createdMs) < 60 * 1000, 'timestamp must be current UTC time');

  const shareAudit = mock.state.audits.find((row) => row.action === 'location.share_enabled');
  assert.equal(shareAudit.user_id, USERS.citizenA.id);
  assert.equal(shareAudit.resource_type, 'user_location');
  assert.ok(shareAudit.resource_id);
});

test('20. citizen cannot read audit logs', async () => {
  const res = await api('/api/admin/audit-logs', { token: mock.tokens.citizenA });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'FORBIDDEN');
});

test('21. admin can read and filter audit logs', async () => {
  const all = await api('/api/admin/audit-logs?limit=100&offset=0', { token: mock.tokens.admin });
  assert.equal(all.status, 200);
  assert.ok(Array.isArray(all.body.logs));
  assert.ok(all.body.logs.length > 0);
  assert.equal(all.body.pagination.limit, 100);

  const filtered = await api('/api/admin/audit-logs?action=role.change&limit=10', {
    token: mock.tokens.admin,
  });
  assert.equal(filtered.status, 200);
  assert.ok(filtered.body.logs.length >= 1);
  assert.ok(filtered.body.logs.every((row) => row.action === 'role.change'));

  const paged = await api('/api/admin/audit-logs?limit=1&offset=0', {
    token: mock.tokens.admin,
  });
  assert.equal(paged.status, 200);
  assert.equal(paged.body.logs.length, 1);
  assert.equal(paged.body.pagination.returned, 1);

  for (const query of ['limit=1000', 'limit=abc', 'status=unknown', 'action=<script>', 'extra=1']) {
    const bad = await api(`/api/admin/audit-logs?${query}`, { token: mock.tokens.admin });
    assert.equal(bad.status, 400, `${query} must be rejected`);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
  }
});

test('22. citizens cannot forge audit entries', async () => {
  const before = mock.state.audits.length;

  const postLogs = await api('/api/admin/audit-logs', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: { action: 'role.change', status: 'success' },
  });
  assert.equal(postLogs.status, 404);
  assert.equal(postLogs.body.code, 'NOT_FOUND');

  const loginBody = await api('/api/auth/login', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: { action: 'role.change', status: 'success' },
  });
  assert.equal(loginBody.status, 400);
  assert.equal(loginBody.body.code, 'VALIDATION_ERROR');

  const profileRole = await api('/api/profile/me', {
    method: 'PATCH',
    token: mock.tokens.citizenA,
    body: { role: 'admin', audit: { action: 'role.change' } },
  });
  assert.equal(profileRole.status, 403);

  const added = mock.state.audits.slice(before);
  assert.ok(
    !added.some((row) => row.action === 'role.change' && row.user_id === USERS.citizenA.id),
    'citizen must not be able to create a role.change audit row',
  );
});

/* ------------------------------------------------------------------ */
/* ERROR HANDLING & VALIDATION                                         */
/* ------------------------------------------------------------------ */

test('23. malformed JSON returns 400 and does not crash the backend', async () => {
  const res = await api('/api/sos', {
    method: 'POST',
    token: mock.tokens.citizenA,
    rawBody: '{"latitude":',
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'INVALID_JSON');
  assertErrorShape(res);

  const health = await api('/api/health');
  assert.equal(health.status, 200);
});

test('24. database errors do not expose secrets or SQL details', async () => {
  mock.state.failNextRest = {
    status: 500,
    body: {
      code: 'XX000',
      message: `SQL error: password=${SECRET_LEAK_MARKER}`,
      details: 'relation public.profiles failed',
    },
  };
  const res = await api('/api/admin/users', { token: mock.tokens.admin });
  assert.ok(res.status >= 500, `expected 5xx, got ${res.status}`);
  assertErrorShape(res);
  assert.ok(!res.text.includes(SECRET_LEAK_MARKER));
  assert.ok(!res.text.includes('SQL error'));
  assert.ok(!res.text.includes('profiles failed'));
  assert.ok(!res.text.includes(SERVICE_KEY));
  assert.ok(!childOutput.includes(SECRET_LEAK_MARKER), 'secret marker must not be logged');
  assert.ok(!childOutput.includes(SERVICE_KEY), 'service key must not be logged');

  const health = await api('/api/health');
  assert.equal(health.status, 200);
});

test('25. invalid requests receive consistent error responses and strict validation', async () => {
  const cases = [
    { path: '/api/location/not-a-uuid', options: { token: mock.tokens.citizenA }, status: 400 },
    {
      path: '/api/location/me',
      options: {
        method: 'PUT',
        token: mock.tokens.citizenA,
        body: { latitude: 20, longitude: 85, unexpected: true },
      },
      status: 400,
    },
    {
      path: '/api/sos',
      options: {
        method: 'POST',
        token: mock.tokens.citizenB,
        body: { latitude: 20, longitude: 85, unknown_field: 1 },
      },
      status: 400,
    },
    {
      path: '/api/sos',
      options: {
        method: 'POST',
        token: mock.tokens.citizenB,
        body: { latitude: 20 },
      },
      status: 400,
    },
    {
      path: '/api/profile/me',
      options: {
        method: 'PATCH',
        token: mock.tokens.citizenA,
        body: { email: 'new@example.test' },
      },
      status: 400,
    },
    {
      path: '/api/profile/me',
      options: {
        method: 'PATCH',
        token: mock.tokens.citizenA,
        body: { blood_group: 'Z+' },
      },
      status: 400,
    },
    {
      path: `/api/admin/users/${USERS.target.id}/role`,
      options: {
        method: 'PATCH',
        token: mock.tokens.admin,
        body: { role: 'superadmin' },
      },
      status: 400,
    },
    {
      path: `/api/admin/users/${USERS.target.id}/role`,
      options: {
        method: 'PATCH',
        token: mock.tokens.admin,
        body: { role: 'admin', extra: true },
      },
      status: 400,
    },
    {
      path: `/api/admin/users/${USERS.admin.id}/role`,
      options: {
        method: 'PATCH',
        token: mock.tokens.admin,
        body: { role: 'citizen' },
      },
      status: 403,
    },
    { path: '/api/does-not-exist', options: { token: mock.tokens.citizenA }, status: 404 },
    { path: '/api/admin/users', options: {}, status: 401 },
    { path: '/api/admin/users', options: { token: mock.tokens.citizenA }, status: 403 },
  ];

  for (const testCase of cases) {
    const res = await api(testCase.path, testCase.options);
    assert.equal(res.status, testCase.status, `${testCase.path} expected ${testCase.status}`);
    assertErrorShape(res);
  }

  const oversized = await api('/api/sos', {
    method: 'POST',
    token: mock.tokens.citizenA,
    body: { note: 'x'.repeat(70 * 1024) },
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.code, 'PAYLOAD_TOO_LARGE');

  const health = await api('/api/health');
  assert.equal(health.status, 200);
});

test('26. CORS preflight allows browser PATCH, PUT and DELETE from the app origin', async () => {
  for (const method of ['PATCH', 'PUT', 'DELETE']) {
    const res = await fetch(`${backendUrl}/api/location/me`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:8080',
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    assert.ok(res.status === 204 || res.status === 200, `preflight ${method} status ${res.status}`);
    const allowed = res.headers.get('access-control-allow-methods') || '';
    assert.ok(allowed.includes(method), `preflight must allow ${method}: ${allowed}`);
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:8080');
  }
});
