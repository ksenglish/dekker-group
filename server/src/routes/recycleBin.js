// Reports › Recycle bin: what admins have deleted, and putting it back.
// A super admin's.
const express = require('express');
const router = express.Router();
const { authenticate, requireSuperAdmin } = require('../middleware/auth');
const bin = require('../services/recycleBin');

router.use(authenticate, requireSuperAdmin);

router.get('/', async (req, res) => {
  try {
    const includeRestored = req.query.restored !== '0';
    res.json(await bin.list({ includeRestored }));
  } catch (err) {
    console.error('[recycle bin] list failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  try {
    res.json(await bin.detail(req.params.id));
  } catch (err) {
    console.error('[recycle bin] detail failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/:id/restore', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  try {
    const result = await bin.restore(req.params.id, req.user);
    res.json({ message: 'Put back', ...result });
  } catch (err) {
    if (err instanceof bin.RestoreError) return res.status(err.status).json({ error: err.message });
    console.error('[recycle bin] restore failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
