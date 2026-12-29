import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Role } from '../../../../shared/contract';
import { ApiError, api } from '../../lib/api';

export interface NotificationBellProps {
  // no props
}

interface NotificationItem {
  id: string;
  incidentId: string | null;
  body: string;
  readAt: string | null;
  createdAt: string;
}

interface NotificationsResponse {
  unreadCount: number;
  notifications: NotificationItem[];
}

interface MeResponse {
  user: { id: string; name: string; role: Role; block: string | null };
}

function formatIST(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export function NotificationBell(_props: NotificationBellProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [role, setRole] = useState<Role | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [open, setOpen] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const [meRes, notifRes] = await Promise.all([
        api<MeResponse>('/auth/me'),
        api<NotificationsResponse>('/notifications'),
      ]);
      setRole(meRes.user.role);
      setUnreadCount(notifRes.unreadCount);
      setItems(notifRes.notifications);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setRole(null);
        setUnreadCount(0);
        setItems([]);
      }
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, location.pathname]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadNotifications();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [loadNotifications]);

  async function handleOpenItem(item: NotificationItem) {
    if (!item.readAt) {
      try {
        await api(`/notifications/${item.id}/read`, { method: 'POST' });
        setItems((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, readAt: new Date().toISOString() } : n)),
        );
        setUnreadCount((c) => Math.max(0, c - 1));
      } catch {
        // ignore read error on navigation
      }
    }
    setOpen(false);
    if (item.incidentId) {
      navigate(`/incidents/${item.incidentId}`);
    } else if (role === 'warden' || role === 'admin') {
      navigate('/alerts');
    }
  }

  const isStaff = role === 'warden' || role === 'admin';
  const path = location.pathname;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
      {isStaff && (
        <nav aria-label="Staff navigation" style={{ display: 'flex', gap: 4 }}>
          <Link to="/staff" className={`nav-link${path === '/staff' ? ' is-active' : ''}`}>
            Queue
          </Link>
          <Link to="/alerts" className={`nav-link${path === '/alerts' ? ' is-active' : ''}`}>
            Alerts
          </Link>
          <Link to="/dashboard" className={`nav-link${path === '/dashboard' ? ' is-active' : ''}`}>
            Dashboard
          </Link>
        </nav>
      )}

      {role === 'resident' && (
        <nav aria-label="Resident navigation" style={{ display: 'flex', gap: 4 }}>
          <Link to="/" className={`nav-link${path === '/' ? ' is-active' : ''}`}>
            My reports
          </Link>
          <Link to="/report" className={`nav-link${path === '/report' ? ' is-active' : ''}`}>
            Report
          </Link>
        </nav>
      )}

      <button
        type="button"
        className="btn"
        style={{ minHeight: 36, padding: '6px 12px', fontSize: 13 }}
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void loadNotifications();
        }}
      >
        Inbox
        {unreadCount > 0 ? (
          <span className="status-pill status-open tabular" style={{ marginLeft: 2 }}>
            {unreadCount}
          </span>
        ) : null}
      </button>

      {open && (
        <div
          className="card"
          role="region"
          aria-label="Notifications list"
          style={{
            position: 'absolute',
            right: 0,
            top: '100%',
            marginTop: 8,
            width: 'min(360px, 92vw)',
            zIndex: 50,
            padding: 16,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ fontSize: 15 }}>Notifications</strong>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 36, padding: '4px 12px', fontSize: 13 }}
              onClick={() => setOpen(false)}
            >
              Close
            </button>
          </div>
          {items.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              No notifications yet.
            </p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: 320, overflowY: 'auto' }}>
              {items.map((item) => (
                <li key={item.id} style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
                  <button
                    type="button"
                    onClick={() => handleOpenItem(item)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      textAlign: 'left',
                      width: '100%',
                      cursor: 'pointer',
                      font: 'inherit',
                      color: 'inherit',
                      fontWeight: item.readAt ? 400 : 600,
                    }}
                  >
                    <div>{item.body}</div>
                    <div className="muted tabular" style={{ marginTop: 2 }}>
                      {formatIST(item.createdAt)} {item.readAt ? '' : '· Unread'}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default NotificationBell;
