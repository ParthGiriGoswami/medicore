export function buildOpenApiSpec(baseUrl = 'http://localhost:3000') {
  return {
    openapi: '3.1.0',
    info: {
      title: 'MediCore Hospital & Patient Care Platform API',
      version: '1.0.0',
      description:
        'Synthetic clinical operations API with RBAC, consent enforcement, concurrency-safe appointment booking, lab workflow validation, billing, FHIR R4 exchange, and Python operational analytics.',
    },
    servers: [{ url: baseUrl, description: 'MediCore API Server' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'HMAC-JWT',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string', example: 'APPOINTMENT_CONFLICT' },
                message: { type: 'string', example: 'Provider already has an overlapping active appointment' },
                requestId: { type: 'string', example: 'req-9c12b4a0' },
              },
            },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/api/v1/health': {
        get: { summary: 'Liveness & readiness check', security: [], responses: { '200': { description: 'Service ready' } } },
      },
      '/api/v1/auth/login': {
        post: {
          summary: 'Authenticate user and issue revocable Bearer session',
          security: [],
          responses: { '200': { description: 'Session token issued' }, '401': { description: 'Invalid credentials' } },
        },
      },
      '/api/v1/auth/logout': {
        post: { summary: 'Revoke current session token', responses: { '200': { description: 'Session revoked' } } },
      },
      '/api/v1/patients': {
        get: { summary: 'List patients (filtered by RBAC & record ownership)', responses: { '200': { description: 'Paginated patients' } } },
        post: { summary: 'Register synthetic patient record', responses: { '201': { description: 'Patient created' }, '403': { description: 'Forbidden role' } } },
      },
      '/api/v1/providers': {
        get: { summary: 'List hospital departments, providers, and availability schedules', responses: { '200': { description: 'Providers & schedules' } } },
      },
      '/api/v1/appointments': {
        get: { summary: 'List appointments (role-scoped)', responses: { '200': { description: 'Appointments list' } } },
        post: {
          summary: 'Book appointment with overlap guard & Idempotency-Key support',
          responses: {
            '201': { description: 'Appointment booked' },
            '409': { description: 'Overlapping provider appointment conflict' },
          },
        },
      },
      '/api/v1/appointments/{id}/status': {
        patch: {
          summary: 'Transition appointment lifecycle status',
          responses: { '200': { description: 'Status updated' }, '422': { description: 'Invalid transition' } },
        },
      },
      '/api/v1/encounters': {
        get: { summary: 'List encounters (requires clinical_care consent & clinical relationship)', responses: { '200': { description: 'Encounters' }, '403': { description: 'Consent required or role forbidden' } } },
        post: { summary: 'Open encounter from checked-in appointment', responses: { '201': { description: 'Encounter opened' } } },
      },
      '/api/v1/encounters/{id}': {
        get: { summary: 'Get clinical encounter detail (RBAC + consent enforced)', responses: { '200': { description: 'Encounter detail' }, '403': { description: 'Access denied & audited' } } },
        patch: { summary: 'Update vitals, clinical notes, or transition encounter state', responses: { '200': { description: 'Updated' } } },
      },
      '/api/v1/encounters/{id}/diagnoses': {
        post: { summary: 'Record synthetic ICD-10 diagnosis on encounter (doctor only)', responses: { '201': { description: 'Diagnosis added' } } },
      },
      '/api/v1/prescriptions': {
        get: { summary: 'List prescriptions (role & patient scoped)', responses: { '200': { description: 'Prescriptions' } } },
        post: { summary: 'Create validated prescription (doctor only)', responses: { '201': { description: 'Prescription created' }, '400': { description: 'Invalid dosage/duration' } } },
      },
      '/api/v1/lab-orders': {
        get: { summary: 'List lab orders & released results', responses: { '200': { description: 'Lab orders' } } },
        post: { summary: 'Create laboratory order (doctor only)', responses: { '201': { description: 'Lab order created' } } },
      },
      '/api/v1/lab-orders/{id}/result': {
        post: {
          summary: 'Submit lab result with unit & patient-match verification (lab_tech only)',
          responses: {
            '201': { description: 'Result released' },
            '400': { description: 'Unit mismatch or invalid numeric value' },
            '409': { description: 'Patient ID mismatch prevented' },
          },
        },
      },
      '/api/v1/invoices': {
        get: { summary: 'List billing invoices', responses: { '200': { description: 'Invoices' } } },
        post: { summary: 'Create synthetic invoice (billing/admin)', responses: { '201': { description: 'Invoice created' } } },
      },
      '/api/v1/invoices/{id}/pay': {
        post: { summary: 'Record idempotent synthetic payment', responses: { '200': { description: 'Paid' }, '409': { description: 'Already paid' } } },
      },
      '/api/v1/consents/{patientId}': {
        get: { summary: 'Get patient consent preferences & audit history', responses: { '200': { description: 'Consents' } } },
        put: { summary: 'Grant or revoke granular consent scope', responses: { '200': { description: 'Consent updated' } } },
      },
      '/api/v1/fhir/Patient/{id}': {
        get: { summary: 'Export FHIR R4 Patient Bundle (requires active fhir_exchange consent)', responses: { '200': { description: 'FHIR R4 Bundle' }, '403': { description: 'FHIR consent revoked' } } },
      },
      '/api/v1/analytics/operational': {
        get: { summary: 'Run Python operational analytics report (utilization, wait time, turnaround, population)', responses: { '200': { description: 'Analytics JSON' } } },
      },
      '/api/v1/analytics/validate-dataset': {
        post: { summary: 'Validate synthetic lab dataset batch via Python engine', responses: { '200': { description: 'Validation & quarantine report' } } },
      },
      '/api/v1/audit-logs': {
        get: { summary: 'Query tamper-evident access & mutation audit logs (admin only)', responses: { '200': { description: 'Audit events' } } },
      },
    },
  };
}

export function buildPostmanCollection(baseUrl = 'http://localhost:3000') {
  return {
    info: {
      name: 'MediCore Clinical Platform API Collection',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [
      { key: 'baseUrl', value: baseUrl },
      { key: 'token', value: '' },
    ],
    item: [
      {
        name: 'Health Check',
        request: { method: 'GET', url: '{{baseUrl}}/api/v1/health' },
      },
      {
        name: 'Book Appointment (with Idempotency)',
        request: {
          method: 'POST',
          header: [
            { key: 'Authorization', value: 'Bearer {{token}}' },
            { key: 'Content-Type', value: 'application/json' },
            { key: 'Idempotency-Key', value: 'demo-appt-001' },
          ],
          url: '{{baseUrl}}/api/v1/appointments',
          body: {
            mode: 'raw',
            raw: JSON.stringify(
              {
                patientId: 1,
                providerId: 1,
                startUtc: new Date(Date.now() + 72 * 3600_000).toISOString(),
                durationMinutes: 30,
                timezone: 'America/New_York',
                reason: 'Follow-up cardiac consultation',
              },
              null,
              2,
            ),
          },
        },
      },
      {
        name: 'Export FHIR R4 Patient Bundle',
        request: {
          method: 'GET',
          header: [{ key: 'Authorization', value: 'Bearer {{token}}' }],
          url: '{{baseUrl}}/api/v1/fhir/Patient/1',
        },
      },
      {
        name: 'Operational Analytics (Python Engine)',
        request: {
          method: 'GET',
          header: [{ key: 'Authorization', value: 'Bearer {{token}}' }],
          url: '{{baseUrl}}/api/v1/analytics/operational',
        },
      },
    ],
  };
}
