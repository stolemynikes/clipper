// "Needs you": the owner sees one tab of the CR Chrome (debug port 9333) on the phone and taps or types into it,
// e.g. a captcha or a login the bot must never do itself. Only reachable on the review server (Tailscale-only).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { body } from './setup.ts';

const CDP = 'http://127.0.0.1:9333'; // the CR Chrome; never 9222 (wn-watcher's browser)
type Tab = { id: string; title: string; url: string; type: string; webSocketDebuggerUrl?: string };

const tabs = async (): Promise<Tab[]> => {
  try { return ((await (await fetch(`${CDP}/json/list`, { signal: AbortSignal.timeout(1500) })).json()) as Tab[]).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl); }
  catch { return []; } // Chrome not running
};

/** Runs CDP calls on one tab over a short-lived socket; returns the last result. */
async function cdp(id: string, calls: [string, object?][]): Promise<any> {
  const tab = (await tabs()).find((t) => t.id === id);
  if (!tab) throw new Error('tab gone');
  const ws = new WebSocket(tab.webSocketDebuggerUrl!);
  try {
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('cdp connect failed')); });
    let last: any;
    for (const [i, [method, params]] of calls.entries()) {
      last = await new Promise((ok, no) => {
        const t = setTimeout(() => no(new Error(`${method} timed out`)), 8000);
        ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id !== i + 1) return; clearTimeout(t); m.error ? no(new Error(m.error.message)) : ok(m.result); };
        ws.send(JSON.stringify({ id: i + 1, method, params: params ?? {} }));
      });
    }
    return last;
  } finally { ws.close(); }
}

const KEYS: Record<string, [string, number]> = { Enter: ['\r', 13], Backspace: ['', 8], Tab: ['', 9], Escape: ['', 27] };

/** Turns a phone input event into CDP calls. x/y are fractions of the visible page, so the phone's size does not matter. */
export function inputCalls(e: any, w: number, h: number): [string, object][] {
  if (e.type === 'tap') {
    const x = Math.round(Number(e.x) * w), y = Math.round(Number(e.y) * h);
    if (!(x >= 0 && x <= w && y >= 0 && y <= h)) throw new Error('tap outside the page');
    const m = { x, y, button: 'left', clickCount: 1 };
    return [['Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }], ['Input.dispatchMouseEvent', { type: 'mousePressed', ...m }], ['Input.dispatchMouseEvent', { type: 'mouseReleased', ...m }]];
  }
  if (e.type === 'scroll') return [['Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(w / 2), y: Math.round(h / 2), deltaX: 0, deltaY: Math.max(-3000, Math.min(3000, Number(e.dy) || 0)) }]];
  if (e.type === 'text') return [['Input.insertText', { text: String(e.text ?? '').slice(0, 500) }]];
  if (e.type === 'key' && KEYS[e.key]) {
    const [text, code] = KEYS[e.key], k = { key: e.key, windowsVirtualKeyCode: code, ...(text && { text }) };
    return [['Input.dispatchKeyEvent', { type: 'keyDown', ...k }], ['Input.dispatchKeyEvent', { type: 'keyUp', key: e.key, windowsVirtualKeyCode: code }]];
  }
  throw new Error('unknown input');
}

const size = async (id: string) => {
  const v = (await cdp(id, [['Page.getLayoutMetrics']])).cssVisualViewport;
  return { w: v.clientWidth as number, h: v.clientHeight as number };
};

/** /api/remote/* routes. Every one needs the x-clipper header, GETs too, so no other site can embed or drive the tab. */
export async function remoteRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith('/api/remote')) return false;
  if (req.headers['x-clipper'] !== '1') return res.writeHead(404).end(), true;
  const fail = (e: unknown) => res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' }).end(String((e as Error).message ?? e).slice(0, 200));
  if (req.method === 'GET' && url.pathname === '/api/remote/tabs') {
    const list = (await tabs()).map(({ id, title, url }) => ({ id, title, url }));
    return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(list)), true;
  }
  const m = /^\/api\/remote\/([A-F0-9]{16,64})\/(shot|input)$/i.exec(url.pathname);
  if (!m) return res.writeHead(404).end(), true;
  try {
    if (req.method === 'GET' && m[2] === 'shot') {
      const { data } = await cdp(m[1], [['Page.captureScreenshot', { format: 'jpeg', quality: 55 }]]);
      return res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }).end(Buffer.from(data, 'base64')), true;
    }
    if (req.method === 'POST' && m[2] === 'input') {
      const { w, h } = await size(m[1]);
      await cdp(m[1], [['Page.bringToFront'], ...inputCalls(await body(req), w, h)]);
      return res.writeHead(204).end(), true;
    }
  } catch (e) { return fail(e), true; }
  return res.writeHead(404).end(), true;
}
