import { useState } from 'react';
import api from '../../lib/api';

// Approves a scanned supplier invoice or credit note for Xero, which sends it
// there as a bill (server: services/xeroBills.js). Nothing goes to Xero until
// someone approves it here. Says where it stands once it has.
// Statements, remittances and the like don't go, so they get no button.
const SENDABLE = ['invoice', 'credit_note'];
const STATUS_WORD = { DRAFT: 'draft', SUBMITTED: 'awaiting approval', AUTHORISED: 'awaiting payment', PAID: 'paid', VOIDED: 'voided', DELETED: 'deleted' };

export default function XeroBillButton({ doc, className, onSent }) {
  const [state, setState] = useState({
    id: doc.xero_bill_id, status: doc.xero_bill_status, linked: doc.xero_bill_linked,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!SENDABLE.includes(doc.document_type || 'invoice')) return null;
  const noun = doc.document_type === 'credit_note' ? 'credit note' : 'bill';

  async function send() {
    setBusy(true); setError('');
    try {
      const { data } = await api.post(`/costs/documents/${doc.id}/xero`);
      setState({ id: data.xero_bill_id, status: data.status, linked: data.result === 'linked' });
      if (data.result === 'created' && data.attached === false) {
        setError("Sent, but the PDF couldn't be attached. Reconnect Xero in Settings > Integrations to allow attachments.");
      }
      onSent?.(data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not send to Xero');
    } finally { setBusy(false); }
  }

  const sent = !!state.id;
  const word = STATUS_WORD[String(state.status || '').toUpperCase()] || 'sent';
  const label = busy ? 'Sending…'
    : !sent ? 'Approve → Xero'
      : state.linked ? `In Xero (already there, ${word})`
        : `In Xero (${word})`;
  // Only a draft can be updated from here; past that it's Xero's.
  const canResend = !sent || ['DRAFT', 'SUBMITTED'].includes(String(state.status || '').toUpperCase());

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
      <button type="button" className={className} onClick={send} disabled={busy || !canResend}
        title={!sent ? `Approve this ${noun}: it goes to Xero as a ${noun === 'bill' ? 'bill' : 'supplier credit note'} straight away`
          : state.linked ? `This ${noun} was already in Xero, entered by hand, so it was linked rather than sent again`
            : canResend ? `Approved${doc.xero_bill_approved_by_name ? ` by ${doc.xero_bill_approved_by_name}` : ''}. Send again to update the draft ${noun} in Xero` : `Approved in Xero: make any changes there`}
        style={sent ? { color: '#15803d', borderColor: '#bbf7d0', background: '#f0fdf4' } : undefined}>
        {sent && !busy ? '✓ ' : ''}{label}
      </button>
      {error && <span style={{ color: '#dc2626', fontSize: 11, maxWidth: 260, textAlign: 'right' }}>{error}</span>}
    </span>
  );
}
