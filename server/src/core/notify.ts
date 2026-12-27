import type { PoolClient } from 'pg';

export interface NotifyInput {
  recipientId: string;
  incidentId?: string | null;
  body: string;
  key: string;
}

/** Insert a notification. A duplicate key is ignored. */
export async function notify(client: PoolClient, input: NotifyInput): Promise<void> {
  await client.query(
    `insert into notifications (recipient_id, incident_id, body, idempotency_key)
     values ($1, $2, $3, $4)
     on conflict (idempotency_key) do nothing`,
    [input.recipientId, input.incidentId ?? null, input.body, input.key],
  );
}
