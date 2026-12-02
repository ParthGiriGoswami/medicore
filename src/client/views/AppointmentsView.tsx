import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Clock } from 'lucide-react';
import type { SessionUser } from '../../shared/types.ts';
import { apiFetch, ApiClientError } from '../api.ts';

interface AppointmentsViewProps {
  user: SessionUser;
}

export function AppointmentsView({ user }: AppointmentsViewProps) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState(false);

  const defaultSlot = new Date(Date.now() + 24 * 3600_000);
  defaultSlot.setMinutes(0, 0, 0);

  const [booking, setBooking] = useState({
    patientId: user.patientId || 1,
    providerId: 1,
    startLocal: defaultSlot.toISOString().slice(0, 16),
    durationMinutes: 30,
    timezone: 'America/New_York',
    reason: 'Routine outpatient consultation',
  });

  const { data: apptsData, isLoading } = useQuery({
    queryKey: ['appointments', user.id, statusFilter],
    queryFn: () =>
      apiFetch<{ appointments: Array<Record<string, unknown>> }>(
        `/api/v1/appointments${statusFilter ? `?status=${statusFilter}` : ''}`,
      ),
  });

  const { data: providersData } = useQuery({
    queryKey: ['providers'],
    queryFn: () => apiFetch<{ providers: Array<Record<string, unknown>> }>('/api/v1/providers'),
  });

  const { data: patientsData } = useQuery({
    queryKey: ['patients', user.id],
    queryFn: () => apiFetch<{ patients: Array<Record<string, unknown>> }>('/api/v1/patients'),
  });

  const canManageWaitlist = ['receptionist', 'doctor', 'nurse', 'admin'].includes(user.role);
  const { data: waitlistData } = useQuery({
    queryKey: ['waitlist'],
    queryFn: () => apiFetch<{ waitlist: Array<Record<string, unknown>> }>('/api/v1/waitlist'),
    enabled: canManageWaitlist,
  });

  const canBook = ['patient', 'receptionist', 'doctor', 'admin'].includes(user.role);
  const canCheckIn = ['receptionist', 'nurse', 'doctor', 'admin'].includes(user.role);

  const submitBooking = async (addToWaitlistOnConflict = false) => {
    setFeedback(null);
    setConflictPrompt(false);
    try {
      const startIso = new Date(booking.startLocal).toISOString();
      const res = await apiFetch<{ waitlisted?: boolean; message?: string; appointment?: { id: number } }>(
        '/api/v1/appointments',
        {
          method: 'POST',
          idempotencyKey: `ui-book-${booking.patientId}-${booking.providerId}-${startIso}-${addToWaitlistOnConflict ? 'wl' : 'std'}`,
          body: JSON.stringify({
            patientId: Number(booking.patientId),
            providerId: Number(booking.providerId),
            startUtc: startIso,
            durationMinutes: Number(booking.durationMinutes),
            timezone: booking.timezone,
            reason: booking.reason,
            addToWaitlistOnConflict,
          }),
        },
      );
      if (res.waitlisted) {
        setFeedback({ type: 'ok', text: res.message || 'Added to waiting list.' });
      } else {
        setFeedback({ type: 'ok', text: `Appointment #${res.appointment?.id} confirmed.` });
      }
      await qc.invalidateQueries({ queryKey: ['appointments'] });
      await qc.invalidateQueries({ queryKey: ['waitlist'] });
    } catch (err) {
      const apiErr = err as ApiClientError;
      if (apiErr.code === 'APPOINTMENT_CONFLICT') {
        setConflictPrompt(true);
      }
      setFeedback({ type: 'err', text: `${apiErr.code}: ${apiErr.message}` });
    }
  };

  const handleStatusChange = async (apptId: number, status: string) => {
    setFeedback(null);
    try {
      const res = await apiFetch<{ waitlistMatches: Array<Record<string, unknown>> }>(
        `/api/v1/appointments/${apptId}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        },
      );
      const matchMsg =
        res.waitlistMatches && res.waitlistMatches.length > 0
          ? ` (${res.waitlistMatches.length} waiting-list patient(s) ready for promotion)`
          : '';
      setFeedback({ type: 'ok', text: `Appointment #${apptId} transitioned to ${status}.${matchMsg}` });
      await qc.invalidateQueries({ queryKey: ['appointments'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const handlePromoteWaitlist = async (waitId: number) => {
    setFeedback(null);
    try {
      const res = await apiFetch<{ appointmentId: number; startUtc: string }>(`/api/v1/waitlist/${waitId}/promote`, {
        method: 'POST',
      });
      setFeedback({ type: 'ok', text: `Waitlist entry promoted to Appointment #${res.appointmentId} (${res.startUtc.slice(0, 16)} UTC).` });
      await qc.invalidateQueries({ queryKey: ['waitlist'] });
      await qc.invalidateQueries({ queryKey: ['appointments'] });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    }
  };

  const appointments = apptsData?.appointments || [];
  const providers = providersData?.providers || [];
  const patients = patientsData?.patients || [];
  const waitlist = waitlistData?.waitlist || [];
  const fieldCls =
    'w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            Appointments &amp; Workflow Schedule
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Concurrency-guarded bookings prevent overlapping doctor time slots at the database layer.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {['', 'scheduled', 'checked_in', 'in_progress', 'completed', 'cancelled'].map((s) => (
            <button
              key={s || 'all'}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                statusFilter === s
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {s ? s.replace('_', ' ') : 'All'}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-3.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
          }`}
        >
          <span>{feedback.text}</span>
          {conflictPrompt && (
            <button
              type="button"
              onClick={() => submitBooking(true)}
              className="px-3 py-1.5 text-xs font-semibold bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-md cursor-pointer"
            >
              Add Patient to Waiting List Instead
            </button>
          )}
        </div>
      )}

      {canBook && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitBooking(false);
          }}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3.5 items-end"
        >
          {user.role !== 'patient' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Patient</label>
              <select
                value={booking.patientId}
                onChange={(e) => setBooking({ ...booking, patientId: Number(e.target.value) })}
                className={fieldCls}
              >
                {patients.map((p) => (
                  <option key={String(p.id)} value={Number(p.id)}>
                    {String(p.full_name)} ({String(p.mrn)})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Provider</label>
            <select
              value={booking.providerId}
              onChange={(e) => setBooking({ ...booking, providerId: Number(e.target.value) })}
              className={fieldCls}
            >
              {providers.map((pr) => (
                <option key={String(pr.id)} value={Number(pr.id)}>
                  {String(pr.full_name)} · {String(pr.department_code)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Start Date &amp; Time</label>
            <input
              type="datetime-local"
              required
              value={booking.startLocal}
              onChange={(e) => setBooking({ ...booking, startLocal: e.target.value })}
              className={`${fieldCls} font-mono`}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Timezone</label>
            <select
              value={booking.timezone}
              onChange={(e) => setBooking({ ...booking, timezone: e.target.value })}
              className={fieldCls}
            >
              <option value="America/New_York">America/New_York</option>
              <option value="America/Chicago">America/Chicago</option>
              <option value="America/Los_Angeles">America/Los_Angeles</option>
              <option value="UTC">UTC</option>
            </select>
          </div>

          <div className={user.role === 'patient' ? 'lg:col-span-2' : ''}>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Visit Reason</label>
            <input
              type="text"
              required
              value={booking.reason}
              onChange={(e) => setBooking({ ...booking, reason: e.target.value })}
              className={fieldCls}
            />
          </div>

          <div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg cursor-pointer"
            >
              <CalendarPlus className="w-3.5 h-3.5" />
              Book Slot
            </button>
          </div>
        </form>
      )}

      {/* Appointments Grid */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4">ID</th>
                <th className="py-2.5 px-4">Window (UTC)</th>
                <th className="py-2.5 px-4">Patient</th>
                <th className="py-2.5 px-4">Provider · Dept</th>
                <th className="py-2.5 px-4">Reason</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Workflow Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {appointments.map((a) => {
                const id = Number(a.id);
                const status = String(a.status);
                return (
                  <tr key={id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">#{id}</td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                      {String(a.start_utc).slice(0, 16).replace('T', ' ')}
                      <div className="text-[11px] text-slate-400 dark:text-slate-500">{String(a.timezone)}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{String(a.patient_name)}</div>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400">{String(a.patient_mrn)}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-700 dark:text-slate-300">
                      <div>{String(a.provider_name)}</div>
                      <div className="text-slate-500 dark:text-slate-400">{String(a.department_name)}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-xs truncate">{String(a.reason)}</td>
                    <td className="py-2.5 px-4 text-xs font-semibold">
                      <span
                        className={
                          status === 'completed'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : status === 'cancelled' || status === 'no_show'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-sky-700 dark:text-sky-400'
                        }
                      >
                        {status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                      {canCheckIn && status === 'scheduled' && (
                        <button
                          type="button"
                          onClick={() => handleStatusChange(id, 'checked_in')}
                          className="px-2.5 py-1 text-xs font-medium text-sky-700 dark:text-sky-400 border border-sky-200 dark:border-sky-800 rounded hover:bg-sky-50 dark:hover:bg-sky-950/60 cursor-pointer"
                        >
                          Check In
                        </button>
                      )}
                      {(status === 'scheduled' || status === 'checked_in') && (
                        <button
                          type="button"
                          onClick={() => handleStatusChange(id, 'cancelled')}
                          className="px-2.5 py-1 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900 rounded hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!isLoading && appointments.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No appointments match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Waiting List Queue */}
      {canManageWaitlist && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
            <Clock className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Active Waiting List ({waitlist.length})
            </h2>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {waitlist.map((w) => (
              <div key={String(w.id)} className="px-5 py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{String(w.patient_name)}</span>
                  <span className="font-mono text-slate-500 dark:text-slate-400 ml-2">{String(w.mrn)}</span>
                  <span className="mx-2 text-slate-300 dark:text-slate-700">·</span>
                  <span className="text-slate-600 dark:text-slate-300">{String(w.department_name)}</span>
                  <span className="mx-2 text-slate-300 dark:text-slate-700">·</span>
                  <span className={w.priority === 'urgent' ? 'text-amber-700 dark:text-amber-400 font-semibold' : 'text-slate-500 dark:text-slate-400'}>
                    Priority: {String(w.priority)}
                  </span>
                </div>
                {['receptionist', 'admin'].includes(user.role) && (
                  <button
                    type="button"
                    onClick={() => handlePromoteWaitlist(Number(w.id))}
                    className="px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-md cursor-pointer"
                  >
                    Promote to Next Open Slot
                  </button>
                )}
              </div>
            ))}
            {waitlist.length === 0 && (
              <div className="px-5 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No patients currently on the waiting list.
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
