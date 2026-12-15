// "Needs you": the owner sees a tab of a Snip Chrome on the phone and taps, drags or types into it,
// e.g. a captcha or a login the bot must never do itself. Only reachable on the review server (Tailscale-only).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { body } from './setup.ts';
import { bark, reviewUrl } from './review.ts';

// The CR Chrome (9333) and each account's Chrome (9340 + account id); never 9222 (wn-watcher's browser).
// shortcut: account ids above 59 get no port in this range, widen it when there are that many accounts.
export const accountPort = (id: number) => 9340 + id;
const PORTS = [9333, ...Array.from({ length: 60 }, (_, i) => accountPort(i))];
type Tab = { id: string; title: string; url: string; type: string; webSocketDebuggerUrl?: string };

const tabs = async (): Promise<Tab[]> => (await Promise.all(PORTS.map(async (port) => {
  try { return ((await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json()) as Tab[]).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl); }
  catch { return []; } // no Chrome on this port
}))).flat();

type Conn = { ws: WebSocket; open: Promise<unknown>; seq: number; wait: Map<number, (m: any) => void>; idle?: ReturnType<typeof setTimeout> };
const conns = new Map<string, Conn>();

/** One socket per tab, kept open while the owner works in it: Chrome lets go of a held mouse button when the
 * socket that pressed it closes, so a drag over several requests needs the same socket throughout. */
async function conn(id: string): Promise<Conn> {
  let c = conns.get(id);
  if (!c) {
    const tab = (await tabs()).find((t) => t.id === id);
    if (!tab) throw new Error('tab gone');
    const ws = new WebSocket(tab.webSocketDebuggerUrl!), wait = new Map<number, (m: any) => void>();
    c = { ws, wait, seq: 0, open: new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('cdp connect failed')); }) };
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); wait.get(m.id)?.(m); };
    ws.onclose = () => { conns.delete(id); for (const f of wait.values()) f({ error: { message: 'tab gone' } }); };
    conns.set(id, c);
  }
  clearTimeout(c.idle);
  const cur = c;
  cur.idle = setTimeout(() => cur.ws.close(), 60_000); // nobody looking for a minute: let go
  try { await cur.open; } catch (e) { conns.delete(id); throw e; }
  return cur;
}

/** Runs CDP calls on one tab in order; returns the last result. */
async function cdp(id: string, calls: [string, any?][]): Promise<any> {
  const c = await conn(id);
  let last: any;
  for (const [method, params] of calls) {
    if (method === 'wait') { await new Promise((ok) => setTimeout(ok, params.ms)); continue; } // drag timing, not a CDP call
    const n = ++c.seq;
    last = await new Promise((ok, no) => {
      const t = setTimeout(() => { c.wait.delete(n); no(new Error(`${method} timed out`)); }, 8000);
      c.wait.set(n, (m) => { clearTimeout(t); c.wait.delete(n); m.error ? no(new Error(m.error.message)) : ok(m.result); });
      c.ws.send(JSON.stringify({ id: n, method, params: params ?? {} }));
    });
  }
  return last;
}

let lastPush = 0; // one push per two minutes, also when several bots get stuck at once

const KEYS: Record<string, [string, number]> = { Enter: ['\r', 13], Backspace: ['', 8], Tab: ['', 9], Escape: ['', 27] };

/** Turns a phone input event into CDP calls. x/y are fractions of the picture the phone saw (e.view: that picture's
 * [x, y, w, h] in the page's viewport, e.g. zoomed on a captcha), so the phone's size does not matter. */
