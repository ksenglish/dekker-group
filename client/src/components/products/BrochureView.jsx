import { useEffect, useState } from 'react';
import { loadAuthedFile } from './authedFile';
import { overlayClose } from '../../lib/overlayClose';
import styles from './BrochureView.module.css';

// A product's brochure, opened to be read.
//
// Deliberately plain. The Sales Presenter has its own brochure modal with page
// controls and a pen for drawing on it in front of a customer — that is a
// presentation tool, and it belongs there. This is for somebody mid-quote who
// wants to check what a unit actually is, so it hands the file to the browser
// and gets out of the way: a PDF gets the browser's own reader, with its
// paging, zoom and print, and a picture is just shown.
//
// Brochures sit behind the same authentication as everything else, so the
// bytes come through the API client and become an object URL — an <iframe src>
// cannot send a bearer token.
export default function BrochureView({ productId, name, onClose }) {
  const [file, setFile] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFile(null);
    setFailed(false);
    loadAuthedFile(`/products/${productId}/brochure`)
      .then(f => { if (!cancelled) setFile(f); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [productId]);

  const isPdf = (file?.type || '').includes('pdf');

  return (
    <div className={styles.overlay} {...overlayClose(onClose)}>
      <div className={styles.modal}>
        <div className={styles.head}>
          <span className={styles.title}>{name}</span>
          <button type="button" className={styles.close} onClick={onClose}>✕ Close</button>
        </div>
        <div className={styles.body}>
          {!file && <p className={styles.note}>{failed ? 'Could not load that brochure.' : 'Loading…'}</p>}
          {file && (isPdf
            ? <iframe src={file.url} className={styles.frame} title={`${name} brochure`} />
            : <img src={file.url} alt={`${name} brochure`} className={styles.image} />)}
        </div>
      </div>
    </div>
  );
}
