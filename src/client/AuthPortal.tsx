import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, KeyRound, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { ROLE_LABELS, type UserRole } from '../shared/types.ts';
import { apiFetch, setAuthToken, type AuthSessionResponse } from './api.ts';
import { ThemeToggleButton, type ThemeMode } from './theme.tsx';

interface BootstrapStatus {
  adminClaimed: boolean;
  envAdminConfigured: boolean;
  demoPersonasEnabled: boolean;
  demoPersonas: Array<{
    id: number;
    email: string;
    fullName: string;
    role: UserRole;
  }>;
}

const ROLE_SCOPE_SUMMARY: Record<UserRole, string> = {
  patient: 'Own appointments, lab results, invoices, consent controls & FHIR export',
  receptionist: 'Patient intake, scheduling, check-ins & waitlist (clinical notes blocked)',
  doctor: 'Assigned encounters, diagnoses, prescriptions, lab orders & FHIR',
  nurse: 'Triage vitals, encounter intake, medication verification & specimen prep',
  lab_tech: 'Lab order queue, unit-validated results & Python batch QC',
  billing: 'Synthetic invoicing, idempotent payments & ledger (clinical notes blocked)',
  admin: 'Staff governance, audit trails, Python operational analytics & incidents',
};

interface AuthPortalProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (session: AuthSessionResponse) => void;
}

