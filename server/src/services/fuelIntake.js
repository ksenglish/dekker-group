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
const { parseFuelReceipt, lineItemsFor, foldName } = require('./fuelReceipt');

// Where fuel receipts live. A folder already called this is used as it is,
// whatever case it was typed in; otherwise it is made.
const ROOT_FOLDER = 'Fuel';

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

// The Fuel folder, then the member's own folder inside it.
//
// Folder names are unique among siblings, so this is a find-or-create rather
// than an insert that might collide: two receipts for the same member
// arriving in the same minute must not make two folders or fail one of them.
async function folderFor(memberName, client) {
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

// Read a receipt and put it away.
//
// Returns { fuel: false } for anything this cannot read, which is the signal
// to the caller to carry on and hand the document to the model as before.
// Never guesses: see fuelReceipt.js.
async function recordReceipt({ text, dataUrl, mimeType, filename }) {
  const fuel = parseFuelReceipt(text);
  if (!fuel) return { fuel: false };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // The same transaction arriving again, re-rendered or forwarded. Asked
    // inside the transaction so two copies racing cannot both get through.
    if (fuel.reference) {
      const { rows: [seen] } = await client.query(
        `SELECT p.id, p.scan_id, p.member_name
           FROM fuel_purchases p
          WHERE LOWER(p.reference) = LOWER($1)
            AND p.purchased_at = $2::timestamp AT TIME ZONE $3`,
        [fuel.reference, fuel.purchasedAt, ZONE]);
      if (seen) {
        await client.query('COMMIT');
        return { fuel: true, duplicate: true, purchase_id: seen.id, scan_id: seen.scan_id,
          member: seen.member_name };
      }
    }

    const member = await memberRow(fuel, client);
    const folderId = await folderFor(member.display_name, client);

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
          placement_required)
       VALUES ($1,$2,$3,$4,$5,$6,$7,($8::timestamp AT TIME ZONE $12)::date,
               $9,'invoice','inclusive','material',
               'filed',$10,true,NOW(),$11,false)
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

    // Burnt, not put away. Without this the receipt would sit in the
    // unaccounted list for ever, asking somebody to say which van the fuel
    // went into — and the answer is that it went into the engine.
    await client.query(
      `INSERT INTO scan_line_placements
         (scan_id, line_index, description, quantity, destination, note)
       VALUES ($1, 0, $2, 1, 'not_stock', 'Fuel, used when it was bought')
       ON CONFLICT (scan_id, line_index) DO NOTHING`,
      [scan.id, items[0].description]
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
        scan.id, member.user_id, member.display_name, fuel.memberKey, fuel.mobile,
        fuel.purchasedAt, fuel.site, fuel.grade, fuel.litres,
        fuel.fuelCents, fuel.totalCents, fuel.gstCents, fuel.pricePerLitreTenths,
        fuel.cardLast4, fuel.reference, fuel.supplier, ZONE,
      ]
    );

    if (folderId) {
      await client.query('UPDATE fuel_members SET folder_id = $1 WHERE member_key = $2',
        [folderId, fuel.memberKey]);
    }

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

// Pointing a member at a person, and applying it to the fills already
// recorded. Somebody doing this once should not have to go back through three
// months of receipts.
async function linkMember(memberKey, userId, linkedBy) {
  const { rows: [row] } = await pool.query(
    `UPDATE fuel_members SET user_id = $2, linked_by = $3 WHERE member_key = $1 RETURNING *`,
    [memberKey, userId || null, linkedBy || null]);
  if (!row) return null;
  const { rowCount } = await pool.query(
    'UPDATE fuel_purchases SET user_id = $2 WHERE member_key = $1',
    [memberKey, userId || null]);
  return { member: row, purchases_updated: rowCount };
}

module.exports = { recordReceipt, linkMember, folderFor, matchUser, foldName, ZONE };
