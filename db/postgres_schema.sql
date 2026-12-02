-- MediCore Reference PostgreSQL Schema (Assessment 03)
-- Enforces overlapping appointment prevention at the DB engine level using btree_gist.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE departments (
  id SERIAL PRIMARY KEY,
  code VARCHAR(16) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  floor VARCHAR(64) NOT NULL,
  phone_ext VARCHAR(16) NOT NULL
);

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  role VARCHAR(32) NOT NULL CHECK (role IN ('patient','receptionist','doctor','nurse','lab_tech','billing','admin')),
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE providers (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  department_id INTEGER NOT NULL REFERENCES departments(id),
  specialty VARCHAR(120) NOT NULL,
  license_no VARCHAR(64) NOT NULL UNIQUE,
  timezone VARCHAR(64) NOT NULL DEFAULT 'America/New_York',
  slot_minutes INTEGER NOT NULL DEFAULT 30
);

CREATE TABLE patients (
  id SERIAL PRIMARY KEY,
  user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  mrn VARCHAR(32) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  dob DATE NOT NULL,
  gender VARCHAR(32) NOT NULL,
  phone VARCHAR(32) NOT NULL,
  email VARCHAR(255) NOT NULL,
  address TEXT NOT NULL,
  blood_group VARCHAR(16) NOT NULL,
  allergies TEXT NOT NULL DEFAULT 'None reported',
  emergency_contact VARCHAR(200) NOT NULL,
  primary_provider_id INTEGER REFERENCES providers(id),
  timezone VARCHAR(64) NOT NULL DEFAULT 'America/New_York',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE appointments (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  provider_id INTEGER NOT NULL REFERENCES providers(id),
  department_id INTEGER NOT NULL REFERENCES departments(id),
  start_utc TIMESTAMPTZ NOT NULL,
  end_utc TIMESTAMPTZ NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'America/New_York',
  status VARCHAR(32) NOT NULL CHECK (status IN ('scheduled','checked_in','in_progress','completed','cancelled','no_show')),
  reason TEXT NOT NULL,
  checked_in_at TIMESTAMPTZ,
  cancelled_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_utc > start_utc),
  EXCLUDE USING gist (
    provider_id WITH =,
    tstzrange(start_utc, end_utc, '[)') WITH &&
  ) WHERE (status IN ('scheduled', 'checked_in', 'in_progress'))
);
