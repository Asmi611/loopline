export type IncidentEventName =
  | 'incident.created'
  | 'incident.supported'
  | 'incident.transitioned';

export interface IncidentEventPayload {
  incidentId: string;
}

type Handler = (payload: IncidentEventPayload) => void | Promise<void>;

const listeners = new Map<IncidentEventName, Handler[]>();

export const events = {
  on(name: IncidentEventName, handler: Handler): void {
    const list = listeners.get(name) ?? [];
    list.push(handler);
    listeners.set(name, list);
  },

  /** Call after commit. A failing listener is logged, never thrown. */
  async emit(name: IncidentEventName, payload: IncidentEventPayload): Promise<void> {
    for (const handler of listeners.get(name) ?? []) {
      try {
        await handler(payload);
      } catch (err) {
        console.error(`Listener for ${name} failed:`, err);
      }
    }
  },
};
