const { z } = require('zod');
const { AppError } = require('./errors');
const { UUID_RE } = require('./auth');

const uuidSchema = z.string().regex(UUID_RE, 'Invalid identifier');

const latitudeSchema = z
  .number({ error: 'latitude must be a number' })
  .finite('latitude must be finite')
  .min(-90, 'latitude must be between -90 and 90')
  .max(90, 'latitude must be between -90 and 90');

const longitudeSchema = z
  .number({ error: 'longitude must be a number' })
  .finite('longitude must be finite')
  .min(-180, 'longitude must be between -180 and 180')
  .max(180, 'longitude must be between -180 and 180');

const accuracySchema = z
  .number({ error: 'accuracy_m must be a number' })
  .finite('accuracy_m must be finite')
  .min(0, 'accuracy_m must be between 0 and 1000000')
  .max(1000000, 'accuracy_m must be between 0 and 1000000');

const phoneSchema = z
  .string()
  .trim()
  .max(32, 'Phone number is too long')
  .refine(
    (value) => value === '' || /^[+\d][\d\s\-()]{4,31}$/.test(value),
    'Phone number has an invalid format',
  );

const emptyBodySchema = z.object({}).strict();

const locationBodySchema = z
  .object({
    latitude: latitudeSchema,
    longitude: longitudeSchema,
    accuracy_m: accuracySchema.optional(),
    label: z.string().trim().max(80, 'label must be at most 80 characters').optional(),
    is_shared: z.boolean({ error: 'is_shared must be a boolean' }).optional(),
  })
  .strict();

const sosBodySchema = z
  .object({
    latitude: latitudeSchema.optional(),
    longitude: longitudeSchema.optional(),
    accuracy_m: accuracySchema.optional(),
    note: z.string().trim().max(280, 'note must be at most 280 characters').optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.latitude === undefined) !== (value.longitude === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'latitude and longitude must be supplied together',
        path: ['latitude'],
      });
    }
  });

const roleUpdateSchema = z
  .object({
    role: z.enum(['citizen', 'admin'], { error: 'role must be citizen or admin' }),
  })
  .strict();

const profileUpdateSchema = z
  .object({
    full_name: z.string().trim().max(120, 'full_name must be at most 120 characters').optional(),
    phone: phoneSchema.optional(),
    blood_group: z
      .enum(['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'], {
        error: 'blood_group is not valid',
      })
      .optional(),
    emergency_name: z
      .string()
      .trim()
      .max(120, 'emergency_name must be at most 120 characters')
      .optional(),
    emergency_phone: phoneSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one profile field is required',
  });

const auditQuerySchema = z
  .object({
    limit: z.coerce
      .number({ error: 'limit must be an integer between 1 and 100' })
      .int('limit must be an integer between 1 and 100')
      .min(1, 'limit must be an integer between 1 and 100')
      .max(100, 'limit must be an integer between 1 and 100')
      .default(50),
    offset: z.coerce
      .number({ error: 'offset must be an integer between 0 and 100000' })
      .int('offset must be an integer between 0 and 100000')
      .min(0, 'offset must be an integer between 0 and 100000')
      .max(100000, 'offset must be an integer between 0 and 100000')
      .default(0),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9_.]{1,63}$/, 'action filter is not valid')
      .optional(),
    status: z.enum(['success', 'failure', 'denied'], { error: 'status filter is not valid' }).optional(),
    user_id: uuidSchema.optional(),
  })
  .strict();

const PRIVILEGE_FIELDS = new Set([
  'role',
  'roles',
  'is_admin',
  'is_owner',
  'admin',
  'privileges',
  'permissions',
  'user_metadata',
  'app_metadata',
]);

/**
 * Rejects privilege fields on self-service profile updates with HTTP 403
 * so a self-promotion attempt is denied, never silently ignored.
 */
function assertNoPrivilegeFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  for (const key of Object.keys(body)) {
    if (PRIVILEGE_FIELDS.has(key.toLowerCase())) {
      throw new AppError(
        403,
        'ROLE_CHANGE_FORBIDDEN',
        'You cannot change your own role or privileges',
      );
    }
  }
}

function formatZodIssues(issues) {
  return (issues || []).map((issue) => ({
    field: Array.isArray(issue.path) && issue.path.length ? issue.path.join('.') : 'body',
    message: issue.message || 'Invalid value',
  }));
}

function parseWithSchema(schema, value) {
  const result = schema.safeParse(value === undefined ? {} : value);
  if (!result.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Validation failed',
      formatZodIssues(result.error.issues),
    );
  }
  return result.data;
}

module.exports = {
  uuidSchema,
  emptyBodySchema,
  locationBodySchema,
  sosBodySchema,
  roleUpdateSchema,
  profileUpdateSchema,
  auditQuerySchema,
  assertNoPrivilegeFields,
  parseWithSchema,
};
