/**
 * Idempotency key handling for the report form.
 * One key per content. A retry of the same content reuses the key, so a
 * double tap or a retry returns the same incident. Changed content gets a
 * new key, so it creates a new incident on purpose.
 */

export interface FormKey {
  fingerprint: string;
  key: string;
}

/**
 * crypto.randomUUID needs a secure context (https or localhost).
 * The fallback keeps LAN testing on a phone over plain http working.
 * This value is not a secret: it is only an idempotency id.
 */
export function newIdempotencyKey(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    try {
      return cryptoObj.randomUUID();
    } catch {
      // Not a secure context: use the fallback below.
    }
  }

  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** Keep the key while the content is the same; make a new one when it changes. */
export function resolveKey(current: FormKey | null, fingerprint: string): FormKey {
  if (current && current.fingerprint === fingerprint) return current;
  return { fingerprint, key: newIdempotencyKey() };
}
