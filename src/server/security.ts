import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { ConsentScope, SessionUser, UserRole } from '../shared/types.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  return process.env.MEDICORE_SESSION_SECRET?.trim() || EPHEMERAL_SECRET;
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, expectedHash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expectedBuf);
}

interface TokenPayload {
  jti: string;
  sub: number;
  role: UserRole;
  exp: number;
}

export function signSessionToken(payload: TokenPayload): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const data = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.jti || !parsed.sub || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface AuthedRequest extends Request {
  requestId?: string;
  user?: SessionUser;
  tokenJti?: string;
}

export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
) {
  return res.status(status).json({
    error: {
      code,
      message,
      requestId,
      ...(details !== undefined ? { details } : {}),
    },
  });
}

export function writeAuditLog(
  db: DatabaseSync,
  entry: {
    requestId: string;
    actorUserId: number | null;
    actorRole: string;
    action: string;
    resourceType: string;
    resourceId: string;
    outcome: 'ALLOWED' | 'DENIED' | 'ERROR';
    details?: Record<string, string | number | boolean | null>;
  },
) {
  const stmt = db.prepare(`
    INSERT INTO audit_logs (request_id, actor_user_id, actor_role, action, resource_type, resource_id, outcome, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    entry.requestId,
    entry.actorUserId,
    entry.actorRole,
    entry.action,
    entry.resourceType,
    entry.resourceId,
    entry.outcome,
    JSON.stringify(entry.details ?? {}),
    new Date().toISOString(),
  );
}

export function createAuthMiddleware(db: DatabaseSync) {
  return function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    const requestId = req.requestId || 'unknown';
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return sendError(res, 401, 'UNAUTHORIZED', 'Authentication bearer token required', requestId);
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const payload = verifySessionToken(token);
    if (!payload) {
      return sendError(res, 401, 'INVALID_TOKEN', 'Session token is invalid or expired', requestId);
    }

    const sessionRow = db
      .prepare('SELECT jti, revoked_at, expires_at FROM sessions WHERE jti = ?')
      .get(payload.jti) as { jti: string; revoked_at: string | null; expires_at: string } | undefined;

    if (!sessionRow || sessionRow.revoked_at || new Date(sessionRow.expires_at).getTime() <= Date.now()) {
      return sendError(res, 401, 'SESSION_REVOKED', 'Session has been revoked or expired', requestId);
    }

    const userRow = db
      .prepare(`
        SELECT u.id, u.email, u.full_name, u.role, u.department_id, u.is_active,
               pr.id AS provider_id,
               pt.id AS patient_id
        FROM users u
        LEFT JOIN providers pr ON pr.user_id = u.id
        LEFT JOIN patients pt ON pt.user_id = u.id
        WHERE u.id = ?
      `)
      .get(payload.sub) as
      | {
          id: number;
          email: string;
          full_name: string;
          role: UserRole;
          department_id: number | null;
          is_active: number;
          provider_id: number | null;
          patient_id: number | null;
        }
      | undefined;

    if (!userRow || !userRow.is_active) {
      return sendError(res, 401, 'ACCOUNT_INACTIVE', 'User account is unavailable or deactivated', requestId);
    }

    req.user = {
      id: userRow.id,
      email: userRow.email,
      fullName: userRow.full_name,
      role: userRow.role,
      departmentId: userRow.department_id,
      providerId: userRow.provider_id,
      patientId: userRow.patient_id,
    };
    req.tokenJti = payload.jti;
    return next();
  };
}

export function requireRoles(db: DatabaseSync, allowed: UserRole[]) {
  return function roleGuard(req: AuthedRequest, res: Response, next: NextFunction) {
    const requestId = req.requestId || 'unknown';
    const user = req.user;
    if (!user) {
      return sendError(res, 401, 'UNAUTHORIZED', 'Authentication required', requestId);
    }
    if (!allowed.includes(user.role)) {
      writeAuditLog(db, {
        requestId,
        actorUserId: user.id,
        actorRole: user.role,
        action: `HTTP_${req.method}`,
        resourceType: 'route',
        resourceId: req.originalUrl,
        outcome: 'DENIED',
        details: { reason: 'role_not_permitted' },
      });
      return sendError(
        res,
        403,
        'FORBIDDEN_ROLE',
        `Role '${user.role}' is not permitted to perform this action`,
        requestId,
      );
    }
    return next();
  };
}

export function checkPatientConsent(
  db: DatabaseSync,
  patientId: number,
  scope: ConsentScope,
): boolean {
  const row = db
    .prepare('SELECT granted FROM consents WHERE patient_id = ? AND scope = ?')
    .get(patientId, scope) as { granted: number } | undefined;
  return row ? row.granted === 1 : false;
}

export function hasClinicalRelationship(
  db: DatabaseSync,
  user: SessionUser,
  patientId: number,
): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'patient') return user.patientId === patientId;
  if (user.role === 'receptionist' || user.role === 'billing' || user.role === 'lab_tech') {
    return true; // Role-level guards restrict clinical note/diagnosis endpoints separately
  }
  if (user.role === 'nurse') {
    // Nurse has care access if patient has an appointment/encounter in nurse's department or assigned
    if (!user.departmentId) return true;
    const match = db
      .prepare(
        `SELECT 1 FROM appointments WHERE patient_id = ? AND department_id = ?
         UNION
         SELECT 1 FROM encounters WHERE patient_id = ? AND department_id = ?
         LIMIT 1`,
      )
      .get(patientId, user.departmentId, patientId, user.departmentId);
    return Boolean(match);
  }
  if (user.role === 'doctor') {
    if (!user.providerId) return false;
    const match = db
      .prepare(
        `SELECT 1 FROM patients WHERE id = ? AND primary_provider_id = ?
         UNION
         SELECT 1 FROM appointments WHERE patient_id = ? AND provider_id = ?
         UNION
         SELECT 1 FROM encounters WHERE patient_id = ? AND provider_id = ?
         LIMIT 1`,
      )
      .get(patientId, user.providerId, patientId, user.providerId, patientId, user.providerId);
    return Boolean(match);
  }
  return false;
}
