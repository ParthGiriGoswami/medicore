import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionUser } from '../../shared/types.ts';
import { apiFetch, ApiClientError } from '../api.ts';

interface BillingViewProps {
  user: SessionUser;
}

export function BillingView({ user }: BillingViewProps) {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [newInv, setNewInv] = useState({
    patientId: 1,
    description: 'Outpatient Clinical Consultation (Synthetic)',
    unitPriceDollars: '165.00',
  });

  const { data: invoicesData, isLoading } = useQuery({
    queryKey: ['invoices', user.id],
    queryFn: () => apiFetch<{ invoices: Array<Record<string, unknown>> }>('/api/v1/invoices'),
  });

  const { data: patientsData } = useQuery({
    queryKey: ['patients', user.id],
    queryFn: () => apiFetch<{ patients: Array<Record<string, unknown>> }>('/api/v1/patients'),
    enabled: ['billing', 'admin'].includes(user.role),
  });

  const canCreateInvoice = ['billing', 'admin'].includes(user.role);

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const cents = Math.round(Number(newInv.unitPriceDollars) * 100);
    if (!Number.isFinite(cents) || cents < 100) {
      setFeedback({ type: 'err', text: 'Amount must be at least $1.00.' });
      return;
    }
    try {
      await apiFetch('/api/v1/invoices', {
        method: 'POST',
        body: JSON.stringify({
          patientId: Number(newInv.patientId),
          items: [{ description: newInv.description, quantity: 1, unitPriceCents: cents }],
          issueImmediately: true,
        }),
      });
      setFeedback({ type: 'ok', text: 'Synthetic invoice issued.' });
      await qc.invalidateQueries({ queryKey: ['invoices'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const handlePay = async (invoiceId: number, method: 'synthetic_card' | 'synthetic_insurance') => {
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/invoices/${invoiceId}/pay`, {
        method: 'POST',
        idempotencyKey: `pay-inv-${invoiceId}`,
        body: JSON.stringify({ paymentMethod: method }),
      });
      setFeedback({ type: 'ok', text: `Invoice #${invoiceId} paid (${method.replace('_', ' ')}).` });
      await qc.invalidateQueries({ queryKey: ['invoices'] });
    } catch (err) {
      const apiErr = err as ApiClientError;
      setFeedback({ type: 'err', text: `${apiErr.code}: ${apiErr.message}` });
    }
  };

  const invoices = invoicesData?.invoices || [];
  const patients = patientsData?.patients || [];

  const exportCsv = () => {
    const header = 'InvoiceNo,Patient,Status,TotalUSD,CreatedAt';
    const rows = invoices.map((i) =>
      [i.invoice_no, `"${String(i.patient_name)}"`, i.status, (Number(i.total_cents) / 100).toFixed(2), i.created_at].join(','),
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'medicore-synthetic-invoices.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const fieldCls =
    'w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            Synthetic Billing &amp; Invoices
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Idempotent synthetic payment processing prevents duplicate charges on network retries.
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
        >
          Download CSV Ledger
        </button>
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

      {canCreateInvoice && (
        <form onSubmit={handleCreateInvoice} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Patient</label>
            <select
              value={newInv.patientId}
              onChange={(e) => setNewInv({ ...newInv, patientId: Number(e.target.value) })}
              className={fieldCls}
            >
              {patients.map((p) => (
                <option key={String(p.id)} value={Number(p.id)}>
                  {String(p.full_name)} ({String(p.mrn)})
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Line Item Description</label>
            <input
              type="text"
              required
              value={newInv.description}
              onChange={(e) => setNewInv({ ...newInv, description: e.target.value })}
              className={fieldCls}
            />
          </div>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Amount ($)</label>
              <input
                type="number"
                step="0.01"
                required
                value={newInv.unitPriceDollars}
                onChange={(e) => setNewInv({ ...newInv, unitPriceDollars: e.target.value })}
                className={`${fieldCls} font-mono`}
              />
            </div>
            <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer">
              Issue
            </button>
          </div>
        </form>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4">Invoice No</th>
                <th className="py-2.5 px-4">Patient</th>
                <th className="py-2.5 px-4">Line Items</th>
                <th className="py-2.5 px-4 text-right">Total</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {invoices.map((inv) => {
                const id = Number(inv.id);
                const items = (inv.items as Array<{ description: string }>) || [];
                return (
                  <tr key={id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                    <td className="py-2.5 px-4 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {String(inv.invoice_no)}
                    </td>
                    <td className="py-2.5 px-4 text-xs">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{String(inv.patient_name)}</div>
                      <div className="font-mono text-slate-500 dark:text-slate-400">{String(inv.patient_mrn)}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {items.map((it) => it.description).join(', ')}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      ${(Number(inv.total_cents) / 100).toFixed(2)}
                    </td>
                    <td className="py-2.5 px-4 text-xs font-semibold">
                      <span
                        className={
                          inv.status === 'paid'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : inv.status === 'void'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }
                      >
                        {String(inv.status)}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                      {inv.status === 'issued' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handlePay(id, 'synthetic_card')}
                            className="px-2.5 py-1 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded cursor-pointer"
                          >
                            Pay (Synthetic Card)
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePay(id, 'synthetic_insurance')}
                            className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            Insurance
                          </button>
                        </>
                      )}
                      {inv.status === 'paid' && (
                        <span className="text-xs text-slate-400 dark:text-slate-500 font-mono">
                          Paid · {String(inv.payment_method || '').replace('_', ' ')}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!isLoading && invoices.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No invoices found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
