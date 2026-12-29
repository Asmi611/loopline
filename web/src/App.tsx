import { useState } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { NotificationBell } from './features/insights/NotificationBell';
import { AlertsPage } from './features/insights/AlertsPage';
import { DashboardPage } from './features/insights/DashboardPage';
import { LoginPage } from './features/auth/LoginPage';
import { IncidentPage } from './features/incidents/IncidentPage';
import { MyIncidentsPage } from './features/incidents/MyIncidentsPage';
import { ReportPage } from './features/incidents/ReportPage';
import { StaffPage } from './features/staff/StaffPage';
import { WorkerPage } from './features/worker/WorkerPage';
import { DEMO_USERS, STUB_MODE, getDemoUser, setDemoUser } from './lib/api';

function UserSwitcher() {
  const [current, setCurrent] = useState<string | null>(getDemoUser());
  if (!STUB_MODE) return null;
  return (
    <label className="muted user-switcher">
      <span className="stub-label">Stub user</span>
      <select
        className="field user-switcher-select"
        value={current ?? ''}
        onChange={(e) => {
          const value = e.target.value || null;
          setDemoUser(value);
          setCurrent(value);
          // The old user's data is already on screen, so start again with the new user.
          window.location.reload();
        }}
      >
        <option value="">none</option>
        {DEMO_USERS.map((email) => (
          <option key={email} value={email}>
            {email}
          </option>
        ))}
      </select>
    </label>
  );
}

export function App() {
  return (
    <>
      <header className="app-header">
        <Link className="brand" to="/">
          <svg
            aria-hidden="true"
            focusable="false"
            width={36}
            height={19}
            viewBox="0 0 120 64"
            fill="none"
            stroke="#0F766E"
            strokeWidth={11}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              className="logo-draw"
              pathLength={1}
              d="M54 40C47 48 41 52 32 52C20 52 12 43 12 32S20 12 32 12C45 12 52 25 62 38C68 46 72 52 79 52C83 52 85 49 88 45L108 15"
            />
            <path className="logo-draw logo-draw-2" pathLength={1} d="M66 26L74 17" />
          </svg>
          <span>Loopline</span>
        </Link>
        <UserSwitcher />
        <NotificationBell />
      </header>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<MyIncidentsPage />} />
        <Route path="/report" element={<ReportPage />} />
        <Route path="/incidents/:id" element={<IncidentPage />} />
        <Route path="/staff" element={<StaffPage />} />
        <Route path="/w" element={<WorkerPage />} />
        <Route path="/alerts" element={<AlertsPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
      </Routes>
    </>
  );
}
