// Stripe's webhook (services/stripePayments.js). Mounted in index.js with the
// raw body, ahead of the JSON parser: the signature is over the exact bytes.
const express = require('express');
const cards = require('../services/stripePayments');

const router = express.Router();

router.post('/webhook', async (req, res) => {
  const { webhook } = cards.keys();
  if (!webhook) return res.status(503).json({ error: 'Card payments are not connected' });
  if (!cards.verifySignature(req.body, req.get('stripe-signature'), webhook)) {
    return res.status(400).json({ error: 'Bad signature' });
  }
  let event;
  try { event = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body)); } catch {
    return res.status(400).json({ error: 'Not JSON' });
  }
  try {
    const result = await cards.handleEvent(event);
    res.json({ received: true, ...result });
  } catch (err) {
    // A 500 makes Stripe try again later, which is what's wanted when the
    // database had a moment: the payment is recorded once either way.
    console.error('[stripe] webhook failed:', err.message);
    res.status(500).json({ error: 'Could not record that' });
  }
});

module.exports = router;
