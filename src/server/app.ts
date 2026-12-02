import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  APPOINTMENT_TRANSITIONS,
  ENCOUNTER_TRANSITIONS,
  INVOICE_TRANSITIONS,
  LAB_ORDER_TRANSITIONS,
  LAB_TEST_CATALOG,
  PRESCRIPTION_TRANSITIONS,
  adminClaimSchema,
  createAppointmentSchema,
  createDiagnosisSchema,
  createInvoiceSchema,
  createLabOrderSchema,
  createPatientSchema,
  createPrescriptionSchema,
  loginSchema,
  payInvoiceSchema,
  registerPatientSchema,
  submitLabResultSchema,
  transitionStatusSchema,
  updateConsentSchema,
  updateEncounterSchema,
  type AppointmentStatus,
  type EncounterStatus,
  type InvoiceStatus,
  type LabOrderStatus,
  type PrescriptionStatus,
  type UserRole,
} from '../shared/types.ts';
import { createDatabase } from './db.ts';
import { buildOpenApiSpec, buildPostmanCollection } from './openapi.ts';
import { runPythonAnalytics } from './pythonBridge.ts';
import {
  checkPatientConsent,
  createAuthMiddleware,
  hasClinicalRelationship,
  hashPassword,
  requireRoles,
  sendError,
  signSessionToken,
  verifyPassword,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';

export function createApp(providedDb?: DatabaseSync) {
  const db = providedDb || createDatabase();
  const app = express();
  const startedAt = Date.now();
  let totalRequests = 0;

  app.use(express.json({ limit: '1mb' }));

  // Request correlation ID & structured non-PHI request telemetry
  app.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    totalRequests += 1;
    const reqId = (req.headers['x-request-id'] as string) || `req-${crypto.randomUUID().slice(0, 8)}`;
    req.requestId = reqId;
    res.setHeader('X-Request-Id', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const requireAuth = createAuthMiddleware(db);

  // Helper to issue revocable session token
  function issueSession(user: {
    id: number;
    email: string;
    full_name: string;
    role: UserRole;
    department_id: number | null;
  }) {
    const jti = crypto.randomUUID();
    const expiresAtMs = Date.now() + 12 * 3600_000;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    db.prepare('INSERT INTO sessions (jti, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
      jti,
      user.id,
      expiresAtIso,
      new Date().toISOString(),
    );

    const providerRow = db.prepare('SELECT id FROM providers WHERE user_id = ?').get(user.id) as
      | { id: number }
      | undefined;
    const patientRow = db.prepare('SELECT id FROM patients WHERE user_id = ?').get(user.id) as
      | { id: number }
      | undefined;

    const token = signSessionToken({
      jti,
      sub: user.id,
      role: user.role,
      exp: expiresAtMs,
    });

    return {
      token,
      expiresAt: expiresAtIso,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        departmentId: user.department_id,
        providerId: providerRow?.id ?? null,
        patientId: patientRow?.id ?? null,
      },
    };
  }

  // Health & Readiness
  const healthHandler = (_req: AuthedRequest, res: Response) => {
    try {
      const check = db.prepare('SELECT 1 AS ok').get() as { ok: number };
      const activeSessions = (
        db.prepare("SELECT COUNT(*) AS cnt FROM sessions WHERE revoked_at IS NULL AND expires_at > ?").get(
          new Date().toISOString(),
        ) as { cnt: number }
      ).cnt;
      res.json({
        status: check.ok === 1 ? 'healthy' : 'degraded',
        service: 'medicore-api',
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        activeSessions,
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  };
  app.get('/api/health', healthHandler);
  app.get('/api/v1/health', healthHandler);

  // OpenAPI & Postman docs
  app.get('/api/v1/openapi.json', (req, res) => {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    res.json(buildOpenApiSpec(baseUrl));
  });
  app.get('/api/v1/postman-collection.json', (req, res) => {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    res.json(buildPostmanCollection(baseUrl));
  });

  // Auth Bootstrap Status & Synthetic Persona Listing (public metadata only, zero secrets)
  app.get('/api/v1/auth/bootstrap-status', (_req, res) => {
    const adminRow = db.prepare("SELECT id, email, full_name FROM users WHERE role = 'admin' LIMIT 1").get() as
      | { id: number; email: string; full_name: string }
      | undefined;
    const demoEnabled = process.env.MEDICORE_ENABLE_DEMO_PERSONAS !== 'false';
    const personas = demoEnabled
      ? (db
          .prepare(
            "SELECT id, email, full_name, role, department_id FROM users WHERE is_synthetic_demo = 1 AND role != 'admin' AND is_active = 1 ORDER BY id",
          )
          .all() as Array<{
          id: number;
          email: string;
          full_name: string;
          role: UserRole;
          department_id: number | null;
        }>)
      : [];

    res.json({
      adminClaimed: Boolean(adminRow),
      envAdminConfigured: Boolean(process.env.MEDICORE_ADMIN_PASSWORD?.trim()),
      demoPersonasEnabled: demoEnabled,
      demoPersonas: personas.map((p) => ({
        id: p.id,
        email: p.email,
        fullName: p.full_name,
        role: p.role,
      })),
    });
  });

  // One-time Hospital Admin Claim (locks automatically once claimed or env var configured)
  app.post('/api/v1/auth/claim-admin', (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    if (process.env.MEDICORE_ADMIN_PASSWORD?.trim()) {
      return sendError(
        res,
        409,
        'ADMIN_ALREADY_CONFIGURED',
        'Administrator credentials are managed via server environment configuration',
        requestId,
      );
    }

    const parsed = adminClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid administrator setup input', requestId, parsed.error.flatten());
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
      if (existingAdmin) {
        db.exec('ROLLBACK');
        return sendError(res, 409, 'ADMIN_ALREADY_CLAIMED', 'Hospital administrator account has already been initialized', requestId);
      }
      const { hash, salt } = hashPassword(parsed.data.password);
      const inserted = db
        .prepare(`
          INSERT INTO users (email, full_name, role, password_hash, salt, department_id, is_active, is_synthetic_demo, created_at)
          VALUES (?, ?, 'admin', ?, ?, NULL, 1, 0, ?)
        `)
        .run(parsed.data.email.toLowerCase(), parsed.data.fullName, hash, salt, new Date().toISOString());
      const userId = Number(inserted.lastInsertRowid);
      const userRow = db
        .prepare('SELECT id, email, full_name, role, department_id FROM users WHERE id = ?')
        .get(userId) as { id: number; email: string; full_name: string; role: UserRole; department_id: number | null };

      writeAuditLog(db, {
        requestId,
        actorUserId: userId,
        actorRole: 'admin',
        action: 'CLAIM_ADMIN_ACCOUNT',
        resourceType: 'user',
        resourceId: String(userId),
        outcome: 'ALLOWED',
      });
      db.exec('COMMIT');

      const session = issueSession(userRow);
      return res.status(201).json(session);
    } catch (err) {
      db.exec('ROLLBACK');
      if ((err as Error).message.includes('UNIQUE')) {
        return sendError(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists', requestId);
      }
      return sendError(res, 500, 'INTERNAL_ERROR', 'Unable to initialize administrator account', requestId);
    }
  });

  // Standard Email + Password Login
  app.post('/api/v1/auth/login', (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid email and password are required', requestId);
    }

    const userRow = db
      .prepare(
        'SELECT id, email, full_name, role, password_hash, salt, department_id, is_active, is_synthetic_demo FROM users WHERE email = ?',
      )
      .get(parsed.data.email.toLowerCase()) as
      | {
          id: number;
          email: string;
          full_name: string;
          role: UserRole;
          password_hash: string;
          salt: string;
          department_id: number | null;
          is_active: number;
          is_synthetic_demo: number;
        }
      | undefined;

    if (!userRow || !userRow.is_active || userRow.password_hash === 'SYNTHETIC_DEMO_ONLY') {
      writeAuditLog(db, {
        requestId,
        actorUserId: userRow?.id ?? null,
        actorRole: userRow?.role ?? 'anonymous',
        action: 'LOGIN_ATTEMPT',
        resourceType: 'session',
        resourceId: parsed.data.email.toLowerCase(),
        outcome: 'DENIED',
        details: { reason: 'invalid_credentials_or_demo_only' },
      });
      return sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password', requestId);
    }

    const valid = verifyPassword(parsed.data.password, userRow.password_hash, userRow.salt);
    if (!valid) {
      writeAuditLog(db, {
        requestId,
        actorUserId: userRow.id,
        actorRole: userRow.role,
        action: 'LOGIN_ATTEMPT',
        resourceType: 'session',
        resourceId: String(userRow.id),
        outcome: 'DENIED',
        details: { reason: 'password_mismatch' },
      });
      return sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password', requestId);
    }

    const session = issueSession(userRow);
    writeAuditLog(db, {
      requestId,
      actorUserId: userRow.id,
      actorRole: userRow.role,
      action: 'LOGIN_SUCCESS',
      resourceType: 'session',
      resourceId: String(userRow.id),
      outcome: 'ALLOWED',
    });
    return res.json(session);
  });

  // Synthetic Evaluation Persona Session (strictly non-admin synthetic accounts only)
  app.post('/api/v1/auth/demo-login', (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    if (process.env.MEDICORE_ENABLE_DEMO_PERSONAS === 'false') {
      return sendError(res, 403, 'DEMO_DISABLED', 'Synthetic persona switcher is disabled', requestId);
    }
    const userId = Number(req.body?.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid synthetic userId is required', requestId);
    }
    const userRow = db
      .prepare(
        "SELECT id, email, full_name, role, department_id, is_active, is_synthetic_demo FROM users WHERE id = ? AND is_synthetic_demo = 1 AND role != 'admin'",
      )
      .get(userId) as
      | {
          id: number;
          email: string;
          full_name: string;
          role: UserRole;
          department_id: number | null;
          is_active: number;
          is_synthetic_demo: number;
        }
      | undefined;

    if (!userRow || !userRow.is_active) {
      return sendError(res, 404, 'PERSONA_NOT_FOUND', 'Synthetic persona not found', requestId);
    }

    const session = issueSession(userRow);
    writeAuditLog(db, {
      requestId,
      actorUserId: userRow.id,
      actorRole: userRow.role,
      action: 'DEMO_PERSONA_SESSION',
      resourceType: 'session',
      resourceId: String(userRow.id),
      outcome: 'ALLOWED',
    });
    return res.json(session);
  });

  // Patient Self-Registration (transactional user + patient + consents)
  app.post('/api/v1/auth/register', (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const parsed = registerPatientSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid registration details', requestId, parsed.error.flatten());
    }
    const d = parsed.data;
    const { hash, salt } = hashPassword(d.password);
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const userInsert = db
        .prepare(`
          INSERT INTO users (email, full_name, role, password_hash, salt, department_id, is_active, is_synthetic_demo, created_at)
          VALUES (?, ?, 'patient', ?, ?, NULL, 1, 0, ?)
        `)
        .run(d.email.toLowerCase(), d.fullName, hash, salt, nowIso);
      const userId = Number(userInsert.lastInsertRowid);

      const mrn = `MC-2026-${String(1000 + userId).padStart(4, '0')}`;
      const patInsert = db
        .prepare(`
          INSERT INTO patients (user_id, mrn, full_name, dob, gender, phone, email, address, blood_group, allergies, emergency_contact, primary_provider_id, timezone, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `)
        .run(
          userId,
          mrn,
          d.fullName,
          d.dob,
          d.gender,
          d.phone,
          d.email.toLowerCase(),
          d.address,
          d.bloodGroup,
          d.allergies,
          d.emergencyContact,
          d.timezone,
          nowIso,
        );
      const patientId = Number(patInsert.lastInsertRowid);

      const insertConsent = db.prepare(`
        INSERT INTO consents (patient_id, scope, granted, updated_by_user_id, reason, updated_at)
        VALUES (?, ?, 1, ?, 'Self-registration initial consent', ?)
      `);
      for (const scope of ['clinical_care', 'lab_sharing', 'fhir_exchange', 'synthetic_analytics']) {
        insertConsent.run(patientId, scope, userId, nowIso);
      }

      writeAuditLog(db, {
        requestId,
        actorUserId: userId,
        actorRole: 'patient',
        action: 'REGISTER_PATIENT',
        resourceType: 'patient',
        resourceId: String(patientId),
        outcome: 'ALLOWED',
        details: { mrn },
      });

      db.exec('COMMIT');

      const userRow = db
        .prepare('SELECT id, email, full_name, role, department_id FROM users WHERE id = ?')
        .get(userId) as { id: number; email: string; full_name: string; role: UserRole; department_id: number | null };

      return res.status(201).json(issueSession(userRow));
    } catch (err) {
      db.exec('ROLLBACK');
      if ((err as Error).message.includes('UNIQUE')) {
        return sendError(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists', requestId);
      }
      return sendError(res, 500, 'INTERNAL_ERROR', 'Unable to register patient account', requestId);
    }
  });

  app.post('/api/v1/auth/logout', requireAuth, (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    if (req.tokenJti) {
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE jti = ?').run(new Date().toISOString(), req.tokenJti);
    }
    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'LOGOUT_REVOKE_SESSION',
      resourceType: 'session',
      resourceId: req.tokenJti || 'unknown',
      outcome: 'ALLOWED',
    });
    res.json({ revoked: true });
  });

  app.get('/api/v1/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user });
  });

  // Departments & Providers
  app.get('/api/v1/departments', requireAuth, (_req: AuthedRequest, res: Response) => {
    const rows = db.prepare('SELECT id, code, name, floor, phone_ext FROM departments ORDER BY id').all();
    res.json({ departments: rows });
  });

  app.get('/api/v1/providers', requireAuth, (_req: AuthedRequest, res: Response) => {
    const providers = db
      .prepare(`
        SELECT p.id, p.user_id, u.full_name, u.email, p.department_id, d.name AS department_name, d.code AS department_code,
               p.specialty, p.license_no, p.timezone, p.slot_minutes
        FROM providers p
        JOIN users u ON u.id = p.user_id
        JOIN departments d ON d.id = p.department_id
        WHERE u.is_active = 1
        ORDER BY p.id
      `)
      .all() as Array<Record<string, unknown>>;

    const schedules = db
      .prepare('SELECT provider_id, day_of_week, start_time, end_time, is_active FROM provider_schedules WHERE is_active = 1')
      .all() as Array<{ provider_id: number; day_of_week: number; start_time: string; end_time: string; is_active: number }>;

    const byProv = new Map<number, typeof schedules>();
    for (const s of schedules) {
      const list = byProv.get(s.provider_id) || [];
      list.push(s);
      byProv.set(s.provider_id, list);
    }

    res.json({
      providers: providers.map((pr) => ({
        ...pr,
        schedules: byProv.get(Number(pr.id)) || [],
      })),
    });
  });

  // Admin Users Directory
  app.get('/api/v1/users', requireAuth, requireRoles(db, ['admin']), (_req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(`
        SELECT u.id, u.email, u.full_name, u.role, u.department_id, d.name AS department_name,
               u.is_active, u.is_synthetic_demo, u.created_at
        FROM users u
        LEFT JOIN departments d ON d.id = u.department_id
        ORDER BY u.id
      `)
      .all();
    res.json({ users: rows });
  });

  app.patch('/api/v1/users/:id/status', requireAuth, requireRoles(db, ['admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const targetId = Number(req.params.id);
    const isActive = Boolean(req.body?.isActive);
    if (targetId === req.user!.id && !isActive) {
      return sendError(res, 400, 'CANNOT_DEACTIVATE_SELF', 'Administrator cannot deactivate their own active account', requestId);
    }
    const result = db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, targetId);
    if (result.changes === 0) {
      return sendError(res, 404, 'USER_NOT_FOUND', 'User not found', requestId);
    }
    if (!isActive) {
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
        new Date().toISOString(),
        targetId,
      );
    }
    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
      resourceType: 'user',
      resourceId: String(targetId),
      outcome: 'ALLOWED',
    });
    res.json({ id: targetId, isActive });
  });

  // Patients (Paginated, role-filtered, IDOR protected)
  app.get('/api/v1/patients', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const search = String(req.query.search || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
    const offset = (page - 1) * limit;

    const clinicalFieldsAllowed = ['patient', 'doctor', 'nurse', 'admin'].includes(user.role);

    if (user.role === 'patient') {
      const rows = db
        .prepare(`
          SELECT p.*, u.full_name AS primary_provider_name
          FROM patients p
          LEFT JOIN providers pr ON pr.id = p.primary_provider_id
          LEFT JOIN users u ON u.id = pr.user_id
          WHERE p.id = ?
        `)
        .all(user.patientId ?? -1);
      return res.json({ patients: rows, page: 1, total: rows.length });
    }

    const params: (string | number)[] = [];
    let whereSql = 'WHERE 1=1';
    if (search) {
      whereSql += ' AND (p.full_name LIKE ? OR p.mrn LIKE ? OR p.email LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like);
    }

    const total = (db.prepare(`SELECT COUNT(*) AS cnt FROM patients p ${whereSql}`).get(...params) as { cnt: number }).cnt;
    const rows = db
      .prepare(`
        SELECT p.id, p.mrn, p.full_name, p.dob, p.gender, p.phone, p.email, p.address,
               p.emergency_contact, p.primary_provider_id, p.timezone, p.created_at,
               ${clinicalFieldsAllowed ? 'p.blood_group, p.allergies,' : ''}
               u.full_name AS primary_provider_name
        FROM patients p
        LEFT JOIN providers pr ON pr.id = p.primary_provider_id
        LEFT JOIN users u ON u.id = pr.user_id
        ${whereSql}
        ORDER BY p.id DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params, limit, offset);

    res.json({ patients: rows, page, total });
  });

  app.get('/api/v1/patients/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const user = req.user!;
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return sendError(res, 400, 'INVALID_ID', 'Invalid patient ID', requestId);
    }

    if (user.role === 'patient' && user.patientId !== patientId) {
      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'READ_PATIENT_RECORD',
        resourceType: 'patient',
        resourceId: String(patientId),
        outcome: 'DENIED',
        details: { reason: 'cross_patient_idor_blocked' },
      });
      return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'You may only access your own patient record', requestId);
    }

    const clinicalFieldsAllowed = ['patient', 'doctor', 'nurse', 'admin'].includes(user.role);
    const patient = db
      .prepare(`
        SELECT p.id, p.mrn, p.full_name, p.dob, p.gender, p.phone, p.email, p.address,
               p.emergency_contact, p.primary_provider_id, p.timezone, p.created_at,
               ${clinicalFieldsAllowed ? 'p.blood_group, p.allergies,' : ''}
               u.full_name AS primary_provider_name
        FROM patients p
        LEFT JOIN providers pr ON pr.id = p.primary_provider_id
        LEFT JOIN users u ON u.id = pr.user_id
        WHERE p.id = ?
      `)
      .get(patientId);

    if (!patient) {
      return sendError(res, 404, 'PATIENT_NOT_FOUND', 'Patient record not found', requestId);
    }
    return res.json({ patient });
  });

  app.post('/api/v1/patients', requireAuth, requireRoles(db, ['receptionist', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const parsed = createPatientSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid patient registration payload', requestId, parsed.error.flatten());
    }

    const d = parsed.data;
    const nowIso = new Date().toISOString();
    const randomSuffix = String(crypto.randomInt(2000, 9999));
    const mrn = `MC-2026-${randomSuffix}`;

    db.exec('BEGIN IMMEDIATE');
    try {
      const inserted = db
        .prepare(`
          INSERT INTO patients (mrn, full_name, dob, gender, phone, email, address, blood_group, allergies, emergency_contact, primary_provider_id, timezone, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          mrn,
          d.fullName,
          d.dob,
          d.gender,
          d.phone,
          d.email.toLowerCase(),
          d.address,
          d.bloodGroup,
          d.allergies,
          d.emergencyContact,
          d.primaryProviderId ?? 1,
          d.timezone,
          nowIso,
        );
      const patientId = Number(inserted.lastInsertRowid);

      const insertConsent = db.prepare(`
        INSERT INTO consents (patient_id, scope, granted, updated_by_user_id, reason, updated_at)
        VALUES (?, ?, 1, ?, 'Standard hospital intake consent', ?)
      `);
      for (const scope of ['clinical_care', 'lab_sharing', 'fhir_exchange', 'synthetic_analytics']) {
        insertConsent.run(patientId, scope, req.user!.id, nowIso);
      }

      writeAuditLog(db, {
        requestId,
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'CREATE_PATIENT',
        resourceType: 'patient',
        resourceId: String(patientId),
        outcome: 'ALLOWED',
        details: { mrn },
      });
      db.exec('COMMIT');

      const created = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId);
      return res.status(201).json({ patient: created });
    } catch (err) {
      db.exec('ROLLBACK');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to register patient', requestId);
    }
  });

  // Consents
  app.get('/api/v1/consents/:patientId', requireAuth, (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const user = req.user!;
    const patientId = Number(req.params.patientId);
    if (user.role === 'patient' && user.patientId !== patientId) {
      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'READ_CONSENT',
        resourceType: 'consent',
        resourceId: String(patientId),
        outcome: 'DENIED',
        details: { reason: 'cross_patient_idor_blocked' },
      });
      return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'Cannot access another patient consent settings', requestId);
    }

    const consents = db.prepare('SELECT * FROM consents WHERE patient_id = ? ORDER BY scope').all(patientId);
    const history = db
      .prepare('SELECT * FROM consent_history WHERE patient_id = ? ORDER BY changed_at DESC LIMIT 20')
      .all(patientId);
    res.json({ consents, history });
  });

  app.put('/api/v1/consents/:patientId', requireAuth, (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const user = req.user!;
    const patientId = Number(req.params.patientId);
    if (user.role === 'patient' && user.patientId !== patientId) {
      return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'Cannot modify another patient consent', requestId);
    }
    if (!['patient', 'admin', 'receptionist'].includes(user.role)) {
      return sendError(res, 403, 'FORBIDDEN_ROLE', 'Role cannot modify patient consent preferences', requestId);
    }

    const parsed = updateConsentSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid consent update payload', requestId, parsed.error.flatten());
    }

    const nowIso = new Date().toISOString();
    const { scope, granted, reason } = parsed.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO consents (patient_id, scope, granted, updated_by_user_id, reason, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(patient_id, scope) DO UPDATE SET
          granted = excluded.granted,
          updated_by_user_id = excluded.updated_by_user_id,
          reason = excluded.reason,
          updated_at = excluded.updated_at
      `).run(patientId, scope, granted ? 1 : 0, user.id, reason, nowIso);

      db.prepare(`
        INSERT INTO consent_history (patient_id, scope, granted, reason, changed_by_user_id, changed_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(patientId, scope, granted ? 1 : 0, reason, user.id, nowIso);

      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: granted ? 'GRANT_CONSENT' : 'REVOKE_CONSENT',
        resourceType: 'consent',
        resourceId: `${patientId}:${scope}`,
        outcome: 'ALLOWED',
        details: { scope, granted },
      });
      db.exec('COMMIT');

      const consents = db.prepare('SELECT * FROM consents WHERE patient_id = ? ORDER BY scope').all(patientId);
      res.json({ consents });
    } catch {
      db.exec('ROLLBACK');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update consent', requestId);
    }
  });

  // Appointments & Workflow Engine
  app.get('/api/v1/appointments', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const statusFilter = String(req.query.status || '').trim();
    const params: (string | number)[] = [];
    let whereSql = 'WHERE 1=1';

    if (user.role === 'patient') {
      whereSql += ' AND a.patient_id = ?';
      params.push(user.patientId ?? -1);
    } else if (user.role === 'doctor' && user.providerId) {
      whereSql += ' AND a.provider_id = ?';
      params.push(user.providerId);
    }

    if (statusFilter) {
      whereSql += ' AND a.status = ?';
      params.push(statusFilter);
    }

    const appointments = db
      .prepare(`
        SELECT a.*, p.full_name AS patient_name, p.mrn AS patient_mrn,
               u.full_name AS provider_name, pr.specialty AS provider_specialty,
               d.name AS department_name
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id
        JOIN providers pr ON pr.id = a.provider_id
        JOIN users u ON u.id = pr.user_id
        JOIN departments d ON d.id = a.department_id
        ${whereSql}
        ORDER BY a.start_utc DESC
      `)
      .all(...params);

    res.json({ appointments });
  });

  app.post(
    '/api/v1/appointments',
    requireAuth,
    requireRoles(db, ['patient', 'receptionist', 'doctor', 'admin']),
    (req: AuthedRequest, res: Response) => {
      const requestId = req.requestId || 'unknown';
      const user = req.user!;
      const parsed = createAppointmentSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid appointment payload', requestId, parsed.error.flatten());
      }

      const d = parsed.data;
      if (user.role === 'patient' && user.patientId !== d.patientId) {
        writeAuditLog(db, {
          requestId,
          actorUserId: user.id,
          actorRole: user.role,
          action: 'BOOK_APPOINTMENT',
          resourceType: 'patient',
          resourceId: String(d.patientId),
          outcome: 'DENIED',
          details: { reason: 'cross_patient_booking_blocked' },
        });
        return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'Patients can only book appointments for themselves', requestId);
      }

      const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
      if (idempotencyKey) {
        const cached = db
          .prepare('SELECT response_status, response_body FROM idempotency_keys WHERE key = ? AND actor_user_id = ? AND endpoint = ?')
          .get(idempotencyKey, user.id, 'POST:/api/v1/appointments') as
          | { response_status: number; response_body: string }
          | undefined;
        if (cached) {
          return res.status(cached.response_status).json(JSON.parse(cached.response_body));
        }
      }

      const startDate = new Date(d.startUtc);
      const endDate = new Date(startDate.getTime() + d.durationMinutes * 60_000);
      const startIso = startDate.toISOString();
      const endIso = endDate.toISOString();
      const nowIso = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE');
      try {
        const patient = db.prepare('SELECT id, full_name, email FROM patients WHERE id = ?').get(d.patientId) as
          | { id: number; full_name: string; email: string }
          | undefined;
        const provider = db.prepare('SELECT id, department_id FROM providers WHERE id = ?').get(d.providerId) as
          | { id: number; department_id: number }
          | undefined;

        if (!patient || !provider) {
          db.exec('ROLLBACK');
          return sendError(res, 404, 'RESOURCE_NOT_FOUND', 'Patient or provider not found', requestId);
        }

        // Check overlapping active appointments for this provider
        const conflict = db
          .prepare(`
            SELECT id, start_utc, end_utc FROM appointments
            WHERE provider_id = ?
              AND status IN ('scheduled','checked_in','in_progress')
              AND ? < end_utc
              AND ? > start_utc
            LIMIT 1
          `)
          .get(d.providerId, startIso, endIso) as { id: number; start_utc: string; end_utc: string } | undefined;

        if (conflict) {
          if (d.addToWaitlistOnConflict) {
            const waitRes = db
              .prepare(`
                INSERT INTO waiting_list (patient_id, department_id, provider_id, preferred_date, priority, notes, status, created_at)
                VALUES (?, ?, ?, ?, 'standard', ?, 'waiting', ?)
              `)
              .run(d.patientId, provider.department_id, d.providerId, startIso.slice(0, 10), d.reason, nowIso);
            writeAuditLog(db, {
              requestId,
              actorUserId: user.id,
              actorRole: user.role,
              action: 'ADD_TO_WAITLIST',
              resourceType: 'waiting_list',
              resourceId: String(waitRes.lastInsertRowid),
              outcome: 'ALLOWED',
              details: { conflictingAppointmentId: conflict.id },
            });
            db.exec('COMMIT');
            return res.status(202).json({
              waitlisted: true,
              waitingListId: Number(waitRes.lastInsertRowid),
              message: 'Requested slot overlaps an existing booking; patient added to provider waiting list.',
            });
          }

          writeAuditLog(db, {
            requestId,
            actorUserId: user.id,
            actorRole: user.role,
            action: 'BOOK_APPOINTMENT_CONFLICT',
            resourceType: 'provider',
            resourceId: String(d.providerId),
            outcome: 'DENIED',
            details: { conflictingAppointmentId: conflict.id },
          });
          db.exec('COMMIT');
          return sendError(
            res,
            409,
            'APPOINTMENT_CONFLICT',
            `Provider already has an overlapping appointment (${conflict.start_utc} to ${conflict.end_utc}).`,
            requestId,
            { conflictingAppointmentId: conflict.id },
          );
        }

        const inserted = db
          .prepare(`
            INSERT INTO appointments (patient_id, provider_id, department_id, start_utc, end_utc, timezone, status, reason, created_by_user_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)
          `)
          .run(d.patientId, d.providerId, provider.department_id, startIso, endIso, d.timezone, d.reason, user.id, nowIso, nowIso);
        const apptId = Number(inserted.lastInsertRowid);

        // Queue sandbox email notification
        db.prepare(`
          INSERT INTO notifications (patient_id, channel, recipient_addr, subject, body, status, attempts, created_at, sent_at)
          VALUES (?, 'email', ?, ?, ?, 'sent', 1, ?, ?)
        `).run(
          patient.id,
          patient.email,
          `Appointment Confirmed (#${apptId})`,
          `Synthetic confirmation: Your appointment is scheduled for ${startIso} (${d.timezone}).`,
          nowIso,
          nowIso,
        );

        writeAuditLog(db, {
          requestId,
          actorUserId: user.id,
          actorRole: user.role,
          action: 'CREATE_APPOINTMENT',
          resourceType: 'appointment',
          resourceId: String(apptId),
          outcome: 'ALLOWED',
          details: { providerId: d.providerId, patientId: d.patientId },
        });

        const created = db
          .prepare(`
            SELECT a.*, p.full_name AS patient_name, p.mrn AS patient_mrn,
                   u.full_name AS provider_name, d.name AS department_name
            FROM appointments a
            JOIN patients p ON p.id = a.patient_id
            JOIN providers pr ON pr.id = a.provider_id
            JOIN users u ON u.id = pr.user_id
            JOIN departments d ON d.id = a.department_id
            WHERE a.id = ?
          `)
          .get(apptId);

        const body = { appointment: created };
        if (idempotencyKey) {
          db.prepare(`
            INSERT INTO idempotency_keys (key, actor_user_id, endpoint, response_status, response_body, created_at)
            VALUES (?, ?, ?, 201, ?, ?)
          `).run(idempotencyKey, user.id, 'POST:/api/v1/appointments', JSON.stringify(body), nowIso);
        }

        db.exec('COMMIT');
        return res.status(201).json(body);
      } catch (err) {
        db.exec('ROLLBACK');
        if ((err as Error).message.includes('APPOINTMENT_CONFLICT')) {
          return sendError(res, 409, 'APPOINTMENT_CONFLICT', 'Provider has an overlapping active appointment', requestId);
        }
        return sendError(res, 500, 'INTERNAL_ERROR', 'Unable to book appointment', requestId);
      }
    },
  );

  app.patch('/api/v1/appointments/:id/status', requireAuth, (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const user = req.user!;
    const apptId = Number(req.params.id);
    const parsed = transitionStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid status transition input', requestId);
    }

    const nextStatus = parsed.data.status as AppointmentStatus;
    const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(apptId) as
      | { id: number; patient_id: number; provider_id: number; department_id: number; status: AppointmentStatus; start_utc: string }
      | undefined;

    if (!appt) {
      return sendError(res, 404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found', requestId);
    }

    if (user.role === 'patient') {
      if (user.patientId !== appt.patient_id || nextStatus !== 'cancelled') {
        return sendError(res, 403, 'FORBIDDEN', 'Patients can only cancel their own appointments', requestId);
      }
    } else if (!['receptionist', 'doctor', 'nurse', 'admin'].includes(user.role)) {
      return sendError(res, 403, 'FORBIDDEN_ROLE', 'Role cannot update appointment workflow state', requestId);
    }

    const allowedNext = APPOINTMENT_TRANSITIONS[appt.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      return sendError(
        res,
        422,
        'INVALID_STATE_TRANSITION',
        `Cannot transition appointment from '${appt.status}' to '${nextStatus}'`,
        requestId,
      );
    }

    const nowIso = new Date().toISOString();
    const checkedInAt = nextStatus === 'checked_in' ? nowIso : undefined;
    const cancelledReason = nextStatus === 'cancelled' ? parsed.data.reason || 'Cancelled via workflow' : undefined;

    db.prepare(`
      UPDATE appointments
      SET status = ?,
          checked_in_at = COALESCE(?, checked_in_at),
          cancelled_reason = COALESCE(?, cancelled_reason),
          updated_at = ?
      WHERE id = ?
    `).run(nextStatus, checkedInAt ?? null, cancelledReason ?? null, nowIso, apptId);

    writeAuditLog(db, {
      requestId,
      actorUserId: user.id,
      actorRole: user.role,
      action: `APPOINTMENT_${nextStatus.toUpperCase()}`,
      resourceType: 'appointment',
      resourceId: String(apptId),
      outcome: 'ALLOWED',
    });

    let waitlistMatches: unknown[] = [];
    if (nextStatus === 'cancelled') {
      waitlistMatches = db
        .prepare(`
          SELECT w.*, p.full_name AS patient_name, p.mrn
          FROM waiting_list w
          JOIN patients p ON p.id = w.patient_id
          WHERE w.status = 'waiting' AND (w.provider_id = ? OR w.department_id = ?)
          ORDER BY CASE WHEN w.priority = 'urgent' THEN 0 ELSE 1 END, w.created_at ASC
        `)
        .all(appt.provider_id, appt.department_id);
    }

    const updated = db.prepare('SELECT * FROM appointments WHERE id = ?').get(apptId);
    res.json({ appointment: updated, waitlistMatches });
  });

  app.get('/api/v1/waitlist', requireAuth, requireRoles(db, ['receptionist', 'doctor', 'nurse', 'admin']), (_req, res) => {
    const rows = db
      .prepare(`
        SELECT w.*, p.full_name AS patient_name, p.mrn, d.name AS department_name, u.full_name AS provider_name
        FROM waiting_list w
        JOIN patients p ON p.id = w.patient_id
        JOIN departments d ON d.id = w.department_id
        LEFT JOIN providers pr ON pr.id = w.provider_id
        LEFT JOIN users u ON u.id = pr.user_id
        WHERE w.status = 'waiting'
        ORDER BY CASE WHEN w.priority = 'urgent' THEN 0 ELSE 1 END, w.created_at ASC
      `)
      .all();
    res.json({ waitlist: rows });
  });

  app.post('/api/v1/waitlist/:id/promote', requireAuth, requireRoles(db, ['receptionist', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const waitId = Number(req.params.id);
    const entry = db.prepare("SELECT * FROM waiting_list WHERE id = ? AND status = 'waiting'").get(waitId) as
      | { id: number; patient_id: number; provider_id: number | null; department_id: number; notes: string }
      | undefined;
    if (!entry) {
      return sendError(res, 404, 'WAITLIST_NOT_FOUND', 'Waiting list entry not found or already promoted', requestId);
    }

    const providerId = entry.provider_id || 1;
    const startUtc = new Date(Date.now() + 3600_000 * 48);
    // Find next free 30-min slot starting 48h out
    for (let i = 0; i < 16; i += 1) {
      const s = new Date(startUtc.getTime() + i * 30 * 60_000).toISOString();
      const e = new Date(startUtc.getTime() + (i + 1) * 30 * 60_000).toISOString();
      const conflict = db
        .prepare(`
          SELECT 1 FROM appointments
          WHERE provider_id = ? AND status IN ('scheduled','checked_in','in_progress')
            AND ? < end_utc AND ? > start_utc
        `)
        .get(providerId, s, e);
      if (!conflict) {
        const nowIso = new Date().toISOString();
        db.exec('BEGIN IMMEDIATE');
        try {
          const apptRes = db
            .prepare(`
              INSERT INTO appointments (patient_id, provider_id, department_id, start_utc, end_utc, timezone, status, reason, created_by_user_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, 'America/New_York', 'scheduled', ?, ?, ?, ?)
            `)
            .run(entry.patient_id, providerId, entry.department_id, s, e, entry.notes || 'Promoted from waiting list', req.user!.id, nowIso, nowIso);
          db.prepare("UPDATE waiting_list SET status = 'promoted' WHERE id = ?").run(waitId);
          writeAuditLog(db, {
            requestId,
            actorUserId: req.user!.id,
            actorRole: req.user!.role,
            action: 'PROMOTE_WAITLIST',
            resourceType: 'appointment',
            resourceId: String(apptRes.lastInsertRowid),
            outcome: 'ALLOWED',
          });
          db.exec('COMMIT');
          return res.status(201).json({ promoted: true, appointmentId: Number(apptRes.lastInsertRowid), startUtc: s });
        } catch {
          db.exec('ROLLBACK');
          return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to promote waitlist entry', requestId);
        }
      }
    }
    return sendError(res, 409, 'NO_SLOTS_AVAILABLE', 'No open provider slots found in search window', requestId);
  });

  // Encounters & Diagnoses (Least-Privilege RBAC + Consent Enforcement + Relationship Check)
  app.get(
    '/api/v1/encounters',
    requireAuth,
    requireRoles(db, ['patient', 'doctor', 'nurse', 'admin']),
    (req: AuthedRequest, res: Response) => {
      const user = req.user!;
      let rows: Array<Record<string, unknown>> = [];

      if (user.role === 'patient') {
        rows = db
          .prepare(`
            SELECT e.*, p.full_name AS patient_name, p.mrn AS patient_mrn,
                   u.full_name AS provider_name, d.name AS department_name
            FROM encounters e
            JOIN patients p ON p.id = e.patient_id
            JOIN providers pr ON pr.id = e.provider_id
            JOIN users u ON u.id = pr.user_id
            JOIN departments d ON d.id = e.department_id
            WHERE e.patient_id = ?
            ORDER BY e.started_at DESC
          `)
          .all(user.patientId ?? -1) as Array<Record<string, unknown>>;
      } else if (user.role === 'doctor') {
        rows = db
          .prepare(`
            SELECT e.*, p.full_name AS patient_name, p.mrn AS patient_mrn,
                   u.full_name AS provider_name, d.name AS department_name,
                   COALESCE(c.granted, 0) AS clinical_consent_granted
            FROM encounters e
            JOIN patients p ON p.id = e.patient_id
            JOIN providers pr ON pr.id = e.provider_id
            JOIN users u ON u.id = pr.user_id
            JOIN departments d ON d.id = e.department_id
            LEFT JOIN consents c ON c.patient_id = e.patient_id AND c.scope = 'clinical_care'
            WHERE e.provider_id = ? OR p.primary_provider_id = ?
            ORDER BY e.started_at DESC
          `)
          .all(user.providerId ?? -1, user.providerId ?? -1) as Array<Record<string, unknown>>;
      } else {
        rows = db
          .prepare(`
            SELECT e.*, p.full_name AS patient_name, p.mrn AS patient_mrn,
                   u.full_name AS provider_name, d.name AS department_name,
                   COALESCE(c.granted, 0) AS clinical_consent_granted
            FROM encounters e
            JOIN patients p ON p.id = e.patient_id
            JOIN providers pr ON pr.id = e.provider_id
            JOIN users u ON u.id = pr.user_id
            JOIN departments d ON d.id = e.department_id
            LEFT JOIN consents c ON c.patient_id = e.patient_id AND c.scope = 'clinical_care'
            ORDER BY e.started_at DESC
          `)
          .all() as Array<Record<string, unknown>>;
      }

      // Redact clinical notes in list view if patient revoked clinical_care consent
      const sanitized = rows.map((row) => {
        const consentOk = user.role === 'admin' || user.role === 'patient' || Number(row.clinical_consent_granted) === 1;
        return {
          ...row,
          vitals: (() => {
            try {
              return JSON.parse(String(row.vitals_json || '{}'));
            } catch {
              return {};
            }
          })(),
          clinical_notes: consentOk ? row.clinical_notes : '[Redacted — patient clinical_care consent revoked]',
          consentRedacted: !consentOk,
        };
      });

      res.json({ encounters: sanitized });
    },
  );

  app.get(
    '/api/v1/encounters/:id',
    requireAuth,
    requireRoles(db, ['patient', 'doctor', 'nurse', 'admin']),
    (req: AuthedRequest, res: Response) => {
      const requestId = req.requestId || 'unknown';
      const user = req.user!;
      const encId = Number(req.params.id);

      const enc = db
        .prepare(`
          SELECT e.*, p.full_name AS patient_name, p.mrn AS patient_mrn, p.allergies, p.blood_group,
                 u.full_name AS provider_name, d.name AS department_name
          FROM encounters e
          JOIN patients p ON p.id = e.patient_id
          JOIN providers pr ON pr.id = e.provider_id
          JOIN users u ON u.id = pr.user_id
          JOIN departments d ON d.id = e.department_id
          WHERE e.id = ?
        `)
        .get(encId) as Record<string, unknown> | undefined;

      if (!enc) {
        return sendError(res, 404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found', requestId);
      }

      const patientId = Number(enc.patient_id);
      if (user.role === 'patient' && user.patientId !== patientId) {
        writeAuditLog(db, {
          requestId,
          actorUserId: user.id,
          actorRole: user.role,
          action: 'READ_ENCOUNTER',
          resourceType: 'encounter',
          resourceId: String(encId),
          outcome: 'DENIED',
          details: { reason: 'cross_patient_idor_blocked' },
        });
        return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'Cannot view another patient encounter', requestId);
      }

      if (!hasClinicalRelationship(db, user, patientId)) {
        writeAuditLog(db, {
          requestId,
          actorUserId: user.id,
          actorRole: user.role,
          action: 'READ_ENCOUNTER',
          resourceType: 'encounter',
          resourceId: String(encId),
          outcome: 'DENIED',
          details: { reason: 'no_care_relationship' },
        });
        return sendError(res, 403, 'FORBIDDEN_RELATIONSHIP', 'No active care relationship with this patient', requestId);
      }

      if ((user.role === 'doctor' || user.role === 'nurse') && !checkPatientConsent(db, patientId, 'clinical_care')) {
        writeAuditLog(db, {
          requestId,
          actorUserId: user.id,
          actorRole: user.role,
          action: 'READ_CLINICAL_ENCOUNTER',
          resourceType: 'encounter',
          resourceId: String(encId),
          outcome: 'DENIED',
          details: { reason: 'clinical_care_consent_revoked' },
        });
        return sendError(
          res,
          403,
          'CONSENT_REQUIRED',
          'Access denied: patient has revoked clinical_care consent.',
          requestId,
        );
      }

      const diagnoses = db.prepare('SELECT * FROM diagnoses WHERE encounter_id = ? ORDER BY created_at DESC').all(encId);
      const prescriptions = db.prepare('SELECT * FROM prescriptions WHERE encounter_id = ? ORDER BY created_at DESC').all(encId);
      const labOrders = db
        .prepare(`
          SELECT lo.*, lr.result_value, lr.unit AS result_unit, lr.flag, lr.notes AS result_notes, lr.released_at
          FROM lab_orders lo
          LEFT JOIN lab_results lr ON lr.lab_order_id = lo.id
          WHERE lo.encounter_id = ?
          ORDER BY lo.ordered_at DESC
        `)
        .all(encId);

      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'READ_CLINICAL_ENCOUNTER',
        resourceType: 'encounter',
        resourceId: String(encId),
        outcome: 'ALLOWED',
      });

      res.json({
        encounter: {
          ...enc,
          vitals: JSON.parse(String(enc.vitals_json || '{}')),
        },
        diagnoses,
        prescriptions,
        labOrders,
      });
    },
  );

  app.post('/api/v1/encounters', requireAuth, requireRoles(db, ['doctor', 'nurse', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const appointmentId = Number(req.body?.appointmentId);
    const chiefComplaint = String(req.body?.chiefComplaint || '').trim();
    if (!Number.isInteger(appointmentId) || appointmentId <= 0 || chiefComplaint.length < 3) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid appointmentId and chiefComplaint are required', requestId);
    }

    const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(appointmentId) as
      | { id: number; patient_id: number; provider_id: number; department_id: number; status: AppointmentStatus }
      | undefined;
    if (!appt) {
      return sendError(res, 404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found', requestId);
    }
    if (appt.status === 'cancelled' || appt.status === 'no_show') {
      return sendError(res, 422, 'INVALID_APPOINTMENT_STATE', 'Cannot open encounter for cancelled/no-show appointment', requestId);
    }

    const nowIso = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare('SELECT id FROM encounters WHERE appointment_id = ?').get(appointmentId) as { id: number } | undefined;
      if (existing) {
        db.exec('ROLLBACK');
        return sendError(res, 409, 'ENCOUNTER_EXISTS', 'An encounter already exists for this appointment', requestId);
      }

      const encRes = db
        .prepare(`
          INSERT INTO encounters (appointment_id, patient_id, provider_id, department_id, status, chief_complaint, vitals_json, clinical_notes, started_at, updated_at)
          VALUES (?, ?, ?, ?, 'open', ?, ?, '', ?, ?)
        `)
        .run(
          appointmentId,
          appt.patient_id,
          appt.provider_id,
          appt.department_id,
          chiefComplaint,
          JSON.stringify({ bpSystolic: 120, bpDiastolic: 80, heartRateBpm: 72, temperatureC: 36.7, spo2Percent: 98 }),
          nowIso,
          nowIso,
        );

      db.prepare("UPDATE appointments SET status = 'in_progress', updated_at = ? WHERE id = ? AND status IN ('scheduled','checked_in')").run(
        nowIso,
        appointmentId,
      );

      writeAuditLog(db, {
        requestId,
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'OPEN_ENCOUNTER',
        resourceType: 'encounter',
        resourceId: String(encRes.lastInsertRowid),
        outcome: 'ALLOWED',
      });
      db.exec('COMMIT');

      const created = db.prepare('SELECT * FROM encounters WHERE id = ?').get(Number(encRes.lastInsertRowid));
      return res.status(201).json({ encounter: created });
    } catch {
      db.exec('ROLLBACK');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create encounter', requestId);
    }
  });

  app.patch('/api/v1/encounters/:id', requireAuth, requireRoles(db, ['doctor', 'nurse', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const encId = Number(req.params.id);
    const parsed = updateEncounterSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid encounter update input', requestId, parsed.error.flatten());
    }

    const enc = db.prepare('SELECT * FROM encounters WHERE id = ?').get(encId) as
      | { id: number; patient_id: number; appointment_id: number | null; status: EncounterStatus; vitals_json: string }
      | undefined;
    if (!enc) {
      return sendError(res, 404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found', requestId);
    }

    const d = parsed.data;
    if (d.status && d.status !== enc.status) {
      const allowed = ENCOUNTER_TRANSITIONS[enc.status] || [];
      if (!allowed.includes(d.status)) {
        return sendError(res, 422, 'INVALID_STATE_TRANSITION', `Cannot transition encounter from '${enc.status}' to '${d.status}'`, requestId);
      }
      if (d.status === 'signed_off' && req.user!.role === 'nurse') {
        return sendError(res, 403, 'FORBIDDEN_ROLE', 'Only a doctor or administrator may sign off an encounter', requestId);
      }
    }

    const nowIso = new Date().toISOString();
    const closedAt = d.status === 'closed' ? nowIso : null;

    db.prepare(`
      UPDATE encounters
      SET chief_complaint = COALESCE(?, chief_complaint),
          clinical_notes = COALESCE(?, clinical_notes),
          vitals_json = COALESCE(?, vitals_json),
          status = COALESCE(?, status),
          closed_at = COALESCE(?, closed_at),
          updated_at = ?
      WHERE id = ?
    `).run(
      d.chiefComplaint ?? null,
      d.clinicalNotes ?? null,
      d.vitals ? JSON.stringify(d.vitals) : null,
      d.status ?? null,
      closedAt,
      nowIso,
      encId,
    );

    if (d.status === 'closed' && enc.appointment_id) {
      db.prepare("UPDATE appointments SET status = 'completed', updated_at = ? WHERE id = ? AND status = 'in_progress'").run(
        nowIso,
        enc.appointment_id,
      );
    }

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'UPDATE_ENCOUNTER',
      resourceType: 'encounter',
      resourceId: String(encId),
      outcome: 'ALLOWED',
      details: { status: d.status ?? enc.status },
    });

    const updated = db.prepare('SELECT * FROM encounters WHERE id = ?').get(encId);
    res.json({ encounter: updated });
  });

  app.post('/api/v1/encounters/:id/diagnoses', requireAuth, requireRoles(db, ['doctor', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const encId = Number(req.params.id);
    const parsed = createDiagnosisSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid diagnosis payload', requestId, parsed.error.flatten());
    }

    const enc = db.prepare('SELECT id, patient_id FROM encounters WHERE id = ?').get(encId) as
      | { id: number; patient_id: number }
      | undefined;
    if (!enc) {
      return sendError(res, 404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found', requestId);
    }

    const inserted = db
      .prepare(`
        INSERT INTO diagnoses (encounter_id, patient_id, icd_code, description, severity, recorded_by_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(encId, enc.patient_id, parsed.data.icdCode.toUpperCase(), parsed.data.description, parsed.data.severity, req.user!.id, new Date().toISOString());

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ADD_DIAGNOSIS',
      resourceType: 'diagnosis',
      resourceId: String(inserted.lastInsertRowid),
      outcome: 'ALLOWED',
      details: { icdCode: parsed.data.icdCode.toUpperCase() },
    });

    const created = db.prepare('SELECT * FROM diagnoses WHERE id = ?').get(Number(inserted.lastInsertRowid));
    res.status(201).json({ diagnosis: created });
  });

  // Prescriptions
  app.get('/api/v1/prescriptions', requireAuth, requireRoles(db, ['patient', 'doctor', 'nurse', 'admin']), (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    let whereSql = 'WHERE 1=1';
    const params: number[] = [];
    if (user.role === 'patient') {
      whereSql += ' AND rx.patient_id = ?';
      params.push(user.patientId ?? -1);
    }
    const rows = db
      .prepare(`
        SELECT rx.*, p.full_name AS patient_name, p.mrn AS patient_mrn, u.full_name AS provider_name
        FROM prescriptions rx
        JOIN patients p ON p.id = rx.patient_id
        JOIN providers pr ON pr.id = rx.provider_id
        JOIN users u ON u.id = pr.user_id
        ${whereSql}
        ORDER BY rx.created_at DESC
      `)
      .all(...params);
    res.json({ prescriptions: rows });
  });

  app.post('/api/v1/prescriptions', requireAuth, requireRoles(db, ['doctor', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const parsed = createPrescriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'INVALID_PRESCRIPTION', 'Invalid prescription dosage, duration, or medication fields', requestId, parsed.error.flatten());
    }
    const d = parsed.data;
    const enc = db.prepare('SELECT id, patient_id, provider_id FROM encounters WHERE id = ?').get(d.encounterId) as
      | { id: number; patient_id: number; provider_id: number }
      | undefined;
    if (!enc) {
      return sendError(res, 404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found', requestId);
    }
    if (enc.patient_id !== d.patientId) {
      return sendError(res, 409, 'PATIENT_MISMATCH', 'Prescription patient does not match encounter patient', requestId);
    }

    const nowIso = new Date().toISOString();
    const inserted = db
      .prepare(`
        INSERT INTO prescriptions (encounter_id, patient_id, provider_id, medication_name, dosage, unit, frequency, route, duration_days, instructions, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ordered', ?, ?)
      `)
      .run(
        d.encounterId,
        d.patientId,
        req.user!.providerId ?? enc.provider_id,
        d.medicationName,
        d.dosage,
        d.unit,
        d.frequency,
        d.route,
        d.durationDays,
        d.instructions,
        nowIso,
        nowIso,
      );

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'CREATE_PRESCRIPTION',
      resourceType: 'prescription',
      resourceId: String(inserted.lastInsertRowid),
      outcome: 'ALLOWED',
      details: { medication: d.medicationName },
    });
    const created = db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(Number(inserted.lastInsertRowid));
    res.status(201).json({ prescription: created });
  });

  app.patch('/api/v1/prescriptions/:id/status', requireAuth, requireRoles(db, ['doctor', 'nurse', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const rxId = Number(req.params.id);
    const parsed = transitionStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid status is required', requestId);
    }
    const nextStatus = parsed.data.status as PrescriptionStatus;
    const rx = db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(rxId) as
      | { id: number; status: PrescriptionStatus }
      | undefined;
    if (!rx) {
      return sendError(res, 404, 'PRESCRIPTION_NOT_FOUND', 'Prescription not found', requestId);
    }
    const allowed = PRESCRIPTION_TRANSITIONS[rx.status] || [];
    if (!allowed.includes(nextStatus)) {
      return sendError(res, 422, 'INVALID_STATE_TRANSITION', `Cannot transition prescription from '${rx.status}' to '${nextStatus}'`, requestId);
    }

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE prescriptions
      SET status = ?,
          verified_by_user_id = CASE WHEN ? = 'verified' THEN ? ELSE verified_by_user_id END,
          dispensed_by_user_id = CASE WHEN ? = 'dispensed' THEN ? ELSE dispensed_by_user_id END,
          updated_at = ?
      WHERE id = ?
    `).run(nextStatus, nextStatus, req.user!.id, nextStatus, req.user!.id, nowIso, rxId);

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: `PRESCRIPTION_${nextStatus.toUpperCase()}`,
      resourceType: 'prescription',
      resourceId: String(rxId),
      outcome: 'ALLOWED',
    });

    res.json({ prescription: db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(rxId) });
  });

  // Laboratory Orders & Results
  app.get('/api/v1/lab-orders', requireAuth, requireRoles(db, ['patient', 'doctor', 'nurse', 'lab_tech', 'admin']), (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    let whereSql = 'WHERE 1=1';
    const params: number[] = [];
    if (user.role === 'patient') {
      whereSql += ' AND lo.patient_id = ?';
      params.push(user.patientId ?? -1);
    }
    const rows = db
      .prepare(`
        SELECT lo.*, p.full_name AS patient_name, p.mrn AS patient_mrn, u.full_name AS ordered_by_name,
               lr.id AS result_id, lr.result_value, lr.unit AS result_unit, lr.flag, lr.notes AS result_notes, lr.released_at
        FROM lab_orders lo
        JOIN patients p ON p.id = lo.patient_id
        JOIN providers pr ON pr.id = lo.ordered_by_provider_id
        JOIN users u ON u.id = pr.user_id
        LEFT JOIN lab_results lr ON lr.lab_order_id = lo.id
        ${whereSql}
        ORDER BY lo.ordered_at DESC
      `)
      .all(...params);
    res.json({ labOrders: rows });
  });

  app.post('/api/v1/lab-orders', requireAuth, requireRoles(db, ['doctor', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const parsed = createLabOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid lab order fields', requestId, parsed.error.flatten());
    }
    const d = parsed.data;
    const enc = db.prepare('SELECT id, patient_id, provider_id FROM encounters WHERE id = ?').get(d.encounterId) as
      | { id: number; patient_id: number; provider_id: number }
      | undefined;
    if (!enc) {
      return sendError(res, 404, 'ENCOUNTER_NOT_FOUND', 'Encounter not found', requestId);
    }
    if (enc.patient_id !== d.patientId) {
      return sendError(res, 409, 'PATIENT_MISMATCH', 'Lab order patientId does not match encounter patient', requestId);
    }

    const meta = LAB_TEST_CATALOG[d.testCode];
    const nowIso = new Date().toISOString();
    const inserted = db
      .prepare(`
        INSERT INTO lab_orders (encounter_id, patient_id, ordered_by_provider_id, test_code, test_name, expected_unit, ref_min, ref_max, priority, status, ordered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ordered', ?)
      `)
      .run(
        d.encounterId,
        d.patientId,
        req.user!.providerId ?? enc.provider_id,
        d.testCode,
        meta.name,
        meta.unit,
        meta.refMin,
        meta.refMax,
        d.priority,
        nowIso,
      );

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'CREATE_LAB_ORDER',
      resourceType: 'lab_order',
      resourceId: String(inserted.lastInsertRowid),
      outcome: 'ALLOWED',
      details: { testCode: d.testCode, priority: d.priority },
    });

    const created = db.prepare('SELECT * FROM lab_orders WHERE id = ?').get(Number(inserted.lastInsertRowid));
    res.status(201).json({ labOrder: created });
  });

  app.patch('/api/v1/lab-orders/:id/status', requireAuth, requireRoles(db, ['lab_tech', 'nurse', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const orderId = Number(req.params.id);
    const parsed = transitionStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid status is required', requestId);
    }
    const nextStatus = parsed.data.status as LabOrderStatus;
    if (nextStatus === 'completed') {
      return sendError(res, 400, 'USE_RESULT_ENDPOINT', 'Use POST /api/v1/lab-orders/:id/result to complete with validated data', requestId);
    }

    const order = db.prepare('SELECT * FROM lab_orders WHERE id = ?').get(orderId) as
      | { id: number; status: LabOrderStatus }
      | undefined;
    if (!order) {
      return sendError(res, 404, 'LAB_ORDER_NOT_FOUND', 'Lab order not found', requestId);
    }
    const allowed = LAB_ORDER_TRANSITIONS[order.status] || [];
    if (!allowed.includes(nextStatus)) {
      return sendError(res, 422, 'INVALID_STATE_TRANSITION', `Cannot transition lab order from '${order.status}' to '${nextStatus}'`, requestId);
    }

    db.prepare('UPDATE lab_orders SET status = ?, rejection_reason = COALESCE(?, rejection_reason) WHERE id = ?').run(
      nextStatus,
      nextStatus === 'rejected' ? parsed.data.reason || 'Specimen rejected' : null,
      orderId,
    );

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: `LAB_ORDER_${nextStatus.toUpperCase()}`,
      resourceType: 'lab_order',
      resourceId: String(orderId),
      outcome: 'ALLOWED',
    });

    res.json({ labOrder: db.prepare('SELECT * FROM lab_orders WHERE id = ?').get(orderId) });
  });

  app.post('/api/v1/lab-orders/:id/result', requireAuth, requireRoles(db, ['lab_tech', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const orderId = Number(req.params.id);
    const parsed = submitLabResultSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid lab result payload', requestId, parsed.error.flatten());
    }
    const d = parsed.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      const order = db.prepare('SELECT * FROM lab_orders WHERE id = ?').get(orderId) as
        | {
            id: number;
            patient_id: number;
            test_code: string;
            test_name: string;
            expected_unit: string;
            ref_min: number;
            ref_max: number;
            status: LabOrderStatus;
          }
        | undefined;
      if (!order) {
        db.exec('ROLLBACK');
        return sendError(res, 404, 'LAB_ORDER_NOT_FOUND', 'Lab order not found', requestId);
      }
      if (order.patient_id !== d.patientId) {
        writeAuditLog(db, {
          requestId,
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'SUBMIT_LAB_RESULT',
          resourceType: 'lab_order',
          resourceId: String(orderId),
          outcome: 'DENIED',
          details: { reason: 'patient_id_mismatch_prevented' },
        });
        db.exec('COMMIT');
        return sendError(
          res,
          409,
          'PATIENT_MISMATCH',
          `Submitted patientId (${d.patientId}) does not match lab order patientId (${order.patient_id}).`,
          requestId,
        );
      }
      if (d.unit !== order.expected_unit) {
        db.exec('ROLLBACK');
        return sendError(
          res,
          400,
          'UNIT_MISMATCH',
          `Unit '${d.unit}' does not match expected unit '${order.expected_unit}' for ${order.test_code}.`,
          requestId,
        );
      }
      if (!['ordered', 'specimen_collected', 'in_analysis'].includes(order.status)) {
        db.exec('ROLLBACK');
        return sendError(res, 422, 'INVALID_STATE_TRANSITION', `Lab order is already '${order.status}'`, requestId);
      }

      let flag: 'normal' | 'abnormal' | 'critical' = 'normal';
      if (d.resultValue < order.ref_min * 0.7 || d.resultValue > order.ref_max * 1.4) {
        flag = 'critical';
      } else if (d.resultValue < order.ref_min || d.resultValue > order.ref_max) {
        flag = 'abnormal';
      }

      const nowIso = new Date().toISOString();
      const inserted = db
        .prepare(`
          INSERT INTO lab_results (lab_order_id, patient_id, result_value, unit, flag, notes, entered_by_user_id, released_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(orderId, order.patient_id, d.resultValue, d.unit, flag, d.notes, req.user!.id, nowIso);

      db.prepare("UPDATE lab_orders SET status = 'completed', completed_at = ? WHERE id = ?").run(nowIso, orderId);

      const patient = db.prepare('SELECT email FROM patients WHERE id = ?').get(order.patient_id) as { email: string } | undefined;
      if (patient) {
        db.prepare(`
          INSERT INTO notifications (patient_id, channel, recipient_addr, subject, body, status, attempts, created_at, sent_at)
          VALUES (?, 'email', ?, ?, ?, 'sent', 1, ?, ?)
        `).run(
          order.patient_id,
          patient.email,
          `Lab Result Released: ${order.test_name}`,
          `Synthetic notification: Result for ${order.test_name} (#${orderId}) has been released.`,
          nowIso,
          nowIso,
        );
      }

      writeAuditLog(db, {
        requestId,
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'RELEASE_LAB_RESULT',
        resourceType: 'lab_order',
        resourceId: String(orderId),
        outcome: 'ALLOWED',
        details: { testCode: order.test_code, flag },
      });

      db.exec('COMMIT');
      const result = db.prepare('SELECT * FROM lab_results WHERE id = ?').get(Number(inserted.lastInsertRowid));
      return res.status(201).json({ labResult: result });
    } catch {
      db.exec('ROLLBACK');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Unable to save lab result', requestId);
    }
  });

  // Billing & Invoices
  app.get('/api/v1/invoices', requireAuth, requireRoles(db, ['patient', 'billing', 'admin']), (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    let whereSql = 'WHERE 1=1';
    const params: number[] = [];
    if (user.role === 'patient') {
      whereSql += ' AND inv.patient_id = ?';
      params.push(user.patientId ?? -1);
    }
    const rows = db
      .prepare(`
        SELECT inv.*, p.full_name AS patient_name, p.mrn AS patient_mrn
        FROM invoices inv
        JOIN patients p ON p.id = inv.patient_id
        ${whereSql}
        ORDER BY inv.created_at DESC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    res.json({
      invoices: rows.map((r) => ({
        ...r,
        items: JSON.parse(String(r.items_json || '[]')),
      })),
    });
  });

  app.post('/api/v1/invoices', requireAuth, requireRoles(db, ['billing', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const parsed = createInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid invoice payload', requestId, parsed.error.flatten());
    }
    const d = parsed.data;
    const subtotal = d.items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);
    const tax = 0;
    const total = subtotal + tax;
    const nowIso = new Date().toISOString();
    const invoiceNo = `INV-2026-${String(crypto.randomInt(1000, 9999))}`;
    const status: InvoiceStatus = d.issueImmediately ? 'issued' : 'draft';

    const inserted = db
      .prepare(`
        INSERT INTO invoices (invoice_no, patient_id, encounter_id, items_json, subtotal_cents, tax_cents, total_cents, status, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(invoiceNo, d.patientId, d.encounterId ?? null, JSON.stringify(d.items), subtotal, tax, total, status, req.user!.id, nowIso);

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'CREATE_INVOICE',
      resourceType: 'invoice',
      resourceId: String(inserted.lastInsertRowid),
      outcome: 'ALLOWED',
      details: { invoiceNo, totalCents: total },
    });

    const created = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(inserted.lastInsertRowid)) as Record<string, unknown>;
    res.status(201).json({ invoice: { ...created, items: d.items } });
  });

  app.post('/api/v1/invoices/:id/pay', requireAuth, requireRoles(db, ['patient', 'billing', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const user = req.user!;
    const invoiceId = Number(req.params.id);
    const parsed = payInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid synthetic payment method', requestId);
    }

    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    const endpointKey = `POST:/api/v1/invoices/${invoiceId}/pay`;
    if (idempotencyKey) {
      const cached = db
        .prepare('SELECT response_status, response_body FROM idempotency_keys WHERE key = ? AND actor_user_id = ? AND endpoint = ?')
        .get(idempotencyKey, user.id, endpointKey) as { response_status: number; response_body: string } | undefined;
      if (cached) {
        return res.status(cached.response_status).json(JSON.parse(cached.response_body));
      }
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as
        | { id: number; patient_id: number; status: InvoiceStatus }
        | undefined;
      if (!inv) {
        db.exec('ROLLBACK');
        return sendError(res, 404, 'INVOICE_NOT_FOUND', 'Invoice not found', requestId);
      }
      if (user.role === 'patient' && user.patientId !== inv.patient_id) {
        db.exec('ROLLBACK');
        return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'Cannot pay another patient invoice', requestId);
      }
      if (!INVOICE_TRANSITIONS[inv.status]?.includes('paid')) {
        db.exec('ROLLBACK');
        return sendError(res, 409, 'INVOICE_NOT_PAYABLE', `Invoice in status '${inv.status}' cannot be paid`, requestId);
      }

      const nowIso = new Date().toISOString();
      db.prepare("UPDATE invoices SET status = 'paid', paid_at = ?, payment_method = ? WHERE id = ?").run(
        nowIso,
        parsed.data.paymentMethod,
        invoiceId,
      );

      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'PAY_INVOICE_SYNTHETIC',
        resourceType: 'invoice',
        resourceId: String(invoiceId),
        outcome: 'ALLOWED',
        details: { method: parsed.data.paymentMethod },
      });

      const updated = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
      const body = { invoice: updated };
      if (idempotencyKey) {
        db.prepare(`
          INSERT INTO idempotency_keys (key, actor_user_id, endpoint, response_status, response_body, created_at)
          VALUES (?, ?, ?, 200, ?, ?)
        `).run(idempotencyKey, user.id, endpointKey, JSON.stringify(body), nowIso);
      }

      db.exec('COMMIT');
      return res.json(body);
    } catch {
      db.exec('ROLLBACK');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Unable to process synthetic payment', requestId);
    }
  });

  // FHIR R4 Interoperability Bundle Export (enforces fhir_exchange consent!)
  app.get('/api/v1/fhir/Patient/:id', requireAuth, requireRoles(db, ['patient', 'doctor', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const user = req.user!;
    const patientId = Number(req.params.id);

    if (user.role === 'patient' && user.patientId !== patientId) {
      return sendError(res, 403, 'FORBIDDEN_CROSS_PATIENT', 'Cannot export another patient FHIR bundle', requestId);
    }

    if (!checkPatientConsent(db, patientId, 'fhir_exchange')) {
      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'EXPORT_FHIR_BUNDLE',
        resourceType: 'fhir_patient',
        resourceId: String(patientId),
        outcome: 'DENIED',
        details: { reason: 'fhir_exchange_consent_revoked' },
      });
      return sendError(
        res,
        403,
        'FHIR_CONSENT_REVOKED',
        'FHIR export blocked: patient has not granted fhir_exchange consent.',
        requestId,
      );
    }

    const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as Record<string, unknown> | undefined;
    if (!patient) {
      return sendError(res, 404, 'PATIENT_NOT_FOUND', 'Patient not found', requestId);
    }

    const appts = db.prepare('SELECT * FROM appointments WHERE patient_id = ?').all(patientId) as Array<Record<string, unknown>>;
    const encs = db.prepare('SELECT * FROM encounters WHERE patient_id = ?').all(patientId) as Array<Record<string, unknown>>;
    const obs = db
      .prepare(`
        SELECT lo.test_code, lo.test_name, lr.result_value, lr.unit, lr.flag, lr.released_at, lr.id AS result_id
        FROM lab_results lr
        JOIN lab_orders lo ON lo.id = lr.lab_order_id
        WHERE lr.patient_id = ?
      `)
      .all(patientId) as Array<Record<string, unknown>>;

    const bundle = {
      resourceType: 'Bundle',
      id: `medicore-fhir-bundle-${patientId}`,
      type: 'collection',
      timestamp: new Date().toISOString(),
      entry: [
        {
          resource: {
            resourceType: 'Patient',
            id: String(patient.id),
            identifier: [{ system: 'urn:medicore:synthetic:mrn', value: patient.mrn }],
            name: [{ text: patient.full_name }],
            gender: String(patient.gender).toLowerCase(),
            birthDate: patient.dob,
            telecom: [
              { system: 'phone', value: patient.phone },
              { system: 'email', value: patient.email },
            ],
          },
        },
        ...appts.map((a) => ({
          resource: {
            resourceType: 'Appointment',
            id: String(a.id),
            status: a.status,
            start: a.start_utc,
            end: a.end_utc,
            description: a.reason,
          },
        })),
        ...encs.map((e) => ({
          resource: {
            resourceType: 'Encounter',
            id: String(e.id),
            status: e.status,
            period: { start: e.started_at, end: e.closed_at || undefined },
            reasonCode: [{ text: e.chief_complaint }],
          },
        })),
        ...obs.map((o) => ({
          resource: {
            resourceType: 'Observation',
            id: String(o.result_id),
            status: 'final',
            code: { coding: [{ system: 'urn:medicore:lab', code: o.test_code, display: o.test_name }] },
            valueQuantity: { value: o.result_value, unit: o.unit },
            interpretation: [{ text: o.flag }],
            effectiveDateTime: o.released_at,
          },
        })),
      ],
    };

    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO fhir_logs (resource_type, resource_id, direction, status, payload_json, created_by_user_id, created_at)
      VALUES ('Bundle', ?, 'export', '200 OK', ?, ?, ?)
    `).run(String(patientId), JSON.stringify(bundle), user.id, nowIso);

    writeAuditLog(db, {
      requestId,
      actorUserId: user.id,
      actorRole: user.role,
      action: 'EXPORT_FHIR_BUNDLE',
      resourceType: 'fhir_patient',
      resourceId: String(patientId),
      outcome: 'ALLOWED',
      details: { entryCount: bundle.entry.length },
    });

    res.json(bundle);
  });

  app.get('/api/v1/fhir/logs', requireAuth, requireRoles(db, ['doctor', 'admin']), (_req, res) => {
    const logs = db.prepare('SELECT id, resource_type, resource_id, direction, status, created_at FROM fhir_logs ORDER BY created_at DESC LIMIT 30').all();
    res.json({ logs });
  });

  // Notifications Sandbox & Retry Queue
  app.get('/api/v1/notifications', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (user.role === 'patient') {
      const rows = db.prepare('SELECT * FROM notifications WHERE patient_id = ? ORDER BY created_at DESC').all(user.patientId ?? -1);
      return res.json({ notifications: rows });
    }
    const rows = db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50').all();
    return res.json({ notifications: rows });
  });

  app.post('/api/v1/notifications/:id/retry', requireAuth, requireRoles(db, ['receptionist', 'admin']), (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const notifId = Number(req.params.id);
    const notif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId) as
      | { id: number; status: string; attempts: number }
      | undefined;
    if (!notif) {
      return sendError(res, 404, 'NOTIFICATION_NOT_FOUND', 'Notification not found', requestId);
    }
    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE notifications
      SET status = 'sent', attempts = attempts + 1, next_retry_at = NULL, last_error = NULL, sent_at = ?
      WHERE id = ?
    `).run(nowIso, notifId);

    writeAuditLog(db, {
      requestId,
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'RETRY_SANDBOX_NOTIFICATION',
      resourceType: 'notification',
      resourceId: String(notifId),
      outcome: 'ALLOWED',
    });

    res.json({ notification: db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId) });
  });

  // Python Clinical Data Processing & Operational Analytics
  app.get('/api/v1/analytics/operational', requireAuth, requireRoles(db, ['doctor', 'nurse', 'receptionist', 'admin']), async (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    try {
      const appointments = db
        .prepare(`
          SELECT a.status, a.checked_in_at, a.start_utc, d.name AS department_name, e.started_at AS encounter_started_at
          FROM appointments a
          JOIN departments d ON d.id = a.department_id
          LEFT JOIN encounters e ON e.appointment_id = a.id
        `)
        .all();

      const labOrders = db.prepare('SELECT status, ordered_at, completed_at FROM lab_orders').all();

      const patients = db
        .prepare(`
          SELECT p.dob
          FROM patients p
          JOIN consents c ON c.patient_id = p.id
          WHERE c.scope = 'synthetic_analytics' AND c.granted = 1
        `)
        .all();

      const report = await runPythonAnalytics({
        mode: 'analytics',
        payload: { appointments, lab_orders: labOrders, patients },
      });
      res.json({ report });
    } catch (err) {
      return sendError(res, 502, 'ANALYTICS_WORKER_ERROR', (err as Error).message, requestId);
    }
  });

  app.post('/api/v1/analytics/validate-dataset', requireAuth, requireRoles(db, ['lab_tech', 'doctor', 'admin']), async (req: AuthedRequest, res: Response) => {
    const requestId = req.requestId || 'unknown';
    const records = req.body?.records;
    if (!Array.isArray(records) || records.length === 0 || records.length > 1000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Provide a non-empty records array (max 1000 items)', requestId);
    }
    try {
      const result = await runPythonAnalytics({ mode: 'validate_labs', records });
      writeAuditLog(db, {
        requestId,
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'VALIDATE_SYNTHETIC_DATASET',
        resourceType: 'analytics',
        resourceId: 'batch',
        outcome: 'ALLOWED',
        details: { count: records.length },
      });
      res.json({ validation: result });
    } catch (err) {
      return sendError(res, 502, 'ANALYTICS_WORKER_ERROR', (err as Error).message, requestId);
    }
  });

  // Audit Logs & Metrics (Admin only)
  app.get('/api/v1/audit-logs', requireAuth, requireRoles(db, ['admin']), (req: AuthedRequest, res: Response) => {
    const outcome = String(req.query.outcome || '').trim();
    const params: string[] = [];
    let whereSql = 'WHERE 1=1';
    if (outcome) {
      whereSql += ' AND a.outcome = ?';
      params.push(outcome);
    }
    const rows = db
      .prepare(`
        SELECT a.*, u.email AS actor_email, u.full_name AS actor_name
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        ${whereSql}
        ORDER BY a.id DESC
        LIMIT 100
      `)
      .all(...params);
    res.json({ auditLogs: rows });
  });

  app.get('/api/v1/metrics', requireAuth, requireRoles(db, ['admin']), (_req, res) => {
    const counts = {
      totalRequests,
      patients: (db.prepare('SELECT COUNT(*) AS cnt FROM patients').get() as { cnt: number }).cnt,
      appointments: (db.prepare('SELECT COUNT(*) AS cnt FROM appointments').get() as { cnt: number }).cnt,
      encounters: (db.prepare('SELECT COUNT(*) AS cnt FROM encounters').get() as { cnt: number }).cnt,
      deniedAuditEvents: (db.prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE outcome = 'DENIED'").get() as { cnt: number }).cnt,
      delayedNotifications: (db.prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE status IN ('delayed','failed')").get() as { cnt: number }).cnt,
      waitlistPending: (db.prepare("SELECT COUNT(*) AS cnt FROM waiting_list WHERE status = 'waiting'").get() as { cnt: number }).cnt,
    };
    res.json({ metrics: counts });
  });

  // Safe API 404 & Error fallback (never expose stack traces)
  app.use('/api', (req: AuthedRequest, res: Response) => {
    sendError(res, 404, 'ENDPOINT_NOT_FOUND', `No handler for ${req.method} ${req.originalUrl}`, req.requestId || 'unknown');
  });

  app.use((err: Error, req: AuthedRequest, res: Response, _next: NextFunction) => {
    const requestId = req.requestId || 'unknown';
    console.error(JSON.stringify({ level: 'error', requestId, message: err.message }));
    sendError(res, 500, 'INTERNAL_SERVER_ERROR', 'An unexpected server error occurred', requestId);
  });

  return { app, db };
}
