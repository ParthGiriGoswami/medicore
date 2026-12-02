import React, { useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Activity,
  Calendar,
  CreditCard,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { ROLE_LABELS, type SessionUser, type UserRole } from './shared/types.ts';
import { apiFetch, setAuthToken, type AuthSessionResponse } from './client/api.ts';
import { AuthPortal } from './client/AuthPortal.tsx';
import { ThemeToggleButton, useTheme, type ThemeMode } from './client/theme.tsx';
import { OverviewView } from './client/views/OverviewView.tsx';
import { PatientsView } from './client/views/PatientsView.tsx';
import { AppointmentsView } from './client/views/AppointmentsView.tsx';
import { EncountersView } from './client/views/EncountersView.tsx';
import { LabsView } from './client/views/LabsView.tsx';
import { BillingView } from './client/views/BillingView.tsx';
import { AdminOpsView } from './client/views/AdminOpsView.tsx';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
  },
});

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    icon: LayoutDashboard,
    roles: ['patient', 'receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin'],
  },
  {
    id: 'patients',
    label: 'Patients & Consents',
    icon: Users,
    roles: ['patient', 'receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin'],
  },
  {
    id: 'appointments',
    label: 'Appointments',
    icon: Calendar,
    roles: ['patient', 'receptionist', 'doctor', 'nurse', 'admin'],
  },
  {
    id: 'encounters',
    label: 'Clinical Encounters',
    icon: Activity,
    roles: ['patient', 'doctor', 'nurse', 'admin'],
  },
  {
    id: 'labs',
    label: 'Laboratory & QC',
    icon: FlaskConical,
    roles: ['patient', 'doctor', 'nurse', 'lab_tech', 'admin'],
  },
  {
    id: 'billing',
    label: 'Billing & Invoices',
    icon: CreditCard,
    roles: ['patient', 'billing', 'admin'],
  },
  {
    id: 'ops',
    label: 'Operations & Analytics',
    icon: ShieldCheck,
    roles: ['receptionist', 'doctor', 'nurse', 'admin'],
  },
];

function WorkspaceShell({
  user,
  theme,
  onToggleTheme,
  onSignOut,
}: {
  user: SessionUser;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSignOut: () => void;
}) {
  const [activeTab, setActiveTab] = useState('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const visibleNav = useMemo(
    () => NAV_ITEMS.filter((item) => item.roles.includes(user.role)),
    [user.role],
  );

  const currentNav = visibleNav.find((n) => n.id === activeTab) || visibleNav[0];

  const handleLogout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    queryClient.clear();
    onSignOut();
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[260px] lg:flex-col bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-200 dark:border-slate-800">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
            MediCore
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = currentNav.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-sky-700 dark:text-sky-400' : 'text-slate-400 dark:text-slate-500'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div>
            <div className="text-xs font-semibold text-sky-700 dark:text-sky-400">{ROLE_LABELS[user.role]}</div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">{user.fullName}</div>
            <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">{user.email}</div>
          </div>
          <ThemeToggleButton theme={theme} onToggle={onToggleTheme} fullWidth />
          <button
            type="button"
            onClick={handleLogout}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out &amp; Revoke Session
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/60" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-72 max-w-full bg-white dark:bg-slate-900 h-full flex flex-col border-r border-slate-200 dark:border-slate-800 z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">MediCore</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1 text-slate-500 dark:text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = currentNav.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      active
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 font-semibold'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <ThemeToggleButton theme={theme} onToggle={onToggleTheme} fullWidth />
              <button
                type="button"
                onClick={handleLogout}
                className="w-full px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb trail left, single action right */}
        <header className="h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-5 lg:px-8 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-lg border border-slate-200 dark:border-slate-700"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 truncate">
              <span>MediCore</span>
              <span className="mx-2 text-slate-300 dark:text-slate-700">/</span>
              <span>{ROLE_LABELS[user.role]}</span>
              <span className="mx-2 text-slate-300 dark:text-slate-700">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100">{currentNav.label}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            Switch Role / Sign Out
          </button>
        </header>

        <main className="flex-1 p-5 lg:p-8 max-w-[1280px] w-full mx-auto">
          {currentNav.id === 'overview' && <OverviewView user={user} onNavigate={setActiveTab} />}
          {currentNav.id === 'patients' && <PatientsView user={user} />}
          {currentNav.id === 'appointments' && <AppointmentsView user={user} />}
          {currentNav.id === 'encounters' && <EncountersView user={user} />}
          {currentNav.id === 'labs' && <LabsView user={user} />}
          {currentNav.id === 'billing' && <BillingView user={user} />}
          {currentNav.id === 'ops' && <AdminOpsView user={user} />}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const { theme, toggleTheme } = useTheme();

  return (
    <QueryClientProvider client={queryClient}>
      {session ? (
        <WorkspaceShell
          user={session.user}
          theme={theme}
          onToggleTheme={toggleTheme}
          onSignOut={() => setSession(null)}
        />
      ) : (
        <AuthPortal theme={theme} onToggleTheme={toggleTheme} onAuthenticated={setSession} />
      )}
    </QueryClientProvider>
  );
}
