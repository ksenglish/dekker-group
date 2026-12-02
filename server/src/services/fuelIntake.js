// A fuel receipt turning into a filed document and a figure in a report.
//
// The receipt is read by fuelReceipt.js, which knows nothing about the
// database. This part puts it away: a folder named for the team member, the
// PDF filed into it the way every other document is filed, the line marked as
// consumed so it is not left looking like stock nobody put away, and the
// litres recorded so the report has something to add up.
//
// The whole thing is one transaction. A receipt that produced a folder and a
// scan but no purchase would be a PDF sitting in somebody's folder that no
// report can see, which is the exact problem this is meant to solve.
const pool = require('../db/pool');
const fileStore = require('./fileStore');
const { extractText } = require('./pdfText');
const { parseFuelReceipt, lineItemsFor, foldName } = require('./fuelReceipt');

// Where fuel receipts live. A folder already called this is used as it is,
// whatever case it was typed in; otherwise it is made.
const ROOT_FOLDER = 'Fuel';

// A fill with no name on it, which is what the Gull app prints: the same
// receipt with the Team, the Member and the mobile left off. It is held under
// one reserved member rather than against nobody, so the fills add up, the
// PDFs have somewhere to live, and saying who it is is the same one-off
// answer as a card in the wrong name — and applies to the ones already here.
const APP_MEMBER = { key: 'gull-app', name: 'Gull app' };

// A parsed receipt with somebody's name against it, whether or not the
// receipt carried one.
const withMember = fuel => (fuel.memberKey ? fuel : {
  ...fuel, memberKey: APP_MEMBER.key, member: APP_MEMBER.name,
});

// The business's own clock. Everything on a fuel receipt is a wall-clock time
// with no offset printed on it, and the server runs in UTC — so a Friday
// evening fill has to be anchored here or it lands on the Saturday and in the
// following week's figures.
const ZONE = process.env.BUSINESS_TIMEZONE || 'Pacific/Auckland';

// The last digits of a phone number, which is the part that identifies it. A
// mobile written 022 534 0730, +64 22 534 0730 or 0225340730 is one number.
const phoneKey = s => {
  const digits = String(s || '').replace(/\D+/g, '');
  return digits.length >= 8 ? digits.slice(-8) : null;
};

// What a member's folder is called: the person, where somebody has said who
// the member is, and otherwise the name the receipt printed. A card issued to
// "H Te Rangi" and the Gull app's receipts with no name on them both belong
// in a folder with a person's name on it once that person is known.
async function folderName(member, client) {
  if (!member?.user_id) return member?.display_name || null;
  const { rows: [user] } = await client.query(
    'SELECT name FROM users WHERE id = $1', [member.user_id]);
  return (user?.name || '').trim() || member.display_name;
}

// The Fuel folder, then the member's own folder inside it.
//
// Folder names are unique among siblings, so this is a find-or-create rather
// than an insert that might collide: two receipts for the same member
// arriving in the same minute must not make two folders or fail one of them.
async function folderFor(member, client) {
  const memberName = typeof member === 'string' ? member : await folderName(member, client);
  if (!memberName) return null;

  const { rows: [root] } = await client.query(
    `SELECT id FROM cost_folders WHERE parent_id IS NULL AND LOWER(name) = LOWER($1)`,
    [ROOT_FOLDER]);
  let rootId = root?.id;
  if (!rootId) {
    const { rows: [made] } = await client.query(
      `INSERT INTO cost_folders (name, parent_id) VALUES ($1, NULL)
       ON CONFLICT DO NOTHING RETURNING id`, [ROOT_FOLDER]);
    rootId = made?.id || (await client.query(
      `SELECT id FROM cost_folders WHERE parent_id IS NULL AND LOWER(name) = LOWER($1)`,
      [ROOT_FOLDER])).rows[0]?.id;
  }
  if (!rootId) return null;

  const { rows: [mine] } = await client.query(
    `SELECT id FROM cost_folders WHERE parent_id = $1 AND LOWER(name) = LOWER($2)`,
    [rootId, memberName]);
  if (mine) return mine.id;

  const { rows: [made] } = await client.query(
    `INSERT INTO cost_folders (name, parent_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING RETURNING id`, [memberName, rootId]);
  if (made) return made.id;
  const { rows: [raced] } = await client.query(
    `SELECT id FROM cost_folders WHERE parent_id = $1 AND LOWER(name) = LOWER($2)`,
    [rootId, memberName]);
  return raced?.id || null;
}

