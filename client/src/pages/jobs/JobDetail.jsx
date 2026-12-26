import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import api from '../../lib/api';
import OutsideScheduleDialog from '../../components/time/OutsideScheduleDialog';
import RunningTimers from '../../components/time/RunningTimers';
import { useAuth } from '../../context/AuthContext';
import { isAdmin, canAct, canSeeCosts, canPresent, mayDelete, isOfficeLevel } from '../../lib/permissions';
import { repeatLabel, repeatBooksDiary } from '../../lib/repeat';
import { formatJobNumber } from '../../lib/formatJobNumber';
import { toLocalDateStr } from '../../lib/date';
import { isHtml, safeHtml, renderHtml, textToHtml, hasWords } from '../../lib/richText';
import RichTextEditor from '../../components/RichTextEditor';
import { compressImage } from '../../lib/image';
import TeamMemberMultiSelect from '../../components/TeamMemberMultiSelect';
import { isBillable } from '../../lib/billing';
import { axisWindow, hourMarks, packLanes, pctFor, fmtHourMark, fmtTimeAmPm, needsApproval, approvalNote } from '../../lib/timeline';
import JobForm from './JobForm';
import LineItemsEditor from './LineItemsEditor';
import JobDrawing from './JobDrawing';
import JobCosts from './JobCosts';
import AddBillablesModal from './AddBillablesModal';
import JobProposals from './JobProposals';
import SalesPresenter from '../presenter/SalesPresenter';
import PresenterBasket from './PresenterBasket';
import AssignModal from '../schedule/AssignModal';
import JobFormsTab from './JobFormsTab';
import JobServiceReport from './JobServiceReport';
import JobMaterials from './JobMaterials';
import JobTools from './JobTools';
import BillingAutomation from './BillingAutomation';
import JobScheduleChecks from './JobScheduleChecks';
import styles from './Jobs.module.css';
import { overlayClose } from '../../lib/overlayClose';

const TAB_LABELS = {
  materials: 'Materials',
  tools: 'Tools',
  service_report: 'Service Report',
  photos: 'Pre-Install Forms',
  forms: 'Post Install Forms',
  line_items: 'Line Items',
  timesheets: 'Time',
};