export function inputCalls(e: any, w: number, h: number): [string, object][] {
  const [vx, vy, vw, vh] = Array.isArray(e.view) && e.view.length === 4 ? e.view.map(Number) : [0, 0, w, h];
  const px = (fx: unknown, fy: unknown) => [Math.round(vx + Number(fx) * vw), Math.round(vy + Number(fy) * vh)];
  if (e.type === 'drag') { // slider captchas: replay the finger's own path and timing, held down the whole way
    const path = (Array.isArray(e.path) ? e.path : []).slice(0, 300).map(([x, y, t]: number[]) => [...px(x, y), Math.max(0, Number(t) || 0)]);
    if (path.length < 2 || path.some(([x, y]: number[]) => !(x >= 0 && x <= w && y >= 0 && y <= h))) throw new Error('drag outside the page');
    const at = (type: string, [x, y]: number[]) => ['Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }] as [string, object];
    const calls: [string, object][] = [['Input.dispatchMouseEvent', { type: 'mouseMoved', x: path[0][0], y: path[0][1] }], at('mousePressed', path[0])];
    for (let i = 1; i < path.length; i++) calls.push(['wait', { ms: Math.min(200, Math.max(0, path[i][2] - path[i - 1][2])) }], at('mouseMoved', path[i]));
    return [...calls, at('mouseReleased', path[path.length - 1])];
  }
  // Live drag from the phone: press, batches of moves (with the finger's timing), release.
  const btn = (type: string, [x, y]: number[]) => ['Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }] as [string, object];
  const inside = ([x, y]: number[]) => { if (!(x >= 0 && x <= w && y >= 0 && y <= h)) throw new Error('outside the page'); return [x, y]; };
  if (e.type === 'press') { const p = inside(px(e.x, e.y)); return [['Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1] }], btn('mousePressed', p)]; }
  if (e.type === 'release') return [btn('mouseReleased', inside(px(e.x, e.y)))];
  if (e.type === 'move') {
    const pts = (Array.isArray(e.path) ? e.path : []).slice(0, 100).map(([x, y, t]: number[]) => [...inside(px(x, y)), Number(t) || 0]);
    return pts.flatMap((p: number[], i: number) => [...(i ? [['wait', { ms: Math.min(100, Math.max(0, p[2] - pts[i - 1][2])) }] as [string, object]] : []), btn('mouseMoved', p)]);
  }
  if (e.type === 'tap') {
    const [x, y] = px(e.x, e.y);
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

// The page's viewport and scroll, plus the biggest visible captcha frame or box in it (same test as workers/needs_you.py), padded (c: null when none).
const CAPTCHA = `(() => {
  const ok = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width >= 150 && r.height >= 120 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.1; };
  const els = [...document.querySelectorAll('iframe')].filter((f) => /captcha|challenges\\.cloudflare|arkoselabs|funcaptcha/i.test(f.src))
    .concat([...document.querySelectorAll('[id*="captcha" i], [class*="captcha" i]')]).filter(ok);
  const v = { w: innerWidth, h: innerHeight, sx: scrollX, sy: scrollY, c: null };
  if (!els.length) return v;
  const r = els.map((e) => e.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0], p = 40;
  const x = Math.max(0, r.left - p), y = Math.max(0, r.top - p);
  return { ...v, c: [x, y, Math.min(innerWidth, r.right + p) - x, Math.min(innerHeight, r.bottom + p) - y] };
})()`;

type Look = { w: number; h: number; sx: number; sy: number; c: number[] | null; at: number };
const looks = new Map<string, Look>();
/** Viewport, scroll and captcha box of a tab, measured at most every 700 ms: every frame and finger move needs them. */
const look = async (id: string): Promise<Look> => {
  const l = looks.get(id);
  if (l && Date.now() - l.at < 700) return l;
  const v = { ...(await cdp(id, [['Runtime.evaluate', { expression: CAPTCHA, returnByValue: true }]])).result.value, at: Date.now() };
  looks.set(id, v);
  return v;
};

/** /api/remote/* routes. Every one needs the x-clipper header, GETs too, so no other site can embed or drive the tab. */
export async function remoteRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith('/api/remote')) return false;
  if (req.headers['x-clipper'] !== '1') return res.writeHead(404).end(), true;
  const fail = (e: unknown) => res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' }).end(String((e as Error).message ?? e).slice(0, 200));
  if (req.method === 'POST' && url.pathname === '/api/remote/needs') { // a bot hit a captcha (workers/needs_you.py)
    const why = String((await body(req)).why ?? 'A browser bot is stuck.').slice(0, 200);
    if (Date.now() - lastPush > 120_000) { lastPush = Date.now(); await bark('Snip needs you', why, { url: `${reviewUrl()}/app/#/remote`, level: 'timeSensitive' }).catch(() => {}); }
    return res.writeHead(204).end(), true;
  }
  if (req.method === 'GET' && url.pathname === '/api/remote/tabs') {
    const list = await Promise.all((await tabs()).map(async ({ id, title, url }) => ({ id, title, url,
      captcha: !!(await look(id).catch(() => null))?.c })));
    return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(list)), true;
  }
  const m = /^\/api\/remote\/([A-F0-9]{16,64})\/(shot|input)$/i.exec(url.pathname);
  if (!m) return res.writeHead(404).end(), true;
  try {
    if (req.method === 'GET' && m[2] === 'shot') {
      // A captcha fills the phone screen instead of being a speck in a 2560-wide page; ?full=1 shows the whole tab.
      // The whole tab is scaled to phone size (a 2560-wide frame is slow over 5G); optimizeForSpeed trades a little quality for time.
      const l = await look(m[1]), c = url.searchParams.has('full') ? null : l.c;
      const [x, y, w, h] = c ?? [0, 0, l.w, l.h];
      const { data } = await cdp(m[1], [['Page.captureScreenshot', { format: 'jpeg', quality: 50, optimizeForSpeed: true, clip: { x: x + l.sx, y: y + l.sy, width: w, height: h, scale: Math.min(1, 1200 / w) } }]]);
      const view = c ? c.map(Math.round).join(',') : '';
      return res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'x-view': view }).end(Buffer.from(data, 'base64')), true;
    }
    if (req.method === 'POST' && m[2] === 'input') {
      const { w, h } = await look(m[1]), e = await body(req);
      await cdp(m[1], [...(e.type === 'press' || e.type === 'tap' ? [['Page.bringToFront'] as [string]] : []), ...inputCalls(e, w, h)]);
      return res.writeHead(204).end(), true;
    }
  } catch (e) { return fail(e), true; }
  return res.writeHead(404).end(), true;
}
