import { z } from 'zod';

export type UserRole =
  | 'patient'
  | 'receptionist'
  | 'doctor'
  | 'nurse'
  | 'lab_tech'
  | 'billing'
  | 'admin';

export const USER_ROLES: readonly UserRole[] = [
  'patient',
  'receptionist',
  'doctor',
  'nurse',
  'lab_tech',
  'billing',
  'admin',
] as const;

export const ROLE_LABELS: Record<UserRole, string> = {
  patient: 'Patient',
  receptionist: 'Receptionist',
  doctor: 'Doctor',
  nurse: 'Nurse',
  lab_tech: 'Laboratory Technician',
  billing: 'Billing Officer',
  admin: 'Hospital Administrator',
};

export type ConsentScope =
  | 'clinical_care'
  | 'lab_sharing'
  | 'fhir_exchange'
  | 'synthetic_analytics';

export const CONSENT_SCOPES: readonly ConsentScope[] = [
  'clinical_care',
  'lab_sharing',
  'fhir_exchange',
  'synthetic_analytics',
] as const;

export type AppointmentStatus =
  | 'scheduled'
  | 'checked_in'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'no_show';

export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  scheduled: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_progress', 'cancelled', 'no_show'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export type EncounterStatus = 'open' | 'in_progress' | 'signed_off' | 'closed';

export const ENCOUNTER_TRANSITIONS: Record<EncounterStatus, EncounterStatus[]> = {
  open: ['in_progress', 'closed'],
  in_progress: ['signed_off', 'closed'],
  signed_off: ['closed'],
  closed: [],
};

export type PrescriptionStatus = 'ordered' | 'verified' | 'dispensed' | 'cancelled';

export const PRESCRIPTION_TRANSITIONS: Record<PrescriptionStatus, PrescriptionStatus[]> = {
  ordered: ['verified', 'cancelled'],
  verified: ['dispensed', 'cancelled'],
  dispensed: [],
  cancelled: [],
};

export type LabOrderStatus =
  | 'ordered'
  | 'specimen_collected'
  | 'in_analysis'
  | 'completed'
  | 'rejected';

export const LAB_ORDER_TRANSITIONS: Record<LabOrderStatus, LabOrderStatus[]> = {
  ordered: ['specimen_collected', 'rejected'],
  specimen_collected: ['in_analysis', 'rejected'],
  in_analysis: ['completed', 'rejected'],
  completed: [],
  rejected: [],
};

export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'void';

export const INVOICE_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  draft: ['issued', 'void'],
  issued: ['paid', 'void'],
  paid: [],
  void: [],
};

export const LAB_TEST_CATALOG: Record<
  string,
  { name: string; unit: string; refMin: number; refMax: number }
> = {
  HGB: { name: 'Hemoglobin (Hgb)', unit: 'g/dL', refMin: 12.0, refMax: 17.5 },
  GLU: { name: 'Fasting Plasma Glucose', unit: 'mg/dL', refMin: 70, refMax: 99 },
  K: { name: 'Serum Potassium (K+)', unit: 'mmol/L', refMin: 3.5, refMax: 5.1 },
  WBC: { name: 'White Blood Cell Count', unit: '10^9/L', refMin: 4.5, refMax: 11.0 },
  CREAT: { name: 'Serum Creatinine', unit: 'mg/dL', refMin: 0.6, refMax: 1.3 },
  CRP: { name: 'C-Reactive Protein', unit: 'mg/L', refMin: 0.0, refMax: 5.0 },
};

// Validation schemas
export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6).max(128),
});

export const adminClaimSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: z.string().min(6).max(128),
});

export const registerPatientSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
  gender: z.enum(['Female', 'Male', 'Non-binary', 'Prefer not to say']),
  phone: z.string().trim().min(7).max(30),
  address: z.string().trim().min(3).max(240),
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown']),
  allergies: z.string().trim().max(240).optional().default('None reported'),
  emergencyContact: z.string().trim().min(3).max(160),
  timezone: z.string().trim().min(2).max(64).optional().default('UTC'),
});

