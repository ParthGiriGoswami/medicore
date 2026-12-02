import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LAB_TEST_CATALOG, type SessionUser } from '../../shared/types.ts';
import { apiFetch, ApiClientError } from '../api.ts';

interface EncountersViewProps {
  user: SessionUser;
}

export function EncountersView({ user }: EncountersViewProps) {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [newApptId, setNewApptId] = useState('');
  const [newComplaint, setNewComplaint] = useState('');

  const [notesDraft, setNotesDraft] = useState('');
  const [vitalsDraft, setVitalsDraft] = useState({
    bpSystolic: 120,
    bpDiastolic: 80,
    heartRateBpm: 72,
    temperatureC: 36.7,
    spo2Percent: 98,
  });

  const [diag, setDiag] = useState({ icdCode: 'I10', description: 'Essential hypertension monitoring (synthetic)', severity: 'mild' });

  const [rx, setRx] = useState({
    medicationName: 'Lisinopril',
    dosage: 10,
    unit: 'mg',
    frequency: 'Once daily',
    route: 'oral',
    durationDays: 30,
    instructions: 'Monitor morning blood pressure',
  });

  const [labCode, setLabCode] = useState<'HGB' | 'GLU' | 'K' | 'WBC' | 'CREAT' | 'CRP'>('GLU');
  const [labPriority, setLabPriority] = useState<'routine' | 'urgent' | 'stat'>('routine');

  const { data: encList } = useQuery({
    queryKey: ['encounters', user.id],
    queryFn: () => apiFetch<{ encounters: Array<Record<string, unknown>> }>('/api/v1/encounters'),
  });

  const { data: apptsData } = useQuery({
    queryKey: ['appointments', user.id],
    queryFn: () => apiFetch<{ appointments: Array<Record<string, unknown>> }>('/api/v1/appointments'),
    enabled: ['doctor', 'nurse', 'admin'].includes(user.role),
  });

  const {
    data: detail,
    error: detailError,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ['encounter-detail', selectedId],
    queryFn: async () => {
      const res = await apiFetch<{
        encounter: Record<string, unknown>;
        diagnoses: Array<Record<string, unknown>>;
        prescriptions: Array<Record<string, unknown>>;
        labOrders: Array<Record<string, unknown>>;
      }>(`/api/v1/encounters/${selectedId}`);
      setNotesDraft(String(res.encounter.clinical_notes || ''));
      const v = (res.encounter.vitals || {}) as typeof vitalsDraft;
      if (v.bpSystolic) setVitalsDraft(v);
      return res;
    },
    enabled: Boolean(selectedId),
    retry: false,
  });

  const { data: rxList } = useQuery({
    queryKey: ['prescriptions', user.id],
    queryFn: () => apiFetch<{ prescriptions: Array<Record<string, unknown>> }>('/api/v1/prescriptions'),
  });

  const encounters = encList?.encounters || [];
  const checkedInAppts = (apptsData?.appointments || []).filter((a) =>
    ['scheduled', 'checked_in'].includes(String(a.status)),
  );
  const canEditClinical = ['doctor', 'nurse', 'admin'].includes(user.role);
  const isDoctorOrAdmin = ['doctor', 'admin'].includes(user.role);

  const handleOpenEncounter = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiFetch<{ encounter: { id: number } }>('/api/v1/encounters', {
        method: 'POST',
        body: JSON.stringify({ appointmentId: Number(newApptId), chiefComplaint: newComplaint }),
      });
      setNewApptId('');
      setNewComplaint('');
      setSelectedId(res.encounter.id);
      setFeedback({ type: 'ok', text: `Encounter #${res.encounter.id} opened.` });
      await qc.invalidateQueries({ queryKey: ['encounters'] });
      await qc.invalidateQueries({ queryKey: ['appointments'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const handleSaveEncounter = async (nextStatus?: string) => {
    if (!selectedId) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/encounters/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          clinicalNotes: notesDraft,
          vitals: vitalsDraft,
          ...(nextStatus ? { status: nextStatus } : {}),
        }),
      });
      setFeedback({ type: 'ok', text: nextStatus ? `Encounter transitioned to ${nextStatus}.` : 'Vitals & clinical notes saved.' });
      await refetchDetail();
      await qc.invalidateQueries({ queryKey: ['encounters'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const handleAddDiagnosis = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/encounters/${selectedId}/diagnoses`, {
        method: 'POST',
        body: JSON.stringify(diag),
      });
      setFeedback({ type: 'ok', text: `Diagnosis ${diag.icdCode.toUpperCase()} recorded.` });
      await refetchDetail();
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const handleAddPrescription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !detail) return;
    setFeedback(null);
    try {
      await apiFetch('/api/v1/prescriptions', {
        method: 'POST',
        body: JSON.stringify({
          encounterId: selectedId,
          patientId: Number(detail.encounter.patient_id),
          ...rx,
          dosage: Number(rx.dosage),
          durationDays: Number(rx.durationDays),
        }),
      });
      setFeedback({ type: 'ok', text: `Prescription for ${rx.medicationName} ordered.` });
      await refetchDetail();
      await qc.invalidateQueries({ queryKey: ['prescriptions'] });
    } catch (err) {
      const apiErr = err as ApiClientError;
      setFeedback({ type: 'err', text: `${apiErr.code}: ${apiErr.message}` });
    }
  };

  const handleTransitionRx = async (rxId: number, status: string) => {
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/prescriptions/${rxId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await refetchDetail();
      await qc.invalidateQueries({ queryKey: ['prescriptions'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const handleOrderLab = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !detail) return;
    setFeedback(null);
    try {
      await apiFetch('/api/v1/lab-orders', {
        method: 'POST',
        body: JSON.stringify({
          encounterId: selectedId,
          patientId: Number(detail.encounter.patient_id),
          testCode: labCode,
          priority: labPriority,
        }),
      });
      setFeedback({ type: 'ok', text: `Lab order ${labCode} submitted to Pathology.` });
      await refetchDetail();
      await qc.invalidateQueries({ queryKey: ['lab-orders'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const fieldCls =
    'px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
          Clinical Encounters &amp; Prescriptions
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Reading encounter details enforces care relationship and active patient clinical_care consent on the server.
        </p>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-3.5 rounded-lg border text-xs ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {canEditClinical && checkedInAppts.length > 0 && (
        <form onSubmit={handleOpenEncounter} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Open Encounter from Appointment</label>
            <select
              required
              value={newApptId}
              onChange={(e) => setNewApptId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="">Select scheduled / checked-in appointment...</option>
              {checkedInAppts.map((a) => (
                <option key={String(a.id)} value={String(a.id)}>
                  #{String(a.id)} · {String(a.patient_name)} ({String(a.status)})
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[240px] flex-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Chief Complaint</label>
            <input
              type="text"
              required
              value={newComplaint}
              onChange={(e) => setNewComplaint(e.target.value)}
              placeholder="e.g. Follow-up blood pressure and symptom check"
              className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer"
          >
            Start Encounter
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Encounters List */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300">
            Encounters ({encounters.length})
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {encounters.map((enc) => {
              const id = Number(enc.id);
              const active = selectedId === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSelectedId(id)}
                  className={`w-full text-left p-4 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer ${
                    active ? 'bg-sky-50/60 dark:bg-sky-950/40' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">ENC-{id} · {String(enc.patient_mrn)}</span>
                    <span className="font-semibold text-sky-700 dark:text-sky-400">{String(enc.status).replace('_', ' ')}</span>
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1">{String(enc.patient_name)}</div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 truncate">{String(enc.chief_complaint)}</p>
                  <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                    {String(enc.provider_name)} · {String(enc.department_name)}
                  </div>
                </button>
              );
            })}
            {encounters.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">No clinical encounters available.</div>
            )}
          </div>
        </div>

        {/* Encounter Detail & Care Actions */}
        <div className="lg:col-span-7 space-y-5">
          {!selectedId && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              Select an encounter on the left to inspect vitals, clinical notes, diagnoses, prescriptions, and lab orders.
            </div>
          )}

          {selectedId && detailError && (
            <div role="alert" className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 rounded-lg p-5 text-sm text-red-900 dark:text-red-200">
              <div className="font-semibold">Access Blocked by Server Authorization</div>
              <p className="text-xs mt-1 font-mono">
                {(detailError as ApiClientError).code}: {(detailError as ApiClientError).message}
              </p>
            </div>
          )}

          {selectedId && detail && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    ENC-{String(detail.encounter.id)} · {String(detail.encounter.patient_mrn)} · Blood {String(detail.encounter.blood_group)}
                  </div>
                  <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    {String(detail.encounter.patient_name)}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    Allergies: {String(detail.encounter.allergies)} · Status: <span className="font-semibold text-sky-700 dark:text-sky-400">{String(detail.encounter.status)}</span>
                  </p>
                </div>
                {canEditClinical && detail.encounter.status !== 'closed' && (
                  <div className="flex items-center gap-2">
                    {detail.encounter.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => handleSaveEncounter('in_progress')}
                        className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Mark In Progress
                      </button>
                    )}
                    {isDoctorOrAdmin && detail.encounter.status === 'in_progress' && (
                      <button
                        type="button"
                        onClick={() => handleSaveEncounter('signed_off')}
                        className="px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer"
                      >
                        Sign Off
                      </button>
                    )}
                    {isDoctorOrAdmin && ['in_progress', 'signed_off'].includes(String(detail.encounter.status)) && (
                      <button
                        type="button"
                        onClick={() => handleSaveEncounter('closed')}
                        className="px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg cursor-pointer"
                      >
                        Close Encounter
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Vitals & Notes */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Vitals &amp; Clinical Notes</h3>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">BP Sys (mmHg)</label>
                    <input
                      type="number"
                      disabled={!canEditClinical}
                      value={vitalsDraft.bpSystolic}
                      onChange={(e) => setVitalsDraft({ ...vitalsDraft, bpSystolic: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded bg-slate-50/50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">BP Dia (mmHg)</label>
                    <input
                      type="number"
                      disabled={!canEditClinical}
                      value={vitalsDraft.bpDiastolic}
                      onChange={(e) => setVitalsDraft({ ...vitalsDraft, bpDiastolic: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded bg-slate-50/50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Heart Rate</label>
                    <input
                      type="number"
                      disabled={!canEditClinical}
                      value={vitalsDraft.heartRateBpm}
                      onChange={(e) => setVitalsDraft({ ...vitalsDraft, heartRateBpm: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded bg-slate-50/50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Temp (°C)</label>
                    <input
                      type="number"
                      step="0.1"
                      disabled={!canEditClinical}
                      value={vitalsDraft.temperatureC}
                      onChange={(e) => setVitalsDraft({ ...vitalsDraft, temperatureC: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded bg-slate-50/50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">SpO2 (%)</label>
                    <input
                      type="number"
                      disabled={!canEditClinical}
                      value={vitalsDraft.spo2Percent}
                      onChange={(e) => setVitalsDraft({ ...vitalsDraft, spo2Percent: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded bg-slate-50/50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
                <textarea
                  rows={3}
                  disabled={!canEditClinical}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                />
                {canEditClinical && (
                  <button
                    type="button"
                    onClick={() => handleSaveEncounter()}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    Save Vitals &amp; Notes
                  </button>
                )}
              </div>

              {/* Diagnoses */}
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Recorded Diagnoses ({detail.diagnoses.length})</h3>
                <div className="space-y-1.5">
                  {detail.diagnoses.map((d) => (
                    <div key={String(d.id)} className="text-xs flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
                      <span className="text-slate-800 dark:text-slate-200">
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 mr-2">{String(d.icd_code)}</span>
                        {String(d.description)}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400 font-medium">{String(d.severity)}</span>
                    </div>
                  ))}
                </div>
                {isDoctorOrAdmin && (
                  <form onSubmit={handleAddDiagnosis} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      required
                      value={diag.icdCode}
                      onChange={(e) => setDiag({ ...diag, icdCode: e.target.value })}
                      placeholder="ICD-10"
                      className={`w-24 font-mono ${fieldCls}`}
                    />
                    <input
                      type="text"
                      required
                      value={diag.description}
                      onChange={(e) => setDiag({ ...diag, description: e.target.value })}
                      placeholder="Diagnosis description"
                      className={`flex-1 min-w-[180px] ${fieldCls}`}
                    />
                    <select
                      value={diag.severity}
                      onChange={(e) => setDiag({ ...diag, severity: e.target.value })}
                      className={fieldCls}
                    >
                      <option value="mild">mild</option>
                      <option value="moderate">moderate</option>
                      <option value="severe">severe</option>
                    </select>
                    <button type="submit" className="px-3 py-1.5 text-xs font-semibold bg-sky-700 dark:bg-sky-600 text-white rounded-lg cursor-pointer">
                      Add Diagnosis
                    </button>
                  </form>
                )}
              </div>

              {/* Prescriptions & Lab Orders */}
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Prescriptions ({detail.prescriptions.length})</h3>
                <div className="space-y-2">
                  {detail.prescriptions.map((p) => (
                    <div key={String(p.id)} className="text-xs flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-slate-100 dark:border-slate-800">
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{String(p.medication_name)}</span>
                        <span className="font-mono text-slate-600 dark:text-slate-300 ml-2">
                          {String(p.dosage)} {String(p.unit)} · {String(p.frequency)} · {String(p.duration_days)}d
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sky-700 dark:text-sky-400">{String(p.status)}</span>
                        {canEditClinical && p.status === 'ordered' && (
                          <button
                            type="button"
                            onClick={() => handleTransitionRx(Number(p.id), 'verified')}
                            className="px-2 py-0.5 text-[11px] border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            Verify
                          </button>
                        )}
                        {canEditClinical && p.status === 'verified' && (
                          <button
                            type="button"
                            onClick={() => handleTransitionRx(Number(p.id), 'dispensed')}
                            className="px-2 py-0.5 text-[11px] border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 rounded hover:bg-emerald-50 dark:hover:bg-emerald-950/60 cursor-pointer"
                          >
                            Dispense
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {isDoctorOrAdmin && (
                  <form onSubmit={handleAddPrescription} className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <input
                      type="text"
                      required
                      value={rx.medicationName}
                      onChange={(e) => setRx({ ...rx, medicationName: e.target.value })}
                      placeholder="Medication"
                      className={fieldCls}
                    />
                    <div className="flex gap-1">
                      <input
                        type="number"
                        required
                        value={rx.dosage}
                        onChange={(e) => setRx({ ...rx, dosage: Number(e.target.value) })}
                        className={`w-16 font-mono ${fieldCls}`}
                      />
                      <select
                        value={rx.unit}
                        onChange={(e) => setRx({ ...rx, unit: e.target.value })}
                        className={fieldCls}
                      >
                        <option value="mg">mg</option>
                        <option value="mcg">mcg</option>
                        <option value="mL">mL</option>
                      </select>
                    </div>
                    <input
                      type="text"
                      required
                      value={rx.frequency}
                      onChange={(e) => setRx({ ...rx, frequency: e.target.value })}
                      placeholder="Frequency"
                      className={fieldCls}
                    />
                    <button type="submit" className="px-3 py-1.5 text-xs font-semibold bg-sky-700 dark:bg-sky-600 text-white rounded-lg cursor-pointer">
                      Prescribe
                    </button>
                  </form>
                )}
              </div>

              {isDoctorOrAdmin && (
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Order Laboratory Test</h3>
                  <form onSubmit={handleOrderLab} className="flex flex-wrap gap-2">
                    <select
                      value={labCode}
                      onChange={(e) => setLabCode(e.target.value as typeof labCode)}
                      className={fieldCls}
                    >
                      {Object.entries(LAB_TEST_CATALOG).map(([code, meta]) => (
                        <option key={code} value={code}>
                          {code} — {meta.name} ({meta.unit})
                        </option>
                      ))}
                    </select>
                    <select
                      value={labPriority}
                      onChange={(e) => setLabPriority(e.target.value as typeof labPriority)}
                      className={fieldCls}
                    >
                      <option value="routine">routine</option>
                      <option value="urgent">urgent</option>
                      <option value="stat">stat</option>
                    </select>
                    <button type="submit" className="px-3 py-1.5 text-xs font-semibold bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg cursor-pointer">
                      Submit Lab Order
                    </button>
                  </form>
                </div>
              )}
            </div>
          )}

          {/* Global Prescriptions Reference */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
              Active Medication Orders ({rxList?.prescriptions.length || 0})
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {(rxList?.prescriptions || []).slice(0, 6).map((r) => (
                <div key={String(r.id)} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{String(r.medication_name)}</span>
                    <span className="text-slate-500 dark:text-slate-400 ml-2">for {String(r.patient_name)}</span>
                  </div>
                  <span className="font-mono text-slate-600 dark:text-slate-300">
                    {String(r.dosage)} {String(r.unit)} · {String(r.status)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
