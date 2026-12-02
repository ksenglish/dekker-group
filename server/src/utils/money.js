// What something cost us, and who is allowed to know.
//
// What a job's materials cost, what a tool is worth, what the van is carrying
// at cost: that is the firm's buying, and it is not part of doing the work.
// The crew need to know a job has thirteen downlights on it and that a van has
// four left. They do not need to know what the thirteen cost, and a price
// list of trade costs is the one thing in the app nobody should be able to
// read over somebody's shoulder on a site.
//
// So the money is taken out on the way out of the server rather than hidden on
// the way into a screen. A column left off a page is still in the response
// behind it, where anybody who can open a job can read it — and once it has
// been sent it has been disclosed, whatever the page chose to draw.
//
// Each caller names the fields it carries. A single global list would be
// quicker and wrong: `unit_price` on a product is the price we sell it at and
// `total_cents` on an invoice is money coming in, neither of which is a cost,
// and stripping those would quietly break quoting and invoicing instead.
const { can } = require('./permissions');

// Admin always; anybody else has to be ticked in on the Users page.
function seesCosts(user) {
  return can(user, 'costs');
}

function strip(row, fields) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  for (const field of fields) delete out[field];
  return out;
}

// The rows as they should reach this person: whole for somebody who may see
// what things cost, and with the named fields gone for everybody else.
//
// Gone, not zeroed. A nil cost is a lie that adds up: a page would total it,
// a report would chart it, and somebody would believe the van was worth
// nothing. A missing field is read as "not mine to see" by every caller.
function hideCostsFrom(user, rows, fields) {
  if (seesCosts(user)) return rows;
  return Array.isArray(rows) ? rows.map(r => strip(r, fields)) : strip(rows, fields);
}

// A whole endpoint that is nothing but cost: a supplier's own invoice, what
// the stock is worth. There is nothing left of those with the money taken out,
// so they are refused rather than emptied.
function requireCosts(req, res, next) {
  if (seesCosts(req.user)) return next();
  return res.status(403).json({ error: 'Insufficient permissions' });
}

module.exports = { seesCosts, hideCostsFrom, requireCosts };
