import { useState, useCallback, useMemo, useEffect } from 'react';
import api from '../../lib/api';
import RunPlanner from '../../components/plan/RunPlanner';
import { planToDataUrl } from '../../components/plan/planSvg';
import { perimeterOf, areaOf } from '../../components/plan/planGeometry';
import { shapesOf, activeIdOf, withShapes, newShape } from '../../components/plan/planShapes';
import { readArcSiteDxf } from '../../components/plan/dxfImport';
import DxfImportPanel, { DxfSourcePanel } from '../../components/plan/DxfImportPanel';
import CompositeDeckCalculator from '../presenter/CompositeDeckCalculator';
import UrbanFenceCalculator from '../presenter/UrbanFenceCalculator';
import PalingFenceTakeoff from '../presenter/PalingFenceTakeoff';
import styles from './JobDrawing.module.css';

// Measuring a site, on the job it belongs to.
//
// The drawing tool already existed, but only inside the fence and deck
// calculators — so what somebody measured in a back yard lived as long as that
// tab did, and the next person to want the measurements went and took them
// again. Here it is the job's: named, saved on the Pre-Install Forms tab
// beside the photographs, and opened again whenever anybody wants it.
//
// Picking a calculator does not copy the drawing into the calculator. It hands
// the same plan over — see usePlan — so moving a wall moves it for both, and
// there is still one deck calculator rather than one for the presenter and
// another for here.
//
// A drawing holds as many shapes as the site has: the house, the deck off the
// back of it, the shed down the section. A calculator only ever works on the
// one being drawn on, because its maths is about a single outline — pick the
// shape, then pick what it is made of.

const CALCULATORS = [
  {
    key: 'none',
    label: 'No calculator',
    why: 'Just the drawing and its measurements',
  },
  {
    key: 'composite_deck',
    label: 'Composite Deck',
    why: 'Lays the boards in the outline — picture frame, joists, clips',
    Component: CompositeDeckCalculator,
  },
  {
    key: 'urban_fence',
    label: 'Urban Group Fence',
    why: 'Panels along the line, with the posts and gates on it',
    Component: UrbanFenceCalculator,
  },
  {
    key: 'paling_fence',
    label: 'Timber Paling Fence',
    why: 'Posts in the ground, rails and palings off the drawn runs',
    Component: PalingFenceTakeoff,
  },
];

const EMPTY = { points: [], closed: false, objects: [] };

// A name somebody will recognise on the tab a fortnight later.
const tidyName = (name, fallback) => {
  const said = String(name || '').trim().replace(/\.svg$/i, '');
  return said || fallback;
};

const HISTORY_MAX = 60;

// A floor plan is a few hundred lines of text. Anything approaching this is a
// whole-building CAD file somebody has picked by mistake, and reading it would
// lock the phone up rather than fail.
const MAX_DXF_BYTES = 8 * 1024 * 1024;

