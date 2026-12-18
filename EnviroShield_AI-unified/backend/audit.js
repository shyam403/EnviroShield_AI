const { AppError } = require('./errors');
const { serviceRest } = require('./supabase-rest');

// Never store credentials or precise coordinates in audit metadata.
const FORBIDDEN_METADATA_KEY =
  /(pass(word)?|token|secret|authorization|jwt|api[_-]?key|lat(itude)?|lng|lon(gitude)?|coord|gps|geolocation|position)/i;

function sanitizeMetadata(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_METADATA_KEY.test(key)) continue;
    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number' && !Number.isFinite(value)) continue;
      out[key] = value;
    } else if (typeof value === 'string') {
      out[key] = value.slice(0, 200);
    }
  }
  return out;
}

function buildAuditRow(entry = {}) {
  return {
    user_id: entry.userId || null,
    action: String(entry.action || ''),
    resource_type: entry.resourceType ? String(entry.resourceType).slice(0, 64) : null,
    resource_id: entry.resourceId ? String(entry.resourceId).slice(0, 128) : null,
    status: entry.status || 'success',
    metadata: sanitizeMetadata(entry.metadata),
    created_at: new Date().toISOString(),
  };
}

/**
 * Writes one audit row with the server-side service key. Throws when audit
 * storage is not configured or fails, so critical callers can fail safely.
 */
async function writeAudit(entry = {}) {
  const row = buildAuditRow(entry);
  if (!row.action || row.action.length > 64) {
    throw new AppError(500, 'AUDIT_WRITE_INVALID', 'Security audit event could not be recorded');
  }
  const response = await serviceRest('/rest/v1/security_audit_logs', {
    method: 'POST',
    body: row,
    prefer: 'return=minimal',
  });
  if (!response.ok) {
    throw new AppError(503, 'AUDIT_UNAVAILABLE', 'Security audit logging is unavailable');
  }
  return row;
}

/** Best-effort audit for non-critical events (e.g. logout, denied access). */
async function auditBestEffort(entry = {}) {
  try {
    await writeAudit(entry);
    return true;
  } catch (error) {
    console.warn(
      '[AUDIT] Could not record event:',
      entry.action || 'unknown',
      error && error.code ? error.code : 'error',
    );
    return false;
  }
}

module.exports = { sanitizeMetadata, buildAuditRow, writeAudit, auditBestEffort };
