const crypto = require('crypto');
const { AppError } = require('./errors');
const {
  UUID_RE,
  mapRoleToAppRole,
  mapAppRoleToDbRole,
} = require('./auth');
const { writeAudit, auditBestEffort } = require('./audit');
const { serviceRest, requireServiceKey } = require('./supabase-rest');
const {
  uuidSchema,
  emptyBodySchema,
  locationBodySchema,
  sosBodySchema,
  roleUpdateSchema,
  profileUpdateSchema,
  auditQuerySchema,
  assertNoPrivilegeFields,
  parseWithSchema,
} = require('./validation');

function nowIso() {
  return new Date().toISOString();
}

function parseUuidParam(value, label) {
  const result = uuidSchema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Validation failed', [
      { field: label, message: 'Invalid identifier' },
    ]);
  }
  return result.data;
}

function mapUserRow(row) {
  return {
    id: row.id,
    email: row.email || null,
    role: mapRoleToAppRole(row.role),
    db_role: row.role || null,
    created_at: row.created_at || null,
  };
}

async function getOwnLocationRow(userId) {
  requireServiceKey();
  const response = await serviceRest(
    `/rest/v1/user_locations?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`,
  );
  if (!response.ok) {
    throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Location storage is unavailable');
  }
  return Array.isArray(response.data) && response.data[0] ? response.data[0] : null;
}