export function AuthPortal({ theme, onToggleTheme, onAuthenticated }: AuthPortalProps) {
  const [mode, setMode] = useState<'sandbox' | 'signin' | 'register' | 'claim'>('sandbox');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Sign-in form
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Admin Claim form
  const [adminName, setAdminName] = useState('Hospital Administrator');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  // Patient self-registration form
  const [regForm, setRegForm] = useState({
    fullName: '',
    email: '',
    password: '',
    dob: '1992-05-15',
    gender: 'Female' as const,
    phone: '555-0144',
    address: '100 Synthetic Plaza, Suite 4',
    bloodGroup: 'O+' as const,
    allergies: 'None reported',
    emergencyContact: 'Jordan Doe · 555-0190',
  });

  const { data: bootstrap, refetch } = useQuery({
    queryKey: ['bootstrap-status'],
    queryFn: () => apiFetch<BootstrapStatus>('/api/v1/auth/bootstrap-status'),
  });

  const handleDemoLogin = async (userId: number) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionResponse>('/api/v1/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionResponse>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionResponse>('/api/v1/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({
          fullName: adminName,
          email: adminEmail,
          password: adminPassword,
        }),
      });
      setAuthToken(session.token);
      await refetch();
      onAuthenticated(session);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionResponse>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify(regForm),
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'w-full px-3.5 py-2.5 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Clean 3-zone Top Bar Contract */}
      <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          MediCore
        </span>
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
          <button
            type="button"
            onClick={() => setMode('sandbox')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'sandbox' ? 'text-sky-700 dark:text-sky-400 font-semibold' : ''
            }`}
          >
            Role Sandbox
          </button>
          <button
            type="button"
            onClick={() => setMode('signin')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'signin' ? 'text-sky-700 dark:text-sky-400 font-semibold' : ''
            }`}
          >
            Staff &amp; Admin Sign In
          </button>
          <button
            type="button"
            onClick={() => setMode('register')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'register' ? 'text-sky-700 dark:text-sky-400 font-semibold' : ''
            }`}
          >
            Patient Intake
          </button>
          {bootstrap && !bootstrap.adminClaimed && !bootstrap.envAdminConfigured && (
            <button
              type="button"
              onClick={() => setMode('claim')}
              className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'claim' ? 'text-sky-700 dark:text-sky-400 font-semibold' : ''
              }`}
            >
              Initialize Admin
            </button>
          )}
        </nav>
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setMode(bootstrap && !bootstrap.adminClaimed && !bootstrap.envAdminConfigured ? 'claim' : 'signin')}
            className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {bootstrap && !bootstrap.adminClaimed && !bootstrap.envAdminConfigured
              ? 'Setup Admin'
              : 'Account Sign In'}
          </button>
        </div>
      </header>

      {/* Main 2-Column Split Workspace */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 lg:px-10 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Auth & Role Selection Column */}
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 lg:p-8 flex flex-col justify-between">
          <div>
            <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-sky-700 dark:text-sky-400 mb-1">
                  Synthetic Clinical Operations Environment · Role-Based Access Control
                </p>
                <h1 className="font-display text-2xl lg:text-3xl font-bold text-slate-900 dark:text-slate-100 tracking-tight text-balance">
                  Hospital, Appointment &amp; Patient Care Platform
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 max-w-[65ch]">
                  Access clinical encounters, scheduling workflows, laboratory verification, billing, FHIR R4 exchange, and operational analytics. Every request enforces server-side RBAC, patient consent, and audit logging.
                </p>
              </div>
              <ThemeToggleButton theme={theme} onToggle={onToggleTheme} />
            </div>

            {/* Segmented Mode Selector */}
            <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg mb-6">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setMode('sandbox');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'sandbox'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                Synthetic Role Sandbox
              </button>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setMode('signin');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'signin'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                Password Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setMode('register');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'register'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                Register Patient
              </button>
              {bootstrap && !bootstrap.adminClaimed && !bootstrap.envAdminConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setMode('claim');
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    mode === 'claim'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Claim Admin
                </button>
              )}
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/60 text-sm text-red-800 dark:text-red-200"
              >
                {errorMsg}
              </div>
            )}

            {mode === 'sandbox' && (
              <div className="space-y-4">
                {bootstrap && !bootstrap.adminClaimed && !bootstrap.envAdminConfigured && (
                  <div className="p-4 rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Hospital Administrator not initialized yet
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                        Claim the first-run administrator account with your email and password to unlock audit logs, analytics, and user governance.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMode('claim')}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Claim Admin Account
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(bootstrap?.demoPersonas || []).map((persona) => (
                    <button
                      key={persona.id}
                      type="button"
                      disabled={busy}
                      onClick={() => handleDemoLogin(persona.id)}
                      className="text-left p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/50 hover:border-sky-500 dark:hover:border-sky-500 hover:bg-slate-50/80 dark:hover:bg-slate-800/70 transition-colors flex flex-col justify-between gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-sky-700 dark:text-sky-400">
                          {ROLE_LABELS[persona.role]}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{persona.fullName}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">{persona.email}</div>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                        {ROLE_SCOPE_SUMMARY[persona.role]}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mode === 'signin' && (
              <form onSubmit={handlePasswordLogin} className="space-y-4 max-w-md">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Account Email
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="Enter administrator or patient email"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Password
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2.5 text-sm font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  {busy ? 'Signing in...' : 'Sign In'}
                </button>
              </form>
            )}

            {mode === 'claim' && (
              <form onSubmit={handleClaimAdmin} className="space-y-4 max-w-md">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Initialize the single-use Hospital Administrator account. Passwords are hashed server-side using scrypt and stored securely.
                </p>
                <div>
                  <label htmlFor="admin-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Administrator Full Name
                  </label>
                  <input
                    id="admin-name"
                    type="text"
                    required
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="admin-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Administrator Email
                  </label>
                  <input
                    id="admin-email"
                    type="email"
                    required
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="admin@hospital.org"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="admin-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Set Administrator Password (min 6 characters)
                  </label>
                  <input
                    id="admin-password"
                    type="password"
                    minLength={6}
                    required
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="Choose a password"
                    className={inputCls}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2.5 text-sm font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  {busy ? 'Initializing...' : 'Initialize & Enter Admin Workspace'}
                </button>
              </form>
            )}

            {mode === 'register' && (
              <form onSubmit={handleRegister} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={regForm.fullName}
                    onChange={(e) => setRegForm({ ...regForm, fullName: e.target.value })}
                    placeholder="Alex Mercer"
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={regForm.email}
                    onChange={(e) => setRegForm({ ...regForm, email: e.target.value })}
                    placeholder="alex@patient.synthetic"
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Password (min 8 chars)</label>
                  <input
                    type="password"
                    minLength={8}
                    required
                    value={regForm.password}
                    onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Date of Birth</label>
                  <input
                    type="date"
                    required
                    value={regForm.dob}
                    onChange={(e) => setRegForm({ ...regForm, dob: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Gender</label>
                  <select
                    value={regForm.gender}
                    onChange={(e) => setRegForm({ ...regForm, gender: e.target.value as typeof regForm.gender })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Non-binary">Non-binary</option>
                    <option value="Prefer not to say">Prefer not to say</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Blood Group</label>
                  <select
                    value={regForm.bloodGroup}
                    onChange={(e) => setRegForm({ ...regForm, bloodGroup: e.target.value as typeof regForm.bloodGroup })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 rounded-lg"
                  >
                    {['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'Unknown'].map((bg) => (
                      <option key={bg} value={bg}>{bg}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2 flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-5 py-2.5 text-sm font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busy ? 'Creating Record...' : 'Create Synthetic Patient Account'}
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="mt-8 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
            <span>Synthetic data only</span>
            <span aria-hidden="true">·</span>
            <span>Least-privilege RBAC</span>
            <span aria-hidden="true">·</span>
            <span>Concurrency-guarded scheduling</span>
            <span aria-hidden="true">·</span>
            <span>FHIR R4 &amp; Python analytics</span>
          </div>
        </section>

        {/* Right Architectural Clinical Visual Column */}
        <aside className="lg:col-span-5 relative rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-900 min-h-[340px]">
          <img
            src="/src/assets/images/medicore_hospital_atrium_1796199815278.jpg"
            alt="MediCore hospital architectural atrium"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover absolute inset-0"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-900/40 to-transparent" />
          <div className="relative h-full p-6 lg:p-8 flex flex-col justify-end text-white">
            <p className="text-xs font-medium text-sky-300 mb-2">Clinical Governance &amp; Safety</p>
            <h2 className="font-display text-xl font-semibold text-white text-balance">
              Every clinical action is verified, consent-checked, and audited.
            </h2>
            <p className="text-xs text-slate-200 mt-2 leading-relaxed">
              Appointments prevent double-booked provider slots at the database level. Clinical notes and FHIR bundles enforce active patient consent scopes.
            </p>
          </div>
        </aside>
      </main>
    </div>
  );
}