// ── Live Timer ────────────────────────────────────────────────────────────────
// Statuses are site-configurable, so these are matched on their labels rather
// than fixed keys — 'complete' for instance is relabelled "Paid" here, and the
// two "Scheduled" steps mean very different things to the workflow.
function findStatus(jobStatuses, test) {
  return (jobStatuses || []).find(s => test((s.label || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()));
}
const isSiteVisit       = l => l.includes('site visit');
const isScheduledInstall = l => l.includes('scheduled') && l.includes('install');
const isAwaitingQuote   = l => l.includes('awaiting') && l.includes('quote');

// The Job Summary card sets overflow:hidden to clip its rounded corners, which
// also clipped the status dropdown nested inside it — the list was cut off at
// the card's edge, so the statuses at the bottom (Paid) could not be reached.
// The menu is portalled to <body> and positioned fixed against the button to
// escape that, and capped to the room actually available so it always scrolls
// within the viewport rather than running off the end of it.
const STATUS_MENU_WIDTH = 210;
const STATUS_MENU_MAX_HEIGHT = 320;

function statusMenuPosition(rect) {
  const GAP = 6;
  const MARGIN = 8;
  const spaceBelow = window.innerHeight - rect.bottom - GAP - MARGIN;
  const spaceAbove = rect.top - GAP - MARGIN;

  // Right-align to the button, but never let it run off either edge
  const left = Math.max(
    MARGIN,
    Math.min(rect.right - STATUS_MENU_WIDTH, window.innerWidth - STATUS_MENU_WIDTH - MARGIN)
  );

  // Prefer dropping down; flip up only when below is genuinely cramped
  if (spaceBelow < 180 && spaceAbove > spaceBelow) {
    return {
      left,
      bottom: window.innerHeight - rect.top + GAP,
      maxHeight: Math.min(STATUS_MENU_MAX_HEIGHT, spaceAbove),
    };
  }
  return {
    left,
    top: rect.bottom + GAP,
    maxHeight: Math.min(STATUS_MENU_MAX_HEIGHT, spaceBelow),
  };
}

function JobTimer({ jobId, onTimeSaved, onTimerChange, user, jobStatus, jobStatuses, onStatusChange }) {
  const [prompt, setPrompt] = useState(null); // 'complete' | 'quote-sent' | null
  const [checkingQuote, setCheckingQuote] = useState(false);
  const [quoteWarning, setQuoteWarning] = useState('');

  // Cancelled sits outside the pipeline, so it's never a step to advance into.
  const pipeline = (jobStatuses || []).filter(s => s.key !== 'cancelled');
  const inProgressIdx = pipeline.findIndex(s => s.key === 'in_progress');

  const siteVisitStatus = findStatus(pipeline, isSiteVisit);
  const scheduledInstallStatus = findStatus(pipeline, isScheduledInstall);
  const awaitingQuoteStatus = findStatus(pipeline, isAwaitingQuote);
  const quotedStatus = pipeline.find(s => s.key === 'quoted');

  // The step straight after In Progress — "Job Complete" here. Not the
  // protected 'complete' key, which is relabelable and sits further on.
  const completionStatus = inProgressIdx >= 0 ? pipeline[inProgressIdx + 1] : null;

  const onSiteVisit = !!siteVisitStatus && jobStatus === siteVisitStatus.key;
  const onScheduledInstall = !!scheduledInstallStatus && jobStatus === scheduledInstallStatus.key;
  const onInProgress = jobStatus === 'in_progress';

  const STORAGE_KEY = `timer_${jobId}`;
  const RATE_STORAGE_KEY = `timer_rate_${jobId}`;
  const [startTs, setStartTs] = useState(() => {
    try { return parseInt(localStorage.getItem(STORAGE_KEY)) || null; } catch { return null; }
  });
  const [endTs, setEndTs] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [saving, setSaving] = useState(false);
  const [desc, setDesc] = useState('');
  // The diary's answer, when it has one. Nothing is recorded until this is
  // cleared one way or the other.
  const [outsideSchedule, setOutsideSchedule] = useState('');
  const [showSave, setShowSave] = useState(false);
  const [billingRates, setBillingRates] = useState([]);
  const [billingRateId, setBillingRateId] = useState(() => {
    try { return localStorage.getItem(RATE_STORAGE_KEY) || ''; } catch { return ''; }
  });

  useEffect(() => {
    api.get('/settings/billing-rates/available').then(r => {
      setBillingRates(r.data);
      setBillingRateId(cur => cur || user?.default_billing_rate_id || r.data[0]?.id || '');
    }).catch(() => {});
  }, []);

  // Clear any stale save state on mount
  useEffect(() => { setShowSave(false); setEndTs(null); }, []);

  // A stopped timer keeps saying so, too.
  //
  // Pressing Stop used to tell the server nothing at all: it only moved this
  // bar on to the Save step, and the server was told the person was off the
  // clock when — and only when — the hours were saved or discarded, by a
  // fire-and-forget request whose failure nobody saw.
  //
  // Both halves of that went wrong on site. Somebody stops the timer, locks
  // the phone and drives off without saving, and the server still has them on
  // the clock; or they do save, but the request that clears the timer is cut
  // off as iOS freezes the backgrounded page, and nothing ever retries. Either
  // way the office finds them next morning showing twenty-six hours.
  //
  // So stopping is written down here the moment it happens, and kept until the
  // server acknowledges it. Stopping is idempotent on the server, which is
  // what makes a retry safe.
  // Held in a ref so the retries below and the re-announcement further down
  // both reach whatever the parent passed on this render, without either of
  // them restarting every time it does.
  const onTimerChangeRef = useRef(onTimerChange);
  onTimerChangeRef.current = onTimerChange;

  // The parent is told once per timer rather than once per reminder.
  const toldRef = useRef(null);
  const tickRef = useRef(null);
  // Whether the timer now running was started by a press of the button on this
  // tab. The first thing the server hears about it is then a start and not a
  // reminder, which matters because a reminder is weighed against when this
  // person last stopped — and a phone whose clock is a minute behind the
  // server's would otherwise be unable to start a timer straight after
  // stopping one.
  const startedHereRef = useRef(false);

  const STOP_KEY = 'timer_stop_pending';
  const flushStop = useCallback(() => {
    let pending;
    try { pending = localStorage.getItem(STOP_KEY); } catch { pending = null; }
    if (!pending) return;
    api.delete('/timesheets/timer')
      .then(() => {
        try { localStorage.removeItem(STOP_KEY); } catch { /* nothing to clear */ }
        onTimerChangeRef.current?.();
      })
      .catch(() => { /* still pending; the next pass tries again */ });
  }, []);

  // Letting go of a timer this tab thought it had.
  const forgetTimer = useCallback(() => {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* nothing to clear */ }
    clearInterval(tickRef.current);
    toldRef.current = null;
    setStartTs(null);
    setEndTs(null);
    setElapsed(0);
    setShowSave(false);
  }, [STORAGE_KEY]);

  useEffect(() => {
    flushStop();
    // Rarely, and on waking: the common case is that the first try worked, and
    // this only exists for the phone that was out of range when it mattered.
    const again = setInterval(flushStop, 60 * 1000);
    const onWake = () => { if (!document.hidden) flushStop(); };
    document.addEventListener('visibilitychange', onWake);

    // Stopped in another tab, so stopped here.
    //
    // The timer is kept in this browser's storage and read once, when the page
    // loads. Half a dozen tabs open on the app is normal, and pressing Stop in
    // one left the others still holding a start time they would go on
    // announcing. localStorage changes do not reach the tab that made them,
    // which is exactly what makes this the right signal.
    const onElsewhere = e => {
      if (e.key === STOP_KEY && e.newValue) forgetTimer();
      else if (e.key === STORAGE_KEY && !e.newValue) forgetTimer();
    };
    window.addEventListener('storage', onElsewhere);

    return () => {
      clearInterval(again);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('storage', onElsewhere);
    };
  }, [flushStop, forgetTimer, STORAGE_KEY]);

  // A running timer keeps saying so.
  //
  // The timer itself lives in this browser's storage, and it was announced to
  // the server once, when the Start button was pressed. That missed every
  // timer that was already running — one started before this existed, one
  // whose phone had no signal on site, one on a tab that had not reloaded the
  // new app yet — and those stayed invisible to the office for as long as they
  // ran, which is exactly the case this was built for.
  //
  // So it is said on mount, and again every few minutes while it runs. The
  // start time goes with it, so a timer that has been going since 08:31 is
  // recorded as having started at 08:31 rather than whenever the phone
  // managed to get the message out.
  useEffect(() => {
    if (!startTs || endTs) return undefined;
    let stopped = false;
    const tell = () => api.post('/timesheets/timer', {
      job_id: jobId,
      billing_rate_id: billingRateId || null,
      started_at: new Date(startTs).toISOString(),
      // Said plainly, because the server treats the two differently: a start
      // creates a timer and a reminder only keeps one alive. Without this, a
      // tab that missed a stop puts the timer back every five minutes. The
      // press of the button on this tab is a start; everything after it,
      // including this tab reloading, is a reminder.
      still_running: !startedHereRef.current,
    }).then(r => {
      startedHereRef.current = false;
      // Stopped somewhere else — another tab, another phone, or the office
      // clearing it. This tab has been carrying a timer that no longer exists,
      // so it lets go of it rather than arguing every five minutes.
      if (r.data?.stopped_elsewhere) {
        if (!stopped) forgetTimer();
        return;
      }
      // The parent is told once per timer, not once per reminder.
      if (!stopped && toldRef.current !== startTs) {
        toldRef.current = startTs;
        onTimerChangeRef.current?.();
      }
    }).catch(() => {});
    tell();
    const again = setInterval(tell, 5 * 60 * 1000);
    return () => { stopped = true; clearInterval(again); };
  }, [startTs, endTs, jobId, billingRateId, forgetTimer]);

  useEffect(() => {
    if (!startTs) { clearInterval(tickRef.current); return; }
    setElapsed(Math.floor((Date.now() - startTs) / 1000));
    tickRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startTs) / 1000)), 1000);
    return () => clearInterval(tickRef.current);
  }, [startTs]);

  function start() {
    const ts = Date.now();
    startedHereRef.current = true;
    // Whatever stop is still waiting to be sent belongs to the timer that has
    // just been replaced, and sending it now would stop this one.
    try { localStorage.removeItem(STOP_KEY); } catch { /* nothing to clear */ }
    localStorage.setItem(STORAGE_KEY, String(ts));
    localStorage.setItem(RATE_STORAGE_KEY, billingRateId);
    setStartTs(ts);
    setEndTs(null);
    setShowSave(false);
    // Telling the server is the effect below's job, not this one's — see the
    // comment there for why it has to keep saying it rather than say it once.
    // Only a job sitting on Scheduled - Installation starts running. Timers get
    // used on site visits, callbacks and warranty work too, and none of those
    // should quietly reclassify the job.
    if (onScheduledInstall) onStatusChange?.('in_progress');
  }

  function stop() {
    clearInterval(tickRef.current);
    const now = Date.now();
    const snapped = startTs ? Math.floor((now - startTs) / 1000) : elapsed;
    setElapsed(snapped);
    setEndTs(now);
    setStartTs(null);
    localStorage.removeItem(STORAGE_KEY);
    // Off the clock from this moment, whatever happens to the hours next.
    // Saving them is a separate decision and may never be made — the phone
    // goes in a pocket and the van leaves — and none of that should leave
    // somebody showing as working.
    try { localStorage.setItem(STOP_KEY, String(now)); } catch { /* retried below anyway */ }
    flushStop();
    setShowSave(true);
    setQuoteWarning('');
    // Each stop prompt belongs to exactly one stage of the job.
    if (onInProgress && completionStatus) setPrompt('complete');
    else if (onSiteVisit && awaitingQuoteStatus) setPrompt('quote-sent');
    else setPrompt(null);
  }

  // "Yes, I sent a quote" is taken on trust only as far as the record allows —
  // if nothing was actually emailed the job still goes to Awaiting Quote, and
  // the rep is told why.
  async function confirmQuoteSent() {
    setCheckingQuote(true);
    try {
      const { data } = await api.get(`/jobs/${jobId}/quote-delivery`);
      if (data.delivered) {
        setPrompt(null);
        onStatusChange?.(quotedStatus?.key || 'quoted');
      } else {
        setPrompt(null);
        setQuoteWarning(
          data.quote_count
            ? `No quote on this job has been emailed to the customer yet — ${data.quote_count === 1 ? 'it is' : 'they are'} still a draft. Moved to ${awaitingQuoteStatus.label}.`
            : `There's no quote on this job yet. Moved to ${awaitingQuoteStatus.label}.`
        );
        onStatusChange?.(awaitingQuoteStatus.key);
      }
    } catch {
      setPrompt(null);
      setQuoteWarning(`Couldn't check whether the quote was sent — moved to ${awaitingQuoteStatus.label} to be safe.`);
      onStatusChange?.(awaitingQuoteStatus.key);
    } finally { setCheckingQuote(false); }
  }

  function discard() {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(RATE_STORAGE_KEY);
    // Nobody is on the clock any more, so nothing should say they are — and
    // it keeps saying so until the server agrees.
    try { localStorage.setItem(STOP_KEY, String(Date.now())); } catch { /* retried */ }
    flushStop();
    setStartTs(null); setEndTs(null); setElapsed(0); setShowSave(false); setDesc('');
    onTimerChange?.();
  }

  async function save(e) {
    e.preventDefault();
    await send(false);
  }

  // The same request twice. Until acknowledged is true the server writes
  // nothing and emails nobody, so cancelling the warning leaves the timer
  // exactly as it was — the hours still on the bar, ready to be put on
  // another job rather than deleted off this one afterwards.
  async function send(acknowledged, scheduleReason) {
    const hours = elapsed < 60 ? 0.25 : Math.max(0.25, Math.round(elapsed / 900) * 0.25);
    const startTime = new Date(endTs - elapsed * 1000).toISOString();
    const endTime = new Date(endTs).toISOString();
    setSaving(true);
    try {
      await api.post('/timesheets', {
        job_id: jobId, hours, description: desc || 'Time tracked via timer',
        date: toLocalDateStr(new Date(endTs)),
        start_time: startTime, end_time: endTime,
        source: 'timer', billing_rate_id: billingRateId || null,
        acknowledged,
        schedule_reason: scheduleReason || undefined,
      });
      localStorage.removeItem(RATE_STORAGE_KEY);
      try { localStorage.setItem(STOP_KEY, String(Date.now())); } catch { /* retried */ }
      flushStop();
      setOutsideSchedule('');
      setStartTs(null); setEndTs(null); setElapsed(0); setShowSave(false); setDesc('');
      onTimerChange?.();
      onTimeSaved && onTimeSaved(hours);
    } catch (err) {
      const body = err?.response?.data;
      if (body?.needs_confirmation) { setOutsideSchedule(body.warning); return; }
      console.error('Timer save error:', body || err?.message || err);
      alert('Failed to save time entry: ' + (body?.error || err?.message || 'Unknown error'));
    }
    finally { setSaving(false); }
  }

  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString('en-NZ', { hour: '2-digit', minute: '2-digit' });
  }
  function fmtElapsed(s) {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  const isRunning = !!startTs;

  return (
    <div className={styles.timerBar}>
      {outsideSchedule && (
        <OutsideScheduleDialog
          warning={outsideSchedule}
          busy={saving}
          onCancel={() => setOutsideSchedule('')}
          onConfirm={reason => send(true, reason)}
        />
      )}
      {prompt === 'complete' && completionStatus && (
        <div className={styles.completePrompt}>
          <span className={styles.completePromptText}>Has this job been completed?</span>
          <button className={styles.timerBtnBig}
            onClick={() => { setPrompt(null); onStatusChange?.(completionStatus.key); }}>
            Yes — mark {completionStatus.label}
          </button>
          <button className={styles.completePromptNo} onClick={() => setPrompt(null)}>
            Not yet
          </button>
        </div>
      )}

      {prompt === 'quote-sent' && awaitingQuoteStatus && (
        <div className={styles.completePrompt}>
          <span className={styles.completePromptText}>Have you sent a quote to the customer?</span>
          <button className={styles.timerBtnBig} onClick={confirmQuoteSent} disabled={checkingQuote}>
            {checkingQuote ? 'Checking…' : 'Yes — quote sent'}
          </button>
          <button className={styles.completePromptNo} disabled={checkingQuote}
            onClick={() => { setPrompt(null); onStatusChange?.(awaitingQuoteStatus.key); }}>
            No — mark {awaitingQuoteStatus.label}
          </button>
        </div>
      )}

      {quoteWarning && (
        <div className={styles.quoteWarning}>
          ⚠ {quoteWarning}
          <button className={styles.completePromptNo} onClick={() => setQuoteWarning('')}>Dismiss</button>
        </div>
      )}
      {!startTs && !showSave && (
        <>
          {billingRates.length > 0 && (
            <select value={billingRateId} onChange={e => setBillingRateId(e.target.value)} className={styles.timerRateSelect}>
              {billingRates.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          )}
          <button className={styles.timerBtnBig} onClick={start}>▶ Start Timer</button>
        </>
      )}
      {isRunning && (
        <>
          <div className={styles.timerRunning}>
            <span className={styles.timerDot} />
            Started at {fmtTime(startTs)} · {fmtElapsed(elapsed)} elapsed
            {billingRates.find(r => r.id === billingRateId) && (
              <span className={styles.manualBadge}>{billingRates.find(r => r.id === billingRateId).label}</span>
            )}
          </div>
          <button className={styles.timerBtnBigStop} onClick={stop}>⏹ Stop Timer</button>
        </>
      )}
      {showSave && (
        <form onSubmit={save} className={styles.timerSaveForm}>
          <div className={styles.timerSummary}>
            {endTs ? `${fmtTime(endTs - elapsed * 1000)} → ${fmtTime(endTs)}` : ''}
            <span className={styles.timerRounded}> · {Math.max(0.25, Math.round(elapsed / 900) * 0.25).toFixed(2)}h</span>
          </div>
          <input placeholder="What were you working on?" value={desc} onChange={e => setDesc(e.target.value)}
            className={styles.timerDescInput} />
          <button type="submit" className={styles.timerBtnBig} disabled={saving}>
            {saving ? '…' : '✓ Save'}
          </button>
          <button type="button" className={styles.timerBtnDiscard} onClick={discard}>Discard</button>
        </form>
      )}
    </div>
  );
}

// Applies to the stored payload, after downscaling — not the file on disk.
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
// A HEIC can't be downscaled in the browser, so it goes up whole for the
// server to convert. Well under the server's 15MB body limit once base64
// inflates it by a third.
const MAX_RAW_UPLOAD_BYTES = 10 * 1024 * 1024;

// Full-screen photo viewer that steps through the job's other photos rather
// than making you close and reopen each one. Tracked by attachment id, not
// index, so deleting a photo elsewhere can't shift what's on screen.
function PhotoLightbox({ photos, fileUrls, openId, onChange, onClose }) {
  const index = photos.findIndex(p => p.id === openId);
  const current = index >= 0 ? photos[index] : null;
  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < photos.length - 1;

  const go = useCallback(step => {
    const next = photos[index + step];
    if (next) onChange(next.id);
  }, [photos, index, onChange]);

  // Arrow keys and Escape, so it's usable from a laptop as well as a phone
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  // Swipe, which is how anyone on site will actually move between photos.
  //
  // A pinch is two fingers, and it ends with each of them lifting separately.
  // Reading whichever lifted first as a one-finger swipe is what made zooming
  // in on a photo jump to the next one: the fingers of a pinch travel far
  // further apart than the fifty pixels asked for here. So a gesture that ever
  // had a second finger in it is not a swipe, however it looks by the end —
  // and nor is a drag that pans a photo already zoomed into.
  const touch = useRef(null);

  // The browser's own zoom, not the image's. The page allows pinching (there
  // is no user-scalable=no on it), so this is what a pinch actually moves.
  function zoomed() {
    const scale = window.visualViewport?.scale;
    return typeof scale === 'number' && scale > 1.01;
  }

  function onTouchStart(e) {
    if (e.touches.length > 1 || zoomed()) { touch.current = null; return; }
    const t = e.changedTouches[0];
    touch.current = { x: t.clientX, y: t.clientY };
  }

  // A second finger landing part way through ends it there, rather than
  // leaving a pinch to be judged on how it finished.
  function onTouchMove(e) {
    if (e.touches.length > 1) touch.current = null;
  }

  function onTouchEnd(e) {
    const from = touch.current;
    touch.current = null;
    // Fingers still down means this is one lifting out of several.
    if (!from || e.touches.length > 0 || zoomed()) return;
    const dx = e.changedTouches[0].clientX - from.x;
    const dy = e.changedTouches[0].clientY - from.y;
    // Sideways, and decidedly so. A drag that is mostly up or down is somebody
    // scrolling past the photo, not asking for the next one.
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx > 0 ? -1 : 1);
  }

  if (!current) return null;
  const url = fileUrls[current.id];

  const navBtn = side => ({
    position: 'absolute', [side]: 8, top: '50%', transform: 'translateY(-50%)',
    width: 46, height: 46, borderRadius: '50%', border: 'none',
    background: 'rgba(255,255,255,0.18)', color: 'white', fontSize: 22,
    cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
  });

  return (
    <div
      onClick={e => e.target === e.currentTarget && onClose()}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      // The browser taking the gesture over for itself — the usual way a
      // pinch-zoom begins — leaves nothing to answer at the end.
      onTouchCancel={() => { touch.current = null; }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.9)', zIndex: 9999,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
    >
      <button onClick={onClose} title="Close"
        style={{ position: 'absolute', top: 12, right: 12, width: 40, height: 40, borderRadius: '50%',
          border: 'none', background: 'rgba(255,255,255,0.18)', color: 'white', fontSize: 18, cursor: 'pointer' }}>✕</button>

      {photos.length > 1 && (
        <div style={{ position: 'absolute', top: 18, left: 0, right: 0, textAlign: 'center',
          color: 'rgba(255,255,255,0.85)', fontSize: 13, pointerEvents: 'none' }}>
          {index + 1} of {photos.length}
        </div>
      )}

      {hasPrev && (
        <button onClick={() => go(-1)} title="Previous photo" style={navBtn('left')}>‹</button>
      )}
      {hasNext && (
        <button onClick={() => go(1)} title="Next photo" style={navBtn('right')}>›</button>
      )}

      {url
        ? <img src={url} alt={current.filename} style={{ maxWidth: '100%', maxHeight: '85vh', borderRadius: 8, boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }} />
        : <span style={{ color: 'white', fontSize: 13 }}>Loading…</span>}

      <div style={{ position: 'absolute', bottom: 16, left: 0, right: 0, textAlign: 'center',
        color: 'rgba(255,255,255,0.75)', fontSize: 12, pointerEvents: 'none', padding: '0 20px' }}>
        {current.filename}
        {current.uploader_name ? ` · ${current.uploader_name}` : ''}
      </div>
    </div>
  );
}

