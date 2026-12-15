// The live job service report.
//
// A charge-up job accrues for weeks before anyone sends an invoice, and until
// now the customer had to ring up and ask where it was at. This is that answer
// as a page: the scope of works off the job, every hour clocked with the times
// worked, every supplier line, and what it all comes to.
//
// Everything on it is charge-out, not cost. Labour is at the billing rate the
// hour was logged against; materials are the supplier price plus the markup for
// this job. The customer never sees what Dekker paid, and the report matches
// the invoice that follows it. The margin only ever leaves the server for an
// admin asking for it by name.
const pool = require('../db/pool');
const { buildPDF } = require('../utils/pdf');
const { getDefaultTheme, getThemeForJob } = require('../utils/documentThemes');
const fileStore = require('../services/fileStore');

const GST_RATE = 0.15;
const DEFAULT_MARKUP_PCT = 30;

const DEFAULT_BILLING_RATES = [
  { id: 'labour', label: 'Labour', rate: 95 },
  { id: 'travel', label: 'Travel', rate: 0 },
];

async function getBillingRates() {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key='billing_rates'`);
  const value = rows[0]?.value;
  return Array.isArray(value) && value.length ? value : DEFAULT_BILLING_RATES;
}

const rateOf = (entry, rates) => rates.find(r => r.id === entry.billing_rate_id) || null;

// Travel is whichever billing rate is called travel. The id is what the default
// list uses; the label catches a rate someone added by hand in settings.
const isTravelRate = rate => !!rate && (rate.id === 'travel' || /travel/i.test(rate.label || ''));

const numOrNull = v => (v == null ? null : parseFloat(v));

// The rates this job is charged at, where an admin has set them on the report.
// Null throughout means the house billing rates apply untouched.
function jobRates(job) {
  const travelMode = job.service_report_travel_mode || null;
  return {
    labour_rate: numOrNull(job.service_report_labour_rate),
    travel_mode: travelMode,
    travel_rate: travelMode ? numOrNull(job.service_report_travel_rate) ?? 0 : null,
  };
}

// The branding a job documents itself with now lives in documentThemes, so the
// service report, the work programme and anything else printed off a job cannot pick
// differently and arrive looking like two companies. It prefers the theme on
// the accepted quote — the document the customer already has — over the job
// type's, which is where that quote got its theme from in the first place.
const themeForJob = getThemeForJob;

// The scope of works is rich text from the job description editor. The screen
// renders it as markup; the PDF needs it flattened — but flattened with its
// shape intact, since it is nearly always a list of what was agreed. The
// shared htmlToText collapses everything to one line, which would run eight
// bullet points together into a paragraph.
function scopeToText(html) {
  if (!html) return '';
  if (!/<\/?[a-z][^>]*>/i.test(html)) return String(html);
  return String(html)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<li[^>]*>/gi, '\u2022 ')
    .replace(/<\/(li|p|div|ul|ol|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n{3,} */g, '\n\n')
    .replace(/ *\n */g, '\n')
    .trim();
}

// Money is integer cents excluding GST everywhere in this app, and stays that
// way here — the rounding happens once, on each line, so the totals are the sum
// of what is printed rather than a number nobody can reproduce.
const centsFromRate = (hours, rate) => Math.round(hours * (parseFloat(rate) || 0) * 100);

// ── Photos off the post-install forms ────────────────────────────────────────
//
// The crew photograph the finished work on their forms, and until now the
// customer reading the report had no way to see any of it. Completed forms
// only: a half-filled one is a job still in progress, and its photos are not
// a record of anything yet.
//
// What comes back is a list, not the pictures. The public page polls this
// every minute, and a dozen site photos inlined into that response would be
// megabytes a minute to say nothing new.
//
// Each photo is identified by where it sits — submission, field, position —
// rather than by its storage key. The key never leaves the server and is
// never accepted from a caller, so the photo route cannot be talked into
// fetching a file belonging to another job.
const PHOTO_ID_SEP = '~';

async function listPostInstallPhotos(jobId) {
  const { rows } = await pool.query(
    `SELECT s.id, s.fields_snapshot, s.answers, s.completed_at, t.name AS form_name
       FROM job_form_submissions s
       JOIN form_templates t ON t.id = s.template_id
      WHERE s.job_id = $1
        AND s.status = 'completed'
        AND t.stage = 'post_install'
        AND t.show_photos_on_report
      ORDER BY s.completed_at NULLS LAST, t.sort_order, t.name`,
    [jobId]
  );

  const out = [];
  for (const sub0 of rows) {
    const fields = Array.isArray(sub0.fields_snapshot) ? sub0.fields_snapshot : [];
    const answers = sub0.answers || {};
    for (const f of fields.filter(x => x.type === 'photo')) {
      const items = Array.isArray(answers[f.id]) ? answers[f.id] : [];
      items.forEach((item, i) => {
        if (!item || (!item.key && !item.inline)) return;
        out.push({
          id: [sub0.id, f.id, i].join(PHOTO_ID_SEP),
          // What the crew were asked for, which is the caption that means
          // something to a customer: "Finished fence", not "photo_3.jpg".
          caption: f.label || '',
          form: sub0.form_name || '',
          taken_at: sub0.completed_at,
        });
      });
    }
  }
  return out;
}

// The bytes behind one of those ids, or null. Re-reads the submission rather
// than trusting anything the caller sent, and re-checks the job, the stage and
// the status every time — this is the only gate on a page with no login.
async function readPhoto(jobId, photoId) {
  const [submissionId, fieldId, idxRaw] = String(photoId || '').split(PHOTO_ID_SEP);
  const idx = Number(idxRaw);
  if (!submissionId || !fieldId || !Number.isInteger(idx) || idx < 0) return null;
  // A malformed uuid would otherwise throw out of the query rather than 404.
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return null;

  const { rows: [sub0] } = await pool.query(
    `SELECT s.fields_snapshot, s.answers
       FROM job_form_submissions s
       JOIN form_templates t ON t.id = s.template_id
      WHERE s.id = $1 AND s.job_id = $2
        AND s.status = 'completed' AND t.stage = 'post_install'
        AND t.show_photos_on_report`,
    [submissionId, jobId]
  );
  if (!sub0) return null;

  const field = (Array.isArray(sub0.fields_snapshot) ? sub0.fields_snapshot : [])
    .find(f => f.id === fieldId && f.type === 'photo');
  if (!field) return null;

  const item = (Array.isArray((sub0.answers || {})[fieldId]) ? sub0.answers[fieldId] : [])[idx];
  if (!item || (!item.key && !item.inline)) return null;

  if (item.inline) {
    const m = /^data:([\w/+.-]+);base64,(.*)$/.exec(item.inline);
    if (!m) return null;
    return { buffer: Buffer.from(m[2], 'base64'), contentType: m[1] };
  }
  const { buffer, contentType } = await fileStore.getObject(item.key);
  return { buffer, contentType: contentType || 'image/jpeg' };
}

async function buildReport(jobId) {
  const { rows: [job] } = await pool.query(
    `SELECT j.id, j.job_number, j.external_ref, j.description, j.status, j.type,
            j.site_address, j.created_at, j.service_report_token, j.service_report_markup_pct,
            j.service_report_labour_rate, j.service_report_travel_mode, j.service_report_travel_rate,
            c.name AS customer_name, c.company AS customer_company,
            c.email AS customer_email, c.phone AS customer_phone,
            c.address_street, c.address_city, c.address_region,
            c.address_postcode, c.address_country,
            s.address AS site_address_full, s.label AS site_label
       FROM jobs j
       LEFT JOIN customers c ON c.id = j.customer_id
       LEFT JOIN customer_sites s ON s.id = j.site_id
      WHERE j.id = $1`,
    [jobId]
  );
  if (!job) return null;

  const [theme, rates, timeRes, costRes, personRes, photos] = await Promise.all([
    themeForJob(job),
    getBillingRates(),
    pool.query(
      `SELECT t.id, t.date, t.hours, t.start_time, t.end_time, t.billing_rate_id, t.description,
              t.user_id, u.name AS user_name
         FROM timesheets t
         LEFT JOIN users u ON u.id = t.user_id
        WHERE t.job_id = $1
        ORDER BY t.date, t.start_time NULLS LAST, t.created_at`,
      [jobId]
    ),
    pool.query(
      `SELECT c.id, c.description, c.quantity, c.unit_price, c.created_at,
              s.supplier, s.invoice_date
         FROM job_costs c
         LEFT JOIN job_cost_scans s ON s.id = c.scan_id
        WHERE c.job_id = $1
        ORDER BY c.created_at, c.sort_order`,
      [jobId]
    ),
    pool.query('SELECT * FROM job_service_report_rates WHERE job_id = $1', [jobId]),
    listPostInstallPhotos(jobId),
  ]);

  // ── Labour ────────────────────────────────────────────────────────────────
  // One line per entry, not per person: the times clocked in and out are the
  // point, and rolling a day up would throw them away.
  //
  // A job's own labour rate covers every hour that is not travel, including an
  // hour nobody rated. Its travel rate is either per hour or a fixed charge for
  // each trip recorded — and a fixed trip still shows its hours, since how long
  // the drive took is part of what the customer is reading.
  const overrides = jobRates(job);

  // Set against a person on this job. Each field falls through on its own: a
  // row that only names a travel mode still takes the job's labour rate.
  const byPerson = new Map(personRes.rows.map(r => [r.user_id, {
    labour_rate: numOrNull(r.labour_rate),
    travel_mode: r.travel_mode || null,
    travel_rate: numOrNull(r.travel_rate),
  }]));

  const labour = timeRes.rows.map(e => {
    const person = byPerson.get(e.user_id) || {};
    const labourRate = person.labour_rate != null ? person.labour_rate : overrides.labour_rate;
    const travelMode = person.travel_mode || overrides.travel_mode;
    const travelRate = person.travel_mode
      ? (person.travel_rate ?? 0)
      : overrides.travel_rate;
    const hours = parseFloat(e.hours) || 0;
    const rate = rateOf(e, rates);
    const travel = isTravelRate(rate);
    let hourlyRate = rate ? parseFloat(rate.rate) || 0 : 0;
    let fixed = false;
    let noCharge = false;
    if (travel && travelMode === 'none') {
      // The passenger in the van. The hours still show — how long the drive
      // took is part of what the customer is reading — at nothing.
      noCharge = true;
      hourlyRate = 0;
    } else if (travel && travelMode === 'fixed') {
      fixed = true;
      hourlyRate = travelRate;
    } else if (travel && travelMode === 'hourly') {
      hourlyRate = travelRate;
    } else if (!travel && labourRate != null) {
      hourlyRate = labourRate;
    }
    return {
      id: e.id,
      user_name: e.user_name || 'Unassigned',
      date: e.date,
      start_time: e.start_time,
      end_time: e.end_time,
      hours,
      // An entry with no rate chosen is still worked time: it shows, at nothing,
      // rather than quietly vanishing from the hours the customer is reading.
      user_id: e.user_id,
      rate_label: rate ? rate.label : (labourRate != null ? 'Labour' : 'Not yet rated'),
      no_charge: noCharge,
      is_travel: travel,
      rate_basis: fixed ? 'fixed' : 'hourly',
      rate: hourlyRate,
      charge_cents: fixed ? Math.round(hourlyRate * 100) : centsFromRate(hours, hourlyRate),
      note: e.description || null,
    };
  });

  // ── Materials ─────────────────────────────────────────────────────────────
  const markupPct = job.service_report_markup_pct == null
    ? DEFAULT_MARKUP_PCT
    : parseFloat(job.service_report_markup_pct) || 0;
  const markupFactor = 1 + markupPct / 100;

  const materials = costRes.rows.map(c => {
    const quantity = parseFloat(c.quantity) || 0;
    // A credit note is a negative line and stays negative all the way through,
    // so money coming back comes off what the customer owes.
    const unitChargeCents = Math.round(c.unit_price * markupFactor);
    return {
      id: c.id,
      description: c.description,
      supplier: c.supplier || null,
      date: c.invoice_date || c.created_at,
      quantity,
      unit_price_cents: unitChargeCents,
      total_cents: Math.round(unitChargeCents * quantity),
    };
  });

  const labourCents = labour.reduce((s, l) => s + l.charge_cents, 0);
  const materialsCents = materials.reduce((s, m) => s + m.total_cents, 0);
  const subtotalCents = labourCents + materialsCents;
  const gstCents = Math.round(subtotalCents * GST_RATE);

  return {
    job: {
      id: job.id,
      number: job.external_ref || (job.job_number ? `JB${String(job.job_number).padStart(5, '0')}` : null),
      status: job.status,
      type: job.type,
      // The job's own description is the scope of works. One field, written
      // once, rather than a second one to keep in step with it.
      scope: job.description || '',
      address: job.site_address_full || job.site_address || '',
      started_at: job.created_at,
    },
    customer: {
      name: job.customer_name || '',
      company: job.customer_company || '',
      email: job.customer_email || '',
      phone: job.customer_phone || '',
      address: [job.address_street, job.address_city, job.address_region,
                job.address_postcode, job.address_country].filter(Boolean).join(', '),
    },
    // The same block the public quote page draws its header from, so the two
    // documents carry one letterhead.
    company: {
      name: theme.companyName,
      logo: theme.logoBase64,
      logoSize: theme.logoSize,
      logoPosition: theme.logoPosition,
      contactPosition: theme.contactPosition,
      contactDetails: theme.contactDetails,
      gstNumber: theme.gstNumber || '',
      brandColour: theme.brandColour,
    },
    // Kept out of the body the client renders: the PDF builder wants the whole
    // theme, and the logo alone is a large string nobody on screen needs twice.
    _theme: theme,
    // The job's own rates and the house ones they replace, for the admin
    // controls. Stripped like the theme — the customer reads the lines, not this.
    _rates: {
      ...overrides,
      house_labour_rate: parseFloat(rates.find(r => !isTravelRate(r))?.rate) || 0,
      house_travel_rate: parseFloat(rates.find(isTravelRate)?.rate) || 0,
      // Everyone with time on this job, with what they are set to and what
      // their hours actually came to — so a rate can be changed next to the
      // number it changes.
      people: [...timeRes.rows.reduce((m, e) => {
        const key = e.user_id || 'unassigned';
        if (!m.has(key)) {
          m.set(key, {
            user_id: e.user_id || null,
            name: e.user_name || 'Unassigned',
            hours: 0, travel_hours: 0, trips: 0,
            ...{ labour_rate: null, travel_mode: null, travel_rate: null },
            ...(byPerson.get(e.user_id) || {}),
          });
        }
        const p = m.get(key);
        const travel = isTravelRate(rateOf(e, rates));
        const h = parseFloat(e.hours) || 0;
        if (travel) { p.travel_hours += h; p.trips += 1; } else { p.hours += h; }
        return m;
      }, new Map()).values()]
        .map(p => ({
          ...p,
          hours: Math.round(p.hours * 100) / 100,
          travel_hours: Math.round(p.travel_hours * 100) / 100,
          charge_cents: labour.filter(l => l.user_id === p.user_id).reduce((s2, l) => s2 + l.charge_cents, 0),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
    labour,
    materials,
    // The finished work, off the crew's post-install forms. Captions and ids
    // only; the pictures come one request at a time from the photo route.
    photos,
    markup_pct: markupPct,
    totals: {
      labour_hours: Math.round(labour.reduce((s, l) => s + l.hours, 0) * 100) / 100,
      labour_cents: labourCents,
      materials_cents: materialsCents,
      subtotal_cents: subtotalCents,
      gst_cents: gstCents,
      total_cents: subtotalCents + gstCents,
    },
    generated_at: new Date().toISOString(),
  };
}

// What it cost Dekker, against what it is being charged at. Admin only, and
// never part of the report body itself — it is assembled separately so there is
// no path by which it can reach the public page.
async function buildMargin(jobId, report) {
  const [{ rows: costRows }, { rows: timeRows }] = await Promise.all([
    pool.query('SELECT quantity, unit_price FROM job_costs WHERE job_id = $1', [jobId]),
    pool.query(
      `SELECT t.hours, u.cost_rate FROM timesheets t
       LEFT JOIN users u ON u.id = t.user_id WHERE t.job_id = $1`,
      [jobId]
    ),
  ]);
  const materialsCost = costRows.reduce(
    (s, c) => s + Math.round(c.unit_price * (parseFloat(c.quantity) || 0)), 0);
  const labourCost = timeRows.reduce(
    (s, t) => s + centsFromRate(parseFloat(t.hours) || 0, t.cost_rate || 0), 0);
  const cost = materialsCost + labourCost;
  const profit = report.totals.subtotal_cents - cost;
  return {
    materials_cost_cents: materialsCost,
    labour_cost_cents: labourCost,
    cost_cents: cost,
    gross_profit_cents: profit,
    margin_pct: report.totals.subtotal_cents > 0
      ? Math.round((profit / report.totals.subtotal_cents) * 10000) / 100
      : null,
    // Named rather than implied: someone with no cost rate on their user record
    // costs nothing, which flatters the margin until it is said out loud.
    missing_cost_rate: timeRows.some(t => !t.cost_rate),
  };
}

// ── The internal view ────────────────────────────────────────────────────────

async function get(req, res) {
  try {
    const report = await buildReport(req.params.id);
    if (!report) return res.status(404).json({ error: 'Job not found' });
    const { rows: [j] } = await pool.query(
      'SELECT service_report_token FROM jobs WHERE id = $1', [req.params.id]);
    const { _theme, _rates, ...rest } = report;
    const body = {
      ...rest,
      share_token: j.service_report_token,
      share_path: j.service_report_token ? `/sr/${j.service_report_token}` : null,
    };
    if (req.user.role === 'admin') {
      body.margin = await buildMargin(req.params.id, report);
      body.rates = _rates;
    }
    res.json(body);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// Sharing is deliberate: a token is only minted when someone asks for a link.
async function share(req, res) {
  try {
    const { rows } = await pool.query(
      `UPDATE jobs
          SET service_report_token = COALESCE(service_report_token, gen_random_uuid())
        WHERE id = $1
        RETURNING service_report_token`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Job not found' });
    res.json({
      share_token: rows[0].service_report_token,
      share_path: `/sr/${rows[0].service_report_token}`,
    });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// Revoking mints nothing: the old link stops working immediately, and sharing
// again later produces a new one rather than reviving the one that was pulled.
async function unshare(req, res) {
  try {
    const { rowCount } = await pool.query(
      'UPDATE jobs SET service_report_token = NULL WHERE id = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Job not found' });
    res.json({ share_token: null, share_path: null });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

async function setMarkup(req, res) {
  const raw = req.body?.markup_pct;
  const pct = raw === null || raw === '' ? null : Number(raw);
  if (pct !== null && (!Number.isFinite(pct) || pct < -100 || pct > 1000)) {
    return res.status(400).json({ error: 'Markup must be a percentage between -100 and 1000' });
  }
  try {
    const { rowCount } = await pool.query(
      'UPDATE jobs SET service_report_markup_pct = $1 WHERE id = $2', [pct, req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Job not found' });
    res.json({ markup_pct: pct == null ? DEFAULT_MARKUP_PCT : pct, is_default: pct == null });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// Each field is optional, so the screen can save one control at a time. An
// empty labour rate or a travel mode of null puts the house rate back.
async function setRates(req, res) {
  const body = req.body || {};
  const sets = [];
  const params = [];
  const money = (raw, what) => {
    if (raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100000) throw new Error(`${what} must be a dollar amount of 0 or more`);
    return Math.round(n * 100) / 100;
  };
  try {
    if ('labour_rate' in body) {
      params.push(money(body.labour_rate, 'The labour rate'));
      sets.push(`service_report_labour_rate = $${params.length}`);
    }
    if ('travel_mode' in body) {
      const mode = body.travel_mode || null;
      if (mode !== null && mode !== 'hourly' && mode !== 'fixed') throw new Error('Travel is charged hourly or fixed');
      params.push(mode);
      sets.push(`service_report_travel_mode = $${params.length}`);
    }
    if ('travel_rate' in body) {
      params.push(money(body.travel_rate, 'The travel rate'));
      sets.push(`service_report_travel_rate = $${params.length}`);
    }
  } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });

  try {
    params.push(req.params.id);
    const { rows: [job] } = await pool.query(
      `UPDATE jobs SET ${sets.join(', ')} WHERE id = $${params.length}
       RETURNING service_report_labour_rate, service_report_travel_mode, service_report_travel_rate`,
      params
    );
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(jobRates(job));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// One person's rates on one job. Every field is optional and null clears it,
// which is how someone goes back to being charged the way everyone else is.
async function setPersonRates(req, res) {
  const body = req.body || {};
  const money = (raw, what) => {
    if (raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100000) throw new Error(`${what} must be a dollar amount of 0 or more`);
    return Math.round(n * 100) / 100;
  };
  let labourRate, travelMode, travelRate;
  try {
    labourRate = money(body.labour_rate ?? null, 'The labour rate');
    travelMode = body.travel_mode || null;
    if (travelMode !== null && !['hourly', 'fixed', 'none'].includes(travelMode)) {
      throw new Error('Travel is charged hourly, per trip, or not at all');
    }
    travelRate = money(body.travel_rate ?? null, 'The travel rate');
  } catch (e) { return res.status(400).json({ error: e.message }); }

  try {
    const { rows: [onJob] } = await pool.query(
      'SELECT 1 FROM timesheets WHERE job_id = $1 AND user_id = $2 LIMIT 1',
      [req.params.id, req.params.userId]
    );
    // Rates are set against the people who worked on the job, not against the
    // staff list — a row for someone with no hours would never be read.
    if (!onJob) return res.status(404).json({ error: 'That person has no time recorded on this job' });

    // Nothing set at all is a removal, so the table does not fill up with rows
    // that say "charge them normally".
    if (labourRate == null && travelMode == null && travelRate == null) {
      await pool.query('DELETE FROM job_service_report_rates WHERE job_id=$1 AND user_id=$2',
        [req.params.id, req.params.userId]);
      return res.json({ user_id: req.params.userId, labour_rate: null, travel_mode: null, travel_rate: null });
    }

    const { rows: [row] } = await pool.query(
      `INSERT INTO job_service_report_rates (job_id, user_id, labour_rate, travel_mode, travel_rate)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (job_id, user_id) DO UPDATE
          SET labour_rate = EXCLUDED.labour_rate,
              travel_mode = EXCLUDED.travel_mode,
              travel_rate = EXCLUDED.travel_rate,
              updated_at = NOW()
       RETURNING user_id, labour_rate, travel_mode, travel_rate`,
      [req.params.id, req.params.userId, labourRate, travelMode, travelRate]
    );
    res.json({
      user_id: row.user_id,
      labour_rate: numOrNull(row.labour_rate),
      travel_mode: row.travel_mode,
      travel_rate: numOrNull(row.travel_rate),
    });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// ── The customer's copy ──────────────────────────────────────────────────────

async function publicGet(req, res) {
  try {
    const { rows: [j] } = await pool.query(
      'SELECT id FROM jobs WHERE service_report_token = $1', [req.params.token]);
    // The same 404 whether the link never existed or has been revoked — there
    // is nothing to be learned by guessing tokens.
    if (!j) return res.status(404).json({ error: 'This report is no longer available' });
    const report = await buildReport(j.id);
    const { _theme, _rates, ...rest } = report;
    res.json(rest);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// One photo off a shared report. The token is the whole of the access check,
// the same as the report itself, and readPhoto re-proves the photo belongs to
// that job before a byte is sent.
async function publicPhoto(req, res) {
  try {
    const { rows: [j] } = await pool.query(
      'SELECT id FROM jobs WHERE service_report_token = $1', [req.params.token]);
    if (!j) return res.status(404).json({ error: 'This report is no longer available' });
    const photo = await readPhoto(j.id, req.params.photoId);
    if (!photo) return res.status(404).json({ error: 'Photo not found' });
    res.set({
      'Content-Type': photo.contentType,
      // A site photo does not change once the form is completed, and the page
      // draws several of them on every poll.
      'Cache-Control': 'private, max-age=3600',
    });
    res.send(photo.buffer);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// The same photo for the office, which reaches it by job rather than by token
// — the report does not have to be shared for staff to look at it.
async function photo(req, res) {
  try {
    const found = await readPhoto(req.params.id, req.params.photoId);
    if (!found) return res.status(404).json({ error: 'Photo not found' });
    res.set({ 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=3600' });
    res.send(found.buffer);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
}

// ── The PDF ──────────────────────────────────────────────────────────────────
//
// Built through the same branded document builder the quotes and invoices use,
// so it arrives looking like everything else the customer has had. Labour and
// materials become one table with a heading row for each, since that is what
// the builder draws and what an invoice looks like.
async function renderPdf(report) {
  const theme = report._theme || await getDefaultTheme();
  const items = [];

  // The pictures themselves, which the report body deliberately does not
  // carry. One that will not read is left out rather than losing the document.
  const photoPages = [];
  for (const ph of report.photos || []) {
    try {
      const found = await readPhoto(report.job.id, ph.id);
      if (found) photoPages.push({ buffer: found.buffer, caption: ph.caption });
    } catch { /* a photo that cannot be read is not worth a failed download */ }
  }

  const fmtDate = d => (d
    ? new Date(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })
    : '');
  const fmtTime = t => (t
    ? new Date(t).toLocaleTimeString('en-NZ', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '')
    : null);

  if (report.labour.length) {
    items.push({ description: 'LABOUR', quantity: '', unit_price: 0, _heading: true });
    for (const l of report.labour) {
      const span = fmtTime(l.start_time) && fmtTime(l.end_time)
        ? `${fmtTime(l.start_time)}–${fmtTime(l.end_time)}`
        : 'hours logged';
      // A fixed travel charge is one trip at the fixed price; the hours it took
      // go in the description so they are still on the page.
      items.push(l.rate_basis === 'fixed'
        ? {
            description: `${l.user_name} · ${fmtDate(l.date)} · ${span} · ${l.rate_label} (fixed, ${l.hours} h)`,
            quantity: 1,
            unit_price: l.charge_cents,
          }
        : {
            description: `${l.user_name} · ${fmtDate(l.date)} · ${span} · ${l.rate_label}`,
            quantity: l.hours,
            unit_price: Math.round(l.rate * 100),
          });
    }
  }

  if (report.materials.length) {
    items.push({ description: 'MATERIALS', quantity: '', unit_price: 0, _heading: true });
    for (const m of report.materials) {
      items.push({
        description: m.supplier ? `${m.description} (${m.supplier})` : m.description,
        quantity: m.quantity,
        unit_price: m.unit_price_cents,
      });
    }
  }

  return buildPDF({
    type: 'Service Report',
    // The badge the invoice layout draws: this is a live document, and saying
    // so on the page is better than leaving a blank box or a stale status.
    status: 'live',
    number: report.job.number || 'Service Report',
    customer: {
      name: report.customer.name, company: report.customer.company,
      email: report.customer.email, phone: report.customer.phone,
      address: report.job.address,
    },
    jobNumber: report.job.number || '', jobAddress: report.job.address,
    items,
    subtotal: report.totals.subtotal_cents,
    gst: report.totals.gst_cents,
    total: report.totals.total_cents,
    notes: report.job.scope ? `SCOPE OF WORKS\n${scopeToText(report.job.scope)}` : '',
    paymentTerms: theme.paymentTerms || '',
    terms: '',
    issuedAt: report.generated_at,
    theme,
    photoPages,
    photoPagesTitle: 'Photos from site',
  });
}

function pdfFilename(report) {
  return `service-report-${(report.job.number || 'job').toLowerCase()}.pdf`;
}

async function downloadPdf(req, res) {
  try {
    const report = await buildReport(req.params.id);
    if (!report) return res.status(404).json({ error: 'Job not found' });
    const pdf = await renderPdf(report);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${pdfFilename(report)}"`,
    });
    res.send(pdf);
  } catch (err) { console.error(err); res.status(500).json({ error: 'PDF generation failed' }); }
}

async function publicPdf(req, res) {
  try {
    const { rows: [j] } = await pool.query(
      'SELECT id FROM jobs WHERE service_report_token = $1', [req.params.token]);
    if (!j) return res.status(404).json({ error: 'This report is no longer available' });
    const report = await buildReport(j.id);
    const pdf = await renderPdf(report);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${pdfFilename(report)}"`,
    });
    res.send(pdf);
  } catch (err) { console.error(err); res.status(500).json({ error: 'PDF generation failed' }); }
}

module.exports = {
  get, share, unshare, setMarkup, setPersonRates, setRates, downloadPdf, publicGet, publicPdf,
  photo, publicPhoto,
  buildReport, buildMargin, listPostInstallPhotos, readPhoto, DEFAULT_MARKUP_PCT,
};
