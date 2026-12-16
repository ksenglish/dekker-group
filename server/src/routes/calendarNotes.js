const express = require('express');
const router = express.Router();
const c = require('../controllers/calendarNoteController');
const { authenticate, requireRole, requireSuperAdmin } = require('../middleware/auth');

router.use(authenticate);

router.get('/', c.list);
router.post('/', requireRole('admin', 'office'), c.create);
router.put('/:id', requireRole('admin', 'office'), c.update);
// Taking one day out of a repeating note deletes that day's note.
router.post('/:id/exclude', requireSuperAdmin, c.excludeOccurrence);
// Edits one day of a repeating note, leaving the rest of the series alone.
router.put('/:id/occurrence', requireRole('admin', 'office'), c.updateOccurrence);
router.delete('/:id', requireSuperAdmin, c.remove);

module.exports = router;
