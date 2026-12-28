import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { IncidentDTO } from '../../../../shared/contract';
import { api } from '../../lib/api';

export interface SimilarIssuesProps {
  category: string;
  locationId?: string;
  messId?: string;
  meal?: string;
}

function statusText(status: string): string {
  return status.replace(/_/g, ' ');
}

/** Shows up to 5 recent incidents with the same category and location or meal. */
export function SimilarIssues({ category, locationId, messId, meal }: SimilarIssuesProps) {
  const [items, setItems] = useState<IncidentDTO[]>([]);

  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (locationId) query.set('locationId', locationId);
  if (messId) query.set('messId', messId);
  if (meal) query.set('meal', meal);
  const search = query.toString();

  useEffect(() => {
    if (!category) {
      setItems([]);
      return;
    }
    let live = true;
    api<IncidentDTO[]>(`/api/community/similar?${search}`)
      .then((list) => {
        if (live) setItems(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (live) setItems([]);
      });
    return () => {
      live = false;
    };
  }, [category, search]);

  if (!category || items.length === 0) return null;

  return (
    <div className="card">
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 8px' }}>Similar issues</h2>
      <p className="muted" style={{ margin: '0 0 8px' }}>
        Already reported? Open one and tap "I'm affected too" instead of a new report.
      </p>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {items.map((item) => (
          <li key={item.id} style={{ marginBottom: 6 }}>
            <Link to={`/incidents/${item.id}`}>
              #{item.code} · {item.category}
              {item.locationText ? ` · ${item.locationText}` : ''}
              {item.messName ? ` · ${item.messName}` : ''}
              {item.meal ? ` · ${item.meal}` : ''}
            </Link>
            <span className="muted">
              {' '}
              · {statusText(item.status)} · {item.supporterCount}{' '}
              {item.supporterCount === 1 ? 'supporter' : 'supporters'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default SimilarIssues;