// Which person on the Users page this member is.
//
// The name first, because that is what the receipt is about. The mobile
// second, because a card issued to "J Cadle" or "Jesse C" will not match a
// name and the number on the receipt is the same number on the Users page.
// Neither matching is required: a member nobody recognises is still recorded
// and still counted, under the name Gull printed.
async function matchUser({ memberKey, mobile }, client) {
  const { rows: byName } = await client.query(
    `SELECT id FROM users
      WHERE REGEXP_REPLACE(LOWER(name), '[^a-z0-9]', '', 'g') = $1
      ORDER BY is_active DESC, created_at
      LIMIT 1`,
    [memberKey]);
  if (byName[0]) return byName[0].id;

  const phone = phoneKey(mobile);
  if (!phone) return null;
  const { rows: byPhone } = await client.query(
    `SELECT id FROM users
      WHERE mobile IS NOT NULL
        AND RIGHT(REGEXP_REPLACE(mobile, '[^0-9]', '', 'g'), 8) = $1
      ORDER BY is_active DESC, created_at
      LIMIT 1`,
    [phone]);
  return byPhone[0]?.id || null;
}

// The member, remembered. Returns the row as it now stands.
async function memberRow({ memberKey, member, mobile }, client) {
  const { rows: [existing] } = await client.query(
    'SELECT * FROM fuel_members WHERE member_key = $1', [memberKey]);
  if (existing) {
    // A member already pointed at a person stays pointed there: somebody may
    // have corrected it by hand, and matching afresh would undo that every
    // time they filled up.
    const userId = existing.user_id || await matchUser({ memberKey, mobile }, client);
    const { rows: [updated] } = await client.query(
      `UPDATE fuel_members
          SET last_seen = NOW(), user_id = COALESCE(user_id, $2), display_name = $3
        WHERE member_key = $1
        RETURNING *`,
      [memberKey, userId, existing.display_name || member]);
    return updated;
  }

  const userId = await matchUser({ memberKey, mobile }, client);
  const { rows: [made] } = await client.query(
    `INSERT INTO fuel_members (member_key, display_name, user_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (member_key) DO UPDATE SET last_seen = NOW()
     RETURNING *`,
    [memberKey, member, userId]);
  return made;
}

// The same transaction arriving again, re-rendered or forwarded, or sitting
// in PDF Check as well as in somebody's folder. Asked inside the transaction
// so two copies racing cannot both get through.
async function findDuplicate(fuel, client) {
  if (!fuel.reference) return null;
  const { rows: [seen] } = await client.query(
    `SELECT p.id, p.scan_id, p.member_name
       FROM fuel_purchases p
      WHERE LOWER(p.reference) = LOWER($1)
        AND p.purchased_at = $2::timestamp AT TIME ZONE $3`,
    [fuel.reference, fuel.purchasedAt, ZONE]);
  return seen || null;
}

// The fill itself, against a scan that already exists: the line marked as
// burnt, the litres recorded, and the member's folder remembered.
async function finishFill({ fuel, member, folderId, scanId, items }, client) {
  // Burnt, not put away. Without this the receipt would sit in the
  // unaccounted list for ever, asking somebody to say which van the fuel
  // went into — and the answer is that it went into the engine.
  await client.query(
    `INSERT INTO scan_line_placements
       (scan_id, line_index, description, quantity, destination, note)
     VALUES ($1, 0, $2, 1, 'not_stock', 'Fuel, used when it was bought')
     ON CONFLICT (scan_id, line_index) DO NOTHING`,
    [scanId, items[0].description]
  );

  const { rows: [purchase] } = await client.query(
    `INSERT INTO fuel_purchases
       (scan_id, user_id, member_name, member_key, mobile, purchased_at,
        site, grade, litres, fuel_cents, total_cents, gst_cents,
        price_per_litre_tenths, card_last4, reference, supplier)
     VALUES ($1,$2,$3,$4,$5,$6::timestamp AT TIME ZONE $17,
             $7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING id, purchased_at, litres, total_cents`,
    [
      scanId, member.user_id, member.display_name, fuel.memberKey, fuel.mobile,
      fuel.purchasedAt, fuel.site, fuel.grade, fuel.litres,
      fuel.fuelCents, fuel.totalCents, fuel.gstCents, fuel.pricePerLitreTenths,
      fuel.cardLast4, fuel.reference, fuel.supplier, ZONE,
    ]
  );

  if (folderId) {
    await client.query('UPDATE fuel_members SET folder_id = $1 WHERE member_key = $2',
      [folderId, fuel.memberKey]);
  }
  return purchase;
}

