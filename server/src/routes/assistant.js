// The admin assistant's one endpoint. Admin accounts only — the check is here,
// on the server; the menu hiding it from everyone else is only manners.
const express = require('express');
const router = express.Router();
const Anthropic = require('@anthropic-ai/sdk');
const { authenticate, requireRole } = require('../middleware/auth');
const assistant = require('../services/assistant');

router.use(authenticate, requireRole('admin'));

// A whole conversation comes up with every message. Generous, but a cap all the
// same: nobody is meant to paste a novel into it.
const MAX_HISTORY = 200;
const MAX_TEXT = 8000;

// Streams the answer back as server-sent events:
//   text   { delta }          a piece of the reply
//   tool   { name, input }    a lookup it is making
//   notice { message }        something worth telling the admin
//   done   { messages }       the full history, to send back next time
//   error  { error }
router.post('/chat', async (req, res) => {
  const { messages: history = [], text } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Say something first' });
  if (text.length > MAX_TEXT) return res.status(400).json({ error: 'That message is too long' });
  if (!Array.isArray(history) || history.length > MAX_HISTORY) {
    return res.status(400).json({ error: 'This conversation is too long. Start a new one.' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  // compression() holds output back until it has enough to squeeze; flush
  // after every event or the reply arrives in one lump at the end.
  const emit = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (typeof res.flush === 'function') res.flush();
  };

  try {
    const messages = await assistant.chat({ history, text: text.trim(), user: req.user, emit });
    emit('done', { messages });
  } catch (err) {
    let error = 'The assistant could not answer just now.';
    if (err.status === 503) error = err.message;
    else if (err instanceof Anthropic.RateLimitError) error = 'Too many questions at once — try again in a minute.';
    else if (err instanceof Anthropic.BadRequestError) error = 'That conversation could not be continued. Start a new one.';
    else if (err instanceof Anthropic.AuthenticationError) error = 'The server\'s Anthropic API key was refused.';
    console.error('[assistant]', err.status || '', err.message);
    emit('error', { error });
  }
  res.end();
});

module.exports = router;
