import { useState, useRef, useEffect } from 'react';
import { API_BASE, getAccessToken, refreshSession } from '../../lib/api';
import styles from './Assistant.module.css';

// Assistant — a chat with Claude for admin accounts. It can look up customers,
// jobs, quotes and invoices, and cannot change anything.
//
// The conversation is kept in this browser tab (sessionStorage), and the server
// is sent the whole of it every turn exactly as it came back. Nothing in it is
// edited here — the reply depends on the history being the one it wrote.

const STORE_KEY = 'dekker.assistant.messages';

const EXAMPLES = [
  'What is the status of the Hulley job?',
  'Find quote 377 and tell me who it is for.',
  'Which invoices do we have for Smith?',
];

const DATE_PREFIX = /^\[Today is [^\]]*\]\n\n/;

// What a person reads, out of what the API keeps: the words, not the lookups
// or the reasoning.
function transcript(messages) {
  const out = [];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n\n');
    if (!text) continue;
    if (m.role === 'user') out.push({ role: 'user', text: text.replace(DATE_PREFIX, '') });
    else if (out.length && out[out.length - 1].role === 'assistant') out[out.length - 1].text += `\n\n${text}`;
    else out.push({ role: 'assistant', text });
  }
  return out;
}

function loadStored() {
  try { return JSON.parse(sessionStorage.getItem(STORE_KEY)) || []; }
  catch { return []; }
}

async function postChat(body, signal) {
  const send = () => fetch(`${API_BASE}/assistant/chat`, {
    method: 'POST',
    credentials: 'include',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getAccessToken()}` },
    body: JSON.stringify(body),
  });
  let res = await send();
  if (res.status === 401) {
    await refreshSession();
    res = await send();
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `The server said ${res.status}`);
  }
  return res;
}

// Reads server-sent events off a fetch body, one { event, data } at a time.
async function* readEvents(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const event = /^event: (.*)$/m.exec(chunk)?.[1];
      const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) };
    }
  }
}

export default function AssistantPage() {
  const [messages, setMessages] = useState(loadStored);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(null); // { question, reply, lookups }
  const [error, setError] = useState('');
  const abortRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => { sessionStorage.setItem(STORE_KEY, JSON.stringify(messages)); }, [messages]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [messages, pending]);
  useEffect(() => () => abortRef.current?.abort(), []);

  async function ask(text) {
    const question = text.trim();
    if (!question || pending) return;
    setError('');
    setInput('');
    setPending({ question, reply: '', lookups: [] });
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await postChat({ messages, text: question }, controller.signal);
      let finished = false;
      for await (const { event, data } of readEvents(res)) {
        if (event === 'text') setPending(p => ({ ...p, reply: p.reply + data.delta }));
        else if (event === 'tool') setPending(p => ({ ...p, lookups: [...p.lookups, data.input?.query || data.name] }));
        else if (event === 'notice') setError(data.message);
        else if (event === 'error') throw new Error(data.error);
        else if (event === 'done') { setMessages(data.messages); finished = true; }
      }
      if (!finished) throw new Error('The reply was cut off. Try again.');
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(err.message || 'Something went wrong.');
        setInput(question);
      }
    } finally {
      setPending(null);
      abortRef.current = null;
    }
  }

  function newConversation() {
    abortRef.current?.abort();
    setMessages([]);
    setError('');
  }

  const shown = transcript(messages);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Assistant</h1>
          <p className={styles.subtitle}>
            Ask about customers, jobs, quotes and invoices. It can look things up but cannot change anything.
          </p>
        </div>
        {shown.length > 0 && (
          <button className={styles.btnSecondary} onClick={newConversation} disabled={!!pending}>
            New conversation
          </button>
        )}
      </div>

      <div className={styles.thread}>
        {shown.length === 0 && !pending && (
          <div className={styles.empty}>
            <p>Try one of these:</p>
            {EXAMPLES.map(e => (
              <button key={e} className={styles.example} onClick={() => ask(e)}>{e}</button>
            ))}
          </div>
        )}

        {shown.map((m, i) => (
          <div key={i} className={m.role === 'user' ? styles.user : styles.assistant}>{m.text}</div>
        ))}

        {pending && (
          <>
            <div className={styles.user}>{pending.question}</div>
            {pending.lookups.map((q, i) => (
              <div key={i} className={styles.lookup}>Looking up “{q}”…</div>
            ))}
            <div className={styles.assistant}>
              {pending.reply || <span className={styles.thinking}>Thinking…</span>}
            </div>
          </>
        )}
        <div ref={endRef} />
      </div>

      {error && <div className={styles.error}>{error}</div>}

      <form className={styles.composer} onSubmit={e => { e.preventDefault(); ask(input); }}>
        <textarea
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input); }
          }}
          placeholder="Ask a question…"
          rows={2}
          disabled={!!pending}
        />
        <button type="submit" className={styles.btnPrimary} disabled={!!pending || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
