import { useEffect, useState } from 'react';
import { fetchAttachmentBlob, fetchAttachmentList } from './api';

export interface PhotoGalleryProps {
  incidentId: string;
}

interface Shown {
  id: string;
  url: string;
}

/**
 * Private photo gallery. Photos are fetched as blobs so the stub header is
 * sent. An unrelated resident gets 404 from the server and sees nothing.
 */
export function PhotoGallery({ incidentId }: PhotoGalleryProps) {
  const [photos, setPhotos] = useState<Shown[]>([]);

  useEffect(() => {
    let live = true;
    const urls: string[] = [];

    async function load() {
      try {
        const list = await fetchAttachmentList(incidentId);
        if (!live || list.length === 0) return;
        const shown: Shown[] = [];
        for (const item of list) {
          try {
            const blob = await fetchAttachmentBlob(item.id);
            if (!live) return;
            const url = URL.createObjectURL(blob);
            urls.push(url);
            shown.push({ id: item.id, url });
          } catch {
            // A photo that fails to load is skipped; the rest still show.
          }
        }
        if (live) setPhotos(shown);
      } catch {
        // 404/403/network: no photos to show.
      }
    }

    void load();
    return () => {
      live = false;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [incidentId]);

  if (photos.length === 0) return null;

  return (
    <div className="card">
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 8px' }}>Photos</h2>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>
        Private to staff, the reporter and supporters.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {photos.map((photo, index) => (
          <a
            key={photo.id}
            href={photo.url}
            target="_blank"
            rel="noreferrer"
            style={{ display: 'block', width: 140 }}
          >
            <img
              src={photo.url}
              alt={`Photo ${index + 1}`}
              style={{
                width: 140,
                height: 140,
                objectFit: 'cover',
                borderRadius: 8,
                display: 'block',
              }}
            />
          </a>
        ))}
      </div>
    </div>
  );
}

export default PhotoGallery;
