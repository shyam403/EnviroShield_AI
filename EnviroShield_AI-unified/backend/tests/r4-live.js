/**
 * Optional LIVE R4 verification against the configured Supabase project.
 *
 * It creates throwaway accounts, runs the backend against the real Supabase
 * Auth + PostgREST + RLS, checks every R4 rule, then deletes all test data.
 * Run only on a test/sandbox project:   node tests/r4-live.js
 *
 * Secrets are read from backend/.env and never printed.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const backendDir = path.resolve(__dirname, '..');
const projectDir = path.resolve(backendDir, '..');

function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 0) continue;
    out[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return out;
}

const backendEnv = parseEnvFile(path.join(backendDir, '.env'));
const frontendEnv = parseEnvFile(path.join(projectDir, 'frontend', '.env'));
const SUPABASE_URL = (backendEnv.SUPABASE_URL || frontendEnv.VITE_SUPABASE_URL || '').replace(
  /\/+$/,
  '',
);
const SERVICE_KEY = backendEnv.SUPABASE_SERVICE_ROLE_KEY || backendEnv.SUPABASE_SECRET_KEY || '';
const PUBLIC_KEY =
  backendEnv.SUPABASE_PUBLISHABLE_KEY ||
  frontendEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
  backendEnv.SUPABASE_ANON_KEY ||
  '';

if (!SUPABASE_URL || !SERVICE_KEY || !PUBLIC_KEY) {
  console.error('Missing SUPABASE_URL / SERVICE_ROLE_KEY / PUBLISHABLE_KEY in backend/.env');
  process.exit(2);
}

const results = [];
let failures = 0;
function check(name, condition, detail = '') {
  if (condition) {
    results.push(`PASS ${name}`);
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    results.push(`FAIL ${name} ${detail}`);
    console.error(`FAIL ${name} ${detail}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function supaFetch(url, { method = 'GET', token, apikey = PUBLIC_KEY, body, prefer } = {}) {
  const headers = { apikey, Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${SUPABASE_URL}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: res.status, data, text };
}

async function createUser(email, password) {
  const created = await supaFetch('/auth/v1/admin/users', {
    method: 'POST',
    apikey: SERVICE_KEY,
    token: SERVICE_KEY,
    body: { email, password, email_confirm: true },
  });
  if (created.status >= 300 || !created.data || !created.data.id) {
    throw new Error(`Could not create test user: status ${created.status}`);
  }
  return created.data.id;
}

async function signIn(email, password) {
  const res = await supaFetch('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  if (res.status !== 200 || !res.data || !res.data.access_token) {
    throw new Error(`Could not sign in test user: status ${res.status}`);
  }
  return { token: res.data.access_token, userId: res.data.user.id };
}

async function main() {
  const runId = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const password = `R4!Live${runId}Secure`;
  const emailBase = `buffy.r4.live.${runId}`;
  const users = [];
  const startIso = new Date(Date.now() - 2000).toISOString();
  let child;
  let childOutput = '';
  let dbPath;
  let backendUrl;

  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const aId = await createUser(`${emailBase}.a@example.com`, password);
    users.push(aId);
    const bId = await createUser(`${emailBase}.b@example.com`, password);
    users.push(bId);
    const adminId = await createUser(`${emailBase}.admin@example.com`, password);
    users.push(adminId);

    const promote = await supaFetch(`/rest/v1/profiles?id=eq.${adminId}`, {
      method: 'PATCH',
      apikey: SERVICE_KEY,
      token: SERVICE_KEY,
      body: { role: 'owner' },
      prefer: 'return=representation',
    });
    if (promote.status >= 300) throw new Error(`Could not promote test admin: ${promote.status}`);

    const a = await signIn(`${emailBase}.a@example.com`, password);
    const b = await signIn(`${emailBase}.b@example.com`, password);
    const admin = await signIn(`${emailBase}.admin@example.com`, password);
    check('live auth: citizen and admin sign in with Supabase Auth', Boolean(a.token && b.token && admin.token));

    const wrong = await supaFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email: `${emailBase}.a@example.com`, password: `${password}-wrong` },
    });
    check('live auth: wrong password is rejected by Supabase Auth', wrong.status === 400 || wrong.status === 401);

    const port = await getFreePort();
    dbPath = path.join(os.tmpdir(), `enviroshield-r4-live-${runId}.db`);
    backendUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['server.js'], {
      cwd: backendDir,
      env: {
        ...process.env,
        ...backendEnv,
        NODE_ENV: 'development',
        PORT: String(port),
        SQLITE_DB_PATH: dbPath,
        RATE_LIMIT_GENERAL_MAX: '2000',
        RATE_LIMIT_AUTH_MAX: '5',
        RATE_LIMIT_AUTH_WINDOW_MS: '60000',
        RATE_LIMIT_SOS_MAX: '20',
        RATE_LIMIT_LOCATION_MAX: '100',
        RATE_LIMIT_PROFILE_MAX: '100',
        RATE_LIMIT_ADMIN_MAX: '100',
        RATE_LIMIT_AUDIT_MAX: '100',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => (childOutput += chunk.toString()));
    child.stderr.on('data', (chunk) => (childOutput += chunk.toString()));

    let healthy = false;
    for (let i = 0; i < 80; i += 1) {
      try {
        const res = await fetch(`${backendUrl}/api/health`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // starting
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!healthy) throw new Error(`Backend did not start: ${childOutput.slice(0, 1000)}`);
    check('live backend: /api/health responds ok', true);

    async function api(pathname, { method = 'GET', token, body } = {}) {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${backendUrl}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { status: res.status, body: data, text };
    }

    const meA = await api('/api/me', { token: a.token });
    const meAdmin = await api('/api/me', { token: admin.token });
    check('live RBAC: citizen /api/me maps to citizen', meA.status === 200 && meA.body.user.role === 'citizen');
    check('live RBAC: admin /api/me maps to admin', meAdmin.status === 200 && meAdmin.body.user.role === 'admin');

    const loginAudit = await api('/api/auth/login', { method: 'POST', token: a.token, body: {} });
    const adminLoginAudit = await api('/api/auth/login', { method: 'POST', token: admin.token, body: {} });
    check('live audit: successful login is recorded', loginAudit.status === 200 && adminLoginAudit.status === 200);

    const logoutAudit = await api('/api/auth/logout', { method: 'POST', token: a.token, body: {} });
    check('live audit: logout is recorded', logoutAudit.status === 200);

    // Auth rate limiting (auth limiter max = 5 for this run): 3 calls used above.
    const fail1 = await api('/api/auth/login-failed', { method: 'POST', body: {} });
    const fail2 = await api('/api/auth/login-failed', { method: 'POST', body: {} });
    const fail3 = await api('/api/auth/login-failed', { method: 'POST', body: {} });
    check('live rate limit: requests within the auth limit work', fail1.status === 200 && fail2.status === 200);
    check('live rate limit: exceeding the auth limit returns HTTP 429', fail3.status === 429 && fail3.body.code === 'RATE_LIMITED', `got ${fail3.status}`);
    const healthAfterLimit = await api('/api/health');
    check('live rate limit: backend stays operational after 429', healthAfterLimit.status === 200);

    const coordsA = { latitude: 20.2723456, longitude: 85.8123456, accuracy_m: 10, is_shared: true };
    const coordsB = { latitude: 21.1111111, longitude: 86.2222222, accuracy_m: 15, is_shared: false };
    const locA = await api('/api/location/me', { method: 'PUT', token: a.token, body: coordsA });
    const locB = await api('/api/location/me', { method: 'PUT', token: b.token, body: coordsB });
    check('live location: citizens can save their own location', locA.status === 200 && locB.status === 200);

    const ownLoc = await api('/api/location/me', { token: a.token });
    check('live location: citizen can read own protected location', ownLoc.status === 200 && ownLoc.body.location.latitude === coordsA.latitude);
    const otherLoc = await api(`/api/location/${bId}`, { token: a.token });
    check('live location: citizen A cannot read citizen B location (403)', otherLoc.status === 403 && !otherLoc.text.includes('21.1111') && !otherLoc.text.includes('86.2222'));
    const adminOtherLoc = await api(`/api/location/${aId}`, { token: admin.token });
    check('live location: admin has no default access to precise coordinates (403)', adminOtherLoc.status === 403 && !adminOtherLoc.text.includes('20.2723'));

    const invalidLat = await api('/api/location/me', { method: 'PUT', token: a.token, body: { latitude: 91, longitude: 85 } });
    const invalidLng = await api('/api/location/me', { method: 'PUT', token: a.token, body: { latitude: 20, longitude: 181 } });
    check('live validation: invalid latitude/longitude rejected with 400', invalidLat.status === 400 && invalidLng.status === 400);

    const sos = await api('/api/sos', { method: 'POST', token: a.token, body: { latitude: coordsA.latitude, longitude: coordsA.longitude, note: 'R4 live test' } });
    check('live SOS: citizen SOS with location recorded', sos.status === 201 && sos.body.sos.status === 'recorded');
    const sosRejected = await api('/api/sos', { method: 'POST', token: a.token, body: { latitude: 95, longitude: 85 } });
    check('live validation: SOS invalid coordinates rejected with 400', sosRejected.status === 400);

    const profileUpdate = await api('/api/profile/me', { method: 'PATCH', token: a.token, body: { full_name: 'Live Citizen A', phone: '+91 9876543210', blood_group: 'O+' } });
    check('live profile: citizen can update permitted profile fields', profileUpdate.status === 200 && profileUpdate.body.profile.full_name === 'Live Citizen A');
    const profilePromote = await api('/api/profile/me', { method: 'PATCH', token: a.token, body: { role: 'admin' } });
    check('live RBAC: citizen self-promotion denied with 403', profilePromote.status === 403 && profilePromote.body.code === 'ROLE_CHANGE_FORBIDDEN');

    const citizenAdminUsers = await api('/api/admin/users', { token: a.token });
    const citizenAuditLogs = await api('/api/admin/audit-logs', { token: a.token });
    check('live RBAC: citizen gets 403 on admin endpoints', citizenAdminUsers.status === 403 && citizenAuditLogs.status === 403);

    const adminUsers = await api('/api/admin/users', { token: admin.token });
    check('live RBAC: admin can list users', adminUsers.status === 200 && Array.isArray(adminUsers.body.users) && adminUsers.body.users.length >= 3);

    const roleChange = await api(`/api/admin/users/${bId}/role`, { method: 'PATCH', token: admin.token, body: { role: 'admin' } });
    check('live RBAC: admin can change an authorized role', roleChange.status === 200 && roleChange.body.changed === true && roleChange.body.user.role === 'admin');
    const roleBack = await api(`/api/admin/users/${bId}/role`, { method: 'PATCH', token: admin.token, body: { role: 'citizen' } });
    check('live RBAC: admin can change role back', roleBack.status === 200 && roleBack.body.user.role === 'citizen');
    const invalidRole = await api(`/api/admin/users/${bId}/role`, { method: 'PATCH', token: admin.token, body: { role: 'superadmin' } });
    check('live validation: invalid role rejected with 400', invalidRole.status === 400);
    const selfChange = await api(`/api/admin/users/${adminId}/role`, { method: 'PATCH', token: admin.token, body: { role: 'citizen' } });
    check('live RBAC: admin cannot change own role', selfChange.status === 403);

    const logs = await api('/api/admin/audit-logs?limit=100', { token: admin.token });
    const logRows = logs.body && Array.isArray(logs.body.logs) ? logs.body.logs : [];
    const actions = new Set(logRows.map((row) => row.action));
    check('live audit: admin can read audit logs', logs.status === 200 && logRows.length > 0);
    for (const expected of ['auth.login', 'auth.logout', 'auth.login_failed', 'location.share_enabled', 'sos.activate', 'profile.update', 'role.change', 'admin.users.view']) {
      check(`live audit: record exists for ${expected}`, actions.has(expected));
    }
    const roleRow = logRows.find((row) => row.action === 'role.change' && row.status === 'success');
    const roleCreatedAt = roleRow && roleRow.created_at ? String(roleRow.created_at) : '';
    const roleTimeIsUtc = roleCreatedAt.endsWith('Z') || roleCreatedAt.endsWith('+00:00');
    check(
      'live audit: role.change records user, action and UTC time',
      Boolean(roleRow && roleRow.user_id === adminId && roleRow.resource_id === bId && roleTimeIsUtc && Number.isFinite(Date.parse(roleCreatedAt))),
    );
    const auditText = JSON.stringify(logRows);
    check('live audit: no precise coordinates in audit records', !auditText.includes('20.2723456') && !auditText.includes('85.8123456') && !auditText.includes('21.1111111') && !auditText.includes('86.2222222'));
    check('live logs: backend output contains no precise coordinates', !childOutput.includes('20.2723456') && !childOutput.includes('85.8123456') && !childOutput.includes('21.1111111') && !childOutput.includes('86.2222222'));
    const filtered = await api('/api/admin/audit-logs?action=role.change&limit=10', { token: admin.token });
    check('live audit: filtering works', filtered.status === 200 && filtered.body.logs.every((row) => row.action === 'role.change'));
    const badQuery = await api('/api/admin/audit-logs?limit=1000', { token: admin.token });
    check('live validation: audit query limit rejected with 400', badQuery.status === 400);

    const shareOff = await api('/api/location/me/share', { method: 'DELETE', token: a.token });
    check('live location: citizen can disable sharing', shareOff.status === 200 && shareOff.body.location.is_shared === false);
    const forge = await api('/api/admin/audit-logs', { method: 'POST', token: a.token, body: { action: 'role.change' } });
    check('live audit: citizen cannot forge audit entries', forge.status === 404 || forge.status === 403);

    /* Supabase RLS checks with real user JWTs (no service key on client) */
    const rlsLocA = await supaFetch('/rest/v1/user_locations?select=*', { token: a.token });
    check('live RLS: citizen reads only own location row', rlsLocA.status === 200 && Array.isArray(rlsLocA.data) && rlsLocA.data.length === 1 && rlsLocA.data[0].user_id === aId);
    const rlsHistA = await supaFetch('/rest/v1/user_location_history?select=*', { token: a.token });
    check('live RLS: citizen reads only own location history', rlsHistA.status === 200 && Array.isArray(rlsHistA.data) && rlsHistA.data.every((row) => row.user_id === aId));
    const rlsSosA = await supaFetch('/rest/v1/sos_events?select=*', { token: a.token });
    check('live RLS: citizen reads only own SOS records', rlsSosA.status === 200 && Array.isArray(rlsSosA.data) && rlsSosA.data.every((row) => row.user_id === aId));
    const rlsProfilesA = await supaFetch('/rest/v1/profiles?select=*', { token: a.token });
    check('live RLS: citizen snippet of profiles returns only own profile', rlsProfilesA.status === 200 && Array.isArray(rlsProfilesA.data) && rlsProfilesA.data.length === 1 && rlsProfilesA.data[0].id === aId);
    const rlsAuditA = await supaFetch('/rest/v1/security_audit_logs?select=*', { token: a.token });
    check('live RLS: citizen cannot read audit logs', rlsAuditA.status === 200 ? Array.isArray(rlsAuditA.data) && rlsAuditA.data.length === 0 : rlsAuditA.status === 401 || rlsAuditA.status === 403);
    const rlsAuditInsertA = await supaFetch('/rest/v1/security_audit_logs', {
      method: 'POST',
      token: a.token,
      body: { user_id: aId, action: 'role.change', status: 'success' },
    });
    check('live RLS: citizen cannot insert audit logs', rlsAuditInsertA.status === 401 || rlsAuditInsertA.status === 403);
    const rlsLocInsertA = await supaFetch('/rest/v1/user_locations', {
      method: 'POST',
      token: a.token,
      body: { user_id: bId, latitude: 10, longitude: 10, is_shared: true },
    });
    check('live RLS: citizen cannot write location rows directly', rlsLocInsertA.status === 401 || rlsLocInsertA.status === 403);
    const rlsRoleUpdateA = await supaFetch(`/rest/v1/profiles?id=eq.${aId}`, {
      method: 'PATCH',
      token: a.token,
      body: { role: 'owner' },
      prefer: 'return=representation',
    });
    const afterRoleCheck = await supaFetch(`/rest/v1/profiles?id=eq.${aId}&select=role`, { apikey: SERVICE_KEY, token: SERVICE_KEY });
    check('live RLS: citizen cannot change own role directly', (rlsRoleUpdateA.status === 401 || rlsRoleUpdateA.status === 403 || (Array.isArray(rlsRoleUpdateA.data) && rlsRoleUpdateA.data.length === 0)) && afterRoleCheck.data && afterRoleCheck.data[0] && afterRoleCheck.data[0].role === 'viewer');
    const rlsAuditAdmin = await supaFetch('/rest/v1/security_audit_logs?select=*&limit=5', { token: admin.token });
    check('live RLS: admin can read audit logs directly', rlsAuditAdmin.status === 200 && Array.isArray(rlsAuditAdmin.data) && rlsAuditAdmin.data.length > 0);
    const rlsLocAdmin = await supaFetch('/rest/v1/user_locations?select=*', { token: admin.token });
    check('live RLS: admin has no default read of private locations', rlsLocAdmin.status === 200 && Array.isArray(rlsLocAdmin.data) && rlsLocAdmin.data.length === 0);
    const rlsProfileB = await supaFetch(`/rest/v1/profiles?id=eq.${bId}&select=*`, { token: a.token });
    check('live RLS: citizen cannot read another profile', rlsProfileB.status === 200 && Array.isArray(rlsProfileB.data) && rlsProfileB.data.length === 0);
    const serviceKeyExposed = [JSON.stringify(meA.body), JSON.stringify(adminUsers.body), JSON.stringify(logs.body)].some((text) => text.includes(SERVICE_KEY));
    check('live security: service-role key is never in API responses', !serviceKeyExposed);
  } finally {
    if (child) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    try {
      if (backendUrl) {
        const health = await fetch(`${backendUrl}/api/health`).catch(() => null);
        void health;
      }
      // Cleanup with the server-side service key: audit rows first, then users.
      const cleanupAudit = await supaFetch(
        `/rest/v1/security_audit_logs?created_at=gte.${encodeURIComponent(startIso)}`,
        { method: 'DELETE', apikey: SERVICE_KEY, token: SERVICE_KEY },
      );
      void cleanupAudit;
      for (const id of users) {
        await supaFetch(`/auth/v1/admin/users/${id}`, {
          method: 'DELETE',
          apikey: SERVICE_KEY,
          token: SERVICE_KEY,
        }).catch(() => null);
      }
      if (dbPath) {
        for (const suffix of ['', '-wal', '-shm']) {
          try {
            fs.unlinkSync(`${dbPath}${suffix}`);
          } catch {
            // ignore
          }
        }
      }
    } catch (error) {
      console.error('cleanup warning:', error && error.code ? error.code : 'error');
    }
  }

  console.log(`\nLive R4 checks: ${results.length - failures} passed, ${failures} failed`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('Live verification failed:', error && error.message ? error.message : error);
  process.exit(1);
});
