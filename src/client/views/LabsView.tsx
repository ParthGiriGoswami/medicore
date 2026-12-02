import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import type { SessionUser } from '../../shared/types.ts';
import { apiFetch, ApiClientError } from '../api.ts';

interface LabsViewProps {
  user: SessionUser;
}

const SAMPLE_BATCH = [
  { record_id: 'SYN-001', test_code: 'HGB', result_value: 14.2, unit: 'g/dL' },
  { record_id: 'SYN-002', test_code: 'GLU', result_value: 118, unit: 'mg/dL' },
  { record_id: 'SYN-003', test_code: 'K', result_value: 4.1, unit: 'mg/dL' },
  { record_id: 'SYN-004', test_code: 'CRP', result_value: null, unit: 'mg/L' },
];

export function LabsView({ user }: LabsViewProps) {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [activeOrder, setActiveOrder] = useState<Record<string, unknown> | null>(null);
  const [resultForm, setResultForm] = useState({ patientId: '', resultValue: '', unit: '', notes: '' });
  const [batchInput, setBatchInput] = useState(JSON.stringify(SAMPLE_BATCH, null, 2));
  const [batchResult, setBatchResult] = useState<Record<string, unknown> | null>(null);

  const { data: labsData, isLoading } = useQuery({
    queryKey: ['lab-orders', user.id],
    queryFn: () => apiFetch<{ labOrders: Array<Record<string, unknown>> }>('/api/v1/lab-orders'),
  });

  const canProcessLab = ['lab_tech', 'admin'].includes(user.role);
  const canCollectSpecimen = ['lab_tech', 'nurse', 'admin'].includes(user.role);
  const canValidateBatch = ['lab_tech', 'doctor', 'admin'].includes(user.role);

  const transitionOrder = async (orderId: number, status: string) => {
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/lab-orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback({ type: 'ok', text: `Lab order #${orderId} updated to ${status}.` });
      await qc.invalidateQueries({ queryKey: ['lab-orders'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const openResultEntry = (order: Record<string, unknown>) => {
    setActiveOrder(order);
    setResultForm({
      patientId: String(order.patient_id),
      resultValue: '',
      unit: String(order.expected_unit),
      notes: 'Analyzed per standard synthetic lab SOP',
    });
  };

  const submitResult = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/lab-orders/${activeOrder.id}/result`, {
        method: 'POST',
        body: JSON.stringify({
          patientId: Number(resultForm.patientId),
          resultValue: Number(resultForm.resultValue),
          unit: resultForm.unit,
          notes: resultForm.notes,
        }),
      });
      setFeedback({ type: 'ok', text: `Result for order #${activeOrder.id} verified and released.` });
      setActiveOrder(null);
      await qc.invalidateQueries({ queryKey: ['lab-orders'] });
    } catch (err) {
      const apiErr = err as ApiClientError;
      setFeedback({ type: 'err', text: `${apiErr.code}: ${apiErr.message}` });
    }
  };

  const runBatchValidation = async () => {
    setFeedback(null);
    try {
      const parsed = JSON.parse(batchInput);
      const res = await apiFetch<{ validation: Record<string, unknown> }>('/api/v1/analytics/validate-dataset', {
        method: 'POST',
        body: JSON.stringify({ records: parsed }),
      });
      setBatchResult(res.validation);
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const orders = labsData?.labOrders || [];
  const fieldCls =
    'w-full px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
          Laboratory Orders &amp; Python Quality Validation
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Enforces specimen workflow transitions, unit matching, and patient ID verification before releasing results.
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

      {/* Result Entry Panel */}
      {activeOrder && canProcessLab && (
        <form onSubmit={submitResult} className="bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-800 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Enter Lab Result · Order #{String(activeOrder.id)} ({String(activeOrder.test_code)} — {String(activeOrder.test_name)})
            </h2>
            <button type="button" onClick={() => setActiveOrder(null)} className="text-xs text-slate-500 dark:text-slate-400 cursor-pointer">
              Cancel
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Expected Unit: <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{String(activeOrder.expected_unit)}</span> · Reference Range:{' '}
            <span className="font-mono">
              {String(activeOrder.ref_min)} – {String(activeOrder.ref_max)}
            </span>{' '}
            · Expected Patient ID: <span className="font-mono">{String(activeOrder.patient_id)}</span>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Verify Patient ID</label>
              <input
                type="number"
                required
                value={resultForm.patientId}
                onChange={(e) => setResultForm({ ...resultForm, patientId: e.target.value })}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Numeric Value</label>
              <input
                type="number"
                step="0.01"
                required
                value={resultForm.resultValue}
                onChange={(e) => setResultForm({ ...resultForm, resultValue: e.target.value })}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Unit</label>
              <input
                type="text"
                required
                value={resultForm.unit}
                onChange={(e) => setResultForm({ ...resultForm, unit: e.target.value })}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Tech Notes</label>
              <input
                type="text"
                value={resultForm.notes}
                onChange={(e) => setResultForm({ ...resultForm, notes: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
              />
            </div>
          </div>
          <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer">
            Verify &amp; Release Result
          </button>
        </form>
      )}

      {/* Lab Orders Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4">Order</th>
                <th className="py-2.5 px-4">Patient</th>
                <th className="py-2.5 px-4">Test · Ref Range</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Result</th>
                <th className="py-2.5 px-4 text-right">Workflow</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {orders.map((o) => {
                const id = Number(o.id);
                const status = String(o.status);
                return (
                  <tr key={id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                      #{id} · {String(o.priority)}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{String(o.patient_name)}</div>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400">{String(o.patient_mrn)}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {String(o.test_code)} — {String(o.test_name)}
                      </div>
                      <div className="font-mono text-slate-500 dark:text-slate-400">
                        Ref: {String(o.ref_min)}–{String(o.ref_max)} {String(o.expected_unit)}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-xs font-semibold">
                      <span
                        className={
                          status === 'completed'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : status === 'rejected'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-sky-700 dark:text-sky-400'
                        }
                      >
                        {status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs tabular-nums">
                      {o.result_value !== null && o.result_value !== undefined ? (
                        <span
                          className={
                            o.flag === 'critical'
                              ? 'text-red-700 dark:text-red-400 font-bold'
                              : o.flag === 'abnormal'
                                ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                : 'text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {String(o.result_value)} {String(o.result_unit)} ({String(o.flag)})
                        </span>
                      ) : (
                        <span className="text-slate-400 dark:text-slate-500">Pending</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                      {canCollectSpecimen && status === 'ordered' && (
                        <button
                          type="button"
                          onClick={() => transitionOrder(id, 'specimen_collected')}
                          className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          Collect Specimen
                        </button>
                      )}
                      {canProcessLab && status === 'specimen_collected' && (
                        <button
                          type="button"
                          onClick={() => transitionOrder(id, 'in_analysis')}
                          className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          Start Analysis
                        </button>
                      )}
                      {canProcessLab && ['ordered', 'specimen_collected', 'in_analysis'].includes(status) && (
                        <button
                          type="button"
                          onClick={() => openResultEntry(o)}
                          className="px-2.5 py-1 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded cursor-pointer"
                        >
                          Enter Result
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!isLoading && orders.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No laboratory orders found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Python Clinical Dataset Batch Validator (Assessment 05) */}
      {canValidateBatch && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-sky-700 dark:text-sky-400" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Python Synthetic Lab Dataset Validator
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Validates unit compatibility, reference metadata, and quarantines malformed or missing values via Python 3.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={runBatchValidation}
              className="px-4 py-2 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Run Python Validation
            </button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <textarea
              rows={8}
              value={batchInput}
              onChange={(e) => setBatchInput(e.target.value)}
              className="w-full p-3 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded-lg bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 text-xs font-mono overflow-auto max-h-56">
              {batchResult ? JSON.stringify(batchResult, null, 2) : 'Click "Run Python Validation" to inspect valid vs. quarantined records and execution benchmark.'}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
