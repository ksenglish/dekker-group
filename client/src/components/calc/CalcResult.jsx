import styles from './CalcResult.module.css';

// What a guided calculator came to, and the three things worth doing with it.
//
// Every one of these calculators ends the same way: a price, a read-back of
// what was answered, the parts it is made of, and the choice between putting
// it on the job now or keeping it as a proposal to go on a quote with
// everything else being priced. That ending was written twice before this
// existed, and the second copy had already started to drift.
//
// The arithmetic is never in here. A calculator works out what it costs; this
// shows it.
//
//   readBack  [{ label, value }] — the answers, in the calculator's own words
//   total     { lines, labour, missing, exGst, incGst } from its priceUp
//   labour    the labour lines, which price separately from the materials
//   warnings  things worth saying before it goes out, which do not stop it
//   made      null | { kind: 'proposal' | 'kit', name } once something was
//
// A calculator reached from a job offers the quote and the proposal. One
// reached from the presenter with no job offers to add the picks to whatever
// quote is open instead.
export default function CalcResult({
  name, total, labour = [], readBack = [], warnings = [], waiting,
  jobId, busy, err, made,
  onQuote, onProposal, onKit, onPickAll,
  // intoQuote: adding to a quote that's already open, rather than raising one.
  // onAnother: add this item to the quote and clear the calculator for the
  // next, each its own line (Kyle, 26/12/2026).
  intoQuote = false, onAnother,
  note,
}) {
  const money = cents => (cents / 100).toLocaleString('en-NZ', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });

  const addedNote = made?.kind === 'added' && (
    <p className={styles.ok}>Added “{made.name}” to the quote as its own line.{made.another ? ' Price the next item above.' : ''}</p>
  );
  if (!total) {
    return (
      <>
        {addedNote}
        <p className={styles.waiting}>{waiting || 'Answer the questions above and the price lands here.'}</p>
      </>
    );
  }

  return (
    <div className={styles.result}>
      <p className={styles.resultEyebrow}>{name}</p>
      <h2 className={styles.resultTitle}>${money(total.incGst)}</h2>
      <p className={styles.resultSub}>including GST · ${money(total.exGst)} + GST</p>

      {readBack.length > 0 && (
        <ul className={styles.readBack}>
          {readBack.map(r => (
            <li key={r.label}><span>{r.label}</span><strong>{r.value}</strong></li>
          ))}
        </ul>
      )}

      <table className={styles.lines}>
        <tbody>
          {total.lines.map(l => (
            <tr key={l.key} className={l.product ? '' : styles.lineMissing}>
              <td>{l.product?.name || l.label}</td>
              <td className={styles.num}>
                {l.qty}
                {/* Bought in whole boxes or lengths, costed for what's used. */}
                {l.order != null && l.order !== l.qty && <span className={styles.orderQty}> · order {l.order}</span>}
              </td>
              <td className={styles.num}>{l.product ? `$${money(l.total)}` : 'nothing picked'}</td>
            </tr>
          ))}
          {labour.map(l => (
            <tr key={l.label}>
              <td>{l.label}</td>
              <td className={styles.num}>{l.quantity}</td>
              <td className={styles.num}>${money(l.charge * l.quantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Said before the money, because somebody reading a figure they are
          happy with will not read past it. These do not stop a quote: the
          person in front of the customer decides what to do about them. */}
      {warnings.map(w => <p key={w} className={styles.warn}>{w}</p>)}

      {total.missing.length > 0 && (
        <p className={styles.missing}>
          Nothing is picked on the Price List for {total.missing.join(', ').toLowerCase()},
          so the figure above is light by whatever they cost. Set them in Presenter Setup.
        </p>
      )}

      {err && <p className={styles.err}>{err}</p>}
      {addedNote}
      {made?.kind === 'kit' && (
        <p className={styles.ok}>Saved to the Price List as “{made.name}”.</p>
      )}
      {made?.kind === 'proposal' && (
        <p className={styles.ok}>
          Saved to this job as a proposal. Raise it as a quote from the job&rsquo;s
          Proposals, together with anything else being priced for the same job.
        </p>
      )}

      <div className={styles.actions}>
        {jobId ? (
          // Once it is a proposal, offering the quote again would build a
          // second one off the same take-off and orphan the first.
          made?.kind !== 'proposal' && made?.kind !== 'added' && (
            <>
              <button type="button" className={styles.primary} disabled={!!busy} onClick={onQuote}>
                {busy === 'quote' ? 'Adding…' : intoQuote ? 'Add to the quote' : 'Add to the job as a quote'}
              </button>
              {onAnother && (
                <button type="button" className={styles.secondary} disabled={!!busy} onClick={onAnother}>
                  {busy === 'another' ? 'Adding…' : '＋ Add and price another item'}
                </button>
              )}
              {onProposal && !intoQuote && (
                <button type="button" className={styles.secondary} disabled={!!busy} onClick={onProposal}>
                  {busy === 'proposal' ? 'Saving…' : 'Keep as a proposal'}
                </button>
              )}
            </>
          )
        ) : (
          onPickAll && (
            <button type="button" className={styles.primary} onClick={onPickAll}>
              Add these to the quote
            </button>
          )
        )}
        {onKit && (
          <button type="button" className={styles.secondary} disabled={!!busy} onClick={onKit}>
            {busy === 'kit' ? 'Saving…' : 'Save as a kit on the Price List'}
          </button>
        )}
      </div>

      {jobId && (
        <p className={styles.note}>
          {note || <>
            Goes on as one line at ${money(total.exGst)} + GST, with each product&rsquo;s
            Quote Description under it. The parts are still there to be ordered once the
            quote is accepted.
          </>}
        </p>
      )}
    </div>
  );
}
