import { useState, useRef, useEffect } from 'react';
import { listen, speechSupported } from '../../lib/speech';
import {
  loadConversation, saveConversation, transcript, postChat, readEvents,
} from '../../lib/assistantClient';
import styles from './AssistantChat.module.css';

// The chat with Claude, as it sits inside the Assistant box in the header.
//
// It looks things up across customers, jobs, quotes and invoices (the same
// search the box runs as you type), and cannot change anything. Questions can
// be typed or said: the microphone is the browser's own speech-to-text, the
// same one the search uses, and only the words reach the server.

const EXAMPLES = [
  'What is the status of the Hulley job?',
  'Find quote 377 and tell me who it is for.',
  'Which invoices do we have for Smith?',
];

export default function AssistantChat({ firstQuestion, onBack }) {
  const [messages, setMessages] = useState(loadConversation);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(null); // { question, reply, lookups }
  const [error, setError] = useState('');
  const [hearing, setHearing] = useState(false);
  const abortRef = useRef(null);
  const endRef = useRef(null);
  const micRef = useRef(null);
  const inputRef = useRef(null);
  const askedFirst = useRef(false);
  const mounted = useRef(true);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  useEffect(() => { saveConversation(messages); }, [messages]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [messages, pending]);
  useEffect(() => () => { mounted.current = false; abortRef.current?.abort(); micRef.current?.stop(); }, []);

  async function ask(text) {
    const question = text.trim();
    if (!question || abortRef.current) return;
    setError('');
    setInput('');
    setPending({ question, reply: '', lookups: [] });
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await postChat({ messages: messagesRef.current, text: question }, controller.signal);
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
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  // The question typed or said in the box before the chat opened.
  useEffect(() => {
    if (firstQuestion && !askedFirst.current) {
      askedFirst.current = true;
      ask(firstQuestion);
    } else {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    // ask is stable enough for a one-off; re-running it would ask twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function newConversation() {
    abortRef.current?.abort();
    setMessages([]);
    setError('');
  }

  function toggleMic() {
    setError('');
    if (hearing) { micRef.current?.stop(); setHearing(false); return; }
    let said = '';
    const handle = listen({
      onResult: (text, final) => {
        setInput(text);
        if (final) said = text;
      },
      // Sent as soon as the sentence is finished, the way the search runs as
      // soon as it is: nobody holding a phone on a site wants a second press.
      onEnd: () => {
        if (!mounted.current) return;
        setHearing(false);
        if (said.trim()) ask(said);
      },
      onError: msg => { setError(msg); setHearing(false); },
    });
    if (!handle) { setError('This browser will not let the app listen. Type it instead.'); return; }
    micRef.current = handle;
    setHearing(true);
  }

  const shown = transcript(messages);

  return (
    <div className={styles.chat}>
      <div className={styles.bar}>
        <button className={styles.link} onClick={onBack}>← Search</button>
        {shown.length > 0 && (
          <button className={styles.link} onClick={newConversation} disabled={!!pending}>
            New conversation
          </button>
        )}
      </div>

      <div className={styles.thread}>
        {shown.length === 0 && !pending && (
          <div className={styles.empty}>
            <p>Ask about customers, jobs, quotes and invoices. It can look things up but cannot change anything.</p>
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
          ref={inputRef}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input); }
          }}
          placeholder={hearing ? 'Listening…' : 'Ask, or press the microphone and say it…'}
          rows={2}
          disabled={!!pending}
        />
        {speechSupported() && (
          <button
            type="button"
            className={`${styles.mic} ${hearing ? styles.micOn : ''}`}
            onClick={toggleMic}
            disabled={!!pending}
            aria-pressed={hearing}
            title={hearing ? 'Stop listening' : 'Say your question'}>
            {hearing ? '■' : '🎤'}
          </button>
        )}
        <button type="submit" className={styles.send} disabled={!!pending || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
