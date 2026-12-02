import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ROLE_LABELS, type SessionUser } from '../../shared/types.ts';
import { apiFetch } from '../api.ts';

interface OverviewViewProps {
  user: SessionUser;
  onNavigate: (tab: string) => void;
}

export function OverviewView({ user, onNavigate }: OverviewViewProps) {
  const { data: apptsData, isLoading: loadingAppts } = useQuery({
    queryKey: ['appointments', user.id],
    queryFn: () => apiFetch<{ appointments: Array<Record<string, unknown>> }>('/api/v1/appointments'),
  });

  const { data: patientsData } = useQuery({
    queryKey: ['patients', user.id],
    queryFn: () => apiFetch<{ patients: Array<Record<string, unknown>>; total: number }>('/api/v1/patients'),
  });

  const canViewLabs = ['patient', 'doctor', 'nurse', 'lab_tech', 'admin'].includes(user.role);
  const { data: labsData } = useQuery({
    queryKey: ['lab-orders', user.id],
    queryFn: () => apiFetch<{ labOrders: Array<Record<string, unknown>> }>('/api/v1/lab-orders'),
    enabled: canViewLabs,
  });

  const canViewInvoices = ['patient', 'billing', 'admin'].includes(user.role);
  const { data: invoicesData } = useQuery({
    queryKey: ['invoices', user.id],
    queryFn: () => apiFetch<{ invoices: Array<Record<string, unknown>> }>('/api/v1/invoices'),
    enabled: canViewInvoices,
  });

  const { data: notifData } = useQuery({
    queryKey: ['notifications', user.id],
    queryFn: () => apiFetch<{ notifications: Array<Record<string, unknown>> }>('/api/v1/notifications'),
  });

  const appts = apptsData?.appointments || [];
  const activeAppts = appts.filter((a) => ['scheduled', 'checked_in', 'in_progress'].includes(String(a.status)));
  const pendingLabs = (labsData?.labOrders || []).filter((l) => l.status !== 'completed' && l.status !== 'rejected');
  const unpaidInvoices = (invoicesData?.invoices || []).filter((i) => i.status === 'issued');
  const totalUnpaidCents = unpaidInvoices.reduce((s, i) => s + Number(i.total_cents || 0), 0);
  const notifications = notifData?.notifications || [];

  const cardCls = 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5';

  return (
    <div className="space-y-8">
      <div>
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          Signed in as {user.fullName} · {ROLE_LABELS[user.role]}
        </p>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 tracking-tight">
          {ROLE_LABELS[user.role]} Workspace
        </h1>
      </div>

      {/* Flat Single-Elevation Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className={cardCls}>
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Appointments</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1.5">
            {loadingAppts ? '—' : activeAppts.length}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('appointments')}
            className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline mt-3 cursor-pointer"
          >
            Open schedule
          </button>
        </div>

        <div className={cardCls}>
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {user.role === 'patient' ? 'My Health Record' : 'Synthetic Patients'}
          </div>
          <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1.5">
            {patientsData?.total ?? '—'}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('patients')}
            className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline mt-3 cursor-pointer"
          >
            {user.role === 'patient' ? 'Manage consents & FHIR' : 'View directory'}
          </button>
        </div>

        {canViewLabs ? (
          <div className={cardCls}>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Pending Lab Orders</div>
            <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1.5">
              {pendingLabs.length}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('labs')}
              className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline mt-3 cursor-pointer"
            >
              Open laboratory queue
            </button>
          </div>
        ) : (
          <div className={cardCls}>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Clinical Record Access</div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-2">
              Restricted by least-privilege RBAC
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
              Clinical notes &amp; lab values are blocked for {ROLE_LABELS[user.role]}.
            </p>
          </div>
        )}

        {canViewInvoices ? (
          <div className={cardCls}>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Outstanding Invoices</div>
            <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1.5">
              ${(totalUnpaidCents / 100).toFixed(2)}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('billing')}
              className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline mt-3 cursor-pointer"
            >
              View {unpaidInvoices.length} issued invoice(s)
            </button>
          </div>
        ) : (
          <div className={cardCls}>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Sandbox Notifications</div>
            <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1.5">
              {notifications.length}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-3">
              {notifications.filter((n) => n.status === 'delayed').length} delayed awaiting retry
            </p>
          </div>
        )}
      </div>

      {/* Upcoming Schedule Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Recent &amp; Upcoming Appointments
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Filtered server-side for your role and clinical relationship.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('appointments')}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            Manage Schedule
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4">Start (UTC)</th>
                <th className="py-2.5 px-4">Patient</th>
                <th className="py-2.5 px-4">Provider · Department</th>
                <th className="py-2.5 px-4">Reason</th>
                <th className="py-2.5 px-4 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {appts.slice(0, 6).map((a) => (
                <tr key={String(a.id)} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                  <td className="py-2.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                    {String(a.start_utc).slice(0, 16).replace('T', ' ')}
                  </td>
                  <td className="py-2.5 px-4">
                    <span className="font-medium text-slate-900 dark:text-slate-100">{String(a.patient_name)}</span>
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-mono ml-2">{String(a.patient_mrn)}</span>
                  </td>
                  <td className="py-2.5 px-4 text-xs text-slate-600 dark:text-slate-300">
                    {String(a.provider_name)} · {String(a.department_name)}
                  </td>
                  <td className="py-2.5 px-4 text-xs text-slate-700 dark:text-slate-300 max-w-xs truncate">
                    {String(a.reason)}
                  </td>
                  <td className="py-2.5 px-4 text-right text-xs font-medium">
                    <span
                      className={
                        a.status === 'completed'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : a.status === 'cancelled' || a.status === 'no_show'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-sky-700 dark:text-sky-400'
                      }
                    >
                      {String(a.status).replace('_', ' ')}
                    </span>
                  </td>
                </tr>
              ))}
              {!loadingAppts && appts.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No appointments found for this role.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
