import { useEffect, useState } from 'react';
import api from '../../lib/api';

/**
 * A filed document, shown in the page under its row, the way PDF Check shows
 * one (Kyle, 23/12/2026). Opening it in a new tab meant going back and forth
 * between tabs to check a bill and then approve it to Xero.
 *
 * The document needs the auth header, so it is fetched as a blob and shown
 * from that. A new tab is still offered, for a closer look.
 */
export default function DocPreview({ id, height = 560 }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let made = null;
    let live = true;
    setUrl(null); setFailed(false);
    api.get(`/costs/documents/${id}`, { responseType: 'blob' })
      .then(res => {
        made = URL.createObjectURL(res.data);
        if (live) setUrl(made); else URL.revokeObjectURL(made);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [id]);

  const box = {
    borderTop: '1px solid var(--color-border, #e5e7eb)', background: '#f8f8f8',
    marginTop: 8, borderRadius: 6, overflow: 'hidden',
  };
  if (failed) return <div style={{ ...box, padding: 12, color: '#b91c1c' }}>Could not open that document.</div>;
  return (
    <div style={box} data-testid="doc-preview">
      {url ? (
        <>
          <iframe src={url} title="Document" style={{ width: '100%', height, border: 'none', display: 'block' }} />
          <div style={{ padding: '6px 10px', textAlign: 'right', fontSize: 13 }}>
            <a href={url} target="_blank" rel="noreferrer">Open in a new tab</a>
          </div>
        </>
      ) : (
        <div style={{ padding: 12, color: '#6b7280' }}>Opening…</div>
      )}
    </div>
  );
}
