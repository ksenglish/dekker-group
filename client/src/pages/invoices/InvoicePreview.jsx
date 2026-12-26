import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import api from '../../lib/api';
import styles from '../quotes/Quotes.module.css';
import { InvoiceView } from './PublicInvoice';

// What the customer will get, before it's sent (Kyle, 26/12/2026): the email,
// with the booking link on a deposit where booking is on, and the online copy.
// Drafts included. Nothing is sent or changed by looking
// (server: GET /invoices/:id/preview).

const box = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' };
const head = { padding: '10px 16px', borderBottom: '1px solid #e2e8f0', fontSize: 13, color: '#475569', background: '#f8fafc' };

export default function InvoicePreview() {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/invoices/${id}/preview`).then(r => setData(r.data))
      .catch(e => setError(e.response?.data?.error || 'Could not load the preview'));
  }, [id]);

  async function download() {
    const res = await api.get(`/invoices/${id}/pdf`, { responseType: 'blob' });
    window.open(URL.createObjectURL(res.data), '_blank');
  }

  const { online, email } = data || {};
  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div className={styles.breadcrumb}>
          <Link to="/invoices">Invoices</Link><span>›</span>
          <Link to={`/invoices/${id}`}>{online?.number || 'Invoice'}</Link><span>›</span>
          <span>Preview</span>
        </div>
      </div>
      {error && <div className={`${styles.flashMsg} ${styles.error}`}>{error}</div>}
      {!data && !error && <p style={{ color: '#64748b' }}>Loading…</p>}
      {data && (
        <div style={{ display: 'grid', gap: 24 }}>
          <p style={{ margin: 0, color: '#475569', fontSize: 14 }}>
            This is what the customer will get. Nothing has been sent; use Email to Customer on the invoice to send it.
          </p>

          <section style={box} aria-label="The email">
            <div style={head}>
              <div><strong>The email</strong>, with the PDF attached</div>
              <div>To: {email.to || <em>no email address on the customer</em>}</div>
              <div>Subject: {email.subject}</div>
              {online.is_deposit && (
                <div>{email.booking_link
                  ? 'Includes the link to pick an installation date.'
                  : 'No installation-date link: booking is off in Settings, the job is switched off, or it is already booked.'}</div>
              )}
            </div>
            <iframe title="The email" srcDoc={email.html} sandbox=""
              style={{ width: '100%', height: 420, border: 0, display: 'block' }} />
          </section>

          <section aria-label="The online copy">
            <div style={{ ...head, border: '1px solid #e2e8f0', borderBottom: 0, borderRadius: '10px 10px 0 0' }}>
              <strong>The online copy</strong>, from the email&apos;s &quot;View your invoice online&quot; link
            </div>
            <div style={{ background: '#f8fafc', padding: '20px 8px', border: '1px solid #e2e8f0', borderRadius: '0 0 10px 10px' }}>
              <InvoiceView inv={online}
                pdf={<button className={styles.btnPrimary} onClick={download}>Open the PDF</button>} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
