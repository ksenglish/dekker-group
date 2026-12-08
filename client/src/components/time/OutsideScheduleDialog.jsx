// Hours that do not match the diary, offered back before they are recorded.
//
// This used to be a browser alert() after the fact — headed with the site's
// own domain, with nothing to press but OK, and raised once the entry was
// already saved and the office already emailed. So the only way to undo a
// mistyped afternoon was to go and delete it, and the office had a message
// about an entry that no longer existed.
//
// Now nothing is written until this is answered. Cancel leaves no entry and
// sends no email; recording it anyway does both, which is the point of saying
// so plainly on the button.
//
// And it asks why, because the office's first question when that email lands
// was always why, and the answer was a phone call to somebody who by then was
// on another roof. Asked here it costs one line and arrives with the question.
// Required, not optional: an optional box on a dialog somebody is trying to
// get past is a box nobody fills in.
//
// Used by the Log Time form and by the timer on a job, because it is the same
// question and two of them would not stay the same for long.
import { useState } from 'react';
import styles from './OutsideScheduleDialog.module.css';

// Enough to be worth reading. Short is fine — "picked up the gib on the way"
// is an answer — but it has to be words. The server holds the same line, so
// this is about saying so before the round trip rather than instead of it.
const MIN_REASON = 5;

// The answers people were typing anyway.
//
// Asking for a reason is right — the office's first question is always why —
// but asking somebody on a roof at five o'clock to thumb a sentence into a
// phone gets "ran over", and the office is back where it started. These are
// the same handful of answers written out once, in the words the job gets
// talked about in, so the common case is one press.
//
// Ordered by how often they come up rather than alphabetically. The box
// underneath stays, because a list of reasons is a list of the reasons
// somebody thought of, and the real one is often the sixth.
//
// Two words each, because seven full sentences at phone width is seven rows
// and the Record button ends up below the fold — on the one screen where
// everything has to be reachable with a thumb. What gets sent is the whole
// sentence: the label is for whoever is pressing it, the reason is for the
// office reading it tomorrow with no idea which button was on screen.
const COMMON_REASONS = [
  { label: 'Ran longer', reason: 'The job took longer than it was booked for' },
  { label: 'Stayed to finish', reason: 'Stayed on to finish the job' },
  { label: 'Started early', reason: 'Started earlier than the booking' },
  { label: 'Materials on the way', reason: 'Picked up materials on the way' },
  { label: 'Called back', reason: 'Called back to site' },
  { label: 'Helping out', reason: 'Helped on this job, booked on another' },
  { label: 'Not in the diary', reason: 'This work was never booked in the diary' },
];

export default function OutsideScheduleDialog({ warning, busy, onCancel, onConfirm }) {
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const enough = reason.trim().length >= MIN_REASON;

  // Pressing the one already chosen takes it back off, so a wrong press is
  // undone the same way it was made rather than by clearing the box.
  function pick(text) {
    setReason(cur => (cur.trim() === text ? '' : text));
  }

  function confirm() {
    setTried(true);
    if (!enough) return;
    onConfirm(reason.trim());
  }

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-labelledby="outside-schedule-title">
      <div className={styles.dialog}>
        <div className={styles.head}>
          <h2 id="outside-schedule-title" className={styles.title}>
            WARNING — Hours outside of scheduled time
          </h2>
        </div>

        <div className={styles.body}>
          <p className={styles.warning}>{warning}</p>

          <div className={styles.reason}>
            <span className={styles.reasonLabel} id="outside-schedule-reason">
              Why were these hours outside the booking? <em>Required</em>
            </span>

            <div className={styles.picks} role="group" aria-labelledby="outside-schedule-reason">
              {COMMON_REASONS.map(opt => (
                <button
                  key={opt.label}
                  type="button"
                  disabled={busy}
                  title={opt.reason}
                  aria-label={opt.reason}
                  aria-pressed={reason.trim() === opt.reason}
                  className={`${styles.pick} ${reason.trim() === opt.reason ? styles.pickOn : ''}`}
                  onClick={() => pick(opt.reason)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <textarea
              rows={2}
              value={reason}
              maxLength={400}
              disabled={busy}
              onChange={e => setReason(e.target.value)}
              placeholder="Or say it in your own words — add anything the office will need"
              aria-invalid={tried && !enough}
              aria-labelledby="outside-schedule-reason"
            />
            {tried && !enough && (
              <span className={styles.reasonBad}>
                The office is asked to approve these hours — pick one above, or say why.
              </span>
            )}
          </div>

          <p className={styles.note}>
            Nothing has been recorded yet. If you record these hours anyway, the
            office is emailed with what you have written here, and the entry stays
            flagged on your timesheet until they approve it.
          </p>
          <p className={styles.note}>
            If they belong on another job, cancel and change the job.
          </p>
        </div>

        <div className={styles.foot}>
          <button type="button" className={styles.cancel} onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={styles.confirm} onClick={confirm} disabled={busy || !enough}>
            {busy ? 'Recording…' : 'Record anyway'}
          </button>
        </div>
      </div>
    </div>
  );
}
