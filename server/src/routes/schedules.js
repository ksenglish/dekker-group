const express = require('express');
const router = express.Router();
const c = require('../controllers/scheduleController');
const { authenticate, requireRole, recycles } = require('../middleware/auth');

router.use(authenticate);

router.get('/', c.list);
router.post('/', requireRole('admin', 'office'), c.create);
router.put('/:id', requireRole('admin', 'office'), c.update);
// Deleted bookings go to the recycle bin; taking a person off a booking in
// the re-assign window (?reassign=1) is a change of who's going, and doesn't.
router.delete('/:id', requireRole('admin'),
  (req, res, next) => (req.query.reassign === '1' ? next() : recycles(req, res, next)),
  c.remove);

// Quick reschedule a job's due_date via drag
router.patch('/jobs/:jobId/reschedule', requireRole('admin', 'office'), c.reschedule);

module.exports = router;
