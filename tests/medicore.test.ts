import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/server/db.ts';
import { createApp } from '../src/server/app.ts';

function setupTestServer() {
  const db = createDatabase(':memory:');
  const { app } = createApp(db);
  return { app, db };
}

describe('MediCore Platform API, RBAC, Concurrency & Consent Tests', () => {
  it('supports one-time admin claim, locks subsequent claims, and enforces session revocation on logout', async () => {
    const { app } = setupTestServer();

    // Claim admin first time
    const claimRes = await request(app).post('/api/v1/auth/claim-admin').send({
      fullName: 'Chief Medical Officer',
      email: 'cmo@medicore.synthetic',
      password: 'StrongPassword123!',
    });
    expect(claimRes.status).toBe(201);
    expect(claimRes.body.user.role).toBe('admin');
    const adminToken = claimRes.body.token as string;

    // Second claim must fail with 409
    const secondClaim = await request(app).post('/api/v1/auth/claim-admin').send({
      fullName: 'Second Admin',
      email: 'second@medicore.synthetic',
      password: 'AnotherPassword123!',
    });
    expect(secondClaim.status).toBe(409);

    // Logout revokes session token
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(logoutRes.status).toBe(200);

    // Reusing revoked token must return 401
    const meAfterLogout = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(meAfterLogout.status).toBe(401);
    expect(meAfterLogout.body.error.code).toBe('SESSION_REVOKED');
  });

  it('prevents overlapping doctor appointments (409) and honors Idempotency-Key retries', async () => {
    const { app } = setupTestServer();
    const personas = await request(app).get('/api/v1/auth/bootstrap-status');
    const recep = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'receptionist');
    const loginRes = await request(app).post('/api/v1/auth/demo-login').send({ userId: recep.id });
    const token = loginRes.body.token as string;

    const slotStart = new Date(Date.now() + 96 * 3600_000).toISOString();

    // First booking succeeds (201)
    const first = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'idem-book-100')
      .send({
        patientId: 1,
        providerId: 1,
        startUtc: slotStart,
        durationMinutes: 30,
        timezone: 'America/New_York',
        reason: 'Synthetic cardiology follow-up',
      });
    expect(first.status).toBe(201);

    // Duplicate retry with same Idempotency-Key returns same 201 result
    const retry = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'idem-book-100')
      .send({
        patientId: 1,
        providerId: 1,
        startUtc: slotStart,
        durationMinutes: 30,
        timezone: 'America/New_York',
        reason: 'Synthetic cardiology follow-up',
      });
    expect(retry.status).toBe(201);
    expect(retry.body.appointment.id).toBe(first.body.appointment.id);

    // Overlapping booking for same provider by a different patient must fail with 409 APPOINTMENT_CONFLICT
    const overlapping = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId: 2,
        providerId: 1,
        startUtc: new Date(new Date(slotStart).getTime() + 10 * 60_000).toISOString(),
        durationMinutes: 30,
        timezone: 'America/New_York',
        reason: 'Overlapping attempt',
      });
    expect(overlapping.status).toBe(409);
    expect(overlapping.body.error.code).toBe('APPOINTMENT_CONFLICT');
  });

  it('enforces least-privilege RBAC, cross-patient IDOR protection, and consent revocation', async () => {
    const { app } = setupTestServer();
    const personas = await request(app).get('/api/v1/auth/bootstrap-status');
    const recep = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'receptionist');
    const patient1 = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'patient');
    const doctor1 = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'doctor');

    const recepToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: recep.id })).body.token;
    const patToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: patient1.id })).body.token;
    const docToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: doctor1.id })).body.token;

    // Receptionist blocked from clinical encounters (403)
    const recepEnc = await request(app)
      .get('/api/v1/encounters')
      .set('Authorization', `Bearer ${recepToken}`);
    expect(recepEnc.status).toBe(403);

    // Patient 1 blocked from Patient 2 record (IDOR 403)
    const idorRes = await request(app)
      .get('/api/v1/patients/2')
      .set('Authorization', `Bearer ${patToken}`);
    expect(idorRes.status).toBe(403);
    expect(idorRes.body.error.code).toBe('FORBIDDEN_CROSS_PATIENT');

    // Patient 1 revokes clinical_care consent -> Doctor 1 blocked from Encounter 1 (403 CONSENT_REQUIRED)
    const revokeRes = await request(app)
      .put('/api/v1/consents/1')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ scope: 'clinical_care', granted: false, reason: 'Testing consent enforcement' });
    expect(revokeRes.status).toBe(200);

    const docEncRes = await request(app)
      .get('/api/v1/encounters/1')
      .set('Authorization', `Bearer ${docToken}`);
    expect(docEncRes.status).toBe(403);
    expect(docEncRes.body.error.code).toBe('CONSENT_REQUIRED');

    // Patient 4 has fhir_exchange revoked in seed -> Doctor blocked from FHIR export (403)
    const fhirBlocked = await request(app)
      .get('/api/v1/fhir/Patient/4')
      .set('Authorization', `Bearer ${docToken}`);
    expect(fhirBlocked.status).toBe(403);
    expect(fhirBlocked.body.error.code).toBe('FHIR_CONSENT_REVOKED');
  });

  it('rejects invalid prescriptions, mismatched lab patients/units, and duplicate invoice payments', async () => {
    const { app } = setupTestServer();
    const personas = await request(app).get('/api/v1/auth/bootstrap-status');
    const doctor1 = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'doctor');
    const labTech = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'lab_tech');
    const billingUser = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'billing');

    const docToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: doctor1.id })).body.token;
    const labToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: labTech.id })).body.token;
    const billToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: billingUser.id })).body.token;

    // Invalid prescription dosage (-10)
    const badRx = await request(app)
      .post('/api/v1/prescriptions')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        encounterId: 1,
        patientId: 1,
        medicationName: 'Atorvastatin',
        dosage: -10,
        unit: 'mg',
        frequency: 'Daily',
        route: 'oral',
        durationDays: 30,
      });
    expect(badRx.status).toBe(400);

    // Lab result wrong patient ID (Order 3 belongs to patient 3, submitting patientId 1)
    const wrongPatientLab = await request(app)
      .post('/api/v1/lab-orders/3/result')
      .set('Authorization', `Bearer ${labToken}`)
      .send({ patientId: 1, resultValue: 4.1, unit: 'mmol/L' });
    expect(wrongPatientLab.status).toBe(409);
    expect(wrongPatientLab.body.error.code).toBe('PATIENT_MISMATCH');

    // Lab result wrong unit (Order 3 expects mmol/L, submitting mg/dL)
    const wrongUnitLab = await request(app)
      .post('/api/v1/lab-orders/3/result')
      .set('Authorization', `Bearer ${labToken}`)
      .send({ patientId: 3, resultValue: 4.1, unit: 'mg/dL' });
    expect(wrongUnitLab.status).toBe(400);
    expect(wrongUnitLab.body.error.code).toBe('UNIT_MISMATCH');

    // Paying Invoice 2 succeeds, second payment without idempotency key fails (409)
    const pay1 = await request(app)
      .post('/api/v1/invoices/2/pay')
      .set('Authorization', `Bearer ${billToken}`)
      .send({ paymentMethod: 'synthetic_card' });
    expect(pay1.status).toBe(200);

    const pay2 = await request(app)
      .post('/api/v1/invoices/2/pay')
      .set('Authorization', `Bearer ${billToken}`)
      .send({ paymentMethod: 'synthetic_card' });
    expect(pay2.status).toBe(409);
  });

  it('runs Python clinical analytics and quarantines malformed lab batch rows', async () => {
    const { app } = setupTestServer();
    const personas = await request(app).get('/api/v1/auth/bootstrap-status');
    const labTech = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'lab_tech');
    const doctor1 = personas.body.demoPersonas.find((p: { role: string }) => p.role === 'doctor');
    const labToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: labTech.id })).body.token;
    const docToken = (await request(app).post('/api/v1/auth/demo-login').send({ userId: doctor1.id })).body.token;

    const batchRes = await request(app)
      .post('/api/v1/analytics/validate-dataset')
      .set('Authorization', `Bearer ${labToken}`)
      .send({
        records: [
          { record_id: 'R1', test_code: 'HGB', result_value: 13.5, unit: 'g/dL' },
          { record_id: 'R2', test_code: 'K', result_value: 4.0, unit: 'mg/dL' }, // bad unit
          { record_id: 'R3', test_code: 'GLU', result_value: null, unit: 'mg/dL' }, // missing value
        ],
      });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.validation.valid_count).toBe(1);
    expect(batchRes.body.validation.quarantined_count).toBe(2);

    const analyticsRes = await request(app)
      .get('/api/v1/analytics/operational')
      .set('Authorization', `Bearer ${docToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.report.utilization.total_appointments).toBeGreaterThan(0);
  });
});
