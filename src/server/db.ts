import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './security.ts';

export function createDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath = dbPath || process.env.MEDICORE_DB_PATH || './data/medicore.db';
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(resolvedPath)), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (resolvedPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  initSchema(db);
  seedSyntheticData(db);
  syncEnvAdmin(db);

  return db;
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('patient','receptionist','doctor','nurse','lab_tech','billing','admin')),
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      department_id INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_synthetic_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      jti TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      floor TEXT NOT NULL,
      phone_ext TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS providers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      department_id INTEGER NOT NULL REFERENCES departments(id),
      specialty TEXT NOT NULL,
      license_no TEXT NOT NULL UNIQUE,
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      slot_minutes INTEGER NOT NULL DEFAULT 30
    );
    CREATE INDEX IF NOT EXISTS idx_providers_dept ON providers(department_id);

    CREATE TABLE IF NOT EXISTS provider_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(provider_id, day_of_week)
    );

    CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      mrn TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      dob TEXT NOT NULL,
      gender TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      address TEXT NOT NULL,
      blood_group TEXT NOT NULL,
      allergies TEXT NOT NULL DEFAULT 'None reported',
      emergency_contact TEXT NOT NULL,
      primary_provider_id INTEGER REFERENCES providers(id),
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_patients_mrn ON patients(mrn);
    CREATE INDEX IF NOT EXISTS idx_patients_provider ON patients(primary_provider_id);

    CREATE TABLE IF NOT EXISTS consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK(scope IN ('clinical_care','lab_sharing','fhir_exchange','synthetic_analytics')),
      granted INTEGER NOT NULL CHECK(granted IN (0, 1)),
      updated_by_user_id INTEGER REFERENCES users(id),
      reason TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(patient_id, scope)
    );

    CREATE TABLE IF NOT EXISTS consent_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      granted INTEGER NOT NULL,
      reason TEXT NOT NULL,
      changed_by_user_id INTEGER REFERENCES users(id),
      changed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      provider_id INTEGER NOT NULL REFERENCES providers(id),
      department_id INTEGER NOT NULL REFERENCES departments(id),
      start_utc TEXT NOT NULL,
      end_utc TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      status TEXT NOT NULL CHECK(status IN ('scheduled','checked_in','in_progress','completed','cancelled','no_show')),
      reason TEXT NOT NULL,
      checked_in_at TEXT,
      cancelled_reason TEXT,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_appts_provider_time ON appointments(provider_id, start_utc, end_utc);
    CREATE INDEX IF NOT EXISTS idx_appts_patient ON appointments(patient_id, start_utc);
    CREATE INDEX IF NOT EXISTS idx_appts_status ON appointments(status);

    CREATE TRIGGER IF NOT EXISTS trg_prevent_appointment_overlap
    BEFORE INSERT ON appointments
    WHEN NEW.status IN ('scheduled','checked_in','in_progress')
    BEGIN
      SELECT CASE
        WHEN EXISTS (
          SELECT 1 FROM appointments a
          WHERE a.provider_id = NEW.provider_id
            AND a.status IN ('scheduled','checked_in','in_progress')
            AND NEW.start_utc < a.end_utc
            AND NEW.end_utc > a.start_utc
        )
        THEN RAISE(ABORT, 'APPOINTMENT_CONFLICT: Overlapping active provider appointment')
      END;
    END;

    CREATE TABLE IF NOT EXISTS waiting_list (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      department_id INTEGER NOT NULL REFERENCES departments(id),
      provider_id INTEGER REFERENCES providers(id),
      preferred_date TEXT NOT NULL,
      priority TEXT NOT NULL CHECK(priority IN ('standard','urgent')),
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('waiting','promoted','cancelled')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS encounters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      appointment_id INTEGER UNIQUE REFERENCES appointments(id) ON DELETE SET NULL,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      provider_id INTEGER NOT NULL REFERENCES providers(id),
      department_id INTEGER NOT NULL REFERENCES departments(id),
      status TEXT NOT NULL CHECK(status IN ('open','in_progress','signed_off','closed')),
      chief_complaint TEXT NOT NULL,
      vitals_json TEXT NOT NULL DEFAULT '{}',
      clinical_notes TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      closed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_encounters_patient ON encounters(patient_id);
    CREATE INDEX IF NOT EXISTS idx_encounters_provider ON encounters(provider_id);

    CREATE TABLE IF NOT EXISTS diagnoses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      encounter_id INTEGER NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      icd_code TEXT NOT NULL,
      description TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('mild','moderate','severe')),
      recorded_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_diagnoses_encounter ON diagnoses(encounter_id);

    CREATE TABLE IF NOT EXISTS prescriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      encounter_id INTEGER NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      provider_id INTEGER NOT NULL REFERENCES providers(id),
      medication_name TEXT NOT NULL,
      dosage REAL NOT NULL CHECK(dosage > 0),
      unit TEXT NOT NULL,
      frequency TEXT NOT NULL,
      route TEXT NOT NULL,
      duration_days INTEGER NOT NULL CHECK(duration_days > 0),
      instructions TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ordered','verified','dispensed','cancelled')),
      verified_by_user_id INTEGER REFERENCES users(id),
      dispensed_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rx_patient ON prescriptions(patient_id);

    CREATE TABLE IF NOT EXISTS lab_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      encounter_id INTEGER NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      ordered_by_provider_id INTEGER NOT NULL REFERENCES providers(id),
      test_code TEXT NOT NULL,
      test_name TEXT NOT NULL,
      expected_unit TEXT NOT NULL,
      ref_min REAL NOT NULL,
      ref_max REAL NOT NULL,
      priority TEXT NOT NULL CHECK(priority IN ('routine','urgent','stat')),
      status TEXT NOT NULL CHECK(status IN ('ordered','specimen_collected','in_analysis','completed','rejected')),
      rejection_reason TEXT,
      ordered_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_lab_orders_status ON lab_orders(status, patient_id);

    CREATE TABLE IF NOT EXISTS lab_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_order_id INTEGER NOT NULL UNIQUE REFERENCES lab_orders(id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      result_value REAL NOT NULL,
      unit TEXT NOT NULL,
      flag TEXT NOT NULL CHECK(flag IN ('normal','abnormal','critical')),
      notes TEXT NOT NULL DEFAULT '',
      entered_by_user_id INTEGER NOT NULL REFERENCES users(id),
      released_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no TEXT NOT NULL UNIQUE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      encounter_id INTEGER REFERENCES encounters(id) ON DELETE SET NULL,
      items_json TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL,
      tax_cents INTEGER NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','issued','paid','void')),
      paid_at TEXT,
      payment_method TEXT,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_patient ON invoices(patient_id, status);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL,
      actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('ALLOWED','DENIED','ERROR')),
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_outcome ON audit_logs(outcome);

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      patient_id INTEGER REFERENCES patients(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK(channel IN ('email','sms')),
      recipient_addr TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','sent','delayed','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT NOT NULL,
      actor_user_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL,
      response_status INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (key, actor_user_id, endpoint)
    );

    CREATE TABLE IF NOT EXISTS fhir_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('export','ingest')),
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );
  `);
}

function syncEnvAdmin(db: DatabaseSync) {
  const envAdminPass = process.env.MEDICORE_ADMIN_PASSWORD?.trim();
  if (!envAdminPass) return;

  const existing = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as
    | { id: number }
    | undefined;
  const { hash, salt } = hashPassword(envAdminPass);
  if (existing) {
    db.prepare('UPDATE users SET password_hash = ?, salt = ?, is_active = 1 WHERE id = ?').run(
      hash,
      salt,
      existing.id,
    );
  } else {
    db.prepare(`
      INSERT INTO users (email, full_name, role, password_hash, salt, department_id, is_active, is_synthetic_demo, created_at)
      VALUES (?, ?, 'admin', ?, ?, NULL, 1, 0, ?)
    `).run('admin@medicore.synthetic', 'System Administrator', hash, salt, new Date().toISOString());
  }
}

function seedSyntheticData(db: DatabaseSync) {
  const deptCount = (db.prepare('SELECT COUNT(*) AS cnt FROM departments').get() as { cnt: number }).cnt;
  if (deptCount > 0) return;

  const now = new Date();
  const isoOffset = (hoursDelta: number) => new Date(now.getTime() + hoursDelta * 3600_000).toISOString();
  const todayStr = now.toISOString().slice(0, 10);

  db.exec('BEGIN IMMEDIATE');
  try {
    // Departments
    const insertDept = db.prepare('INSERT INTO departments (code, name, floor, phone_ext) VALUES (?, ?, ?, ?)');
    insertDept.run('CARD', 'Cardiology & Telemetry', '3rd Floor East', '3100');
    insertDept.run('GMED', 'General & Internal Medicine', '2nd Floor West', '2100');
    insertDept.run('PATH', 'Clinical Pathology Lab', '1st Floor North', '1400');
    insertDept.run('TRIA', 'Acute Triage & Nursing', '1st Floor Main', '1100');
    insertDept.run('RADI', 'Diagnostic Imaging', 'Basement Level B1', '1800');
    insertDept.run('BILL', 'Revenue & Patient Billing', '4th Floor Admin', '4200');

    // Synthetic Staff & Patient Users (Non-admin evaluation personas use synthetic demo sentinel)
    const demoHash = 'SYNTHETIC_DEMO_ONLY';
    const demoSalt = 'SYNTHETIC_DEMO_ONLY';
    const insertUser = db.prepare(`
      INSERT INTO users (email, full_name, role, password_hash, salt, department_id, is_active, is_synthetic_demo, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)
    `);

    const doc1User = Number(insertUser.run('dr.vance@medicore.synthetic', 'Dr. Elena Vance, MD', 'doctor', demoHash, demoSalt, 1, isoOffset(-720)).lastInsertRowid);
    const doc2User = Number(insertUser.run('dr.okonkwo@medicore.synthetic', 'Dr. Samuel Okonkwo, MD', 'doctor', demoHash, demoSalt, 2, isoOffset(-720)).lastInsertRowid);
    const doc3User = Number(insertUser.run('dr.lin@medicore.synthetic', 'Dr. Mei Lin, MD', 'doctor', demoHash, demoSalt, 1, isoOffset(-720)).lastInsertRowid);
    const nurse1User = Number(insertUser.run('nurse.reyes@medicore.synthetic', 'Clara Reyes, RN', 'nurse', demoHash, demoSalt, 2, isoOffset(-720)).lastInsertRowid);
    const recep1User = Number(insertUser.run('frontdesk.miller@medicore.synthetic', 'Jordan Miller', 'receptionist', demoHash, demoSalt, 4, isoOffset(-720)).lastInsertRowid);
    const lab1User = Number(insertUser.run('lab.chen@medicore.synthetic', 'David Chen, MLS', 'lab_tech', demoHash, demoSalt, 3, isoOffset(-720)).lastInsertRowid);
    const bill1User = Number(insertUser.run('billing.patel@medicore.synthetic', 'Priya Patel, CPC', 'billing', demoHash, demoSalt, 6, isoOffset(-720)).lastInsertRowid);

    const pat1User = Number(insertUser.run('maya.chen@patient.synthetic', 'Maya Chen (Synthetic)', 'patient', demoHash, demoSalt, null, isoOffset(-500)).lastInsertRowid);
    const pat2User = Number(insertUser.run('arthur.pendelton@patient.synthetic', 'Arthur Pendelton (Synthetic)', 'patient', demoHash, demoSalt, null, isoOffset(-500)).lastInsertRowid);

    // Providers
    const insertProvider = db.prepare(`
      INSERT INTO providers (user_id, department_id, specialty, license_no, timezone, slot_minutes)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const prov1 = Number(insertProvider.run(doc1User, 1, 'Interventional Cardiology', 'SYN-MD-88401', 'America/New_York', 30).lastInsertRowid);
    const prov2 = Number(insertProvider.run(doc2User, 2, 'Internal Medicine', 'SYN-MD-88402', 'America/New_York', 30).lastInsertRowid);
    const prov3 = Number(insertProvider.run(doc3User, 1, 'Electrophysiology', 'SYN-MD-88403', 'America/Chicago', 30).lastInsertRowid);

    // Provider schedules (Mon-Fri 08:00-17:00)
    const insertSched = db.prepare(`
      INSERT INTO provider_schedules (provider_id, day_of_week, start_time, end_time, is_active)
      VALUES (?, ?, ?, ?, 1)
    `);
    for (const pid of [prov1, prov2, prov3]) {
      for (const dow of [1, 2, 3, 4, 5]) {
        insertSched.run(pid, dow, '08:00', '17:00');
      }
    }

    // Synthetic Patients
    const insertPatient = db.prepare(`
      INSERT INTO patients (user_id, mrn, full_name, dob, gender, phone, email, address, blood_group, allergies, emergency_contact, primary_provider_id, timezone, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const p1 = Number(insertPatient.run(pat1User, 'MC-2026-1001', 'Maya Chen', '1989-04-14', 'Female', '555-0101', 'maya.chen@patient.synthetic', '412 Oakridge Ave, Synthetic City', 'O+', 'Penicillin (mild rash)', 'Liam Chen · 555-0199', prov1, 'America/New_York', isoOffset(-480)).lastInsertRowid);
    const p2 = Number(insertPatient.run(pat2User, 'MC-2026-1002', 'Arthur Pendelton', '1964-11-02', 'Male', '555-0102', 'arthur.pendelton@patient.synthetic', '88 Harbor Way, Synthetic City', 'A+', 'None reported', 'Martha Pendelton · 555-0188', prov2, 'America/New_York', isoOffset(-480)).lastInsertRowid);
    const p3 = Number(insertPatient.run(null, 'MC-2026-1003', 'Sofia Morales', '1995-07-23', 'Female', '555-0103', 'sofia.morales@patient.synthetic', '19 Cedar Terrace, Synthetic City', 'B-', 'Sulfa drugs', 'Elena Morales · 555-0177', prov1, 'America/New_York', isoOffset(-420)).lastInsertRowid);
    const p4 = Number(insertPatient.run(null, 'MC-2026-1004', 'Marcus Vance-Kerr', '1978-02-19', 'Male', '555-0104', 'marcus.vk@patient.synthetic', '704 Meadow Ln, Synthetic City', 'AB+', 'Latex', 'Hannah Kerr · 555-0166', prov2, 'America/Chicago', isoOffset(-360)).lastInsertRowid);
    const p5 = Number(insertPatient.run(null, 'MC-2026-1005', 'Nadia Al-Mansoor', '1957-09-30', 'Female', '555-0105', 'nadia.al@patient.synthetic', '250 Beacon St, Synthetic City', 'O-', 'None reported', 'Tariq Al-Mansoor · 555-0155', prov3, 'America/New_York', isoOffset(-300)).lastInsertRowid);

    // Consents (all patients start with clinical_care=1, lab_sharing=1, fhir_exchange=1, synthetic_analytics=1, except p4 has fhir_exchange=0 to demonstrate consent denial!)
    const insertConsent = db.prepare(`
      INSERT INTO consents (patient_id, scope, granted, updated_by_user_id, reason, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const pid of [p1, p2, p3, p4, p5]) {
      insertConsent.run(pid, 'clinical_care', 1, pid === p1 ? pat1User : recep1User, 'Initial synthetic intake authorization', isoOffset(-300));
      insertConsent.run(pid, 'lab_sharing', 1, pid === p1 ? pat1User : recep1User, 'Diagnostic laboratory result sharing', isoOffset(-300));
      insertConsent.run(pid, 'fhir_exchange', pid === p4 ? 0 : 1, recep1User, pid === p4 ? 'Patient opted out of external FHIR exchange' : 'Interoperability consent active', isoOffset(-300));
      insertConsent.run(pid, 'synthetic_analytics', 1, recep1User, 'De-identified operational analytics', isoOffset(-300));
    }

    // Appointments (completed, in_progress, checked_in, scheduled)
    const insertAppt = db.prepare(`
      INSERT INTO appointments (patient_id, provider_id, department_id, start_utc, end_utc, timezone, status, reason, checked_in_at, cancelled_reason, created_by_user_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const a1 = Number(insertAppt.run(p1, prov1, 1, isoOffset(-48), isoOffset(-47.5), 'America/New_York', 'completed', 'Annual cardiovascular checkup & ECG review', isoOffset(-48.2), null, recep1User, isoOffset(-96), isoOffset(-47)).lastInsertRowid);
    const a2 = Number(insertAppt.run(p2, prov2, 2, isoOffset(-24), isoOffset(-23.5), 'America/New_York', 'completed', 'Metabolic panel & blood pressure follow-up', isoOffset(-24.25), null, recep1User, isoOffset(-72), isoOffset(-23)).lastInsertRowid);
    const a3 = Number(insertAppt.run(p3, prov1, 1, isoOffset(-1), isoOffset(-0.5), 'America/New_York', 'in_progress', 'Intermittent palpitations evaluation', isoOffset(-1.15), null, recep1User, isoOffset(-48), isoOffset(-0.9)).lastInsertRowid);
    const a4 = Number(insertAppt.run(p1, prov1, 1, isoOffset(2), isoOffset(2.5), 'America/New_York', 'scheduled', 'Follow-up lipid & telemetry review', null, null, recep1User, isoOffset(-24), isoOffset(-24)).lastInsertRowid);
    const a5 = Number(insertAppt.run(p4, prov2, 2, isoOffset(4), isoOffset(4.5), 'America/Chicago', 'checked_in', 'Persistent fatigue & glucose screening', isoOffset(-0.1), null, recep1User, isoOffset(-36), isoOffset(-0.1)).lastInsertRowid);
    const a6 = Number(insertAppt.run(p5, prov3, 1, isoOffset(26), isoOffset(26.5), 'America/New_York', 'scheduled', 'Pacemaker rhythm check', null, null, recep1User, isoOffset(-12), isoOffset(-12)).lastInsertRowid);

    // Waiting List
    db.prepare(`
      INSERT INTO waiting_list (patient_id, department_id, provider_id, preferred_date, priority, notes, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?)
    `).run(p2, 1, prov1, todayStr, 'urgent', 'Requested earlier Cardiology follow-up slot if cancellation occurs', isoOffset(-6));

    // Encounters
    const insertEnc = db.prepare(`
      INSERT INTO encounters (appointment_id, patient_id, provider_id, department_id, status, chief_complaint, vitals_json, clinical_notes, started_at, closed_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const e1 = Number(insertEnc.run(a1, p1, prov1, 1, 'closed', 'Routine cardiac wellness & exercise tolerance', JSON.stringify({ bpSystolic: 118, bpDiastolic: 76, heartRateBpm: 68, temperatureC: 36.7, spo2Percent: 99 }), 'Normal sinus rhythm, good functional capacity. Continue preventive lifestyle plan.', isoOffset(-48), isoOffset(-47.3), isoOffset(-47.3)).lastInsertRowid);
    const e2 = Number(insertEnc.run(a2, p2, prov2, 2, 'signed_off', 'Elevated home fasting blood glucose readings', JSON.stringify({ bpSystolic: 136, bpDiastolic: 84, heartRateBpm: 74, temperatureC: 36.8, spo2Percent: 98 }), 'Reviewed home logs; ordered repeat fasting plasma glucose and serum potassium.', isoOffset(-24), null, isoOffset(-23.2)).lastInsertRowid);
    const e3 = Number(insertEnc.run(a3, p3, prov1, 1, 'in_progress', 'Mild palpitations after caffeine intake', JSON.stringify({ bpSystolic: 122, bpDiastolic: 78, heartRateBpm: 88, temperatureC: 36.6, spo2Percent: 99 }), 'Initial nurse intake complete. Awaiting CBC/Hemoglobin and CRP lab values.', isoOffset(-1), null, isoOffset(-0.8)).lastInsertRowid);

    // Diagnoses
    const insertDiag = db.prepare(`
      INSERT INTO diagnoses (encounter_id, patient_id, icd_code, description, severity, recorded_by_user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertDiag.run(e1, p1, 'Z00.00', 'General adult medical examination without abnormal findings', 'mild', doc1User, isoOffset(-47.5));
    insertDiag.run(e2, p2, 'R73.03', 'Prediabetes / impaired fasting glucose (synthetic record)', 'moderate', doc2User, isoOffset(-23.4));
    insertDiag.run(e3, p3, 'R00.2', 'Palpitations under outpatient evaluation', 'mild', doc1User, isoOffset(-0.7));

    // Prescriptions
    const insertRx = db.prepare(`
      INSERT INTO prescriptions (encounter_id, patient_id, provider_id, medication_name, dosage, unit, frequency, route, duration_days, instructions, status, verified_by_user_id, dispensed_by_user_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertRx.run(e2, p2, prov2, 'Metformin Hydrochloride', 500, 'mg', 'Once daily with evening meal', 'oral', 90, 'Monitor fasting glucose weekly', 'dispensed', nurse1User, nurse1User, isoOffset(-23.3), isoOffset(-22));
    insertRx.run(e3, p3, prov1, 'Magnesium Glycinate', 200, 'mg', 'Once daily at bedtime', 'oral', 30, 'Avoid excess caffeine during Holter window', 'ordered', null, null, isoOffset(-0.6), isoOffset(-0.6));

    // Lab Orders & Results
    const insertLabOrder = db.prepare(`
      INSERT INTO lab_orders (encounter_id, patient_id, ordered_by_provider_id, test_code, test_name, expected_unit, ref_min, ref_max, priority, status, rejection_reason, ordered_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const lo1 = Number(insertLabOrder.run(e1, p1, prov1, 'HGB', 'Hemoglobin (Hgb)', 'g/dL', 12.0, 17.5, 'routine', 'completed', null, isoOffset(-47.8), isoOffset(-45.5)).lastInsertRowid);
    const lo2 = Number(insertLabOrder.run(e2, p2, prov2, 'GLU', 'Fasting Plasma Glucose', 'mg/dL', 70, 99, 'urgent', 'completed', null, isoOffset(-23.8), isoOffset(-21.9)).lastInsertRowid);
    const lo3 = Number(insertLabOrder.run(e3, p3, prov1, 'K', 'Serum Potassium (K+)', 'mmol/L', 3.5, 5.1, 'stat', 'in_analysis', null, isoOffset(-0.7), null).lastInsertRowid);
    insertLabOrder.run(e3, p3, prov1, 'CRP', 'C-Reactive Protein', 'mg/L', 0.0, 5.0, 'routine', 'ordered', null, isoOffset(-0.6), null);

    const insertLabResult = db.prepare(`
      INSERT INTO lab_results (lab_order_id, patient_id, result_value, unit, flag, notes, entered_by_user_id, released_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertLabResult.run(lo1, p1, 13.8, 'g/dL', 'normal', 'Within reference bounds', lab1User, isoOffset(-45.5));
    insertLabResult.run(lo2, p2, 114, 'mg/dL', 'abnormal', 'Slightly above fasting reference upper bound', lab1User, isoOffset(-21.9));

    // Invoices
    const insertInvoice = db.prepare(`
      INSERT INTO invoices (invoice_no, patient_id, encounter_id, items_json, subtotal_cents, tax_cents, total_cents, status, paid_at, payment_method, created_by_user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertInvoice.run('INV-2026-0041', p1, e1, JSON.stringify([{ description: 'Cardiology Consultation (Synthetic)', quantity: 1, unitPriceCents: 18500 }, { description: 'Hemoglobin Assay (HGB)', quantity: 1, unitPriceCents: 3500 }]), 22000, 0, 22000, 'paid', isoOffset(-40), 'synthetic_insurance', bill1User, isoOffset(-46));
    insertInvoice.run('INV-2026-0042', p2, e2, JSON.stringify([{ description: 'Internal Medicine Follow-up (Synthetic)', quantity: 1, unitPriceCents: 14500 }, { description: 'Fasting Plasma Glucose (GLU)', quantity: 1, unitPriceCents: 2800 }]), 17300, 0, 17300, 'issued', null, null, bill1User, isoOffset(-21));

    // Sandbox Notifications (including 1 delayed notification for incident testing)
    const insertNotif = db.prepare(`
      INSERT INTO notifications (recipient_user_id, patient_id, channel, recipient_addr, subject, body, status, attempts, next_retry_at, last_error, created_at, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertNotif.run(pat1User, p1, 'email', 'maya.chen@patient.synthetic', 'Lab Result Released: Hemoglobin (Hgb)', 'Your synthetic lab result for order #' + lo1 + ' is ready in the Patient Portal.', 'sent', 1, null, null, isoOffset(-45.4), isoOffset(-45.4));
    insertNotif.run(pat2User, p2, 'sms', '555-0102', 'Appointment Reminder', 'Synthetic reminder: Follow-up invoice INV-2026-0042 has been issued.', 'delayed', 2, isoOffset(0.25), 'Simulated sandbox SMS gateway timeout (504)', isoOffset(-2), null);

    // Initial Audit Trail
    const insertAudit = db.prepare(`
      INSERT INTO audit_logs (request_id, actor_user_id, actor_role, action, resource_type, resource_id, outcome, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertAudit.run('req-seed-001', doc1User, 'doctor', 'SIGN_OFF_ENCOUNTER', 'encounter', String(e1), 'ALLOWED', JSON.stringify({ patientId: p1 }), isoOffset(-47.3));
    insertAudit.run('req-seed-002', lab1User, 'lab_tech', 'RELEASE_LAB_RESULT', 'lab_order', String(lo2), 'ALLOWED', JSON.stringify({ testCode: 'GLU', flag: 'abnormal' }), isoOffset(-21.9));
    insertAudit.run('req-seed-003', recep1User, 'receptionist', 'READ_CLINICAL_NOTES', 'encounter', String(e1), 'DENIED', JSON.stringify({ reason: 'least_privilege_role_boundary' }), isoOffset(-18));

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
