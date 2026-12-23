// Xero OAuth2 (Authorization Code / "Web app" flow) + Accounting API client.
// Unlike ArcSite's static bearer token, Xero's refresh_token ROTATES on every
// use — a new one is issued each refresh and the old one is immediately dead.
// Getting that persistence wrong silently loses the connection, so this uses
// Xero's official SDK (xero-node) rather than a hand-rolled fetch wrapper.
const pool = require('../db/pool');
const { XeroClient } = require('xero-node');

// accounting.attachments: the scanned supplier bill goes onto the Xero bill
// with it (services/xeroBills.js). A connection made before it was added
// lacks it until Xero is connected again; bills still go, without the PDF.
const SCOPES = 'accounting.contacts accounting.invoices accounting.payments accounting.settings accounting.attachments offline_access'.split(' ');
const REFRESH_MARGIN_MS = 2 * 60 * 1000; // refresh if less than 2 minutes of life left

function baseConfig(extra = {}) {
  return {
    clientId: process.env.XERO_CLIENT_ID,
    clientSecret: process.env.XERO_CLIENT_SECRET,
    redirectUris: [process.env.XERO_REDIRECT_URI],
    scopes: SCOPES,
    ...extra,
  };
}

async function getXeroConnection() {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key='xero_connection'`);
  return rows[0]?.value || null;
}

// Merged in the database, in one statement, rather than read here and
// written back: saving the default account code while a token refresh is
// under way must not put the old, now dead, refresh token back.
async function saveXeroConnection(partial, db = pool) {
  const { rows: [row] } = await db.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ('xero_connection', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = NOW()
     RETURNING value`,
    [JSON.stringify(partial)]
  );
  return row.value;
}

async function clearXeroConnection() {
  await pool.query(`DELETE FROM settings WHERE key='xero_connection'`);
}

async function buildAuthorizeUrl(state) {
  const client = new XeroClient(baseConfig({ state }));
  await client.initialize();
  return client.buildConsentUrl();
}

// Exchange the ?code on Xero's redirect for a token set, resolve the
// connected organisation (tenant), and persist the connection.
// `expectedState` must be the same value passed to buildAuthorizeUrl() for
// this round trip — the SDK's underlying openid-client verifies the
// callback's `state` param against it and throws on mismatch, which is our
// CSRF protection (callbackUrl only needs its query string intact, it
// doesn't need to be a fully reconstructed public URL).
async function completeConnection(callbackUrl, expectedState, connectedBy) {
  const client = new XeroClient(baseConfig({ state: expectedState }));
  await client.initialize();
  const tokenSet = await client.apiCallback(callbackUrl);
  client.setTokenSet(tokenSet);

  const tenants = await client.updateTenants(false);
  if (!tenants.length) throw new Error('No Xero organisation was authorised');
  if (tenants.length > 1) console.warn(`Xero: ${tenants.length} organisations connected — using the first (${tenants[0].tenantName})`);
  const tenant = tenants[0];

  return saveXeroConnection({
    connectionId: tenant.id,
    tenantId: tenant.tenantId,
    tenantName: tenant.tenantName,
    accessToken: tokenSet.access_token,
    refreshToken: tokenSet.refresh_token,
    expiresAt: Date.now() + tokenSet.expires_in * 1000,
    connectedAt: new Date().toISOString(),
    connectedBy: connectedBy || null,
  });
}

// Xero's refresh token works once: refreshing hands back a new one and the
// old one is dead. Two refreshes at the same moment (two pushes, a push and a
// webhook) would each spend the same token, and the loser would leave the app
// holding a dead one: the connection silently gone until somebody reconnects.
// So a refresh happens one at a time, in this process (a shared promise) and
// across processes (a database lock), and whoever gets the lock second finds
// the fresh token already saved and uses that.
let refreshing = null;