function registerR4Routes(app, { limiters, authenticateUser, requireAdmin }) {
  /* ------------------------------------------------------------------ */
  /* Authentication audit events                                         */
  /* ------------------------------------------------------------------ */

  app.post('/api/auth/login-failed', limiters.auth, async (req, res) => {
    parseWithSchema(emptyBodySchema, req.body || {});
    await auditBestEffort({
      userId: null,
      action: 'auth.login_failed',
      resourceType: 'account',
      resourceId: null,
      status: 'failure',
      metadata: { reason: 'invalid_credentials' },
    });
    res.json({ recorded: true });
  });

  app.post('/api/auth/login', authenticateUser, limiters.auth, async (req, res) => {
    parseWithSchema(emptyBodySchema, req.body || {});
    const recorded = await auditBestEffort({
      userId: req.user.id,
      action: 'auth.login',
      resourceType: 'account',
      resourceId: req.user.id,
      status: 'success',
      metadata: { role: req.user.role },
    });
    res.json({ recorded, user: mapUserRow({ ...req.user, role: req.user.dbRole }) });
  });

  app.post('/api/auth/logout', authenticateUser, limiters.auth, async (req, res) => {
    parseWithSchema(emptyBodySchema, req.body || {});
    const recorded = await auditBestEffort({
      userId: req.user.id,
      action: 'auth.logout',
      resourceType: 'account',
      resourceId: req.user.id,
      status: 'success',
      metadata: { role: req.user.role },
    });
    res.json({ recorded });
  });

  /* ------------------------------------------------------------------ */
  /* Own account / permitted profile information                         */
  /* ------------------------------------------------------------------ */

  app.get('/api/me', authenticateUser, (req, res) => {
    res.json({
      user: {
        id: req.user.id,
        email: req.user.email,
        role: req.user.role,
        db_role: req.user.dbRole,
        created_at: req.user.createdAt,
      },
    });
  });

  app.get('/api/profile/me', authenticateUser, async (req, res) => {
    requireServiceKey();
    const response = await serviceRest(
      `/rest/v1/user_profiles?user_id=eq.${encodeURIComponent(req.user.id)}&select=*&limit=1`,
    );
    if (!response.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Profile storage is unavailable');
    }
    const profile = Array.isArray(response.data) && response.data[0] ? response.data[0] : null;
    res.json({ profile });
  });

  app.patch('/api/profile/me', authenticateUser, limiters.profile, async (req, res) => {
    assertNoPrivilegeFields(req.body);
    const parsed = parseWithSchema(profileUpdateSchema, req.body);
    requireServiceKey();

    const existingResponse = await serviceRest(
      `/rest/v1/user_profiles?user_id=eq.${encodeURIComponent(req.user.id)}&select=*&limit=1`,
    );
    if (!existingResponse.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Profile storage is unavailable');
    }
    const existing =
      Array.isArray(existingResponse.data) && existingResponse.data[0]
        ? existingResponse.data[0]
        : null;

    const pick = (key, current) => (parsed[key] !== undefined ? parsed[key] : current);
    const nullIfEmpty = (value) => (typeof value === 'string' && value.trim() === '' ? null : value);
    const row = {
      user_id: req.user.id,
      full_name: nullIfEmpty(pick('full_name', existing ? existing.full_name : null)),
      phone: nullIfEmpty(pick('phone', existing ? existing.phone : null)),
      blood_group: nullIfEmpty(pick('blood_group', existing ? existing.blood_group : null)),
      emergency_name: nullIfEmpty(pick('emergency_name', existing ? existing.emergency_name : null)),
      emergency_phone: nullIfEmpty(
        pick('emergency_phone', existing ? existing.emergency_phone : null),
      ),
      created_at: existing && existing.created_at ? existing.created_at : nowIso(),
      updated_at: nowIso(),
    };

    const savedResponse = await serviceRest(
      '/rest/v1/user_profiles?on_conflict=user_id&select=*',
      {
        method: 'POST',
        body: row,
        prefer: 'resolution=merge-duplicates,return=representation',
      },
    );
    if (!savedResponse.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Profile storage is unavailable');
    }
    const saved =
      Array.isArray(savedResponse.data) && savedResponse.data[0] ? savedResponse.data[0] : row;

    await writeAudit({
      userId: req.user.id,
      action: 'profile.update',
      resourceType: 'user_profile',
      resourceId: req.user.id,
      status: 'success',
      // Only field names are recorded, never the entered personal values.
      metadata: { fields: Object.keys(parsed).join(',') },
    });

    res.json({ profile: saved });
  });

  /* ------------------------------------------------------------------ */
  /* Private location records (owner-only, least privilege)              */
  /* ------------------------------------------------------------------ */

  app.get('/api/location/me', authenticateUser, async (req, res) => {
    const location = await getOwnLocationRow(req.user.id);
    res.json({ location });
  });

  app.get('/api/location/:userId', authenticateUser, async (req, res) => {
    const targetId = parseUuidParam(req.params.userId, 'userId');
    if (targetId !== req.user.id) {
      // Admins do not get private citizen coordinates by default either.
      await auditBestEffort({
        userId: req.user.id,
        action: 'location.access_denied',
        resourceType: 'user_location',
        resourceId: targetId,
        status: 'denied',
        metadata: { requester_role: req.user.role },
      });
      throw new AppError(403, 'FORBIDDEN', 'You can only access your own private location');
    }
    const location = await getOwnLocationRow(req.user.id);
    res.json({ location });
  });

  app.put('/api/location/me', authenticateUser, limiters.location, async (req, res) => {
    const body = parseWithSchema(locationBodySchema, req.body);
    requireServiceKey();

    const existing = await getOwnLocationRow(req.user.id);
    const wasShared = Boolean(existing && existing.is_shared);
    const now = nowIso();
    const row = {
      id: existing && existing.id ? existing.id : crypto.randomUUID(),
      user_id: req.user.id,
      latitude: body.latitude,
      longitude: body.longitude,
      accuracy_m: body.accuracy_m !== undefined ? body.accuracy_m : existing ? existing.accuracy_m : null,
      label: body.label !== undefined ? body.label : existing ? existing.label : null,
      is_shared: body.is_shared !== undefined ? body.is_shared : wasShared,
      source: 'gps',
      created_at: existing && existing.created_at ? existing.created_at : now,
      updated_at: now,
    };

    const savedResponse = await serviceRest('/rest/v1/user_locations?on_conflict=user_id&select=*', {
      method: 'POST',
      body: row,
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    if (!savedResponse.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Location storage is unavailable');
    }
    const saved =
      Array.isArray(savedResponse.data) && savedResponse.data[0] ? savedResponse.data[0] : row;

    let action = 'location.update';
    if (!wasShared && row.is_shared) action = 'location.share_enabled';
    else if (wasShared && !row.is_shared) action = 'location.share_disabled';

    await writeAudit({
      userId: req.user.id,
      action,
      resourceType: 'user_location',
      resourceId: row.id,
      status: 'success',
      metadata: { shared: row.is_shared },
    });

    res.json({ location: saved });
  });

  app.delete('/api/location/me/share', authenticateUser, limiters.location, async (req, res) => {
    requireServiceKey();
    const existing = await getOwnLocationRow(req.user.id);
    if (!existing) {
      throw new AppError(404, 'LOCATION_NOT_FOUND', 'No saved location exists for this account');
    }
    if (!existing.is_shared) {
      return res.json({ location: existing, changed: false });
    }

    const updatedResponse = await serviceRest(
      `/rest/v1/user_locations?user_id=eq.${encodeURIComponent(req.user.id)}&select=*`,
      {
        method: 'PATCH',
        body: { is_shared: false, updated_at: nowIso() },
        prefer: 'return=representation',
      },
    );
    if (!updatedResponse.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Location storage is unavailable');
    }
    const saved =
      Array.isArray(updatedResponse.data) && updatedResponse.data[0]
        ? updatedResponse.data[0]
        : { ...existing, is_shared: false };

    await writeAudit({
      userId: req.user.id,
      action: 'location.share_disabled',
      resourceType: 'user_location',
      resourceId: existing.id,
      status: 'success',
      metadata: { shared: false },
    });

    res.json({ location: saved, changed: true });
  });

  /* ------------------------------------------------------------------ */
  /* SOS                                                                 */
  /* ------------------------------------------------------------------ */

  app.post('/api/sos', authenticateUser, limiters.sos, async (req, res) => {
    const body = parseWithSchema(sosBodySchema, req.body);
    requireServiceKey();
    const id = crypto.randomUUID();
    const hasFix = body.latitude !== undefined && body.longitude !== undefined;
    const row = {
      id,
      user_id: req.user.id,
      latitude: hasFix ? body.latitude : null,
      longitude: hasFix ? body.longitude : null,
      accuracy_m: body.accuracy_m !== undefined ? body.accuracy_m : null,
      note: body.note !== undefined ? body.note : null,
      status: 'recorded',
      created_at: nowIso(),
    };

    const savedResponse = await serviceRest('/rest/v1/sos_events?select=*', {
      method: 'POST',
      body: row,
      prefer: 'return=representation',
    });
    if (!savedResponse.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'SOS storage is unavailable');
    }

    await writeAudit({
      userId: req.user.id,
      action: 'sos.activate',
      resourceType: 'sos_event',
      resourceId: id,
      status: 'success',
      // No coordinates are written to the audit trail.
      metadata: { has_fix: hasFix },
    });

    res.status(201).json({
      sos: { id, status: 'recorded', created_at: row.created_at, has_fix: hasFix },
    });
  });

  app.get('/api/sos/me', authenticateUser, async (req, res) => {
    requireServiceKey();
    const response = await serviceRest(
      `/rest/v1/sos_events?user_id=eq.${encodeURIComponent(req.user.id)}&select=*&order=created_at.desc&limit=20`,
    );
    if (!response.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'SOS storage is unavailable');
    }
    res.json({ events: Array.isArray(response.data) ? response.data : [] });
  });

  /* ------------------------------------------------------------------ */
  /* Admin-only endpoints                                                */
  /* ------------------------------------------------------------------ */

  app.get('/api/admin/users', authenticateUser, requireAdmin, limiters.admin, async (req, res) => {
    requireServiceKey();
    const response = await serviceRest(
      '/rest/v1/profiles?select=id,email,role,created_at&order=email.asc',
    );
    if (!response.ok) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'User storage is unavailable');
    }
    const users = (Array.isArray(response.data) ? response.data : []).map(mapUserRow);
    await auditBestEffort({
      userId: req.user.id,
      action: 'admin.users.view',
      resourceType: 'profiles',
      resourceId: null,
      status: 'success',
      metadata: { count: users.length },
    });
    res.json({ users });
  });

  app.patch(
    '/api/admin/users/:id/role',
    authenticateUser,
    requireAdmin,
    limiters.admin,
    async (req, res) => {
      const targetId = parseUuidParam(req.params.id, 'id');
      const body = parseWithSchema(roleUpdateSchema, req.body);
      requireServiceKey();

      if (targetId === req.user.id) {
        await auditBestEffort({
          userId: req.user.id,
          action: 'role.change',
          resourceType: 'user',
          resourceId: targetId,
          status: 'denied',
          metadata: { reason: 'self_change' },
        });
        throw new AppError(
          403,
          'SELF_ROLE_CHANGE_FORBIDDEN',
          'Administrators cannot change their own role',
        );
      }

      const targetResponse = await serviceRest(
        `/rest/v1/profiles?id=eq.${encodeURIComponent(targetId)}&select=id,email,role,created_at&limit=1`,
      );
      if (!targetResponse.ok) {
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'User storage is unavailable');
      }
      const target = Array.isArray(targetResponse.data) ? targetResponse.data[0] : null;
      if (!target) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User profile not found');
      }

      const newDbRole = mapAppRoleToDbRole(body.role);
      if (target.role === newDbRole) {
        return res.json({ user: mapUserRow(target), changed: false });
      }

      const updateResponse = await serviceRest(
        `/rest/v1/profiles?id=eq.${encodeURIComponent(targetId)}&select=id,email,role,created_at`,
        {
          method: 'PATCH',
          body: { role: newDbRole },
          prefer: 'return=representation',
        },
      );
      if (!updateResponse.ok) {
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'User storage is unavailable');
      }
      const updated =
        Array.isArray(updateResponse.data) && updateResponse.data[0]
          ? updateResponse.data[0]
          : { ...target, role: newDbRole };

      await writeAudit({
        userId: req.user.id,
        action: 'role.change',
        resourceType: 'user',
        resourceId: targetId,
        status: 'success',
        metadata: {
          previous_role: mapRoleToAppRole(target.role),
          new_role: mapRoleToAppRole(newDbRole),
        },
      });

      res.json({ user: mapUserRow(updated), changed: true });
    },
  );

  app.get(
    '/api/admin/audit-logs',
    authenticateUser,
    requireAdmin,
    limiters.audit,
    async (req, res) => {
      const query = parseWithSchema(auditQuerySchema, req.query);
      requireServiceKey();

      const params = new URLSearchParams();
      params.set('select', '*');
      params.set('order', 'created_at.desc');
      params.set('limit', String(query.limit));
      params.set('offset', String(query.offset));
      if (query.action) params.set('action', `eq.${query.action}`);
      if (query.status) params.set('status', `eq.${query.status}`);
      if (query.user_id) params.set('user_id', `eq.${query.user_id}`);

      const response = await serviceRest(`/rest/v1/security_audit_logs?${params.toString()}`);
      if (!response.ok) {
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Audit storage is unavailable');
      }
      const logs = Array.isArray(response.data) ? response.data : [];

      await auditBestEffort({
        userId: req.user.id,
        action: 'admin.audit_logs.view',
        resourceType: 'security_audit_logs',
        resourceId: null,
        status: 'success',
        metadata: {
          limit: query.limit,
          offset: query.offset,
          action_filter: query.action || null,
          status_filter: query.status || null,
        },
      });

      res.json({
        logs,
        pagination: { limit: query.limit, offset: query.offset, returned: logs.length },
      });
    },
  );
}

module.exports = { registerR4Routes, UUID_RE };
