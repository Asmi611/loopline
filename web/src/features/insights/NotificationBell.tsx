import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, position: 'relative' }}>
      {isStaff && (
        <nav aria-label="Staff insights" style={{ display: 'flex', gap: 10 }}>
          <Link to="/alerts" className="muted" style={{ textDecoration: 'none', fontWeight: 500 }}>
            Alerts
          </Link>
          <Link to="/dashboard" className="muted" style={{ textDecoration: 'none', fontWeight: 500 }}>
            Dashboard
          </Link>
        </nav>
      )}

      <button
        type="button"
        className="btn"
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void loadNotifications();
        }}
      >
        Bell {unreadCount > 0 ? <span className="badge">{unreadCount}</span> : null}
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
            marginTop: 6,
            width: 'min(340px, 90vw)',
            zIndex: 50,
            boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>Notifications</strong>
            <button type="button" className="btn" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => setOpen(false)}>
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
                <li key={item.id} style={{ borderTop: '1px solid var(--border)', padding: '8px 0' }}>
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
                    <div className="muted" style={{ fontSize: '0.8rem', marginTop: 2 }}>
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
