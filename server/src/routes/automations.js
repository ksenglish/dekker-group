// Follow-ups and aftercare (Kyle, 28/12/2026): the switches, the office's
// quote nudges, the cash view, the website gallery and heat pump service plans.
const router = require('express').Router();
const { authenticate, requireRole } = require('../middleware/auth');
const auto = require('../services/automations');
const followUps = require('../services/quoteFollowUps');
const chaser = require('../services/invoiceChaser');
const aftercare = require('../services/aftercare');

router.use(authenticate);

const handle = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[automations route]', req.method, req.path, err.message);
    res.status(500).json({ error: 'Server error' });
  }
};
const office = requireRole('admin', 'office');

// The switches.
router.get('/settings', requireRole('admin'), handle(async () => ({
  ...(await auto.getSettings()), customer_emails: auto.CUSTOMER_EMAILS,
})));
router.put('/settings', requireRole('admin'), handle(async req => ({
  ...(await auto.saveSettings(req.body || {})), customer_emails: auto.CUSTOMER_EMAILS,
})));

// Quote nudges.
router.get('/quote-followups', office, handle(req => followUps.listNudges(String(req.query.status || 'draft'))));
router.put('/quote-followups/:id', office, handle(req => followUps.editNudge(req.params.id, req.body || {})));
router.post('/quote-followups/:id/send', office, handle(req => followUps.sendNudge(req.params.id, req.user.id)));
router.post('/quote-followups/:id/dismiss', office, handle(req => followUps.dismissNudge(req.params.id, req.user.id)));

// Cash.
router.get('/cash', office, handle(() => chaser.cashView()));
router.put('/invoices/:id/chase', office, handle(async req => {
  const r = await chaser.setPaused(req.params.id, req.body?.paused === true);
  if (!r) { const e = new Error('Not found'); e.status = 404; throw e; }
  return r;
}));

// Gallery.
router.get('/gallery', office, handle(req => aftercare.listGallery(String(req.query.status || 'pending'))));
router.post('/gallery/:id/publish', office, handle(req =>
  aftercare.publishGallery(req.params.id, { caption: req.body?.caption, userId: req.user.id })));
router.post('/gallery/:id/hide', office, handle(req => aftercare.hideGallery(req.params.id, req.user.id)));

// Heat pump service plans.
router.get('/service-plans', office, handle(req => aftercare.listPlans(String(req.query.filter || 'open'))));
router.put('/service-plans/:id', office, handle(req => aftercare.updatePlan(req.params.id, req.body || {})));

module.exports = router;
