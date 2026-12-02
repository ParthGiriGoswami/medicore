# MediCore — Hospital, Appointment & Patient Care Management Platform

MediCore is a synthetic clinical operations platform enforcing least-privilege RBAC, patient consent governance, concurrency-safe scheduling, FHIR R4 interoperability, and Python operational analytics.

> **Synthetic Data Only:** All patients, providers, lab results, and invoices are synthetic. Do not submit real patient records or personal credentials.

## Architecture Overview

```
React + TypeScript + TanStack Query (Vite SPA)
        │  Authorization: Bearer <HMAC-SHA256 revocable token>
        ▼
Express REST API v1 (/api/v1/*) + Zod Validation + RBAC + Audit Hooks
        ├──► SQLite Relational Store (WAL, FK constraints, overlap trigger, idempotency_keys)
        ├──► Python 3 Clinical Analytics Engine (services/analytics/clinical_analytics.py)
        └──► FHIR R4 Bundle Exporter & Sandbox Notification Outbox
```

### Design Decisions & Trade-Offs
- **Runtime Persistence (`node:sqlite` + PostgreSQL Reference Schema):** Uses Node 22 built-in `node:sqlite` (`WAL` mode, `BEGIN IMMEDIATE` write locks, and `trg_prevent_appointment_overlap` trigger) for zero-dependency single-container preview reliability, alongside `db/postgres_schema.sql` using `EXCLUDE USING gist` for multi-node PostgreSQL deployments.
- **Session Revocation:** Bearer tokens are signed with HMAC-SHA256 (`MEDICORE_SESSION_SECRET` or ephemeral in-memory secret) and verified against the `sessions` table (`revoked_at IS NULL`) on every request. Tokens are stored strictly in React memory.
- **Consent & Least-Privilege RBAC:** Receptionists and Billing Officers are blocked server-side (`403`) from clinical encounter notes, diagnoses, and lab values. Revoking `clinical_care` or `fhir_exchange` consent immediately blocks access (`403`) and writes an `ALLOWED`/`DENIED` record to `audit_logs`.

## Local Setup & Commands

```bash
npm install
npm run dev          # Starts Express + Vite on port 3000
npm run lint         # TypeScript verification
npm test             # Vitest + Supertest API/RBAC/concurrency suite
python3 -m unittest discover -s services/analytics -p "test_*.py"
npm run build        # Production client bundle
```

## Incident & Security Scenarios Covered
1. **Overlapping Doctor Appointments:** Rejected inside a `BEGIN IMMEDIATE` transaction + SQLite trigger (`409 APPOINTMENT_CONFLICT`) with optional waiting-list fallback.
2. **Unauthorized / Cross-Patient Record Access:** Enforced via role guards, relationship checks, and IDOR verification (`403`), recorded in `audit_logs`.
3. **Incorrect Lab Result Association & Unit Mismatch:** Server rejects `patientId` mismatches (`409 PATIENT_MISMATCH`) and unit mismatches (`400 UNIT_MISMATCH`).
4. **Delayed Notifications:** Outbox tracks attempts and errors (`delayed` status) with controlled retry via `/api/v1/notifications/:id/retry`.
5. **Duplicate Requests:** `Idempotency-Key` support on appointment booking and synthetic invoice payments prevents double bookings or double charges.
