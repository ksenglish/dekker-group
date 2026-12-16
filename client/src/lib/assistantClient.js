import { API_BASE, getAccessToken, refreshSession } from './api';

// Talking to /api/assistant/chat, shared by everything that shows the chat.
//
// The conversation is kept in this browser tab (sessionStorage), and the server
// is sent the whole of it every turn exactly as it came back. Nothing in it is
// edited here — the reply depends on the history being the one it wrote.

const STORE_KEY = 'dekker.assistant.messages';
const DATE_PREFIX = /^\[Today is [^\]]*\]\n\n/;

export function loadConversation() {
  try { return JSON.parse(sessionStorage.getItem(STORE_KEY)) || []; }
  catch { return []; }
}

export function saveConversation(messages) {
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify(messages)); } catch { /* storage full or off */ }
}

// What a person reads, out of what the API keeps: the words, not the lookups
// or the reasoning.
export function transcript(messages) {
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

export async function postChat(body, signal) {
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
export async function* readEvents(res) {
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