// Read a receipt and put it away.
//
// Returns { fuel: false } for anything this cannot read, which is the signal
// to the caller to carry on and hand the document to the model as before.
// Never guesses: see fuelReceipt.js.
async function recordReceipt({ text, dataUrl, mimeType, filename }) {
  const parsed = parseFuelReceipt(text);
  if (!parsed) return { fuel: false };
  const fuel = withMember(parsed);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const seen = await findDuplicate(fuel, client);
    if (seen) {
      await client.query('COMMIT');
      return { fuel: true, duplicate: true, purchase_id: seen.id, scan_id: seen.scan_id,
        member: seen.member_name };
    }

    const member = await memberRow(fuel, client);
    const folderId = await folderFor(member, client);

    const stored = dataUrl
      ? await fileStore.storeDataUrl({
        prefix: 'cost-scans/fuel',
        filename: filename || `${fuel.reference || 'fuel'}.pdf`,
        dataUrl,
      }).catch(() => null)
      : null;

    const items = lineItemsFor(fuel);

    // Filed on arrival, not left in PDF Check. There is nothing for anybody to
    // decide: the folder is named for the person on the receipt, and the lines
    // are a tank of fuel that has already been burnt.
    const { rows: [scan] } = await client.query(
      `INSERT INTO job_cost_scans
         (document_base64, mime_type, storage_key, size_bytes,
          supplier, supplier_gst_number, invoice_number, invoice_date,
          parsed_items, document_type, gst_treatment, cost_kind,
          status, folder_id, filed_automatically, filed_at, filed_because,
          placement_required, fuel_checked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,($8::timestamp AT TIME ZONE $12)::date,
               $9,'invoice','inclusive','material',
               'filed',$10,true,NOW(),$11,false,NOW())
       RETURNING id, folder_id, invoice_date`,
      [
        // In the bucket where there is one, and in the row where there is not,
        // the way every other document in this table is held.
        stored ? null : (dataUrl || null),
        mimeType || 'application/pdf',
        stored?.key || null, stored?.size || null,
        fuel.supplier, fuel.supplierGstNumber || null,
        fuel.reference || null, fuel.purchasedAt,
        JSON.stringify(items),
        folderId,
        `A fuel receipt for ${member.display_name}`,
        ZONE,
      ]
    );

    const purchase = await finishFill(
      { fuel, member, folderId, scanId: scan.id, items }, client);

    await client.query('COMMIT');
    return {
      fuel: true,
      duplicate: false,
      purchase_id: purchase.id,
      scan_id: scan.id,
      folder_id: folderId,
      member: member.display_name,
      matched_user: !!member.user_id,
      litres: fuel.litres,
      total_cents: fuel.totalCents,
      purchased_at: purchase.purchased_at,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ── Receipts that were already here ──────────────────────────────────────────

// A document already in the app, read again as a fuel receipt.
//
// Every Gull receipt that arrived before this existed went to the model, was
// found to have no job number on it, and was dropped into PDF Check. The PDF
// still says who bought the fuel and how much of it, so it can be read now —
// and read exactly, which the figures the model left behind are not.
//
// The scan stays the scan it is: same row, same PDF, same id, so anything
// already pointing at it still does. What changes is that it is understood.
async function adoptScan({ scanId, text }) {
  const parsed = parseFuelReceipt(text);
  if (!parsed) return { fuel: false };
  const fuel = withMember(parsed);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: [scan] } = await client.query(
      `SELECT id, status, job_id FROM job_cost_scans WHERE id = $1 FOR UPDATE`, [scanId]);
    if (!scan) { await client.query('COMMIT'); return { fuel: false, missing: true }; }

    // Already counted, by this or by an earlier pass.
    const { rows: [mine] } = await client.query(
      'SELECT id FROM fuel_purchases WHERE scan_id = $1', [scanId]);
    if (mine) { await client.query('COMMIT'); return { fuel: true, already: true }; }

    // Somebody has put this on a job. That was a decision, and undoing it
    // quietly would be worse than leaving a receipt out of the report.
    if (scan.job_id || scan.status === 'matched') {
      await client.query('COMMIT');
      return { fuel: true, on_job: true };
    }

    // The same fill already recorded off another copy of the receipt.
    const seen = await findDuplicate(fuel, client);
    if (seen && seen.scan_id !== scanId) {
      await client.query('COMMIT');
      return { fuel: true, duplicate: true, purchase_id: seen.id, member: seen.member_name };
    }

    // A line of this document has already become stock or a job cost. The
    // lines are about to be rewritten, and a placement whose position no
    // longer means what it meant is worse than an uncounted fill.
    const { rows: [effect] } = await client.query(
      `SELECT 1 AS yes FROM scan_line_placements
        WHERE scan_id = $1 AND (product_id IS NOT NULL OR job_cost_id IS NOT NULL)
        LIMIT 1`, [scanId]);
    if (effect) { await client.query('COMMIT'); return { fuel: true, placed: true }; }

    const member = await memberRow(fuel, client);
    const folderId = await folderFor(member, client);
    const items = lineItemsFor(fuel);

    // What the model made of this document is replaced by what the receipt
    // says. Not a tidy-up: the model's reading of the one in front of me had
    // the total five cents out and no litres at all, and litres are the whole
    // report. The placements go with it, because they were positions in a
    // list that is about to be a different list.
    await client.query('DELETE FROM scan_line_placements WHERE scan_id = $1', [scanId]);
    await client.query(
      `UPDATE job_cost_scans
          SET supplier = $2, supplier_gst_number = COALESCE($3, supplier_gst_number),
              invoice_number = $4, invoice_date = ($5::timestamp AT TIME ZONE $9)::date,
              parsed_items = $6, document_type = 'invoice', gst_treatment = 'inclusive',
              cost_kind = 'material', status = 'filed', folder_id = $7,
              filed_automatically = true, filed_at = COALESCE(filed_at, NOW()),
              filed_because = $8, placement_required = false, fuel_checked_at = NOW()
        WHERE id = $1`,
      [
        scanId, fuel.supplier, fuel.supplierGstNumber || null,
        fuel.reference || null, fuel.purchasedAt, JSON.stringify(items),
        folderId, `A fuel receipt for ${member.display_name}`, ZONE,
      ]
    );

    const purchase = await finishFill(
      { fuel, member, folderId, scanId, items }, client);

    await client.query('COMMIT');
    return {
      fuel: true,
      recorded: true,
      purchase_id: purchase.id,
      scan_id: scanId,
      folder_id: folderId,
      member: member.display_name,
      matched_user: !!member.user_id,
      litres: fuel.litres,
      total_cents: fuel.totalCents,
      purchased_at: purchase.purchased_at,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Go back through the documents already here and find the fuel in them.
//
// Opening a PDF is free and reading it is free, but there may be a year of
// them, so this works through a batch at a time and says how many are left.
// Every document it opens is marked as looked at, whether or not it turned
// out to be fuel — a second run is then only about what has arrived since,
// and pressing the button twice costs nothing.
async function rescanExisting({ limit = 120, deadlineMs = 25000 } = {}) {
  const started = Date.now();
  const { rows: candidates } = await pool.query(
    `SELECT s.id, s.storage_key, s.document_base64
       FROM job_cost_scans s
      WHERE s.fuel_checked_at IS NULL
        AND s.job_id IS NULL
        AND s.status IN ('unmatched', 'filed')
        AND (s.storage_key IS NOT NULL OR s.document_base64 IS NOT NULL)
      ORDER BY COALESCE(s.supplier ILIKE '%gull%', false) DESC, s.created_at DESC
      LIMIT $1`,
    [Math.min(500, Math.max(1, limit))]
  );

  const out = { examined: 0, recorded: 0, duplicates: 0, left_alone: 0, not_fuel: 0, fills: [] };

  for (const row of candidates) {
    if (Date.now() - started > deadlineMs) break;
    out.examined++;
    let result = { fuel: false };
    try {
      const buf = await fileStore.readBytes({ key: row.storage_key, inline: row.document_base64 });
      const text = buf ? extractText(buf) : '';
      // Cheap gate before the parser: a document with no mention of Gull in
      // it is not one of these, and most of them are not.
      if (text && /gull/i.test(text)) result = await adoptScan({ scanId: row.id, text });
    } catch (err) {
      console.error('[fuel] rescan skipped a document:', err.message);
    }

    if (result.recorded) {
      out.recorded++;
      out.fills.push({ member: result.member, litres: result.litres,
        total_cents: result.total_cents, purchased_at: result.purchased_at });
    } else if (result.duplicate || result.already) out.duplicates++;
    else if (result.on_job || result.placed) out.left_alone++;
    else out.not_fuel++;

    await pool.query(
      'UPDATE job_cost_scans SET fuel_checked_at = NOW() WHERE id = $1', [row.id]);
  }

  const { rows: [{ count }] } = await pool.query(
    `SELECT COUNT(*)::int AS count
       FROM job_cost_scans s
      WHERE s.fuel_checked_at IS NULL
        AND s.job_id IS NULL
        AND s.status IN ('unmatched', 'filed')
        AND (s.storage_key IS NOT NULL OR s.document_base64 IS NOT NULL)`
  );
  out.remaining = count;
  return out;
}

// Pointing a member at a person, and applying it to the fills already
// recorded. Somebody doing this once should not have to go back through three
// months of receipts.
async function linkMember(memberKey, userId, linkedBy) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query(
      `UPDATE fuel_members SET user_id = $2, linked_by = $3 WHERE member_key = $1 RETURNING *`,
      [memberKey, userId || null, linkedBy || null]);
    if (!row) { await client.query('COMMIT'); return null; }

    const { rowCount } = await client.query(
      'UPDATE fuel_purchases SET user_id = $2 WHERE member_key = $1',
      [memberKey, userId || null]);

    // And the folder the receipts are in, because a folder called "Gull app"
    // or "H Te Rangi" is not what anybody is looking for once they have said
    // whose fuel it is. Where that person already has a folder — a second
    // card, or the app as well as a card — the documents join it and the
    // empty one goes, rather than one man having two folders.
    let folderId = row.folder_id;
    const wanted = await folderName(row, client);
    if (wanted && row.folder_id) {
      const { rows: [here] } = await client.query(
        'SELECT id, name, parent_id FROM cost_folders WHERE id = $1', [row.folder_id]);
      if (here && here.name.toLowerCase() !== wanted.toLowerCase()) {
        const { rows: [taken] } = await client.query(
          `SELECT id FROM cost_folders
            WHERE parent_id IS NOT DISTINCT FROM $1 AND LOWER(name) = LOWER($2) AND id <> $3`,
          [here.parent_id, wanted, here.id]);
        if (taken) {
          await client.query(
            'UPDATE job_cost_scans SET folder_id = $1 WHERE folder_id = $2', [taken.id, here.id]);
          const { rows: [kids] } = await client.query(
            `SELECT (SELECT COUNT(*) FROM cost_folders c WHERE c.parent_id = $1)
                  + (SELECT COUNT(*) FROM job_cost_scans s WHERE s.folder_id = $1) AS n`,
            [here.id]);
          if (Number(kids.n) === 0) await client.query('DELETE FROM cost_folders WHERE id = $1', [here.id]);
          folderId = taken.id;
        } else {
          await client.query('UPDATE cost_folders SET name = $2 WHERE id = $1', [here.id, wanted]);
        }
      }
    }
    if (folderId !== row.folder_id) {
      await client.query('UPDATE fuel_members SET folder_id = $1 WHERE member_key = $2',
        [folderId, memberKey]);
      row.folder_id = folderId;
    }

    await client.query('COMMIT');
    return { member: row, purchases_updated: rowCount, folder_id: folderId };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  APP_MEMBER,
  recordReceipt, adoptScan, rescanExisting, linkMember,
  folderFor, matchUser, foldName, ZONE,
};
