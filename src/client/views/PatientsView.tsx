import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileCode2, Shield, UserPlus, X } from 'lucide-react';
import { CONSENT_SCOPES, type ConsentScope, type SessionUser } from '../../shared/types.ts';
import { apiFetch, ApiClientError } from '../api.ts';

interface PatientsViewProps {
  user: SessionUser;
}

const SCOPE_DESCRIPTIONS: Record<ConsentScope, string> = {
  clinical_care: 'Allow assigned clinicians (doctors & nurses) to view clinical notes and diagnoses',
  lab_sharing: 'Allow sharing laboratory test results within care teams',
  fhir_exchange: 'Permit exporting synthetic FHIR R4 Patient/Encounter/Observation bundles',
  synthetic_analytics: 'Include de-identified operational metrics in Python hospital reports',
};

export function PatientsView({ user }: PatientsViewProps) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [showRegister, setShowRegister] = useState(false);
  const [selectedPatientId, setSelectedPatientId] = useState<number | null>(
    user.role === 'patient' ? user.patientId : null,
  );
  const [fhirOutput, setFhirOutput] = useState<{ title: string; json?: string; error?: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [consentReason, setConsentReason] = useState('Patient preference updated via portal');

  const [newPatient, setNewPatient] = useState({
    fullName: '',
    dob: '1988-08-12',
    gender: 'Female',
    phone: '555-0133',
    email: '',
    address: '215 Willow Way, Synthetic City',
    bloodGroup: 'A+',
    allergies: 'None reported',
    emergencyContact: 'Sam Doe · 555-0191',
  });

  const { data: patientsData, isLoading } = useQuery({
    queryKey: ['patients', user.id, search],
    queryFn: () =>
      apiFetch<{ patients: Array<Record<string, unknown>>; total: number }>(
        `/api/v1/patients?search=${encodeURIComponent(search)}`,
      ),
  });

  const { data: consentData, refetch: refetchConsents } = useQuery({
    queryKey: ['consents', selectedPatientId],
    queryFn: () =>
      apiFetch<{
        consents: Array<{ scope: ConsentScope; granted: number; reason: string; updated_at: string }>;
        history: Array<{ id: number; scope: string; granted: number; reason: string; changed_at: string }>;
      }>(`/api/v1/consents/${selectedPatientId}`),
    enabled: Boolean(selectedPatientId),
  });

  const canRegister = ['receptionist', 'admin'].includes(user.role);
  const canEditConsent = ['patient', 'receptionist', 'admin'].includes(user.role);
  const canExportFhir = ['patient', 'doctor', 'admin'].includes(user.role);

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await apiFetch('/api/v1/patients', {
        method: 'POST',
        body: JSON.stringify(newPatient),
      });
      setShowRegister(false);
      setNewPatient({
        fullName: '',
        dob: '1988-08-12',
        gender: 'Female',
        phone: '555-0133',
        email: '',
        address: '215 Willow Way, Synthetic City',
        bloodGroup: 'A+',
        allergies: 'None reported',
        emergencyContact: 'Sam Doe · 555-0191',
      });
      await qc.invalidateQueries({ queryKey: ['patients'] });
    } catch (err) {
      setFormError((err as Error).message);
    }
  };

  const handleToggleConsent = async (scope: ConsentScope, currentGranted: number) => {
    if (!selectedPatientId) return;
    setFormError(null);
    try {
      await apiFetch(`/api/v1/consents/${selectedPatientId}`, {
        method: 'PUT',
        body: JSON.stringify({
          scope,
          granted: currentGranted !== 1,
          reason: consentReason || 'Updated consent preference',
        }),
      });
      await refetchConsents();
    } catch (err) {
      setFormError((err as Error).message);
    }
  };

  const handleFhirExport = async (patientId: number, patientName: string) => {
    setFhirOutput(null);
    try {
      const bundle = await apiFetch<Record<string, unknown>>(`/api/v1/fhir/Patient/${patientId}`);
      setFhirOutput({
        title: `FHIR R4 Bundle · ${patientName}`,
        json: JSON.stringify(bundle, null, 2),
      });
    } catch (err) {
      const apiErr = err as ApiClientError;
      setFhirOutput({
        title: `FHIR R4 Export Blocked · ${patientName}`,
        error: `${apiErr.code}: ${apiErr.message} (Request ID: ${apiErr.requestId})`,
      });
    }
  };

  const patients = patientsData?.patients || [];
  const inputCls =
    'w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            {user.role === 'patient' ? 'My Patient Profile & Consents' : 'Patient Registry & Consents'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {['receptionist', 'billing'].includes(user.role)
              ? 'Clinical fields (allergies, blood group) are omitted for your role.'
              : 'Manage synthetic patient demographics, consent scopes, and FHIR R4 interoperability.'}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {user.role !== 'patient' && (
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, MRN, email..."
              className="px-3.5 py-2 text-sm border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-56 focus:outline-none focus:ring-2 focus:ring-sky-600"
            />
          )}
          {canRegister && (
            <button
              type="button"
              onClick={() => setShowRegister(!showRegister)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Register Patient
            </button>
          )}
        </div>
      </div>

      {formError && (
        <div role="alert" className="p-3.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 text-sm text-red-800 dark:text-red-200">
          {formError}
        </div>
      )}

      {showRegister && canRegister && (
        <form onSubmit={handleCreatePatient} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">New Synthetic Patient Intake</h2>
            <button type="button" onClick={() => setShowRegister(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Full Name</label>
            <input type="text" required value={newPatient.fullName} onChange={(e) => setNewPatient({ ...newPatient, fullName: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Email</label>
            <input type="email" required value={newPatient.email} onChange={(e) => setNewPatient({ ...newPatient, email: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Date of Birth</label>
            <input type="date" required value={newPatient.dob} onChange={(e) => setNewPatient({ ...newPatient, dob: e.target.value })} className={`${inputCls} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Phone</label>
            <input type="text" required value={newPatient.phone} onChange={(e) => setNewPatient({ ...newPatient, phone: e.target.value })} className={`${inputCls} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Blood Group</label>
            <select value={newPatient.bloodGroup} onChange={(e) => setNewPatient({ ...newPatient, bloodGroup: e.target.value })} className={inputCls}>
              {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'].map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Emergency Contact</label>
            <input type="text" required value={newPatient.emergencyContact} onChange={(e) => setNewPatient({ ...newPatient, emergencyContact: e.target.value })} className={inputCls} />
          </div>
          <div className="sm:col-span-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRegister(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer"
            >
              Save Synthetic Patient
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className={`${selectedPatientId ? 'lg:col-span-7' : 'lg:col-span-12'} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">MRN</th>
                  <th className="py-2.5 px-4">Patient</th>
                  <th className="py-2.5 px-4">DOB · Gender</th>
                  {['patient', 'doctor', 'nurse', 'admin'].includes(user.role) && (
                    <th className="py-2.5 px-4">Blood · Allergies</th>
                  )}
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {patients.map((p) => {
                  const pid = Number(p.id);
                  return (
                    <tr key={pid} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                        {String(p.mrn)}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{String(p.full_name)}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{String(p.email)}</div>
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums whitespace-nowrap">
                        {String(p.dob)} · {String(p.gender)}
                      </td>
                      {['patient', 'doctor', 'nurse', 'admin'].includes(user.role) && (
                        <td className="py-2.5 px-4 text-xs text-slate-600 dark:text-slate-300">
                          <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{String(p.blood_group || '—')}</span>
                          <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                          <span>{String(p.allergies || 'None')}</span>
                        </td>
                      )}
                      <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => setSelectedPatientId(pid)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/60 rounded border border-sky-200 dark:border-sky-800 cursor-pointer"
                        >
                          <Shield className="w-3 h-3" />
                          Consents
                        </button>
                        {canExportFhir && (
                          <button
                            type="button"
                            onClick={() => handleFhirExport(pid, String(p.full_name))}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded border border-slate-200 dark:border-slate-700 cursor-pointer"
                          >
                            <FileCode2 className="w-3 h-3" />
                            FHIR R4
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!isLoading && patients.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                      No matching synthetic patients found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Granular Consent Drawer */}
        {selectedPatientId && (
          <aside className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  Consent Governance (#{selectedPatientId})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Revoking a scope immediately enforces server-side access denials and writes an audit record.
                </p>
              </div>
              {user.role !== 'patient' && (
                <button
                  type="button"
                  onClick={() => setSelectedPatientId(null)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {canEditConsent && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Audit Reason for Change</label>
                <input
                  type="text"
                  value={consentReason}
                  onChange={(e) => setConsentReason(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                />
              </div>
            )}

            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {CONSENT_SCOPES.map((scope) => {
                const row = consentData?.consents.find((c) => c.scope === scope);
                const granted = row?.granted ?? 0;
                return (
                  <div key={scope} className="p-3.5 flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100">{scope}</div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{SCOPE_DESCRIPTIONS[scope]}</p>
                    </div>
                    {canEditConsent ? (
                      <button
                        type="button"
                        onClick={() => handleToggleConsent(scope, granted)}
                        className={`px-3 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer border ${
                          granted === 1
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
                            : 'bg-red-50 dark:bg-red-950/50 text-red-800 dark:text-red-300 border-red-200 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-900/50'
                        }`}
                      >
                        {granted === 1 ? 'Granted' : 'Revoked'}
                      </button>
                    ) : (
                      <span className={`text-xs font-semibold ${granted === 1 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                        {granted === 1 ? 'Granted' : 'Revoked'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {consentData?.history && consentData.history.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">Recent Consent Changes</h3>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {consentData.history.slice(0, 5).map((h) => (
                    <div key={h.id} className="text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                      <span className="font-mono">
                        {h.scope} → {h.granted === 1 ? 'granted' : 'revoked'}
                      </span>
                      <span className="font-mono text-slate-400 dark:text-slate-500 tabular-nums">{h.changed_at.slice(0, 16)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* FHIR R4 Bundle Output */}
      {fhirOutput && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{fhirOutput.title}</h2>
            <button
              type="button"
              onClick={() => setFhirOutput(null)}
              className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              Close
            </button>
          </div>
          {fhirOutput.error ? (
            <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 text-xs text-red-800 dark:text-red-200 font-mono">
              {fhirOutput.error}
            </div>
          ) : (
            <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto max-h-80 border border-slate-800">
              {fhirOutput.json}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
