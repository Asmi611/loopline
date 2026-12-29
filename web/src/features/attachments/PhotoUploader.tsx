import { useEffect, useRef, useState } from 'react';

export interface PhotoUploaderProps {
  onChange: (files: File[]) => void;
}

const MAX_FILES = 3;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 1600;
const QUALITIES = [0.85, 0.65, 0.45];
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];

interface Preview {
  file: File;
  url: string;
}

function jpegName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'photo';
  return `${base}.jpg`;
}

function encodeJpeg(bitmap: ImageBitmap): Promise<Blob | null> {
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  // White background so PNG/WebP transparency does not turn black in JPEG.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);

  return (async () => {
    let best: Blob | null = null;
    for (const quality of QUALITIES) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality),
      );
      if (!blob) return null;
      best = blob;
      if (blob.size <= MAX_BYTES) return blob;
    }
    return best;
  })();
}

/**
 * Re-encode every image to JPEG (max side 1600 px, white background).
 * This drops EXIF/GPS and makes large phone photos fit the 2 MB limit.
 * The limit is checked after re-encoding, never on the original file.
 */
async function reencode(file: File): Promise<File> {
  if (!ACCEPTED.includes(file.type)) {
    throw new Error('Only JPEG, PNG or WebP photos are allowed.');
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Could not read this photo. Try another one.');
  }
  try {
    const blob = await encodeJpeg(bitmap);
    if (!blob) throw new Error('Could not process this photo. Try another one.');
    if (blob.size > MAX_BYTES) {
      throw new Error('This photo is still more than 2 MB after resizing. Pick a smaller one.');
    }
    return new File([blob], jpegName(file.name), { type: 'image/jpeg' });
  } finally {
    bitmap.close();
  }
}

/** Collects and previews up to 3 photos. Upload happens after the report is saved. */
export function PhotoUploader({ onChange }: PhotoUploaderProps) {
  const [items, setItems] = useState<Preview[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemsRef = useRef<Preview[]>([]);
  itemsRef.current = items;

  // Submitting while a photo is still being prepared would save the report
  // without it. Stop the form's submit until the photo is ready.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [waitNotice, setWaitNotice] = useState(false);

  useEffect(() => {
    if (!busy) {
      setWaitNotice(false);
      return;
    }
    const form = rootRef.current?.closest('form');
    if (!form) return;
    function hold(event: Event) {
      event.preventDefault();
      event.stopPropagation();
      setWaitNotice(true);
    }
    form.addEventListener('submit', hold);
    return () => form.removeEventListener('submit', hold);
  }, [busy]);

  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) URL.revokeObjectURL(item.url);
    };
  }, []);

  function update(next: Preview[]) {
    setItems(next);
    onChange(next.map((item) => item.file));
  }

  async function onPick(list: FileList | null) {
    if (!list || list.length === 0 || busy) return;
    const picked = Array.from(list);
    if (itemsRef.current.length + picked.length > MAX_FILES) {
      setError(`You can add at most ${MAX_FILES} photos.`);
      if (inputRef.current) inputRef.current.value = '';
      return;
    }

    setBusy(true);
    setError(null);
    const added: Preview[] = [];
    let firstError: string | null = null;
    for (const file of picked) {
      try {
        const encoded = await reencode(file);
        added.push({ file: encoded, url: URL.createObjectURL(encoded) });
      } catch (err) {
        if (!firstError) {
          firstError = err instanceof Error ? err.message : 'Could not process this photo.';
        }
      }
    }
    setBusy(false);
    if (inputRef.current) inputRef.current.value = '';
    if (added.length > 0) update([...itemsRef.current, ...added]);
    setError(firstError);
  }

  function remove(index: number) {
    const next = itemsRef.current.filter((_, i) => i !== index);
    const removed = itemsRef.current[index];
    if (removed) URL.revokeObjectURL(removed.url);
    setError(null);
    update(next);
  }

  return (
    <div className="card" ref={rootRef}>
      <label htmlFor="photo-input">
        <strong>Photos</strong> (optional, up to {MAX_FILES})
      </label>
      <p className="muted" style={{ margin: '4px 0 8px' }}>
        Photos stay private. Only staff, you, and residents who support your report can see them.
      </p>
      <input
        id="photo-input"
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        disabled={busy || items.length >= MAX_FILES}
        onChange={(e) => void onPick(e.target.files)}
        style={{ marginBottom: 8, minHeight: 44, maxWidth: '100%' }}
      />
      <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>
        Each photo is resized and saved as JPEG without location data. Limit: 2 MB each.
      </p>

      {busy ? <p className="muted">Preparing photo…</p> : null}
      {waitNotice ? (
        <p className="error" role="alert">
          Your photo is still being prepared. Wait for the preview, then submit again.
        </p>
      ) : null}

      {error ? (
        <p className="error" role="alert" id="photo-error" style={{ margin: '0 0 8px' }}>
          {error}
        </p>
      ) : null}

      {items.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {items.map((item, index) => (
            <div key={`${item.file.name}-${index}`} style={{ width: 110 }}>
              <img
                src={item.url}
                alt={`Selected photo ${index + 1}`}
                style={{
                  width: 110,
                  height: 110,
                  objectFit: 'cover',
                  borderRadius: 8,
                  display: 'block',
                }}
              />
              <button
                type="button"
                className="btn"
                style={{ width: '100%', minHeight: 44, marginTop: 4 }}
                onClick={() => remove(index)}
                disabled={busy}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default PhotoUploader;