export default function JobDrawing({ job, jobId, drawing, onClose, onSaved }) {
  // An existing drawing opens on what it was; a new one opens empty. Either
  // way it is normalised to shapes straight away, so there is one shape of
  // plan in play rather than two that have to be told apart everywhere.
  // ── The drawing, and every version of it this session ─────────────────────
  //
  // Held as a list with a finger on one of them: a change throws away
  // anything after the finger and adds to the end, Undo walks it back, Redo
  // walks it forward. All of that is worked out from the state it is given,
  // with nothing written down on the side — an updater that also pushed onto
  // a stack would push twice under React's development double-render, and
  // Redo would skip a step for reasons nothing on screen could explain.
  const [hist, setHist] = useState(() => {
    const loaded = { ...EMPTY, ...(drawing?.plan_json || {}) };
    const list = shapesOf(loaded);
    return { list: [withShapes(loaded, list, activeIdOf(loaded, list))], at: 0 };
  });
  const plan = hist.list[hist.at];
  const [name, setName] = useState(() => tidyName(drawing?.filename, ''));
  const [calculator, setCalculator] = useState(() => drawing?.plan_json?.calculator || 'none');
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(drawing || null);
  // Which version was the one written to the job. Anything else means there
  // is something unsaved — having undone back past it included.
  const [savedAt, setSavedAt] = useState(0);
  const [showCalcs, setShowCalcs] = useState(false);
  // A file somebody has chosen, read but not yet brought in. Kept as the text
  // as well, so changing the unit re-reads it rather than asking for the file
  // again.
  const [importing, setImporting] = useState(null); // { name, text, read }
  // Drawings already on this job that arrived from ArcSite with their
  // measurements. Asked for once when the tool opens rather than when Import
  // is pressed, so the button knows straight away whether it has anything to
  // offer or should go to the file picker.
  const [sources, setSources] = useState([]);
  const [choosing, setChoosing] = useState(false);

  const dirty = hist.at !== savedAt;
  const canUndo = hist.at > 0;
  const canRedo = hist.at < hist.list.length - 1;

  // A change to the drawing. Everything after the finger is dropped, which is
  // what makes Redo mean "the thing I just undid" rather than some version
  // from before the drawing carried on.
  const setPlan = useCallback(next => {
    setHist(h => {
      const now = h.list[h.at];
      const settled = typeof next === 'function' ? next(now) : next;
      if (settled === now) return h;
      const kept = h.list.slice(Math.max(0, h.at + 1 - HISTORY_MAX), h.at + 1);
      return { list: [...kept, settled], at: kept.length };
    });
  }, []);

  // A change that is not a change: which shape is being drawn on. It is part
  // of the drawing as it gets saved, so it is written down — but it does not
  // get a step of its own, or Undo spends three presses walking back through
  // shapes somebody only looked at before it reaches the wall they want off.
  const setPlanQuiet = useCallback(next => {
    setHist(h => {
      const now = h.list[h.at];
      const settled = typeof next === 'function' ? next(now) : next;
      if (settled === now) return h;
      const list = h.list.slice();
      list[h.at] = settled;
      return { ...h, list };
    });
  }, []);

  const undo = useCallback(() => setHist(h => (h.at > 0 ? { ...h, at: h.at - 1 } : h)), []);
  const redo = useCallback(
    () => setHist(h => (h.at < h.list.length - 1 ? { ...h, at: h.at + 1 } : h)), []);

  useEffect(() => {
    let dropped = false;
    api.get(`/jobs/${jobId}/attachments`)
      .then(r => {
        if (dropped) return;
        setSources((r.data || []).filter(a => a.has_dxf));
      })
      // Nothing to say if this fails: the file picker still works, and a
      // drawing tool that will not open because a list could not be fetched
      // is worse than one with a shorter menu.
      .catch(() => {});
    return () => { dropped = true; };
  }, [jobId]);

  useEffect(() => {
    const key = e => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() !== 'z') return;
      // Not while somebody is typing a measurement or the drawing's name.
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [undo, redo]);

  // ── The shapes ────────────────────────────────────────────────────────────

  const shapes = useMemo(() => shapesOf(plan), [plan]);
  const activeId = useMemo(() => activeIdOf(plan, shapes), [plan, shapes]);

  // What the planner hands back when the active shape changes. It knows
  // nothing about which shape it is drawing — it is handed one and gives one
  // back — so this is where that lands in the right place.
  const planChanged = useCallback(next => {
    setPlan(now => {
      const list = shapesOf(now);
      const id = activeIdOf(now, list);
      return withShapes(now, list.map(s => (s.id === id ? { ...s, ...next } : s)), id);
    });
  }, [setPlan]);

  // Changing which shape is being drawn on is not a change to the drawing, so
  // it does not go on the undo stack — otherwise Undo spends three presses
  // stepping back through shapes somebody only looked at before it reaches
  // the wall they actually want taken off.
  const shapesChanged = useCallback((list, id) => {
    // Compared field by field, not by identity: shapesOf rebuilds the
    // wrappers every call, but it keeps each shape's id, points and objects
    // as they were — so those are what say whether anything actually moved.
    const same = now => {
      const was = now.shapes || [];
      return list.length === was.length && list.every((s, i) =>
        s.id === was[i].id && s.points === was[i].points
        && s.closed === was[i].closed && s.objects === was[i].objects);
    };
    const write = now => withShapes(now, list, id);
    if (same(plan)) setPlanQuiet(write);
    else setPlan(write);
  }, [plan, setPlan, setPlanQuiet]);

  const chosen = CALCULATORS.find(c => c.key === calculator) || CALCULATORS[0];
  const drawn = shapes.some(s => s.points.length > 0);

  // What the whole site measures, not just the shape being drawn on.
  const facts = useMemo(() => {
    const live = shapes.filter(s => s.points.length);
    if (!live.length) return null;
    return {
      around: live.reduce((t, s) => t + perimeterOf(s.points, s.closed), 0),
      area: live.reduce((t, s) => t + (s.closed && s.points.length > 2 ? areaOf(s.points) : 0), 0),
      count: live.length,
    };
  }, [shapes]);

  const fallbackName = job?.job_number
    ? `JB${String(job.job_number).padStart(5, '0')} drawing`
    : 'Site drawing';

  // What the calculator has drawn over the walls, lifted off the live plan so
  // the saved file shows the decking or the posts rather than a bare outline.
  // It is already SVG in metres, which is what the file is drawn in, so it
  // goes straight across. A drawing with no calculator on it has none, and
  // the outline is the whole of it.
  function overlayMarkup() {
    try {
      return document.querySelector('[data-plan-overlay]')?.innerHTML || '';
    } catch { return ''; }
  }

  async function save() {
    if (!drawn) { setErr('Draw something first.'); return null; }
    setBusy('save'); setErr('');
    try {
      const title = tidyName(name, fallbackName);
      const body = {
        filename: `${title}.svg`,
        mime_type: 'image/svg+xml',
        data_base64: planToDataUrl({
          ...plan,
          // Every other outline on the site goes into the file too. The
          // active one is already in `plan` as points/closed/objects.
          others: shapes.filter(s => s.id !== activeId),
          title,
          subtitle: job?.job_number ? `JB${String(job.job_number).padStart(5, '0')}` : '',
          showArea: shapes.some(s => s.closed),
          overlay: overlayMarkup(),
        }),
        category: 'pre_install',
        plan_json: { ...plan, calculator: calculator === 'none' ? null : calculator },
      };
      // Saved over itself when it already exists. Without that, every visit
      // left another copy on the tab and nobody could tell which was current.
      const { data } = saved
        ? await api.put(`/jobs/${jobId}/attachments/${saved.id}`, body)
        : await api.post(`/jobs/${jobId}/attachments`, body);
      setSaved(data);
      setSavedAt(hist.at);
      setName(tidyName(data.filename, title));
      onSaved?.(data);
      return data;
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not save the drawing');
      return null;
    } finally { setBusy(''); }
  }

  // A quote off the drawing. The drawing goes on it by default — that is the
  // whole point of having measured it — and whatever the calculator was asked
  // to add goes on as line items. Everything else on the Pre-Install tab is
  // attached the way it always was, from the quote itself.
  async function makeQuote() {
    setBusy('quote'); setErr('');
    try {
      const drawingRow = await save();
      if (!drawingRow) return;
      const { data: quote } = await api.post('/quotes', {
        job_id: jobId,
        customer_id: job?.customer_id || undefined,
      });
      if (picked.length) {
        await api.put(`/quotes/${quote.id}/line-items`, {
          items: picked.map(p => ({
            description: p.description || p.name,
            quantity: p.quantity || 1,
            // onPick hands over a Price List product, whose unit_price is in
            // cents excluding GST. The line items endpoint wants dollars.
            unit_price: (p.unit_price || 0) / 100,
            product_id: p.id || null,
            product_name: p.name || null,
          })),
        });
      }
      await api.put(`/quotes/${quote.id}`, { attachment_ids: [drawingRow.id] });
      window.location.href = `/quotes/${quote.id}`;
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not raise a quote from this drawing');
      setBusy('');
    }
  }

  // ── A drawing measured somewhere else ─────────────────────────────────────

  // The Import button. It goes straight to the file picker when there is
  // nothing of the job's own to offer, because a menu of one item called
  // "choose a file" is a menu nobody wanted.
  function startImport() {
    setErr('');
    if (sources.length) setChoosing(true);
    else document.getElementById('dxf-file')?.click();
  }

  // A drawing ArcSite already sent. The bytes are on the job, so this is a
  // request rather than a trip through the file system.
  async function pickSource(src) {
    setErr(''); setBusy('import:' + src.id);
    try {
      const { data } = await api.get(`/jobs/${jobId}/attachments/${src.id}/dxf`);
      const text = typeof data === 'string' ? data : String(data ?? '');
      setChoosing(false);
      setImporting({ name: src.filename, text, read: readArcSiteDxf(text) });
    } catch (ex) {
      setErr(ex.response?.data?.error || ex.message || 'Could not read that drawing.');
    } finally { setBusy(''); }
  }

  async function chooseFile(e) {
    const file = e.target.files?.[0];
    // Cleared straight away, so picking the same file twice in a row still
    // fires — the input holds its value otherwise and the second pick is
    // silently nothing happening.
    e.target.value = '';
    if (!file) return;
    setErr('');
    setChoosing(false);
    if (file.size > MAX_DXF_BYTES) {
      setErr('That file is too big to be a floor plan — check it is the right one.');
      return;
    }
    setBusy('import');
    try {
      const text = await file.text();
      setImporting({ name: file.name, text, read: readArcSiteDxf(text) });
    } catch (ex) {
      setErr(ex.message || 'Could not read that file.');
    } finally { setBusy(''); }
  }

  // Re-read at a unit somebody has corrected by hand.
  function rereadAs(metresPerUnit) {
    setImporting(was => (was
      ? { ...was, read: readArcSiteDxf(was.text, { metresPerUnit }) }
      : was));
  }

  // The outlines land as shapes of their own, alongside whatever was already
  // drawn rather than over the top of it. It goes on the undo stack like any
  // other change, which is what makes bringing in the wrong file a press of
  // Undo rather than a lost afternoon.
  function bringIn(outlines) {
    setPlan(now => {
      const kept = shapesOf(now).filter(sh => sh.points.length > 0);
      const added = outlines.map(o => ({
        ...newShape(), points: o.points, closed: o.closed,
      }));
      return withShapes(now, [...kept, ...added], added[added.length - 1].id);
    });
    setImporting(null);
  }

  function leave() {
    if (dirty && !window.confirm('Close without saving? The drawing will be lost.')) return;
    onClose?.();
  }

  const Calculator = chosen.Component;

  // The planner, wired to the shapes. The same element either way, so the
  // calculators and the bare drawing cannot drift apart.
  const planner = (
    <RunPlanner
      points={plan.points}
      closed={plan.closed}
      objects={plan.objects}
      onChange={planChanged}
      shapes={shapes}
      activeId={activeId}
      onShapes={shapesChanged}
      onUndo={undo}
      canUndo={canUndo}
      objectKinds={['gate', 'door', 'window', 'opening']}
      showArea
      fill
      hint="Press and drag out the first wall. Carry on round, finish on the corner you started at to close it, and type over any measurement to make it exact. Press New for a separate outline."
    />
  );

  return (
    <div className={styles.screen}>
      {/* ── The top bar ──────────────────────────────────────────────────
          Where the drawing is from, what it is called, and the handful of
          things that act on the whole of it. Everything that acts on the
          marks themselves is on the rail beside the drawing. */}
      <header className={styles.head}>
        <button type="button" className={styles.back} onClick={leave} disabled={busy !== ''}>
          <svg viewBox="0 0 24 24" className={styles.backIcon} aria-hidden="true"
            fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 5 L8 12 L15 19" />
          </svg>
          <span>Back</span>
        </button>

        <div className={styles.naming}>
          <input
            className={styles.nameInput}
            value={name}
            placeholder={fallbackName}
            maxLength={120}
            aria-label="Drawing name"
            onChange={e => setName(e.target.value)}
          />
          <span className={styles.sub}>
            {err ? <em className={styles.err}>{err}</em> : null}
            {!err && facts && (
              <>
                {facts.around.toFixed(2)}m around
                {facts.area > 0 ? ` · ${facts.area.toFixed(2)}m²` : ''}
                {facts.count > 1 ? ` · ${facts.count} shapes` : ''}
                {dirty ? ' · not saved' : saved ? ' · saved' : ''}
              </>
            )}
            {!err && !facts && 'Nothing drawn yet'}
          </span>
        </div>

        <div className={styles.headActions}>
          <HeadBtn label="Undo" disabled={!canUndo} onClick={undo}
            path="M9 7.5 L15 7.5 A5 5 0 1 1 15 17.5 L8.5 17.5 M9 7.5 L12.2 4.4 M9 7.5 L12.2 10.6" />
          <HeadBtn label="Redo" disabled={!canRedo} onClick={redo}
            path="M15 7.5 L9 7.5 A5 5 0 1 0 9 17.5 L15.5 17.5 M15 7.5 L11.8 4.4 M15 7.5 L11.8 10.6" />
          <HeadBtn label="Import" disabled={busy !== ''} busy={busy.startsWith('import')}
            onClick={startImport}
            path="M12 3 v10 M12 13 L8.5 9.5 M12 13 L15.5 9.5 M4.5 15 v4 h15 v-4" />
          <HeadBtn label="Calculator" on={showCalcs || calculator !== 'none'}
            onClick={() => setShowCalcs(v => !v)}
            path="M6 3.5 h12 v17 h-12 z M8.5 7 h7 M8.5 11 h2 M13.5 11 h2 M8.5 15 h2 M13.5 15 h2" />
          <HeadBtn label="Quote" disabled={!drawn || busy !== ''} onClick={makeQuote}
            busy={busy === 'quote'}
            path="M6 3 h8 l4 4 v14 h-12 z M14 3 v4 h4 M8.5 12 h7 M8.5 16 h4" />
          <HeadBtn label={saved ? 'Save' : 'Save'} primary disabled={!drawn || busy !== ''}
            onClick={save} busy={busy === 'save'}
            path="M5 5 h11 l3 3 v11 h-14 z M8.5 5 v5 h7 v-5 M8 19 v-5 h8 v5" />
        </div>
      </header>

      {/* Hidden, because a bare file input in a toolbar of drawn icons looks
          like something has gone wrong with the page. */}
      <input id="dxf-file" type="file" accept=".dxf,.DXF,text/plain"
        style={{ display: 'none' }} onChange={chooseFile} />

      {choosing && (
        <DxfSourcePanel
          sources={sources}
          busyId={busy.startsWith('import:') ? busy.slice(7) : null}
          onPick={pickSource}
          onChooseFile={() => document.getElementById('dxf-file')?.click()}
          onCancel={() => setChoosing(false)}
        />
      )}

      {importing && (
        <DxfImportPanel
          read={importing.read}
          fileName={importing.name}
          onUnit={rereadAs}
          onCancel={() => setImporting(null)}
          onBringIn={bringIn}
        />
      )}

      {picked.length > 0 && (
        <div className={styles.pickedBar}>
          {picked.length} {picked.length === 1 ? 'line' : 'lines'} ready for a quote
          <button type="button" onClick={() => setPicked([])}>clear</button>
        </div>
      )}

      {/* What to work the drawing out as. Tucked behind a button, because on
          a drawing with no calculator on it the bar was four cards of
          explanation sitting permanently between the title and the plan.
          Changing it changes what is drawn over the walls and what the
          figures beside them say; it never changes the walls themselves. */}
      {showCalcs && (
        <div className={styles.calcBar} role="radiogroup" aria-label="Calculator">
          {CALCULATORS.map(c => (
            <button key={c.key} type="button" role="radio" aria-checked={calculator === c.key}
              className={calculator === c.key ? styles.calcOn : styles.calc}
              onClick={() => setCalculator(c.key)}>
              <strong>{c.label}</strong>
              <em>{c.why}</em>
            </button>
          ))}
        </div>
      )}

      <div className={styles.body}>
        {Calculator ? (
          <Calculator
            fullPage
            plan={plan}
            onPlanChange={setPlan}
            onPick={line => setPicked(p => [...p, line])}
            onQuantityChange={() => {}}
            onRecommend={() => {}}
          />
        ) : (
          <div className={styles.planOnly}>{planner}</div>
        )}
      </div>
    </div>
  );
}

// One of the top bar's actions: an icon with its name under it, the way the
// drawing packages people already use lay their toolbars out.
function HeadBtn({ label, path, onClick, disabled, primary, on, busy }) {
  return (
    <button
      type="button"
      className={primary ? styles.headPrimary : (on ? styles.headOn : styles.headBtn)}
      onClick={onClick}
      disabled={disabled || busy}
      title={label}
    >
      <svg viewBox="0 0 24 24" className={styles.headIcon} aria-hidden="true"
        fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round">
        <path d={path} />
      </svg>
      <span>{busy ? '…' : label}</span>
    </button>
  );
}