export const createPatientSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
  gender: z.enum(['Female', 'Male', 'Non-binary', 'Prefer not to say']),
  phone: z.string().trim().min(7).max(30),
  email: z.string().trim().email(),
  address: z.string().trim().min(3).max(240),
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown']),
  allergies: z.string().trim().max(240).optional().default('None reported'),
  emergencyContact: z.string().trim().min(3).max(160),
  primaryProviderId: z.number().int().positive().nullable().optional(),
  timezone: z.string().trim().min(2).max(64).optional().default('UTC'),
});

export const createAppointmentSchema = z.object({
  patientId: z.number().int().positive(),
  providerId: z.number().int().positive(),
  startUtc: z.string().datetime({ offset: true }),
  durationMinutes: z.number().int().min(10).max(180).default(30),
  timezone: z.string().trim().min(2).max(64).default('America/New_York'),
  reason: z.string().trim().min(3).max(240),
  addToWaitlistOnConflict: z.boolean().optional().default(false),
});

export const transitionStatusSchema = z.object({
  status: z.string().trim().min(2).max(40),
  reason: z.string().trim().max(240).optional(),
});

export const updateEncounterSchema = z.object({
  chiefComplaint: z.string().trim().min(2).max(400).optional(),
  clinicalNotes: z.string().trim().max(4000).optional(),
  vitals: z
    .object({
      bpSystolic: z.number().int().min(40).max(280),
      bpDiastolic: z.number().int().min(20).max(180),
      heartRateBpm: z.number().int().min(25).max(240),
      temperatureC: z.number().min(32).max(43),
      spo2Percent: z.number().int().min(50).max(100),
    })
    .optional(),
  status: z.enum(['open', 'in_progress', 'signed_off', 'closed']).optional(),
});

export const createDiagnosisSchema = z.object({
  icdCode: z.string().trim().min(3).max(16),
  description: z.string().trim().min(3).max(240),
  severity: z.enum(['mild', 'moderate', 'severe']),
});

export const createPrescriptionSchema = z.object({
  encounterId: z.number().int().positive(),
  patientId: z.number().int().positive(),
  medicationName: z.string().trim().min(2).max(120),
  dosage: z.number().positive().max(10000),
  unit: z.enum(['mg', 'mcg', 'mL', 'g', 'IU']),
  frequency: z.string().trim().min(2).max(80),
  route: z.enum(['oral', 'IV', 'IM', 'topical', 'inhaled', 'subcutaneous']),
  durationDays: z.number().int().min(1).max(365),
  instructions: z.string().trim().max(300).optional().default('Take as directed'),
});

export const createLabOrderSchema = z.object({
  encounterId: z.number().int().positive(),
  patientId: z.number().int().positive(),
  testCode: z.enum(['HGB', 'GLU', 'K', 'WBC', 'CREAT', 'CRP']),
  priority: z.enum(['routine', 'urgent', 'stat']).default('routine'),
});

export const submitLabResultSchema = z.object({
  patientId: z.number().int().positive(),
  resultValue: z.number().finite().min(0).max(100000),
  unit: z.string().trim().min(1).max(30),
  notes: z.string().trim().max(300).optional().default(''),
});

export const createInvoiceSchema = z.object({
  patientId: z.number().int().positive(),
  encounterId: z.number().int().positive().nullable().optional(),
  items: z
    .array(
      z.object({
        description: z.string().trim().min(2).max(160),
        quantity: z.number().int().min(1).max(100),
        unitPriceCents: z.number().int().min(100).max(10000000),
      }),
    )
    .min(1),
  issueImmediately: z.boolean().optional().default(true),
});

export const payInvoiceSchema = z.object({
  paymentMethod: z.enum(['synthetic_card', 'synthetic_insurance', 'synthetic_ach']),
});

export const updateConsentSchema = z.object({
  scope: z.enum(['clinical_care', 'lab_sharing', 'fhir_exchange', 'synthetic_analytics']),
  granted: z.boolean(),
  reason: z.string().trim().min(3).max(240),
});

export interface SessionUser {
  id: number;
  email: string;
  fullName: string;
  role: UserRole;
  departmentId: number | null;
  providerId: number | null;
  patientId: number | null;
}

export interface ApiErrorShape {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: unknown;
  };
}
