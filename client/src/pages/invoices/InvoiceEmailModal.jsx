import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../lib/api';
import styles from '../quotes/Quotes.module.css';
import { overlayClose } from '../../lib/overlayClose';

// Email to Customer on an invoice (Kyle, 26/12/2026): like quotes, the email
// opens filled in from the default template (Settings › Email Templates:
// Invoice, or Deposit invoice), to read, switch template or change, then
// send. The "View Invoice" button replaces the link in what's sent, and on a
// deposit the installation-date link goes in under it where booking is on
// (server: services/invoiceEmail.js).

const field = { padding: '9px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 14 };

export default function InvoiceEmailModal({ invoiceId, customerEmail, isDeposit, onClose, onSent }) {
  const navigate = useNavigate();
  const [templates, setTemplates] = useState([]);
  const [templateId, setTemplateId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [bookingLink, setBookingLink] = useState(false);
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api.get('/email-templates', { params: { category: isDeposit ? 'deposit_invoice' : 'invoice' } }).catch(() => ({ data: [] })),
      api.get(`/invoices/${invoiceId}/email-preview`),
    ]).then(([t, p]) => {
      setTemplates(t.data || []);
      setTemplateId(p.data.templateId || '');
      setSubject(p.data.subject);
      setBody(p.data.body);
      setBookingLink(!!p.data.booking_link);
    }).catch(() => setError('Could not load the email')).finally(() => setLoading(false));
  }, [invoiceId, isDeposit]);

  async function pick(id) {
    setTemplateId(id); setSwitching(true);
    try {
      const { data } = await api.get(`/invoices/${invoiceId}/email-preview`, { params: { templateId: id } });
      setSubject(data.subject); setBody(data.body);
    } catch { setError('Could not load that template'); }
    finally { setSwitching(false); }
  }

  async function send(e) {
    e.preventDefault();
    if (!subject.trim() || !body.trim()) return;
    setSending(true); setError('');
    try {
      await api.post(`/invoices/${invoiceId}/email`, { subject, body });
      onSent();
    } catch (err) {
      setError(err.response?.data?.error || 'Email failed');
      setSending(false);
    }
  }

  return (
    <div className={styles.overlay} {...overlayClose(onClose)}>
      <div className={styles.modal} style={{ maxWidth: 620 }} role="dialog" aria-label="Email invoice to customer">
        <div className={styles.modalHeader}>
          <h2>Email {isDeposit ? 'Deposit Invoice' : 'Invoice'} to Customer</h2>
          <button className={styles.modalClose} onClick={onClose} aria-label="Close">✕</button>
        </div>
        {loading ? <div className={styles.loading}>Loading the email…</div> : (
          <form onSubmit={send}>
            <div style={{ padding: '0 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {error && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', padding: '10px 14px', borderRadius: 'var(--radius)', fontSize: 13 }}>{error}</div>}
              {templates.length > 0 && (
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}>
                  <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                    Template
                    <select value={templateId} onChange={e => pick(e.target.value)} disabled={switching} style={field}>
                      {templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.is_default ? ' (default)' : ''}</option>)}
                    </select>
                  </label>
                  <button type="button" className={styles.btnSecondary} onClick={() => navigate('/settings?tab=Email%20Templates')}>Manage Templates</button>
                </div>
              )}
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                To
                <input value={customerEmail || ''} disabled style={{ ...field, background: '#f8fafc', color: 'var(--color-text-muted)' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                Subject
                <input value={subject} onChange={e => setSubject(e.target.value)} required style={field} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                Message
                <textarea rows={12} value={body} onChange={e => setBody(e.target.value)} required
                  style={{ ...field, fontFamily: 'inherit', resize: 'vertical' }} />
              </label>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--color-text-muted)' }}>
                The PDF is attached. The link to the online invoice is sent as a “View {isDeposit ? 'Deposit Invoice' : 'Invoice'}” button.
                {isDeposit && (bookingLink
                  ? ' The link to pick their installation date goes in under it.'
                  : ' No installation-date link will go in (booking is off in Settings, the job is switched off, or it is already booked).')}
              </p>
            </div>
            <div className={styles.modalFooter} style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '18px 24px' }}>
              <button type="button" className={styles.btnSecondary} onClick={onClose}>Cancel</button>
              <button type="submit" className={styles.btnPrimary} disabled={sending || switching}>{sending ? 'Sending…' : 'Send'}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
