import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../lib/api';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import styles from './Jobs.module.css';

const money = cents => (cents / 100).toLocaleString('en-NZ', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

/**
 * What came out of a Sales Presenter session, and what to do with it.
 *
 * Shown once the presenter is closed rather than on each pick, so a visit
 * that went through four products becomes one proposal instead of four. The
 * choice is the point of it: a job often gets priced scope by scope, and
 * quoting each the moment it is worked out is how a customer ends up with
 * four quotes for one job.
 *
 * It goes through a proposal either way. A proposal becomes one line named
 * after the scope, builds the quote's description from each product's Quote
 * Description, carries cost through so the margin is real, and explodes back
 * into products when the quote is accepted — which is what puts the materials
 * on the job for the crew to order.
 */
export default function PresenterBasket({ jobId, lines, onDiscard, onReopen, onDone }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [name, setName] = useState('Picked out with the customer');

  const exGst = lines.reduce((s, l) => s + (l.product.unit_price || 0) * l.qty, 0);

  async function save(asQuote) {
    setBusy(asQuote ? 'quote' : 'proposal'); setErr('');
    try {
      const made = await quoteFromBom(api, {
        asQuote, jobId, name: name.trim() || 'Picked out with the customer', lines,
      });
      if (asQuote && made.quote?.id) { navigate(`/quotes/${made.quote.id}`); return; }
      onDone();
    } catch (e) {
      setErr(e.response?.data?.error
        || (asQuote ? 'Could not raise a quote from this' : 'Could not save this as a proposal'));
      setBusy('');
    }
  }

  return (
    <div className={styles.basketWrap}>
      <div className={styles.basketCard}>
        <div className={styles.basketHead}>
          <strong>{lines.length} picked out</strong>
          <span>${money(exGst)} + GST</span>
        </div>

        <ul className={styles.basketList}>
          {lines.map(l => (
            <li key={l.key}>
              <span>{l.product.name}</span>
              <span>{l.qty} × ${money(l.product.unit_price || 0)}</span>
            </li>
          ))}
        </ul>

        <label className={styles.basketLabel}>
          What this is for
          <input value={name} onChange={e => setName(e.target.value)}
            placeholder="Picked out with the customer" />
        </label>

        {err && <p className={styles.basketErr}>{err}</p>}

        <div className={styles.basketActions}>
          <button type="button" className={styles.btnPrimary} disabled={!!busy}
            onClick={() => save(true)}>
            {busy === 'quote' ? 'Raising…' : 'Add to the job as a quote'}
          </button>
          <button type="button" className={styles.btnSecondary} disabled={!!busy}
            onClick={() => save(false)}>
            {busy === 'proposal' ? 'Saving…' : 'Keep as a proposal'}
          </button>
          <button type="button" className={styles.btnSecondary} disabled={!!busy}
            onClick={onReopen}>Back to the presenter</button>
          <button type="button" className={styles.btnLink} disabled={!!busy}
            onClick={onDiscard}>Discard</button>
        </div>

        <p className={styles.basketNote}>
          Either way it goes on as one line named above, with each product&rsquo;s Quote
          Description under it. Kept as a proposal, it waits with the job&rsquo;s others so
          several scopes can go out as one quote.
        </p>
      </div>
    </div>
  );
}
