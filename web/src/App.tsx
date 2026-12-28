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
    <label className="muted" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      Stub user
      <select
        className="field"
        style={{ width: 'auto', marginBottom: 0 }}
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
          Loopline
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
