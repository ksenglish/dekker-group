// Spend categories and the spend report. Admin only, like Operating Costs:
// this is what the business spends, which is the admin's business.
const express = require('express');
const router = express.Router();
const { authenticate, requireRole } = require('../middleware/auth');
const spend = require('../services/spend');

router.use(authenticate, requireRole('admin'));

const fail = (res, err, what) => {
  if (err.status) return res.status(err.status).json({ error: err.message });
  if (err.code === '22P02') return res.status(400).json({ error: 'That is not a category' });
  console.error(`[spend] ${what}:`, err.message);
  res.status(500).json({ error: 'Server error' });
};

router.get('/categories', async (req, res) => {
  try { res.json(await spend.categories({ includeHidden: req.query.all === '1' })); }
  catch (err) { fail(res, err, 'categories'); }
});

router.post('/categories', async (req, res) => {
  try { res.status(201).json(await spend.addCategory({ name: req.body?.name, parentId: req.body?.parent_id || null })); }
  catch (err) { fail(res, err, 'add category'); }
});

// Rename, hide or bring back. There is no delete: lines already filed under a
// category keep pointing at it, and hiding is what stops it being offered.
router.put('/categories/:id', async (req, res) => {
  try {
    res.json(await spend.updateCategory(req.params.id, {
      name: req.body?.name, isActive: req.body?.is_active,
    }));
  } catch (err) { fail(res, err, 'update category'); }
});

router.get('/report', async (req, res) => {
  try {
    res.json(await spend.report({
      categoryId: req.query.category_id || null, from: req.query.from, to: req.query.to,
    }));
  } catch (err) { fail(res, err, 'report'); }
});

module.exports = router;