async function refreshTokens() {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('xero_token_refresh'))`);
    const { rows: [row] } = await db.query(`SELECT value FROM settings WHERE key='xero_connection'`);
    const conn = row?.value;
    if (!conn) throw new Error('Xero is not connected');
    if (conn.expiresAt && conn.expiresAt >= Date.now() + REFRESH_MARGIN_MS) {
      await db.query('COMMIT');
      return conn; // refreshed by somebody else while this waited
    }
    const client = new XeroClient(baseConfig());
    await client.initialize();
    client.setTokenSet({
      access_token: conn.accessToken,
      refresh_token: conn.refreshToken,
      expires_at: Math.floor((conn.expiresAt || 0) / 1000),
    });
    let refreshed;
    try {
      refreshed = await client.refreshToken();
    } catch (err) {
      const message = String(err?.message || err);
      throw new Error(/invalid_grant/i.test(message)
        ? 'The Xero connection has expired. Reconnect Xero in Settings → Integrations.'
        : `Could not refresh the Xero connection: ${message}`, { cause: err });
    }
    const updated = await saveXeroConnection({
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token,
      expiresAt: Date.now() + refreshed.expires_in * 1000,
    }, db);
    await db.query('COMMIT');
    return updated;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

// Returns { client, tenantId } with a guaranteed-fresh access token,
// refreshing (and persisting the rotated refresh_token) first if needed.
// Every Xero API call in this app must go through this helper.
async function getAuthenticatedClient() {
  let conn = await getXeroConnection();
  if (!conn) throw new Error('Xero is not connected');

  if (!conn.expiresAt || conn.expiresAt < Date.now() + REFRESH_MARGIN_MS) {
    if (!refreshing) refreshing = refreshTokens().finally(() => { refreshing = null; });
    conn = await refreshing;
  }

  const client = new XeroClient(baseConfig());
  await client.initialize();
  client.setTokenSet({
    access_token: conn.accessToken,
    refresh_token: conn.refreshToken,
    expires_at: Math.floor(conn.expiresAt / 1000),
  });
  return { client, tenantId: conn.tenantId };
}

// A date from the Xero SDK as YYYY-MM-DD. The SDK turns Xero's "/Date(…)/"
// strings into Date objects on the way in, but not every field and not every
// version, so all three shapes are accepted here.
function xeroDate(value) {
  if (!value) return null;
  if (value instanceof Date) return isNaN(value) ? null : value.toISOString().slice(0, 10);
  const text = String(value);
  const ms = /\/Date\((-?\d+)/.exec(text);
  if (ms) return new Date(Number(ms[1])).toISOString().slice(0, 10);
  const d = new Date(text);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

async function createOrUpdateInvoice(invoiceBody, existingXeroInvoiceId) {
  const { client, tenantId } = await getAuthenticatedClient();
  const payload = { invoices: [invoiceBody] };
  const res = existingXeroInvoiceId
    ? await client.accountingApi.updateInvoice(tenantId, existingXeroInvoiceId, payload)
    : await client.accountingApi.createInvoices(tenantId, payload);
  return res.body.invoices[0];
}

// Deletes a draft (or awaiting-approval) invoice in Xero. Xero only allows
// that while it is unapproved; an approved one has to be voided in Xero.
async function deleteDraftInvoice(xeroInvoiceId) {
  const { client, tenantId } = await getAuthenticatedClient();
  const res = await client.accountingApi.updateInvoice(tenantId, xeroInvoiceId,
    { invoices: [{ invoiceID: xeroInvoiceId, status: 'DELETED' }] });
  return res.body.invoices[0];
}

async function getInvoice(xeroInvoiceId) {
  const { client, tenantId } = await getAuthenticatedClient();
  const res = await client.accountingApi.getInvoice(tenantId, xeroInvoiceId);
  return res.body.invoices[0];
}

const escapeForWhere = v => String(v).replace(/"/g, '\\"');

// Search Xero for an existing contact by email then name; create one if
// neither matches. Recommend future callers persist the returned ContactID
// onto customers.xero_contact_id so repeat pushes skip this search entirely.
async function findOrCreateContact(customer) {
  const { client, tenantId } = await getAuthenticatedClient();

  if (customer.email) {
    const res = await client.accountingApi.getContacts(tenantId, undefined, `EmailAddress=="${escapeForWhere(customer.email)}"`);
    if (res.body.contacts?.length) return res.body.contacts[0];
  }
  if (customer.name) {
    const res = await client.accountingApi.getContacts(tenantId, undefined, `Name=="${escapeForWhere(customer.name)}"`);
    if (res.body.contacts?.length) return res.body.contacts[0];
  }

  const created = await client.accountingApi.createContacts(tenantId, {
    contacts: [{
      name: customer.name,
      emailAddress: customer.email || undefined,
      phones: customer.phone ? [{ phoneType: 'DEFAULT', phoneNumber: customer.phone }] : undefined,
      addresses: customer.address_street ? [{
        addressType: 'STREET',
        addressLine1: customer.address_street,
        city: customer.address_city,
        region: customer.address_region,
        postalCode: customer.address_postcode,
      }] : undefined,
    }],
  });
  return created.body.contacts[0];
}

// ── Supplier bills (services/xeroBills.js) ──────────────────────────────────

// A supplier's contact: by its GST number, then its name; made if neither.
async function findOrCreateSupplierContact({ name, gstNumber }) {
  const { client, tenantId } = await getAuthenticatedClient();
  if (gstNumber) {
    const res = await client.accountingApi.getContacts(tenantId, undefined, `TaxNumber=="${escapeForWhere(gstNumber)}"`);
    if (res.body.contacts?.length) return res.body.contacts[0];
  }
  const res = await client.accountingApi.getContacts(tenantId, undefined, `Name=="${escapeForWhere(name)}"`);
  if (res.body.contacts?.length) return res.body.contacts[0];
  const created = await client.accountingApi.createContacts(tenantId, {
    contacts: [{ name, taxNumber: gstNumber || undefined, isSupplier: true }],
  });
  return created.body.contacts[0];
}

// Bills (ACCPAY) or supplier credit notes (ACCPAYCREDIT) a contact already
// has under a number: the ones entered in Xero by hand before this existed.
async function findSupplierDocuments({ kind, contactId, number }) {
  const { client, tenantId } = await getAuthenticatedClient();
  if (kind === 'credit_note') {
    const res = await client.accountingApi.getCreditNotes(tenantId, undefined,
      `Type=="ACCPAYCREDIT" AND Contact.ContactID==Guid("${escapeForWhere(contactId)}") AND CreditNoteNumber=="${escapeForWhere(number)}"`);
    return (res.body.creditNotes || []).map(c => ({ id: c.creditNoteID, number: c.creditNoteNumber, status: c.status }));
  }
  const res = await client.accountingApi.getInvoices(tenantId, undefined,
    `Type=="ACCPAY" AND InvoiceNumber=="${escapeForWhere(number)}"`, undefined, undefined, undefined, [contactId]);
  return (res.body.invoices || []).map(i => ({ id: i.invoiceID, number: i.invoiceNumber, status: i.status }));
}

async function getSupplierDocument(kind, id) {
  const { client, tenantId } = await getAuthenticatedClient();
  if (kind === 'credit_note') {
    const c = (await client.accountingApi.getCreditNote(tenantId, id)).body.creditNotes[0];
    return c && { id: c.creditNoteID, status: c.status, total: c.total };
  }
  const i = (await client.accountingApi.getInvoice(tenantId, id)).body.invoices[0];
  return i && { id: i.invoiceID, status: i.status, total: i.total };
}

async function saveSupplierDocument(kind, body, existingId) {
  const { client, tenantId } = await getAuthenticatedClient();
  if (kind === 'credit_note') {
    const payload = { creditNotes: [body] };
    const res = existingId
      ? await client.accountingApi.updateCreditNote(tenantId, existingId, payload)
      : await client.accountingApi.createCreditNotes(tenantId, payload);
    const c = res.body.creditNotes[0];
    return { id: c.creditNoteID, status: c.status, total: c.total };
  }
  const payload = { invoices: [body] };
  const res = existingId
    ? await client.accountingApi.updateInvoice(tenantId, existingId, payload)
    : await client.accountingApi.createInvoices(tenantId, payload);
  const i = res.body.invoices[0];
  return { id: i.invoiceID, status: i.status, total: i.total };
}

async function attachToSupplierDocument(kind, id, fileName, bytes) {
  const { client, tenantId } = await getAuthenticatedClient();
  if (kind === 'credit_note') return client.accountingApi.createCreditNoteAttachmentByFileName(tenantId, id, fileName, bytes);
  return client.accountingApi.createInvoiceAttachmentByFileName(tenantId, id, fileName, bytes);
}

async function getContact(xeroContactId) {
  const { client, tenantId } = await getAuthenticatedClient();
  const res = await client.accountingApi.getContact(tenantId, xeroContactId);
  return res.body.contacts[0];
}

async function listAccounts() {
  const { client, tenantId } = await getAuthenticatedClient();
  const res = await client.accountingApi.getAccounts(tenantId);
  return res.body.accounts;
}

async function listTaxRates() {
  const { client, tenantId } = await getAuthenticatedClient();
  const res = await client.accountingApi.getTaxRates(tenantId);
  return res.body.taxRates;
}

// Best-effort org-side revoke — a failure here shouldn't block clearing the
// local connection, so callers should still clearXeroConnection() afterward.
async function revokeConnection() {
  const conn = await getXeroConnection();
  if (!conn?.connectionId) return;
  const { client } = await getAuthenticatedClient();
  await client.disconnect(conn.connectionId);
}

module.exports = {
  getXeroConnection, saveXeroConnection, clearXeroConnection,
  buildAuthorizeUrl, completeConnection, getAuthenticatedClient,
  createOrUpdateInvoice, getInvoice, deleteDraftInvoice, xeroDate,
  findOrCreateContact, getContact,
  findOrCreateSupplierContact, findSupplierDocuments, getSupplierDocument,
  saveSupplierDocument, attachToSupplierDocument,
  listAccounts, listTaxRates,
  revokeConnection,
};
