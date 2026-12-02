import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_LABELS, type SessionUser, type UserRole } from '../../shared/types.ts';
import { apiFetch, ApiClientError } from '../api.ts';

interface AdminOpsViewProps {
  user: SessionUser;
}

interface ProbeResult {
  name: string;
  expected: string;
  actualStatus: number;
  actualCode: string;
  requestId: string;
  passed: boolean;
}

export function AdminOpsView({ user }: AdminOpsViewProps) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<'analytics' | 'audit' | 'notifications' | 'users' | 'docs'>('analytics');
  const [auditOutcomeFilter, setAuditOutcomeFilter] = useState('');
  const [probes, setProbes] = useState<ProbeResult[]>([]);
  const [probing, setProbing] = useState(false);

  const isAdmin = user.role === 'admin';

  const { data: analyticsData } = useQuery({
    queryKey: ['analytics-operational'],
    queryFn: () =>
      apiFetch<{
        report: {
          utilization: {
            total_appointments: number;
            utilization_rate_pct: number;
            by_status: Record<string, number>;
            by_department: Array<{ department: string; total: number; completed: number; cancelled_or_no_show: number }>;
          };
          wait_time: { sample_size: number; avg_wait_minutes: number; max_wait_minutes: number };
          lab_turnaround: { total_orders: number; completed_samples: number; avg_turnaround_minutes: number };
          synthetic_population: { consented_patient_count: number; age_brackets: Record<string, number> };
          benchmark_ms: number;
          disclaimer: string;
        };
      }>('/api/v1/analytics/operational'),
    enabled: ['admin', 'doctor', 'nurse', 'receptionist'].includes(user.role),
  });

  const { data: auditData } = useQuery({
    queryKey: ['audit-logs', auditOutcomeFilter],
    queryFn: () =>
      apiFetch<{ auditLogs: Array<Record<string, unknown>> }>(
        `/api/v1/audit-logs${auditOutcomeFilter ? `?outcome=${auditOutcomeFilter}` : ''}`,
      ),
    enabled: isAdmin && subTab === 'audit',
  });

  const { data: notifData } = useQuery({
    queryKey: ['notifications-admin'],
    queryFn: () => apiFetch<{ notifications: Array<Record<string, unknown>> }>('/api/v1/notifications'),
    enabled: subTab === 'notifications',
  });

  const { data: usersData } = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => apiFetch<{ users: Array<Record<string, unknown>> }>('/api/v1/users'),
    enabled: isAdmin && subTab === 'users',
  });

  const { data: openApiData } = useQuery({
    queryKey: ['openapi-spec'],
    queryFn: () => apiFetch<Record<string, unknown>>('/api/v1/openapi.json'),
    enabled: subTab === 'docs',
  });

  const retryNotification = async (id: number) => {
    await apiFetch(`/api/v1/notifications/${id}/retry`, { method: 'POST' });
    await qc.invalidateQueries({ queryKey: ['notifications-admin'] });
  };

  const toggleUserActive = async (targetId: number, currentActive: number) => {
    await apiFetch(`/api/v1/users/${targetId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: currentActive !== 1 }),
    });
    await qc.invalidateQueries({ queryKey: ['admin-users'] });
  };

  const runDiagnosticProbes = async () => {
    setProbing(true);
    const results: ProbeResult[] = [];

    try {
      await apiFetch('/api/v1/prescriptions', {
        method: 'POST',
        body: JSON.stringify({
          encounterId: 1,
          patientId: 1,
          medicationName: 'Amoxicillin',
          dosage: -50,
          unit: 'mg',
          frequency: 'TID',
          route: 'oral',
          durationDays: 7,
        }),
      });
    } catch (err) {
      const e = err as ApiClientError;
      results.push({
        name: 'Reject negative prescription dosage',
        expected: '400 INVALID_PRESCRIPTION',
        actualStatus: e.status,
        actualCode: e.code,
        requestId: e.requestId,
        passed: e.status === 400,
      });
    }

    try {
      await apiFetch('/api/v1/lab-orders/3/result', {
        method: 'POST',
        body: JSON.stringify({ patientId: 1, resultValue: 4.2, unit: 'mmol/L' }),
      });
    } catch (err) {
      const e = err as ApiClientError;
      results.push({
        name: 'Prevent wrong-patient lab result association',
        expected: '409 PATIENT_MISMATCH',
        actualStatus: e.status,
        actualCode: e.code,
        requestId: e.requestId,
        passed: e.status === 409 || e.status === 403,
      });
    }

    try {
      await apiFetch('/api/v1/fhir/Patient/4');
    } catch (err) {
      const e = err as ApiClientError;
      results.push({
        name: 'Block FHIR export when fhir_exchange consent revoked',
        expected: '403 FHIR_CONSENT_REVOKED',
        actualStatus: e.status,
        actualCode: e.code,
        requestId: e.requestId,
        passed: e.status === 403 && e.code === 'FHIR_CONSENT_REVOKED',
      });
    }

    setProbes(results);
    setProbing(false);
    await qc.invalidateQueries({ queryKey: ['audit-logs'] });
  };

  const report = analyticsData?.report;
  const tabBtnCls = (active: boolean) =>
    `px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
      active
        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
    }`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            Operations, Analytics &amp; Governance
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Python operational analytics, tamper-evident audit logs, sandbox notifications, and OpenAPI documentation.
          </p>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          <button type="button" onClick={() => setSubTab('analytics')} className={tabBtnCls(subTab === 'analytics')}>
            Python Analytics
          </button>
          {isAdmin && (
            <button type="button" onClick={() => setSubTab('audit')} className={tabBtnCls(subTab === 'audit')}>
              Audit Logs
            </button>
          )}
          <button type="button" onClick={() => setSubTab('notifications')} className={tabBtnCls(subTab === 'notifications')}>
            Notifications Outbox
          </button>
          {isAdmin && (
            <button type="button" onClick={() => setSubTab('users')} className={tabBtnCls(subTab === 'users')}>
              Staff &amp; Roles
            </button>
          )}
          <button type="button" onClick={() => setSubTab('docs')} className={tabBtnCls(subTab === 'docs')}>
            API Docs &amp; Probes
          </button>
        </div>
      </div>

      {subTab === 'analytics' && report && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <div className="text-xs text-slate-500 dark:text-slate-400">Appointment Utilization</div>
              <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1">
                {report.utilization.utilization_rate_pct}%
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
                {report.utilization.total_appointments} total slots
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <div className="text-xs text-slate-500 dark:text-slate-400">Average Check-In Wait</div>
              <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1">
                {report.wait_time.avg_wait_minutes} min
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
                Max {report.wait_time.max_wait_minutes} min ({report.wait_time.sample_size} samples)
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <div className="text-xs text-slate-500 dark:text-slate-400">Lab Turnaround Time</div>
              <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1">
                {report.lab_turnaround.avg_turnaround_minutes} min
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
                {report.lab_turnaround.completed_samples} / {report.lab_turnaround.total_orders} completed
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <div className="text-xs text-slate-500 dark:text-slate-400">Consented Population</div>
              <div className="font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-1">
                {report.synthetic_population.consented_patient_count}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
                Python runtime: {report.benchmark_ms} ms
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
                Department Utilization Breakdown
              </h2>
              <table className="w-full text-xs">
                <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 text-left">Department</th>
                    <th className="py-2 text-right">Total</th>
                    <th className="py-2 text-right">Completed</th>
                    <th className="py-2 text-right">Cancelled / No-Show</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.utilization.by_department.map((d) => (
                    <tr key={d.department}>
                      <td className="py-2 font-medium text-slate-900 dark:text-slate-100">{d.department}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">{d.total}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{d.completed}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-red-700 dark:text-red-400">{d.cancelled_or_no_show}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
                Synthetic Population Age Brackets
              </h2>
              <div className="space-y-2.5">
                {Object.entries(report.synthetic_population.age_brackets).map(([bracket, count]) => (
                  <div key={bracket} className="flex items-center justify-between text-xs">
                    <span className="font-mono text-slate-700 dark:text-slate-300 w-16">{bracket}</span>
                    <div className="flex-1 mx-3 bg-slate-100 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
                      <div
                        className="bg-sky-700 dark:bg-sky-500 h-full rounded-full"
                        style={{
                          width: `${
                            report.synthetic_population.consented_patient_count > 0
                              ? Math.round((count / report.synthetic_population.consented_patient_count) * 100)
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums w-8 text-right">{count}</span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-4">{report.disclaimer}</p>
            </div>
          </div>
        </div>
      )}

      {subTab === 'audit' && isAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">Tamper-Evident Audit Trail</h2>
            <select
              value={auditOutcomeFilter}
              onChange={(e) => setAuditOutcomeFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="">All Outcomes</option>
              <option value="ALLOWED">ALLOWED</option>
              <option value="DENIED">DENIED</option>
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Request ID</th>
                  <th className="py-2.5 px-4">Actor</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Target</th>
                  <th className="py-2.5 px-4 text-right">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(auditData?.auditLogs || []).map((log) => (
                  <tr key={String(log.id)} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                    <td className="py-2 px-4 font-mono text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                      {String(log.created_at).slice(0, 19).replace('T', ' ')}
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-500 dark:text-slate-400">{String(log.request_id)}</td>
                    <td className="py-2 px-4">
                      <span className="font-medium text-slate-900 dark:text-slate-100">{String(log.actor_email || 'anonymous')}</span>
                      <span className="text-slate-500 dark:text-slate-400 ml-1.5">({String(log.actor_role)})</span>
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-800 dark:text-slate-200">{String(log.action)}</td>
                    <td className="py-2 px-4 font-mono text-slate-600 dark:text-slate-300">
                      {String(log.resource_type)}:{String(log.resource_id)}
                    </td>
                    <td className="py-2 px-4 text-right font-semibold">
                      <span className={log.outcome === 'DENIED' ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>
                        {String(log.outcome)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'notifications' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Email &amp; SMS Sandbox Outbox (Delayed Notification Recovery)
            </h2>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(notifData?.notifications || []).map((n) => (
              <div key={String(n.id)} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    [{String(n.channel).toUpperCase()}] {String(n.subject)}
                  </div>
                  <div className="text-slate-600 dark:text-slate-300 mt-0.5">{String(n.body)}</div>
                  <div className="font-mono text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                    To: {String(n.recipient_addr)} · Attempts: {String(n.attempts)}
                    {n.last_error ? ` · Error: ${String(n.last_error)}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className={`font-semibold ${n.status === 'sent' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                    {String(n.status)}
                  </span>
                  {n.status !== 'sent' && ['receptionist', 'admin'].includes(user.role) && (
                    <button
                      type="button"
                      onClick={() => retryNotification(Number(n.id))}
                      className="px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-md cursor-pointer"
                    >
                      Retry Delivery
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'users' && isAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4">User</th>
                <th className="py-2.5 px-4">Role</th>
                <th className="py-2.5 px-4">Department</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Governance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(usersData?.users || []).map((u) => (
                <tr key={String(u.id)}>
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{String(u.full_name)}</div>
                    <div className="font-mono text-slate-500 dark:text-slate-400">{String(u.email)}</div>
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-700 dark:text-slate-300">{ROLE_LABELS[u.role as UserRole]}</td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{String(u.department_name || 'Hospital-wide')}</td>
                  <td className="py-2.5 px-4 font-semibold">
                    <span className={u.is_active === 1 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                      {u.is_active === 1 ? 'Active' : 'Deactivated'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    {Number(u.id) !== user.id && (
                      <button
                        type="button"
                        onClick={() => toggleUserActive(Number(u.id), Number(u.is_active))}
                        className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {u.is_active === 1 ? 'Revoke & Deactivate' : 'Reactivate'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'docs' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Live Incident &amp; Security Probes
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Runs real requests against the Express API to prove server-side rejection of invalid prescriptions, lab patient mismatches, and revoked FHIR consent.
                </p>
              </div>
              <button
                type="button"
                disabled={probing}
                onClick={runDiagnosticProbes}
                className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer disabled:opacity-50"
              >
                {probing ? 'Running Probes...' : 'Run Security Probes'}
              </button>
            </div>
            {probes.length > 0 && (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                {probes.map((p) => (
                  <div key={p.name} className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                      <div className="font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                        Expected {p.expected} · Received {p.actualStatus} {p.actualCode} · {p.requestId}
                      </div>
                    </div>
                    <span className={`font-semibold ${p.passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                      {p.passed ? 'Verified' : 'Unexpected'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">OpenAPI 3.1 &amp; Postman Exports</h2>
              <div className="flex items-center gap-2">
                <a
                  href="/api/v1/openapi.json"
                  download="medicore-openapi.json"
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Download OpenAPI JSON
                </a>
                <a
                  href="/api/v1/postman-collection.json"
                  download="medicore-postman.json"
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Download Postman Collection
                </a>
              </div>
            </div>
            <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-auto max-h-80 border border-slate-800">
              {openApiData ? JSON.stringify(openApiData, null, 2) : 'Loading OpenAPI specification...'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