function JobAttachments({ jobId, user, category = 'pre_install', onDraw }) {
  const [attachments, setAttachments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  const [fileUrls, setFileUrls] = useState({}); // attachment id -> blob object URL
  const [uploadProgress, setUploadProgress] = useState(null); // { done, total }

  // Which photos the customer's service report shows. Only offered on the
  // Post Install tab: the Pre-Install tab is the office's own working
  // material, and the report is the customer's copy of the finished job.
  const picking = category === 'post_install';
  const onReport = attachments.filter(a => a.show_on_report).length;

  async function toggleReport(a, next) {
    // Drawn as ticked straight away — the tick is the whole interaction, and
    // waiting on the server for it feels broken on a phone.
    setAttachments(list => list.map(x => (x.id === a.id ? { ...x, show_on_report: next } : x)));
    try {
      await api.put(`/jobs/${jobId}/attachments/${a.id}/report`, { show_on_report: next });
    } catch {
      setAttachments(list => list.map(x => (x.id === a.id ? { ...x, show_on_report: !next } : x)));
      alert('Could not change that photo. Try again.');
    }
  }

  useEffect(() => {
    api.get(`/jobs/${jobId}/attachments`, { params: { category } })
      .then(r => setAttachments(r.data))
      .finally(() => setLoading(false));
  }, [jobId, category]);

  // The /data endpoint requires a Bearer token, which a plain <img src> or
  // window.open() can't supply — fetch each file through the authenticated
  // api client instead and open/display it as a local blob URL.
  useEffect(() => {
    const urls = [];
    attachments.forEach(a => {
      if (fileUrls[a.id]) return;
      api.get(`/jobs/${jobId}/attachments/${a.id}/data`, { responseType: 'blob' }).then(res => {
        const url = URL.createObjectURL(res.data);
        urls.push(url);
        setFileUrls(u => ({ ...u, [a.id]: url }));
      }).catch(() => {});
    });
    return () => { urls.forEach(u => URL.revokeObjectURL(u)); };
  }, [attachments, jobId]);

  // Uploads run one at a time rather than all at once — a handful of phone
  // photos in parallel would blow past the server's request limit.
  async function handleFile(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;

    setUploading(true);
    setUploadProgress({ done: 0, total: files.length });
    const failed = [];
    const tooBig = [];
    try {
      for (const [i, file] of files.entries()) {
        try {
          // Downscale first, then check the size. A 12MB phone photo comes out
          // a few hundred KB, so the limit applies to what's actually stored
          // rather than rejecting photos that would have fit comfortably.
          // compressImage passes anything that isn't an image straight back,
          // so a PDF arrives here untouched.
          const { dataUrl, mimeType, bytes, serverWillConvert } = await compressImage(file);
          const isPdf = (file.type || '').includes('pdf') || /\.pdf$/i.test(file.name);
          // Neither a PDF nor a HEIC can be downscaled in the browser, so both
          // get the larger raw allowance rather than being judged against a
          // post-compression limit they can't meet.
          const limit = (serverWillConvert || isPdf) ? MAX_RAW_UPLOAD_BYTES : MAX_ATTACHMENT_BYTES;
          if (bytes > limit) {
            tooBig.push(file.name);
          } else {
            const { data } = await api.post(`/jobs/${jobId}/attachments`, {
              filename: file.name, mime_type: mimeType || file.type, data_base64: dataUrl, category,
            });
            setAttachments(a => [data, ...a]);
          }
        } catch {
          failed.push(file.name);
        }
        setUploadProgress({ done: i + 1, total: files.length });
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
    if (tooBig.length) {
      alert(`Skipped ${tooBig.length} file${tooBig.length === 1 ? '' : 's'} — too large to upload:\n${tooBig.join('\n')}`);
    }
    if (failed.length) alert(`Failed to upload:\n${failed.join('\n')}`);
  }

  async function del(id) {
    await api.delete(`/jobs/${jobId}/attachments/${id}`);
    setAttachments(a => a.filter(x => x.id !== id));
  }

  return (
    <div className={styles.card}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: 10 }}>
        <label style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6,
          padding: '7px 14px', background: 'var(--color-primary)', color: 'white', borderRadius: 'var(--radius)', fontSize: 13, fontWeight: 500 }}>
          {uploading
            ? (uploadProgress ? `Uploading ${uploadProgress.done + 1} of ${uploadProgress.total}…` : 'Uploading…')
            : '📷 Upload Photos or PDFs'}
          <input type="file" accept="image/*,application/pdf,.pdf" multiple style={{ display: 'none' }} onChange={handleFile} disabled={uploading} />
        </label>
        {/* The site itself, measured rather than photographed. Lands on this
            tab like anything else here, which is what puts it in front of the
            quote's attachment picker with no new plumbing. */}
        {onDraw && (
          <button type="button" onClick={() => onDraw(null)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer',
              padding: '7px 14px', background: 'var(--color-surface)', color: 'var(--color-text)',
              border: '1px solid var(--color-border)', borderRadius: 'var(--radius)',
              fontSize: 13, fontWeight: 500, fontFamily: 'inherit' }}>
            ✎ Drawing Tool
          </button>
        )}
        <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Photos (JPG, PNG, WebP, iPhone HEIC) or PDFs · select several at once</span>
        {picking && (
          <span style={{ fontSize: 12, marginLeft: 'auto', color: onReport ? '#047857' : 'var(--color-text-muted)' }}>
            {onReport
              ? `📷 ${onReport} on the customer's service report`
              : 'Tick a photo to put it on the customer\u2019s service report'}
          </span>
        )}
      </div>
      {loading ? <div className={styles.emptySmall}>Loading…</div> :
       attachments.length === 0 ? <div className={styles.emptySmall}>No photos uploaded yet.</div> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10, padding: 16 }}>
          {attachments.map(a => {
            const isImage = (a.mime_type || '').startsWith('image/');
            const fileUrl = fileUrls[a.id];
            return (
              <div key={a.id} style={{ position: 'relative', borderRadius: 6, overflow: 'hidden', border: '1px solid var(--color-border)' }}>
                {isImage ? (
                  fileUrl ? (
                    <img
                      src={fileUrl}
                      alt={a.filename}
                      style={{ width: '100%', height: 120, objectFit: 'cover', cursor: 'pointer', display: 'block' }}
                      onClick={() => setLightbox(a.id)}
                    />
                  ) : (
                    <div style={{ width: '100%', height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8fafc' }}>
                      <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Loading…</span>
                    </div>
                  )
                ) : (
                  <div
                    onClick={() => fileUrl && window.open(fileUrl, '_blank')}
                    style={{ width: '100%', height: 120, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                      gap: 6, cursor: fileUrl ? 'pointer' : 'default', background: '#f8fafc', textAlign: 'center', padding: '0 8px' }}
                  >
                    <span style={{ fontSize: 32 }}>📄</span>
                    <span style={{ fontSize: 11, color: 'var(--color-text-muted)', wordBreak: 'break-word' }}>{a.filename}</span>
                  </div>
                )}
                <div style={{ padding: '4px 6px', fontSize: 10, color: 'var(--color-text-muted)', background: 'white' }}>
                  {a.uploader_name} · {new Date(a.created_at).toLocaleDateString('en-NZ')}
                </div>
                {/* A PDF on this tab is a COC or a producer statement, sent as
                    its own document rather than drawn on the report, so only a
                    photograph is offered. */}
                {picking && isImage && (
                  <label
                    title="Show this photo on the service report the customer is sent"
                    style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                      padding: '5px 6px', fontSize: 11, fontWeight: 500,
                      borderTop: '1px solid var(--color-border)',
                      background: a.show_on_report ? '#ecfdf5' : 'white',
                      color: a.show_on_report ? '#047857' : 'var(--color-text-muted)' }}>
                    <input type="checkbox" checked={!!a.show_on_report}
                      onChange={e => toggleReport(a, e.target.checked)} />
                    On the report
                  </label>
                )}
                {/* A drawing has a plan behind it, so it can be opened and
                    the walls moved. A photograph cannot, so it is not
                    offered. */}
                {a.plan_json && onDraw && (
                  <button type="button" onClick={() => onDraw(a)}
                    style={{ position: 'absolute', left: 4, top: 4, background: 'rgba(15,23,42,0.78)',
                      color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer',
                      padding: '3px 8px', fontSize: 11, fontFamily: 'inherit', fontWeight: 600 }}>
                    ✎ Open
                  </button>
                )}
                {mayDelete(user) && <button onClick={() => del(a.id)} style={{ position: 'absolute', top: 4, right: 4, background: 'rgba(0,0,0,0.5)', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', padding: '2px 5px', fontSize: 11 }}>✕</button>}
              </div>
            );
          })}
        </div>
      )}
      {lightbox && (
        <PhotoLightbox
          photos={attachments.filter(a => (a.mime_type || '').startsWith('image/'))}
          fileUrls={fileUrls}
          openId={lightbox}
          onChange={setLightbox}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}

// ISO timestamp -> local "HH:MM" for a <input type="time">
function toHHMM(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
// Axis layout and overlap detection are shared with the weekly Timesheets
// page, so the two views read the same way.

// Add/edit popup for a single timesheet entry — click a bar in the timeline to edit
function TimeEntryModal({ jobId, entry, billingRates, currentUser, onSave, onDelete, onClose }) {
  const isNew = !entry;
  // Office and admin fix other people’s mistakes, which means reaching the
  // days those mistakes are on. Everybody else logs today.
  const canBackdate = ['admin', 'office'].includes(currentUser?.role);
  const today = toLocalDateStr();
  const [form, setForm] = useState({
    date: entry?.date ? entry.date.slice(0, 10) : toLocalDateStr(),
    start_time: toHHMM(entry?.start_time),
    end_time: toHHMM(entry?.end_time),
    hours: entry?.hours != null ? String(entry.hours) : '',
    billing_rate_id: entry?.billing_rate_id || '',
    description: entry?.description || '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  // The diary's answer on a manual entry typed from the job itself.
  const [outsideSchedule, setOutsideSchedule] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const mountedRef = useRef(false);

  // Auto-fill Hours from Start/Finish once both are set — skips the very
  // first render so opening the modal doesn't clobber a prefilled value.
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    if (!form.start_time || !form.end_time) return;
    const [sh, sm] = form.start_time.split(':').map(Number);
    const [eh, em] = form.end_time.split(':').map(Number);
    const mins = (eh * 60 + em) - (sh * 60 + sm);
    if (mins <= 0) return;
    set('hours', String(Math.max(0.25, Math.round(mins / 15) * 0.25)));
  }, [form.start_time, form.end_time]);

  async function submit(e) {
    e.preventDefault();
    if (!form.hours || parseFloat(form.hours) <= 0) return setErr('Hours must be greater than 0');
    await send(false);
  }

  // Hours typed on the job go past the diary like any other. Until
  // acknowledged is true the server writes nothing and emails nobody, so
  // cancelling the warning leaves them looking at what they typed.
  async function send(acknowledged, scheduleReason) {
    setSaving(true); setErr('');
    try {
      const payload = {
        job_id: jobId,
        hours: parseFloat(form.hours),
        description: form.description,
        date: form.date,
        start_time: form.start_time ? new Date(`${form.date}T${form.start_time}:00`).toISOString() : null,
        end_time: form.end_time ? new Date(`${form.date}T${form.end_time}:00`).toISOString() : null,
        billing_rate_id: form.billing_rate_id || null,
        acknowledged,
        schedule_reason: scheduleReason || undefined,
      };
      const { data } = isNew
        ? await api.post('/timesheets', { ...payload, source: 'manual' })
        : await api.put(`/timesheets/${entry.id}`, payload);
      setOutsideSchedule('');
      onSave(data);
    } catch (err) {
      const body = err.response?.data;
      if (body?.needs_confirmation) { setOutsideSchedule(body.warning); setSaving(false); return; }
      setErr(body?.error || 'Save failed');
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!confirm('Delete this time entry? This cannot be undone.')) return;
    setSaving(true); setErr('');
    try {
      await api.delete(`/timesheets/${entry.id}`);
      onDelete(entry.id);
    } catch (err) { setErr(err.response?.data?.error || 'Delete failed'); setSaving(false); }
  }

  return (
    <div className={styles.overlay} {...overlayClose(onClose)}>
      {outsideSchedule && (
        <OutsideScheduleDialog
          warning={outsideSchedule}
          busy={saving}
          onCancel={() => { setOutsideSchedule(''); setSaving(false); }}
          onConfirm={reason => send(true, reason)}
        />
      )}
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2>{isNew ? 'New Timesheet Entry' : 'Edit Timesheet Entry'}</h2>
          <button className={styles.modalClose} onClick={onClose}>✕</button>
        </div>
        <form onSubmit={submit}>
          <div className={styles.modalBody}>
            {err && <div className={styles.errorBanner}>{err}</div>}
            <div className={styles.field}>
              <label>Staff Member</label>
              <input value={entry ? entry.user_name : currentUser?.name || ''} disabled
                style={{ background: '#f8fafc', color: 'var(--color-text-muted)' }} />
            </div>
            <div className={styles.formGrid}>
              <div className={styles.field}>
                <label>Date</label>
                {/* Hours typed in days later are hours remembered rather than
                    recorded, and they are what turn up on a job after it has
                    been invoiced. The office can still put them anywhere. */}
                <input type="date" value={form.date}
                  disabled={!canBackdate}
                  min={canBackdate ? undefined : today}
                  max={canBackdate ? undefined : today}
                  onChange={e => set('date', e.target.value)} />
                {!canBackdate && (
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 5 }}>
                    Time is logged for today. Ask the office to add hours for another day.
                  </div>
                )}
              </div>
              <div className={styles.field}>
                <label>Hours</label>
                <input type="number" min="0.25" step="0.25" value={form.hours} onChange={e => set('hours', e.target.value)} />
              </div>
              <div className={styles.field}>
                <label>Start Time</label>
                <input type="time" value={form.start_time} onChange={e => set('start_time', e.target.value)} />
              </div>
              <div className={styles.field}>
                <label>Finish Time</label>
                <input type="time" value={form.end_time} onChange={e => set('end_time', e.target.value)} />
              </div>
            </div>
            <div className={styles.field}>
              <label>Billing Rate</label>
              <select value={form.billing_rate_id} onChange={e => set('billing_rate_id', e.target.value)}>
                <option value="">— Select —</option>
                {billingRates.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </div>
            <div className={styles.field}>
              <label>Notes</label>
              <textarea rows={3} value={form.description} onChange={e => set('description', e.target.value)}
                placeholder="What work was done?" />
            </div>
          </div>
          <div className={styles.modalFooter}>
            {!isNew && mayDelete(currentUser) && (
              <button type="button" className={styles.btnDanger} onClick={handleDelete} disabled={saving}
                style={{ marginRight: 'auto' }}>Delete</button>
            )}
            <button type="button" className={styles.btnSecondary} onClick={onClose}>Cancel</button>
            <button type="submit" className={styles.btnPrimary} disabled={saving}>{saving ? 'Saving…' : 'OK'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// One day's entries, one row per team member so a person's whole day reads
// along a single line and two entries that overlap are impossible to miss.
function TimeDayGroup({ dateKey, entries, billingRates, currentUser, onEntryClick, window: win }) {
  const dateLabel = new Date(`${dateKey}T12:00:00`).toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const pct = pctFor(win);

  // One lane per person, ordered by who started first that day.
  const byUser = new Map();
  for (const e of entries) {
    const key = e.user_id || e.user_name || 'unknown';
    if (!byUser.has(key)) byUser.set(key, { name: e.user_name || 'Unknown', entries: [] });
    byUser.get(key).entries.push(e);
  }
  const people = [...byUser.entries()]
    .map(([key, v]) => ({ key, ...v, ...packLanes(v.entries) }))
    .sort((a, b) => {
      const first = p => p.lanes[0]?.[0]?.start ?? Infinity;
      return first(a) - first(b) || a.name.localeCompare(b.name);
    });

  return (
    <div className={styles.timeDayGroup}>
      <div className={styles.timeDayHeader}>{dateLabel}</div>

      {people.map(p => {
        const dayHours = p.entries.reduce((s, e) => s + parseFloat(e.hours || 0), 0);
        const hasClash = p.clashing.size > 0;
        return (
          <div key={p.key} className={styles.timePersonRow}>
            <div className={styles.timePersonName}>
              <span className={styles.timePersonNameText}>{p.name}</span>
              <span className={styles.timePersonHours}>{dayHours.toFixed(2)}h</span>
              {hasClash && <span className={styles.timeClashFlag} title="This person has overlapping entries on this day">⚠ overlap</span>}
              {p.entries.some(needsApproval) && (
                <span className={styles.timeClashFlag}
                  title="Logged outside the booking and not approved by the office yet">
                  ⚠ outside diary
                </span>
              )}
            </div>
            <div className={styles.timePersonTrack}>
              {/* An hour grid behind the bars, so a bar's start and finish can
                  be read off the axis without hovering it. */}
              {hourMarks(win).map(h => (
                <span key={h} className={styles.timeGridLine} style={{ left: `${pct(h * 60)}%` }} />
              ))}
              {p.lanes.map((lane, li) => (
                <div key={li} className={styles.timeLane}>
                  {lane.map(({ entry: e, start, end }) => {
                    const billable = isBillable(e, billingRates);
                    const canModify = isAdmin(currentUser.role) || e.user_id === currentUser.id;
                    const clash = p.clashing.has(e.id);
                    const left = Math.max(0, pct(start));
                    const width = Math.max(pct(end) - pct(start), 2.5);
                    // A short bar has no room for a label — truncated text is
                    // just noise, so it carries its colour alone and the
                    // detail stays on the tooltip.
                    const tiny = width < 6;
                    return (
                      <div key={e.id}
                        className={[
                          styles.timeBar,
                          billable ? styles.timeBarBillable : styles.timeBarNonBillable,
                          clash || needsApproval(e) ? styles.timeBarClash : '',
                        ].filter(Boolean).join(' ')}
                        style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%`, cursor: canModify ? 'pointer' : 'default' }}
                        onClick={() => canModify && onEntryClick(e)}
                        title={[
                          `${fmtTimeAmPm(e.start_time)} – ${fmtTimeAmPm(e.end_time)} (${parseFloat(e.hours).toFixed(2)}h)`,
                          e.user_name,
                          rateLabel(e, billingRates),
                          e.description || '',
                          clash ? 'Overlaps another entry for this person' : '',
                          approvalNote(e) || '',
                        ].filter(Boolean).join('\n')}
                      >
                        {!tiny && <>
                          <span className={styles.timeBarRange}>{fmtTimeAmPm(e.start_time)} - {fmtTimeAmPm(e.end_time)}</span>
                          <span className={styles.timeBarStaff}>{rateLabel(e, billingRates) || `${parseFloat(e.hours).toFixed(2)}h`}</span>
                        </>}
                      </div>
                    );
                  })}
                </div>
              ))}
              {/* Entries logged as a number of hours with no start or finish
                  can't sit on the axis, so they line up after it instead. */}
              {p.untimed.length > 0 && (
                <div className={styles.timeUntimedRow}>
                  <span className={styles.timeUntimedLabel}>No times logged</span>
                  {p.untimed.map(e => {
                    const canModify = isAdmin(currentUser.role) || e.user_id === currentUser.id;
                    return (
                      <span key={e.id}
                        className={`${styles.timeBarNoTime} ${isBillable(e, billingRates) ? styles.timeBarBillable : styles.timeBarNonBillable}`}
                        style={{ cursor: canModify ? 'pointer' : 'default' }}
                        onClick={() => canModify && onEntryClick(e)}
                        title={e.description || ''}>
                        {parseFloat(e.hours).toFixed(2)}h
                        {rateLabel(e, billingRates) ? ` · ${rateLabel(e, billingRates)}` : ''}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })}

      <div className={styles.timeAxisRow}>
        <div className={styles.timePersonName} />
        <div className={styles.timeHourAxis}>
          {hourMarks(win).map(h => (
            <span key={h} style={{ left: `${pct(h * 60)}%` }}>{fmtHourMark(h % 24)}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

const rateLabel = (entry, billingRates) =>
  billingRates.find(r => r.id === entry.billing_rate_id)?.label || '';

const money = n => `$${(Number(n) || 0).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// The totals under the timeline: hours split by billing rate for everyone, and
// what those hours cost, charge and earn for admins.
function TimeSummary({ summary }) {
  if (!summary) return null;
  const f = summary.financials;
  return (
    <div className={styles.timeSummary}>
      <div className={styles.timeSummaryRates}>
        <div className={styles.timeSummaryHead}>
          <span>Billing Rate</span><span>Hours</span><span>Charge</span>
        </div>
        {summary.rates.map(r => (
          <div key={r.id} className={styles.timeSummaryRow}>
            <span className={styles.timeSummaryLabel}>
              {r.label}
              {!r.billable && <em className={styles.timeSummaryNonBillable}>non-billable</em>}
            </span>
            <span className={styles.timeSummaryNum}>{r.hours.toFixed(2)}h</span>
            <span className={styles.timeSummaryNum}>{r.billable ? money(r.charge) : '—'}</span>
          </div>
        ))}
        <div className={`${styles.timeSummaryRow} ${styles.timeSummaryTotalRow}`}>
          <span className={styles.timeSummaryLabel}>Total hours</span>
          <span className={styles.timeSummaryNum}>{summary.total_hours.toFixed(2)}h</span>
          <span className={styles.timeSummaryNum}>{f ? money(f.charge) : ''}</span>
        </div>
        <div className={styles.timeSummarySplit}>
          {summary.billable_hours.toFixed(2)}h billable · {summary.non_billable_hours.toFixed(2)}h non-billable
        </div>
      </div>

      {f && (
        <div className={styles.timeSummaryMoney}>
          <div className={styles.timeSummaryMoneyHead}>Job profitability <span>Admin only</span></div>
          <div className={styles.timeSummaryMoneyRow}>
            <span>Labour cost</span><strong>{money(f.cost)}</strong>
          </div>
          <div className={styles.timeSummaryMoneyHint}>
            All {summary.total_hours.toFixed(2)}h, billable or not
          </div>
          <div className={styles.timeSummaryMoneyRow}>
            <span>Charges</span><strong>{money(f.charge)}</strong>
          </div>
          <div className={styles.timeSummaryMoneyHint}>
            {summary.billable_hours.toFixed(2)}h at their billing rates
          </div>
          <div className={`${styles.timeSummaryMoneyRow} ${styles.timeSummaryProfit} ${f.gross_profit < 0 ? styles.timeSummaryLoss : ''}`}>
            <span>Gross profit</span>
            <strong>{money(f.gross_profit)}{f.margin_pct != null ? ` · ${f.margin_pct.toFixed(0)}%` : ''}</strong>
          </div>
          {f.by_user.length > 0 && (
            <div className={styles.timeSummaryByUser}>
              {f.by_user.map(u => (
                <div key={u.user_id} className={styles.timeSummaryByUserRow}>
                  <span>{u.name}</span>
                  <span>{u.hours.toFixed(2)}h</span>
                  <span>{u.cost_rate == null ? '—' : money(u.cost)}</span>
                </div>
              ))}
            </div>
          )}
          {f.missing_cost_rate.length > 0 && (
            // Without this the profit simply reads high, with nothing on screen
            // to say why — so name who is missing an hourly cost.
            <div className={styles.timeSummaryWarn}>
              No hourly cost set for {f.missing_cost_rate.join(', ')} — their time adds nothing to the
              cost above, so the profit is overstated. Set it on their user record.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Hours logged outside the diary, waiting on somebody in the office.
//
// This is where the email lands — its button opens the job on this tab, and
// this is the first thing on it. Everything the office needs to decide is
// here: whose hours, when, what the diary expected, and what the person said
// about it. Approving leaves the warning on the row and adds who accepted it,
// because what happened is still what happened and a job that gets queried
// after the invoice needs the whole story, not a cleared flag.
function OutsideDiaryBanner({ entries, canApprove, onApproved }) {
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState('');
  const waiting = entries.filter(needsApproval);
  if (!waiting.length) return null;

  async function approve(entry) {
    setBusy(entry.id); setErr('');
    try {
      const { data } = await api.put(`/timesheets/${entry.id}/approve`, { approved: true });
      onApproved(data);
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not approve that entry');
    } finally { setBusy(null); }
  }

  return (
    <div className={styles.outsideDiary}>
      <div className={styles.outsideDiaryHead}>
        ⚠ {waiting.length} {waiting.length === 1 ? 'entry' : 'entries'} logged outside the diary
      </div>
      {err && <div className={styles.errorBanner}>{err}</div>}
      {waiting.map(e => (
        <div key={e.id} className={styles.outsideDiaryRow}>
          <div className={styles.outsideDiaryWhat}>
            <strong>{e.user_name || 'Somebody'}</strong>
            {' · '}
            {new Date(`${String(e.date).slice(0, 10)}T12:00:00`)
              .toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}
            {e.start_time && e.end_time
              ? ` · ${fmtTimeAmPm(e.start_time)}–${fmtTimeAmPm(e.end_time)}` : ''}
            {' · '}{parseFloat(e.hours).toFixed(2)}h
            <span className={styles.outsideDiaryWhy}>{e.schedule_warning}</span>
            {e.schedule_reason
              ? <span className={styles.outsideDiarySaid}>“{e.schedule_reason}”</span>
              : <span className={styles.outsideDiaryQuiet}>No reason was recorded with this one.</span>}
          </div>
          {canApprove && (
            <button type="button" className={styles.outsideDiaryOk}
              disabled={busy === e.id} onClick={() => approve(e)}>
              {busy === e.id ? 'Approving…' : 'Approve these hours'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function JobTimesheets({ jobId, user, timerKey }) {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [billingRates, setBillingRates] = useState([]);
  const [summary, setSummary] = useState(null);
  const [modalEntry, setModalEntry] = useState(undefined); // undefined = closed, null = new entry

  useEffect(() => {
    api.get('/timesheets', { params: { job_id: jobId } })
      .then(r => setEntries(r.data))
      .finally(() => setLoading(false));
  }, [jobId]);

  // The totals are worked out on the server — the rates a job was charged at
  // and what the team costs are not things the browser should be trusted with,
  // and the cost figures never leave the server for a non-admin at all.
  const loadSummary = useCallback(() => {
    api.get(`/jobs/${jobId}/time-summary`).then(r => setSummary(r.data)).catch(() => setSummary(null));
  }, [jobId]);
  useEffect(() => { loadSummary(); }, [loadSummary]);

  useEffect(() => {
    api.get('/settings/billing-rates/available').then(r => setBillingRates(r.data)).catch(() => {});
  }, []);

  function handleSaved(saved) {
    setEntries(es => es.some(x => x.id === saved.id) ? es.map(x => x.id === saved.id ? saved : x) : [saved, ...es]);
    setModalEntry(undefined);
    loadSummary();
  }

  function handleDeleted(id) {
    setEntries(es => es.filter(e => e.id !== id));
    setModalEntry(undefined);
    loadSummary();
  }

  const running = <RunningTimers jobId={jobId} user={user} refreshKey={timerKey} showJob={false}
    title="On the clock on this job" />;

  const byDate = {};
  entries.forEach(e => {
    const key = e.date ? e.date.slice(0, 10) : 'unknown';
    (byDate[key] ||= []).push(e);
  });
  const dateKeys = Object.keys(byDate).sort();
  // One axis for the whole job, so a bar on one day is the same width as the
  // same number of hours on another.
  const win = useMemo(() => axisWindow(entries), [entries]);

  return (
    <div className={styles.card}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--color-border)' }}>
        {running}
        <button className={styles.btnPrimary} onClick={() => setModalEntry(null)}>+ New Timesheet Entry</button>
      </div>
      {/* Above the timeline, because the office arrives here from the email
          about exactly this and should not have to go looking for it. */}
      <OutsideDiaryBanner
        entries={entries}
        canApprove={isAdmin(user.role) || user.role === 'office'}
        onApproved={saved => {
          setEntries(es => es.map(x => (x.id === saved.id ? { ...x, ...saved } : x)));
        }}
      />
      {loading ? <div className={styles.emptySmall}>Loading…</div> :
       entries.length === 0 ? <div className={styles.emptySmall}>No time logged yet.</div> : (
        <>
          {dateKeys.map(dk => (
            <TimeDayGroup key={dk} dateKey={dk} entries={byDate[dk]} billingRates={billingRates}
              currentUser={user} onEntryClick={setModalEntry} window={win} />
          ))}
          <TimeSummary summary={summary} />
        </>
      )}
      {modalEntry !== undefined && (
        <TimeEntryModal jobId={jobId} entry={modalEntry} billingRates={billingRates} currentUser={user}
          onSave={handleSaved} onDelete={handleDeleted} onClose={() => setModalEntry(undefined)} />
      )}
    </div>
  );
}

// ── Schedule tab ──────────────────────────────────────────────────────────────
function JobScheduleTab({ jobId, job, user }) {
  const navigate = useNavigate();
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  function load() {
    setLoading(true);
    api.get('/schedules', { params: { job: jobId } }).then(r => setEntries(r.data)).finally(() => setLoading(false));
  }
  useEffect(load, [jobId]);

  // Open the calendar on the day this appointment is booked for.
  function openDay(e) {
    navigate(`/schedule?date=${String(e.scheduled_date).slice(0, 10)}`);
  }

  async function removeAppointment(e) {
    if (!confirm(`Delete the appointment for ${e.tech_name} on ${new Date(e.scheduled_date).toLocaleDateString('en-NZ')}?`)) return;
    setDeletingId(e.id);
    try {
      await api.delete(`/schedules/${e.id}`);
      setEntries(list => list.filter(x => x.id !== e.id));
    } catch {
      alert('Failed to delete the appointment');
    } finally { setDeletingId(null); }
  }

  function fmtTime(t) {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return `${hour12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`;
  }

  return (
    <div className={styles.card}>
      {canAct(user?.role) && (
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--color-border)' }}>
          <button className={styles.btnPrimary} onClick={() => setShowModal(true)}>+ New Appointment</button>
        </div>
      )}
      {loading ? <div className={styles.emptySmall}>Loading…</div> :
       entries.length === 0 ? <div className={styles.emptySmall}>No appointments scheduled yet.</div> : (
        entries.map(e => (
          <div key={e.id} className={styles.apptRow}>
            <button type="button" className={styles.apptMain} onClick={() => openDay(e)}
              title="Open the calendar on this day">
              <div>
                <div style={{ fontSize: 14, fontWeight: 500 }}>
                  {new Date(e.scheduled_date).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' })}
                  {e.start_time ? ` · ${fmtTime(e.start_time)}` : ''}{e.end_time ? `–${fmtTime(e.end_time)}` : ''}
                </div>
                {e.notes && <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>{e.notes}</div>}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{e.tech_name}</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'capitalize' }}>{e.appointment_type || '—'}</div>
              </div>
            </button>
            {mayDelete(user) && (
              <button type="button" className={styles.apptDelete} disabled={deletingId === e.id}
                onClick={() => removeAppointment(e)} title="Delete this appointment">
                {deletingId === e.id ? '…' : '✕'}
              </button>
            )}
          </div>
        ))
      )}
      {showModal && (
        <AssignModal
          jobId={jobId}
          lockJob
          lockedJobLabel={`${formatJobNumber(job)}${job.customer_name ? ' — ' + job.customer_name : ''}`}
          isAdmin={isAdmin(user?.role)}
          onClose={() => setShowModal(false)}
          onAssigned={() => { setShowModal(false); load(); }}
        />
      )}
    </div>
  );
}

// ── Quotes tab ────────────────────────────────────────────────────────────────
const QUOTE_STATUS_COLOURS = { draft: '#6b7280', approved: '#7c3aed', sent: '#0891b2', accepted: '#16a34a', declined: '#dc2626', cancelled: '#6b7280' };
function fmtQuoteNum(q) { return q.quote_number ? `QT-${String(q.quote_number).padStart(4, '0')}` : `Q-${q.id.slice(0, 6).toUpperCase()}`; }

function JobQuotesTab({ job, user }) {
  const [quotes, setQuotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [themes, setThemes] = useState([]);
  const [themeId, setThemeId] = useState('');
  const [deletingId, setDeletingId] = useState(null);
  const navigate = useNavigate();

  // Admins can remove any quote; everyone else only their own.
  const canDelete = () => mayDelete(user);

  async function handleDeleteQuote(q) {
    if (!confirm(`Delete ${fmtQuoteNum(q)}? This cannot be undone.`)) return;
    setDeletingId(q.id);
    try {
      await api.delete(`/quotes/${q.id}`);
      setQuotes(qs => qs.filter(x => x.id !== q.id));
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete quote.');
    } finally { setDeletingId(null); }
  }

  useEffect(() => {
    api.get('/quotes', { params: { job: job.id } }).then(r => setQuotes(r.data)).finally(() => setLoading(false));
    // The theme set against this job's type in Settings wins, so a Dekker Hire
    // job opens on Dekker Hire branding rather than the company-wide default.
    Promise.all([
      api.get('/settings/themes'),
      api.get('/settings/job-types/config').catch(() => ({ data: [] })),
    ]).then(([themeRes, typeRes]) => {
      const active = (themeRes.data || []).filter(t => !t.archived);
      setThemes(active);
      const wanted = String(job.type || '').trim().toLowerCase();
      const jobType = (typeRes.data || []).find(t => String(t.name || '').trim().toLowerCase() === wanted);
      // Falls through if that type has no theme, or points at one since archived.
      const typeTheme = active.find(t => t.id === jobType?.theme_id);
      setThemeId(typeTheme?.id || active.find(t => t.isDefault)?.id || active[0]?.id || '');
    }).catch(() => {});
  }, [job.id, job.type]);

  async function handleCreate() {
    setCreating(true);
    try {
      const { data } = await api.post('/quotes', { job_id: job.id, customer_id: job.customer_id, theme_id: themeId || undefined });
      navigate(`/quotes/${data.id}`);
    } catch {
      setCreating(false);
    }
  }

  return (
    <div className={styles.card}>
      {user?.role !== 'field_tech' && (
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--color-border)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button className={styles.btnPrimary} onClick={handleCreate} disabled={creating}>
            {creating ? 'Creating…' : '+ Create Quote'}
          </button>
          {themes.length > 1 && (
            <select value={themeId} onChange={e => setThemeId(e.target.value)}
              style={{ padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius)', fontSize: 13, fontFamily: 'inherit' }}
              title="Which branding this quote will use">
              {themes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
        </div>
      )}
      {loading ? <div className={styles.emptySmall}>Loading…</div> :
       quotes.length === 0 ? <div className={styles.emptySmall}>No quotes for this job yet.</div> : (
        quotes.map(q => (
          <Link key={q.id} to={`/quotes/${q.id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '12px 20px', borderBottom: '1px solid var(--color-border)', textDecoration: 'none', color: 'inherit' }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 500 }}>{fmtQuoteNum(q)}</div>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{new Date(q.created_at).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>${(q.total / 100).toFixed(2)}</div>
                <span className={styles.statusBadge} style={{ background: (QUOTE_STATUS_COLOURS[q.status] || '#6b7280') + '18', color: QUOTE_STATUS_COLOURS[q.status] || '#6b7280' }}>
                  {q.status}
                </span>
              </div>
              {canDelete(q) && (
                <button
                  onClick={e => { e.preventDefault(); e.stopPropagation(); handleDeleteQuote(q); }}
                  disabled={deletingId === q.id}
                  title={`Delete ${fmtQuoteNum(q)}`}
                  style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 4 }}>
                  ✕
                </button>
              )}
            </div>
          </Link>
        ))
      )}

      {/* Working out what to quote, before there is a quote to raise. Cost
          prices, markup and margin are all in here, so admin only for now. */}
      {isAdmin(user?.role) && <JobProposals jobId={job.id} />}
    </div>
  );
}

// ── Invoices tab ──────────────────────────────────────────────────────────────
const INVOICE_STATUS_COLOURS = { draft: '#6b7280', sent: '#0891b2', paid: '#16a34a', overdue: '#dc2626', cancelled: '#6b7280' };
function fmtInvNum(inv) { return inv.invoice_number ? `INV-${String(inv.invoice_number).padStart(4, '0')}` : `INV-${inv.id.slice(0, 6).toUpperCase()}`; }

function JobInvoicesTab({ jobId, lineItemCount, canInvoice }) {
  const navigate = useNavigate();
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.get('/invoices', { params: { job: jobId } }).then(r => setInvoices(r.data)).finally(() => setLoading(false));
  }, [jobId]);

  // Work that was never quoted — a callout, a repair, time and materials —
  // still has to be billable. Converting an accepted quote is unchanged.
  async function createFromLineItems() {
    setCreating(true); setErr('');
    try {
      const { data } = await api.post(`/jobs/${jobId}/invoice`);
      navigate(`/invoices/${data.id}`);
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not create the invoice');
      setCreating(false);
    }
  }

  return (
    <div className={styles.card}>
      <div className={styles.invoiceToolbar}>
        <div>
          <div className={styles.invoiceToolbarTitle}>Invoice this job</div>
          <div className={styles.invoiceToolbarHint}>
            {lineItemCount > 0
              ? `Raises a draft invoice from the ${lineItemCount} line item${lineItemCount === 1 ? '' : 's'} on this job. No quote needed — accepting a quote still creates one the same way it always has.`
              : 'Add some line items first, or convert an accepted quote from the Quotes tab.'}
          </div>
        </div>
        {canInvoice && (
          <button className={styles.btnPrimary} onClick={createFromLineItems}
            disabled={creating || lineItemCount === 0}>
            {creating ? 'Creating…' : '+ Invoice from Line Items'}
          </button>
        )}
      </div>
      {err && <div className={styles.errorBanner} style={{ margin: '0 16px 12px' }}>{err}</div>}
      {loading ? <div className={styles.emptySmall}>Loading…</div> :
       invoices.length === 0 ? <div className={styles.emptySmall}>No invoices for this job yet.</div> : (
        invoices.map(inv => {
          const status = inv.is_overdue ? 'overdue' : inv.status;
          return (
            <Link key={inv.id} to={`/invoices/${inv.id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '12px 20px', borderBottom: '1px solid var(--color-border)', textDecoration: 'none', color: 'inherit' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 500 }}>{fmtInvNum(inv)}</div>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{new Date(inv.created_at).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>${(inv.total / 100).toFixed(2)}</div>
                <span className={styles.statusBadge} style={{ background: (INVOICE_STATUS_COLOURS[status] || '#6b7280') + '18', color: INVOICE_STATUS_COLOURS[status] || '#6b7280' }}>
                  {status}
                </span>
              </div>
            </Link>
          );
        })
      )}
    </div>
  );
}


const PRIORITY_COLOURS = { low: '#6b7280', medium: '#d97706', high: '#dc2626' };

export default function JobDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const isNew = id === 'new';

  const [job, setJob] = useState(null);
  // What was picked out in the Sales Presenter, waiting to be turned into
  // something. Held here rather than written on each pick so a session in
  // front of a customer becomes one proposal, not one per product.
  const [showPresenter, setShowPresenter] = useState(false);
  const [picked, setPicked] = useState([]);
  const [loading, setLoading] = useState(!isNew);
  const [editMode, setEditMode] = useState(isNew);
  const [noteText, setNoteText] = useState('');
  const [notifyOffice, setNotifyOffice] = useState(false);
  const [notifyUserIds, setNotifyUserIds] = useState([]);
  const [notifyOptions, setNotifyOptions] = useState([]);
  const [notifyTargets, setNotifyTargets] = useState(null);
  const [addingNote, setAddingNote] = useState(false);
  const [noteFlash, setNoteFlash] = useState('');
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editNoteText, setEditNoteText] = useState('');
  const [editNoteError, setEditNoteError] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  // null when closed, else which tab of the picker to open on ('costs' | 'time')
  const [addBillables, setAddBillables] = useState(null);
  const [billFlash, setBillFlash] = useState('');
  // Supports deep-linking to a tab, e.g. /jobs/:id?tab=line_items from the "Edit" button on a quote
  const [activeTab, setActiveTab] = useState(() => searchParams.get('tab') || 'details');
  const [emailFlash, setEmailFlash] = useState('');
  const [errorFlash, setErrorFlash] = useState('');
  // Bumped when a timer starts or stops here, so the Time tab re-reads who is
  // on the clock rather than waiting for its own poll.
  const [timerKey, setTimerKey] = useState(0);
  const [showAppointmentModal, setShowAppointmentModal] = useState(false);
  const [syncingArcSite, setSyncingArcSite] = useState(false);
  const [pullingDrawings, setPullingDrawings] = useState(false);
  const [attachmentsRefreshKey, setAttachmentsRefreshKey] = useState(0);
  // The Drawing Tool: undefined when it is shut, null for a new drawing, and
  // the attachment itself when an existing one is being opened. Three states
  // rather than two, because "no drawing" and "a new drawing" are different
  // things and a boolean cannot tell them apart.
  const [drawing, setDrawing] = useState(undefined);
  const [jobStatuses, setJobStatuses] = useState([]);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [statusMenuPos, setStatusMenuPos] = useState(null);
  const statusMenuRef = useRef(null);
  const statusBtnRef = useRef(null);
  const statusMenuElRef = useRef(null);

  const positionStatusMenu = useCallback(() => {
    if (!statusBtnRef.current) return;
    setStatusMenuPos(statusMenuPosition(statusBtnRef.current.getBoundingClientRect()));
  }, []);

  function toggleStatusMenu() {
    if (statusMenuOpen) { setStatusMenuOpen(false); return; }
    positionStatusMenu();
    setStatusMenuOpen(true);
  }

  useEffect(() => {
    if (!statusMenuOpen) return;
    function onDown(e) {
      // The menu is portalled to <body>, so it is no longer inside the picker —
      // both nodes have to be treated as "inside" or clicking an item closes
      // the menu before its own click handler runs.
      const inPicker = statusMenuRef.current?.contains(e.target);
      const inMenu = statusMenuElRef.current?.contains(e.target);
      if (!inPicker && !inMenu) setStatusMenuOpen(false);
    }
    function onKey(e) { if (e.key === 'Escape') setStatusMenuOpen(false); }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    // Fixed positioning does not follow the page, so track it while open
    window.addEventListener('scroll', positionStatusMenu, true);
    window.addEventListener('resize', positionStatusMenu);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', positionStatusMenu, true);
      window.removeEventListener('resize', positionStatusMenu);
    };
  }, [statusMenuOpen, positionStatusMenu]);

  useEffect(() => {
    if (isNew) return;
    api.get(`/jobs/${id}`).then(r => { setJob(r.data); setLoading(false); });
  }, [id]);

  useEffect(() => {
    api.get('/settings/job-statuses').then(r => setJobStatuses(r.data)).catch(() => {});
  }, []);

  // Admin-configurable, ordered — excludes 'cancelled', which gets its own
  // separate trailing button and banner treatment below.
  const statusColor = key => jobStatuses.find(s => s.key === key)?.color || '#6b7280';
  const statusLabel = key => jobStatuses.find(s => s.key === key)?.label || key.replace('_', ' ');

  async function handleStatusChange(status) {
    const { data } = await api.patch(`/jobs/${id}/status`, { status });
    setJob(j => ({ ...j, status: data.status }));
    // Prompt to create a quote if job has line items and no existing quote
    if (status === 'complete' && job?.line_items?.length > 0 && job?.status !== 'invoiced') {
      if (confirm('Job marked complete. Would you like to create a quote from this job\'s line items?')) {
        try {
          const { data: q } = await api.post('/quotes', { job_id: id, customer_id: job.customer_id, from_job_lines: true });
          navigate(`/quotes/${q.id}`);
        } catch { /* user can create manually */ }
      }
    }
  }

  // Status moves driven by the timer rather than the pipeline buttons. Kept
  // separate from handleStatusChange so completing a job this way doesn't
  // also fire the "create a quote from this job?" prompt mid-timer.
  async function handleTimerStatusChange(status) {
    try {
      const { data } = await api.patch(`/jobs/${id}/status`, { status });
      setJob(j => ({ ...j, status: data.status }));
      setEmailFlash(`Job moved to ${statusLabel(data.status)}`);
    } catch {
      setEmailFlash('Could not update the job status');
    }
  }

  // Team member list and who "Office" resolves to, for the note Notify controls.
  useEffect(() => {
    if (isNew) return;
    api.get('/users').then(r => setNotifyOptions(r.data || [])).catch(() => {});
    api.get('/jobs/notify-targets').then(r => setNotifyTargets(r.data)).catch(() => {});
  }, [isNew]);

  async function handleAddNote() {
    if (!hasWords(noteText)) return;
    setAddingNote(true);
    setNoteFlash('');
    try {
      const { data } = await api.post(`/jobs/${id}/notes`, {
        content: noteText,
        notify_office: notifyOffice,
        notify_user_ids: notifyUserIds,
      });
      setJob(j => ({ ...j, notes: [data, ...(j.notes || [])] }));
      setNoteText('');
      setNotifyOffice(false);
      setNotifyUserIds([]);

      // Say what actually happened rather than assuming it worked — email can
      // fail long after the note itself is safely saved.
      const n = data.notified;
      if (n?.emailed?.length || n?.assigned?.length) {
        const bits = [];
        if (n.emailed?.length) bits.push(`emailed ${n.emailed.length} recipient${n.emailed.length === 1 ? '' : 's'}`);
        if (n.assigned?.length) bits.push(`added to ${n.assigned.join(', ')}'s to-do list`);
        setNoteFlash(`Note saved — ${bits.join(' and ')}.`);
      } else if (n?.errors?.length) {
        setNoteFlash(`Note saved, but ${n.errors.join('; ')}.`);
      }
    } catch {
      setNoteFlash('Could not save the note.');
    } finally {
      setAddingNote(false);
    }
  }

  async function handleDeleteNote(noteId) {
    await api.delete(`/jobs/${id}/notes/${noteId}`);
    setJob(j => ({ ...j, notes: j.notes.filter(n => n.id !== noteId) }));
  }

  function handleStartEditNote(note) {
    setEditingNoteId(note.id);
    // Notes written before the editor reached this field are plain text, and
    // dropping those straight into a contenteditable loses every line break.
    setEditNoteText(isHtml(note.content) ? note.content : textToHtml(note.content || ''));
    setEditNoteError('');
  }

  function handleCancelEditNote() {
    setEditingNoteId(null);
    setEditNoteText('');
    setEditNoteError('');
  }

  async function handleSaveNote(noteId) {
    if (!hasWords(editNoteText)) return;
    setSavingNote(true);
    setEditNoteError('');
    try {
      const { data } = await api.put(`/jobs/${id}/notes/${noteId}`, { content: editNoteText });
      setJob(j => ({ ...j, notes: j.notes.map(n => (n.id === noteId ? data : n)) }));
      handleCancelEditNote();
    } catch (err) {
      setEditNoteError(err.response?.data?.error || 'Could not save the note');
    } finally {
      setSavingNote(false);
    }
  }

  // The margin block below the lines is worked out on the server, so it has
  // to come back with every save. Taking the lines and leaving the summary is
  // how the line said 50% while the block under it said 100%.
  async function handleSaveLineItems(items) {
    const { data } = await api.put(`/jobs/${id}/line-items`, { items });
    setJob(j => ({ ...j, line_items: data.line_items, costing: data.costing ?? j.costing }));
  }

  // The picker appends server-side and hands back the whole list, so the
  // editor is re-seeded rather than merged — no chance of the two disagreeing.
  function handleBillablesAdded(res) {
    setJob(j => ({ ...j, line_items: res.line_items, costing: res.costing ?? j.costing }));
    setAddBillables(null);
    const bits = [];
    if (res.added_costs) bits.push(`${res.added_costs} cost${res.added_costs === 1 ? '' : 's'}`);
    if (res.added_time) bits.push(`${res.added_time} time entr${res.added_time === 1 ? 'y' : 'ies'}`);
    setBillFlash(`Added ${bits.join(' and ')} to the line items.`);
    setTimeout(() => setBillFlash(''), 5000);
  }

  // A new job with the same customer, site, type, description, team and line
  // items; nothing booked or invoiced. Opens the copy.
  const [copying, setCopying] = useState(false);
  async function handleCopy() {
    if (!confirm(`Copy job ${formatJobNumber(job)}? A new job is made with the same customer, team and line items, with nothing booked.`)) return;
    setCopying(true);
    try {
      const { data } = await api.post(`/jobs/${id}/copy`);
      navigate(`/jobs/${data.id}`);
    } catch (err) {
      alert(err.response?.data?.error || 'Could not copy the job.');
    } finally { setCopying(false); }
  }

  async function handleDelete() {
    if (!confirm(`Delete job ${formatJobNumber(job)}? This cannot be undone.`)) return;
    try {
      await api.delete(`/jobs/${id}`);
      navigate('/jobs');
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete job. Please try again.');
    }
  }

  async function handleArcSiteSync() {
    setSyncingArcSite(true);
    setErrorFlash('');
    try {
      const { data } = await api.post(`/jobs/${id}/arcsite-sync`);
      setJob(j => ({ ...j, arcsite_project_id: data.arcsite_project_id }));
      setEmailFlash(data.linked
        ? `Linked to the existing ArcSite project "${data.name}" — you can pull the drawing now`
        : `Synced to ArcSite as "${data.name}"`);
    } catch (err) {
      setErrorFlash(err.response?.data?.error || 'Failed to sync with ArcSite');
    } finally { setSyncingArcSite(false); }
  }

  async function handlePullDrawings() {
    setPullingDrawings(true);
    setErrorFlash('');
    try {
      const { data } = await api.post(`/jobs/${id}/arcsite-pull-drawings`);
      if (data.arcsite_project_id) setJob(j => ({ ...j, arcsite_project_id: data.arcsite_project_id }));
      if (data.pulled.length === 0 && data.skipped.length === 0) {
        setEmailFlash('No drawings found on this ArcSite project yet.');
      } else if (data.pulled.length === 0) {
        setErrorFlash(`No drawings pulled. Skipped: ${data.skipped.join('; ')}`);
      } else {
        const parts = [`Pulled ${data.pulled.length} drawing${data.pulled.length === 1 ? '' : 's'}`];
        if (data.skipped.length) parts.push(`Skipped: ${data.skipped.join('; ')}`);
        setEmailFlash(parts.join(' · '));
        setAttachmentsRefreshKey(k => k + 1);
      }
    } catch (err) {
      setErrorFlash(err.response?.data?.error || 'Failed to pull drawings from ArcSite');
    } finally { setPullingDrawings(false); }
  }

  function handleSaved(savedJob) {
    // Must clear editMode on the new-job path too. Navigating to the real id
    // flips isNew to false but leaves editMode true, so `isNew || editMode`
    // kept the form mounted — with its "Saving…" state frozen, since the
    // component never unmounts on a same-route id change.
    setEditMode(false);
    if (isNew) {
      navigate(`/jobs/${savedJob.id}`, { replace: true });
      setEmailFlash(`Job ${formatJobNumber(savedJob)} created`);
    } else {
      setJob(j => ({ ...j, ...savedJob }));
      setEmailFlash('Changes saved');
    }
  }

  const subtotal = (job?.line_items || []).reduce((s, i) => s + (i.unit_price * i.quantity), 0);
  const gst = Math.round(subtotal * 0.15);
  const total = subtotal + gst;
  // Prefer the mobile for calling — it's the number most likely to be answered on site
  const callNumber = job?.customer_mobile || job?.customer_phone;
  const hasPhotos = parseInt(job?.attachment_count) > 0;
  const hasOpForm = !!job?.has_completed_forms;

  if (loading) return <div className={styles.page}><div className={styles.loading}>Loading…</div></div>;

  if (isNew || editMode) {
    return (
      <div className={styles.page}>
        <div className={styles.breadcrumb}>
          <Link to="/jobs">Jobs</Link><span>›</span>
          <span>{isNew ? 'New Job' : `Edit Job ${formatJobNumber(job)}`}</span>
        </div>
        <JobForm
          initial={job}
          onSave={handleSaved}
          onCancel={isNew ? () => navigate('/jobs') : () => setEditMode(false)}
        />
      </div>
    );
  }

  // Just after creating a job the url switches from /jobs/new to the real id,
  // so `loading` is already false (it starts false for a new job) while the
  // detail fetch for that id is still in flight — job is briefly null here.
  // Everything below dereferences it, so bail out until it arrives.
  if (!job) return <div className={styles.page}><div className={styles.loading}>Loading…</div></div>;

  return (
    <div className={styles.page}>
      {/* Main layout */}
      <div className={styles.detailLayout}>
        <div className={styles.detailMain}>
          {/* Header */}
          <div className={`${styles.pageHeader} ${styles.detailHeaderLeft}`}>
            <div className={styles.breadcrumb} style={{ marginBottom: 0 }}>
              <Link to="/jobs">Jobs</Link><span>›</span>
              <span>Job {formatJobNumber(job)}</span>
            </div>
            <div className={styles.headerActions}>
              {canAct(user?.role) && (
                <button className={styles.btnSecondary} onClick={() => setShowAppointmentModal(true)}>📅 New Appointment</button>
              )}
              {user?.role !== 'field_tech' && user?.role !== 'operations' && (
                <button className={styles.btnSecondary} onClick={handleArcSiteSync} disabled={syncingArcSite}>
                  {syncingArcSite ? 'Syncing…' : job.arcsite_project_id ? '🔄 Re-sync ArcSite' : '📐 Send to ArcSite'}
                </button>
              )}
              {user?.role !== 'field_tech' && user?.role !== 'operations' && job.arcsite_project_id && (
                <button className={styles.btnSecondary} onClick={handlePullDrawings} disabled={pullingDrawings}>
                  {pullingDrawings ? 'Pulling…' : '📥 Pull Drawing'}
                </button>
              )}
              {canPresent(user?.role) && (
                <button className={styles.btnSecondary} onClick={() => setShowPresenter(true)}>
                  📊 Sales Presenter
                </button>
              )}
              {isOfficeLevel(user?.role) && (
                <button className={styles.btnSecondary} onClick={handleCopy} disabled={copying}>
                  {copying ? 'Copying…' : '⧉ Copy Job'}
                </button>
              )}
              {isAdmin(user?.role) && (
                <button className={styles.btnSecondary} onClick={() => setEditMode(true)}>Edit</button>
              )}
              {mayDelete(user) && (
                <button className={styles.btnDanger} onClick={handleDelete}>Delete Job</button>
              )}
            </div>
          </div>

          {/* Mobile quick actions — CSS hides these above 768px */}
          <div className={styles.quickActions}>
            {job.site_address && (
              <a className={styles.quickAction} target="_blank" rel="noreferrer"
                href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(job.site_address)}`}>
                <span className={styles.quickActionIcon}>➤</span>
                <span className={styles.quickActionLabel}>Navigate</span>
              </a>
            )}
            {job.customer_email && (
              <a className={styles.quickAction} href={`mailto:${job.customer_email}`}>
                <span className={styles.quickActionIcon}>✉</span>
                <span className={styles.quickActionLabel}>Email</span>
              </a>
            )}
            {callNumber && (
              <a className={styles.quickAction} href={`tel:${callNumber.replace(/\s+/g, '')}`}>
                <span className={styles.quickActionIcon}>✆</span>
                <span className={styles.quickActionLabel}>Call</span>
              </a>
            )}
            {/* Texting only makes sense for a mobile number, so this falls away
                when we only hold a landline. */}
            {job.customer_mobile && (
              <a className={styles.quickAction} href={`sms:${job.customer_mobile.replace(/\s+/g, '')}`}>
                <span className={styles.quickActionIcon}>💬</span>
                <span className={styles.quickActionLabel}>Message</span>
              </a>
            )}
          </div>

          {/* Status is driven by the workflow now — quoting, the timer, and
              invoicing move it. It's shown in the Job Summary, where an admin
              can override it if something needs correcting. */}

          {/* Timer bar */}
          {job.status !== 'cancelled' && job.status !== 'complete' && (
            <JobTimer
              jobId={id}
              user={user}
              onTimeSaved={() => setEmailFlash('Time entry saved!')}
              onTimerChange={() => setTimerKey(k => k + 1)}
              jobStatus={job.status}
              jobStatuses={jobStatuses}
              onStatusChange={handleTimerStatusChange}
            />
          )}
          {emailFlash && (
            <div className={styles.flashBanner} onAnimationEnd={() => setEmailFlash('')}>{emailFlash}</div>
          )}
          {/* Errors stay until dismissed — the success banner fades in 3s,
              which is too quick to read an error and wrongly says it worked. */}
          {errorFlash && (
            <div className={styles.flashError} role="alert">
              <span>{errorFlash}</span>
              <button type="button" className={styles.flashErrorClose} onClick={() => setErrorFlash('')} aria-label="Dismiss">×</button>
            </div>
          )}

          {/* Tabs */}
          <div className={styles.tabs}>
            {/* Invoices are admin-only, so the tab is too — a tab that opens
                on an empty list and a failed request is worse than no tab. */}
            {['details', 'photos', 'forms', 'notes', 'timesheets', 'schedule', 'line_items', 'costs', 'materials', 'tools', 'service_report', 'quotes',
              ...(isAdmin(user?.role) ? ['invoices'] : [])].map(t => (
              <button key={t} className={`${styles.tab} ${activeTab === t ? styles.tabActive : ''}`} onClick={() => setActiveTab(t)}>
                {TAB_LABELS[t] || t.charAt(0).toUpperCase() + t.slice(1)}
                {t === 'notes' && job.notes?.length > 0 && <span className={styles.tabCount}>{job.notes.length}</span>}
              </button>
            ))}
          </div>

          {activeTab === 'details' && (
            <div className={styles.card}>
              <div className={styles.detailGrid}>
                <div className={styles.detailItem}><span>Customer</span>
                  <strong>{job.customer_id ? <Link to={`/customers/${job.customer_id}`}>{job.customer_name}</Link> : '—'}</strong>
                </div>
                <div className={styles.detailItem}>
                  <span>Site</span>
                  <strong>
                    {job.site_address || '—'}{job.site_label ? ` (${job.site_label})` : ''}
                    {job.site_address && (
                      <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.site_address)}`}
                        target="_blank" rel="noreferrer"
                        style={{ marginLeft: 8, fontSize: 12, color: 'var(--color-primary)' }}>
                        📍 Map
                      </a>
                    )}
                  </strong>
                </div>
                <div className={styles.detailItem}><span>Type</span><strong style={{ textTransform: 'capitalize' }}>{job.type.replace('_', ' ')}</strong></div>
                <div className={styles.detailItem} style={{ gridColumn: '1 / -1' }}>
                  <span>Team Members</span>
                  <strong>{job.technicians?.length ? job.technicians.map(t => t.name).join(', ') : (job.tech_name || '—')}</strong>
                </div>
                {(job.is_recurring || job.repeated_job_id || job.parent_job_id) && (
                  <div className={styles.detailItem}><span>Repeats</span>
                    <strong style={{ color: '#0891b2' }}>
                      {job.is_recurring ? `🔁 ${repeatLabel(job.recurrence_interval)}` : 'Not repeating'}
                      {job.repeated_job_id
                        ? <> · <Link to={`/jobs/${job.repeated_job_id}`}>Next visit →</Link></>
                        : job.is_recurring && (repeatBooksDiary(job.recurrence_interval)
                          ? ' · next visit booked when this is completed'
                          : ' · next job made when this is completed')}
                      {job.parent_job_id && <> · <Link to={`/jobs/${job.parent_job_id}`}>← Previous visit</Link></>}
                    </strong>
                  </div>
                )}
                <div className={styles.detailItem}>
                  <span>Schedule Date</span>
                  <strong>{job.scheduled_date ? new Date(job.scheduled_date).toLocaleDateString('en-NZ') : '—'}</strong>
                </div>
                {job.description && (
                  <div className={styles.detailItem} style={{ gridColumn: '1 / -1' }}>
                    <span>Description</span>
                    {isHtml(job.description) ? (
                      <div className={styles.richText}
                        dangerouslySetInnerHTML={{ __html: safeHtml(job.description) }} />
                    ) : (
                      <strong style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{job.description}</strong>
                    )}
                  </div>
                )}

                {/* Data imported from Tradify */}
                {job.source === 'tradify' && (
                  <>
                    <div className={styles.detailItem} style={{ gridColumn: '1 / -1', borderTop: '1px solid var(--color-border)', paddingTop: 12, marginTop: 4 }}>
                      <span>📦 Imported from Tradify</span>
                      <strong style={{ fontWeight: 400, color: 'var(--color-text-muted)', fontSize: 12 }}>
                        Tradify Job {job.external_ref}
                        {job.external_status ? ` · originally "${job.external_status}"` : ''}
                      </strong>
                    </div>
                    {job.job_contact && (
                      <div className={styles.detailItem}><span>Job Contact</span><strong>{job.job_contact}</strong></div>
                    )}
                    {(job.job_contact_mobile || job.job_contact_phone) && (
                      <div className={styles.detailItem}>
                        <span>Contact Phone</span>
                        <strong>{job.job_contact_mobile || job.job_contact_phone}</strong>
                      </div>
                    )}
                    {job.materials && (
                      <div className={styles.detailItem} style={{ gridColumn: '1 / -1' }}>
                        <span>Materials</span><strong style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{job.materials}</strong>
                      </div>
                    )}
                    {job.time_log && (
                      <div className={styles.detailItem} style={{ gridColumn: '1 / -1' }}>
                        <span>Time (from Tradify)</span><strong style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{job.time_log}</strong>
                      </div>
                    )}
                    {(job.entered_by || job.entered_on) && (
                      <div className={styles.detailItem} style={{ gridColumn: '1 / -1' }}>
                        <span>Originally entered</span>
                        <strong style={{ fontWeight: 400, color: 'var(--color-text-muted)', fontSize: 12 }}>
                          {job.entered_by || '—'}{job.entered_on ? ` · ${new Date(job.entered_on).toLocaleString('en-NZ')}` : ''}
                        </strong>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {activeTab === 'line_items' && (
            <div className={styles.card}>
              {canAct(user?.role) && (
                <div className={styles.lineItemsToolbar}>
                  <button className={styles.btnSecondary} onClick={() => setAddBillables('costs')}>
                    + Add from Costs
                  </button>
                  <button className={styles.btnSecondary} onClick={() => setAddBillables('time')}>
                    + Add from Time
                  </button>
                  <span className={styles.autosaveHint}>
                    Bring costs across at a markup or a set sell price, and logged hours at their billing rate.
                  </span>
                </div>
              )}
              {billFlash && <div className={styles.notifyFlash}>{billFlash}</div>}
              <LineItemsEditor
                items={job.line_items || []}
                onSave={handleSaveLineItems}
                readonly={!canAct(user?.role)}
                costColumn={!!job.costing}
                // Saved with Save Items, as on quotes (Kyle, 26/12/2026). The
                // autosave re-seeded the rows mid-typing and threw you out of
                // the product search box.
                autoSave={false}
              />
              {job.line_items?.length > 0 && (
                <div className={styles.totals}>
                  <div className={styles.totalRow}><span>Subtotal Excl. GST</span><span>${(subtotal / 100).toFixed(2)}</span></div>
                  <div className={styles.totalRow}><span>GST (15%)</span><span>${(gst / 100).toFixed(2)}</span></div>
                  <div className={`${styles.totalRow} ${styles.totalFinal}`}><span>Total</span><span>${(total / 100).toFixed(2)}</span></div>
                </div>
              )}
              {/* What is left on the work, for the people whose business that
                  is. These are the lines that get invoiced — once a quote is
                  accepted they are its lines, costs and all — so this is the
                  margin the job will actually make, and it is the same figure
                  the forecast adds up. Worked on the excluding-GST price,
                  because GST was never ours. */}
              {job.costing && job.line_items?.length > 0 && (
                <div className={styles.marginBlock}>
                  <div className={styles.marginHead}>
                    Margin <span>Admin only · not on the customer’s invoice</span>
                  </div>
                  <div className={styles.marginRow}>
                    <span>Sell (excl. GST)</span><span>${(subtotal / 100).toFixed(2)}</span>
                  </div>
                  <div className={styles.marginRow}>
                    <span>Cost</span><span>${(job.costing.cost_cents / 100).toFixed(2)}</span>
                  </div>
                  <div className={`${styles.marginRow} ${styles.marginFinal}`}>
                    <span>Margin</span>
                    <span>
                      ${((subtotal - job.costing.cost_cents) / 100).toFixed(2)}
                      {subtotal > 0 && (
                        <em> · {Math.round(((subtotal - job.costing.cost_cents) / subtotal) * 100)}%</em>
                      )}
                    </span>
                  </div>
                  {job.costing.uncosted_lines > 0 && (
                    <p className={styles.marginNote}>
                      {job.costing.uncosted_lines} {job.costing.uncosted_lines === 1 ? 'line has' : 'lines have'} no
                      cost against {job.costing.uncosted_lines === 1 ? 'it' : 'them'} —
                      ${(job.costing.uncosted_sell_cents / 100).toFixed(2)} of the sell price, counted here as
                      though it were all margin. Type what {job.costing.uncosted_lines === 1 ? 'it costs' : 'they cost'} in
                      the Cost column above and this answers properly, on the forecast too.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'costs' && (
            <div className={styles.card}>
              <JobCosts jobId={id} user={user} readonly={!canAct(user?.role)}
                onBillCosts={canAct(user?.role) && canSeeCosts(user)
                  ? () => setAddBillables('costs') : null} />
            </div>
          )}

          {activeTab === 'timesheets' && <JobTimesheets jobId={id} user={user} timerKey={timerKey} />}
          {activeTab === 'photos' && (
            <>
              <JobFormsTab jobId={id} job={job} user={user} stage="pre_install" />
              <div style={{ marginTop: 16 }}>
                <JobAttachments key={attachmentsRefreshKey} jobId={id} user={user}
                  onDraw={setDrawing} />
              </div>
              {/* Over everything, because measuring a yard is the only thing
                  anybody is doing while it is open. */}
              {drawing !== undefined && (
                <JobDrawing
                  jobId={id}
                  job={job}
                  drawing={drawing}
                  onClose={() => setDrawing(undefined)}
                  onSaved={() => setAttachmentsRefreshKey(k => k + 1)}
                />
              )}
            </>
          )}
          {activeTab === 'forms' && (
            <>
              <JobFormsTab jobId={id} job={job} user={user} stage="post_install" />
              <div style={{ marginTop: 16 }}>
                <JobAttachments jobId={id} user={user} category="post_install" />
              </div>
            </>
          )}
          {activeTab === 'schedule' && <JobScheduleTab jobId={id} job={job} user={user} />}
          {activeTab === 'quotes' && <JobQuotesTab job={job} user={user} />}
          {activeTab === 'materials' && (
            <div className={styles.card}>
              <JobMaterials jobId={id} user={user} />
            </div>
          )}

          {activeTab === 'tools' && (
            <div className={styles.card}>
              <JobTools jobId={id} user={user} jobLabel={formatJobNumber(job) || 'this job'} />
            </div>
          )}

          {activeTab === 'service_report' && (
            <div className={styles.card}>
              <JobServiceReport jobId={id} user={user} />
            </div>
          )}

          {/* The role check again, because ?tab=invoices reaches this without
              going past the tab strip above. */}
          {activeTab === 'invoices' && isAdmin(user?.role) && (
            <>
              <BillingAutomation jobId={id} />
              <JobInvoicesTab jobId={id} lineItemCount={job.line_items?.length || 0}
                canInvoice={canAct(user?.role)} />
            </>
          )}

          {activeTab === 'notes' && (
            <div className={styles.card}>
              <div className={styles.noteInput}>
                <RichTextEditor value={noteText} onChange={setNoteText} placeholder="Add a note…" />
                <div className={styles.notifyRow}>
                  <label className={styles.notifyCheck}>
                    <input type="checkbox" checked={notifyOffice} onChange={e => setNotifyOffice(e.target.checked)} />
                    Notify Office
                    {notifyTargets && (
                      <span className={styles.notifyHint}>
                        {notifyTargets.office_users?.length
                          ? `${notifyTargets.office_email} · to-do for ${notifyTargets.office_users.map(u => u.name).join(', ')}`
                          : `${notifyTargets.office_email} · email only, no matching user account`}
                      </span>
                    )}
                  </label>
                  <div className={styles.notifyMembers}>
                    <span className={styles.notifyLabel}>Notify team member</span>
                    <TeamMemberMultiSelect
                      options={notifyOptions}
                      selected={notifyUserIds}
                      onChange={setNotifyUserIds}
                      placeholder="Nobody selected…"
                    />
                  </div>
                </div>
                {noteFlash && <div className={styles.notifyFlash}>{noteFlash}</div>}
                <button className={styles.btnPrimary} onClick={handleAddNote}
                  disabled={!hasWords(noteText) || addingNote}>
                  {addingNote ? 'Saving…' : 'Add Note'}
                </button>
              </div>
              {(!job.notes || job.notes.length === 0) && <p className={styles.emptySmall}>No notes yet.</p>}
              {job.notes?.map(note => {
                const isEditing = editingNoteId === note.id;
                // Only the author can edit — the note carries their name
                const canEdit = note.user_id === user?.id;
                return (
                  <div key={note.id} className={styles.noteRow}>
                    <div className={styles.noteMeta}>
                      <strong>{note.author_name}</strong>
                      <span>{new Date(note.created_at).toLocaleString('en-NZ')}</span>
                      {note.updated_at && (
                        <span
                          className={styles.noteEdited}
                          title={`Edited ${new Date(note.updated_at).toLocaleString('en-NZ')}`}
                        >
                          edited
                        </span>
                      )}
                    </div>

                    {isEditing ? (
                      <div className={styles.noteEdit}>
                        <RichTextEditor value={editNoteText} onChange={setEditNoteText} />
                        {editNoteError && <div className={styles.noteEditError}>{editNoteError}</div>}
                        <div className={styles.noteEditButtons}>
                          <button
                            className={styles.btnPrimary}
                            onClick={() => handleSaveNote(note.id)}
                            disabled={!hasWords(editNoteText) || savingNote}
                          >
                            {savingNote ? 'Saving…' : 'Save'}
                          </button>
                          <button className={styles.btnSecondary} onClick={handleCancelEditNote}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className={styles.noteContent}
                        dangerouslySetInnerHTML={{ __html: renderHtml(note.content) }} />
                    )}

                    {!isEditing && (
                      <div className={styles.noteActions}>
                        {canEdit && (
                          <button
                            className={styles.noteEditBtn}
                            onClick={() => handleStartEditNote(note)}
                          >
                            Edit
                          </button>
                        )}
                        {mayDelete(user) && (
                          <button className={styles.noteDeleteBtn} onClick={() => handleDeleteNote(note.id)}>✕</button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className={styles.detailSidebar}>
          <div className={styles.card}>
            <div className={styles.cardHeader}><h2>Job Summary</h2></div>
            <div className={styles.summaryList}>
              <div className={styles.summaryItem}>
                <span>Job #</span><strong>{formatJobNumber(job)}</strong>
              </div>
              <div className={styles.summaryItem}>
                <span>Status</span>
                {isAdmin(user?.role) ? (
                  <div className={styles.statusPicker} ref={statusMenuRef}>
                    <button
                      ref={statusBtnRef}
                      className={styles.statusBadgeBtn}
                      style={{ background: statusColor(job.status) + '18', color: statusColor(job.status) }}
                      onClick={toggleStatusMenu}
                      title="Change job status"
                    >
                      {statusLabel(job.status)} <span className={styles.statusCaret}>▾</span>
                    </button>
                    {statusMenuOpen && statusMenuPos && createPortal(
                      <div
                        ref={statusMenuElRef}
                        className={styles.statusMenu}
                        style={{
                          left: statusMenuPos.left,
                          top: statusMenuPos.top,
                          bottom: statusMenuPos.bottom,
                          maxHeight: statusMenuPos.maxHeight,
                        }}
                      >
                        {jobStatuses.map(s => (
                          <button
                            key={s.key}
                            className={`${styles.statusMenuItem} ${s.key === job.status ? styles.statusMenuItemActive : ''}`}
                            onClick={() => { setStatusMenuOpen(false); if (s.key !== job.status) handleStatusChange(s.key); }}
                          >
                            <span className={styles.statusMenuDot} style={{ background: s.color || '#6b7280' }} />
                            {s.label}
                          </button>
                        ))}
                      </div>,
                      document.body
                    )}
                  </div>
                ) : (
                  <span className={styles.statusBadge} style={{ background: statusColor(job.status) + '18', color: statusColor(job.status) }}>
                    {statusLabel(job.status)}
                  </span>
                )}
              </div>
              <div className={styles.summaryItem}>
                <span>Total Revenue (incl. GST)</span><strong>${(total / 100).toFixed(2)}</strong>
              </div>
              <div className={styles.summaryItem}>
                <span>Pre-Install Forms</span>
                <strong style={{ color: hasPhotos ? '#16a34a' : '#dc2626' }}>
                  {hasPhotos ? 'Forms Attached' : 'Forms Not Completed'}
                </strong>
              </div>
              <div className={styles.summaryItem}>
                <span>Post-Install Forms</span>
                <strong style={{ color: hasOpForm ? '#16a34a' : '#dc2626' }}>
                  {hasOpForm ? 'Forms Attached' : 'Forms Not Completed'}
                </strong>
              </div>
              {/* A date the customer pencilled in online, and the day-before
                  reminder (Kyle, 26/12/2026). Office and admin. */}
              {(isAdmin(user?.role) || user?.role === 'office') && <JobScheduleChecks jobId={job.id} styles={styles} />}
            </div>
            {job.customer_email && (
              <div className={styles.cardFooter}>
                <a href={`mailto:${job.customer_email}`} className={styles.contactLink}>✉ {job.customer_email}</a>
              </div>
            )}
            {job.customer_phone && (
              <div className={styles.cardFooter} style={{ borderTop: 'none', paddingTop: 0 }}>
                <a href={`tel:${job.customer_phone}`} className={styles.contactLink}>📞 {job.customer_phone}</a>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* The Sales Presenter, over the job. A calculator inside it that
          raises its own quote navigates away by itself; everything else
          lands in the basket below to be dealt with in one go. */}
      {showPresenter && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 300 }}>
          <SalesPresenter
            jobId={id}
            onPick={product => {
              if (!product) { setShowPresenter(false); return; }
              const unit = product.unit_price != null ? product.unit_price
                : product.price_from > 0 ? product.price_from : 0;
              setPicked(ps => [...ps, {
                key: `${product.id || product.name}-${ps.length}`,
                product: {
                  id: product.id,
                  name: product.description || product.name,
                  unit_price: unit,
                  cost_price: product.cost_price || 0,
                },
                qty: Number(product.quantity) > 0 ? Number(product.quantity) : 1,
              }]);
            }}
          />
        </div>
      )}

      {!showPresenter && picked.length > 0 && (
        <PresenterBasket
          jobId={id}
          lines={picked}
          onDiscard={() => setPicked([])}
          onReopen={() => setShowPresenter(true)}
          onDone={async () => {
            setPicked([]);
            const { data: updated } = await api.get(`/jobs/${id}`);
            setJob(updated);
          }}
        />
      )}

      {/* New Appointment modal */}
      {showAppointmentModal && (
        <AssignModal
          jobId={id}
          lockJob
          lockedJobLabel={`${formatJobNumber(job)}${job.customer_name ? ' — ' + job.customer_name : ''}`}
          isAdmin={isAdmin(user?.role)}
          onClose={() => setShowAppointmentModal(false)}
          onAssigned={async () => {
            setShowAppointmentModal(false);
            setEmailFlash('Appointment added to schedule');
            const { data: updated } = await api.get(`/jobs/${id}`);
            setJob(updated);
          }}
        />
      )}

      {addBillables && (
        <AddBillablesModal
          jobId={id}
          tab={addBillables}
          onAdded={handleBillablesAdded}
          onClose={() => setAddBillables(null)}
        />
      )}

    </div>
  );
}
