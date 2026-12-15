import { useEffect, useRef, useState } from 'react';
import { post } from '../api.ts';
import { Empty, Icon, Page, useToast } from '../ui.tsx';

type Tab = { id: string; title: string; url: string; captcha: boolean };
const H = { 'x-clipper': '1' };
const SITES: Record<string, string> = { 'contentrewards.com': 'Content Rewards', 'tiktok.com': 'TikTok', 'instagram.com': 'Instagram', 'x.com': 'X', 'youtube.com': 'YouTube', 'studio.youtube.com': 'YouTube Studio' };
const site = (u: string) => { try { const h = new URL(u).hostname.replace(/^www\./, ''); return SITES[h] ?? h; } catch { return u; } }; // the server refuses /api/remote without it, GETs too

/** Needs you: the CR Chrome tab live on the phone. Tap the picture to click, type below; the bot never does captchas or logins itself. */
export function Remote() {
  const [tabs, setTabs] = useState<Tab[] | null>(null), [id, setId] = useState(''), [img, setImg] = useState(''), [text, setText] = useState('');
  const [zoom, setZoom] = useState(1), [panning, setPanning] = useState(false), [full, setFull] = useState(false), view = useRef<number[] | undefined>(undefined);
  const toast = useToast(), busy = useRef(false), drag = useRef<{ t0: number; view?: number[]; pending: number[][]; timer: number } | null>(null), queue = useRef(Promise.resolve()), reload = useRef(() => {}), lastErr = useRef(0);

  useEffect(() => {
    const load = reload.current = () => fetch('/api/remote/tabs', { headers: H }).then((r) => r.json()).then((t: Tab[]) => { setTabs(t); setId((cur) => t.find((x) => x.captcha && x.id !== cur && !t.find((y) => y.id === cur)?.captcha)?.id ?? (t.some((x) => x.id === cur) ? cur : t[0]?.id ?? '')); }).catch(() => setTabs([]));
    load(); const t = setInterval(load, 5000); return () => clearInterval(t);
  }, []);

  useEffect(() => { // about two frames a second; one request at a time so a slow phone link never piles up
    if (!id) return;
    let alive = true, url = '';
    const tick = async () => {
      if (!alive || busy.current || document.hidden) return;
      busy.current = true;
      try { const r = await fetch(`/api/remote/${id}/shot${full ? '?full=1' : ''}`, { headers: H, cache: 'no-store' }); if (r.ok && alive) { const v = r.headers.get('x-view'); view.current = v ? v.split(',').map(Number) : undefined; const u = URL.createObjectURL(await r.blob()); setImg(u); if (url) URL.revokeObjectURL(url); url = u; } }
      catch { /* next tick tries again */ } finally { busy.current = false; }
    };
    tick(); const t = setInterval(tick, 80); // back to back (busy guard): as many frames as the link carries
    return () => { alive = false; clearInterval(t); if (url) URL.revokeObjectURL(url); };
  }, [id, full]);

  // In order, one at a time: a release must never overtake the moves before it.
  const send = (e: object, v = view.current) => (queue.current = queue.current.then(() => post(`/api/remote/${id}/input`, { ...e, view: v })
    .catch((err) => {
      const msg = (err as Error).message;
      if (/tab gone/.test(msg)) { if (drag.current) clearInterval(drag.current.timer); drag.current = null; return reload.current(); } // the bot reopened its browser: jump to the new tab, no error
      if (Date.now() - lastErr.current > 4000) { lastErr.current = Date.now(); toast({ text: `That did not reach the browser: ${msg}`, tone: 'down' }); } // once, not per finger move
    })));
  // Live, like a real mouse: the button goes down at the touch, moves stream every ~60 ms while the finger slides
  // (the page follows along), and it comes up at release. A touch without a slide is a plain click.
  const at = (ev: React.PointerEvent<HTMLImageElement>, t0 = drag.current?.t0 ?? ev.timeStamp) => {
    const r = ev.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)), Math.round(ev.timeStamp - t0)];
  };
  // Moves never queue up behind a slow phone link: while one batch is on its way, the next collects; it goes when that one lands.
  const flying = useRef(false);
  const flush = () => {
    const d = drag.current; if (!d?.pending.length || flying.current) return;
    flying.current = true; send({ type: 'move', path: d.pending.splice(0) }, d.view).finally(() => { flying.current = false; });
  };
  const down = (ev: React.PointerEvent<HTMLImageElement>) => {
    ev.preventDefault(); ev.currentTarget.setPointerCapture(ev.pointerId);
    const [x, y] = at(ev, ev.timeStamp);
    drag.current = { t0: ev.timeStamp, view: view.current, pending: [], timer: window.setInterval(flush, 30) }; // the picture's crop can change mid-drag: keep the one touched
    send({ type: 'press', x, y }, drag.current.view);
  };
  const move = (ev: React.PointerEvent<HTMLImageElement>) => { const d = drag.current; if (d && ev.timeStamp - d.t0 - (d.pending.at(-1)?.[2] ?? 0) >= 16) d.pending.push(at(ev)); };
  const up = (ev: React.PointerEvent<HTMLImageElement>) => {
    const d = drag.current; if (!d) return;
    clearInterval(d.timer); d.pending.push(at(ev)); flying.current = false; flush(); drag.current = null; // the queue keeps the last moves before the release
    const [x, y] = at(ev, d.t0); send({ type: 'release', x, y }, d.view);
  };

  if (tabs === null) return <Page title="Needs you"><div className="card flex flex-1"><Empty icon="clock" title="Looking for the browser…" text="" /></div></Page>;
  if (!tabs.length) return <Page title="Needs you"><div className="card flex flex-1"><Empty icon="check" title="Nothing needs you" text="The campaign browser is closed. When the bot gets stuck on a captcha or login, you get a push and the page shows up here." /></div></Page>;
  return (
    <Page title="Needs you">
      <div className="flex flex-col gap-3 min-h-0 flex-1">
        {/* One row per open Snip browser; the one with a captcha first, marked, so the owner sees at once where to act. */}
        <div className="flex flex-col gap-2" role="group" aria-label="Browser windows">
          {[...tabs].sort((a, b) => Number(b.captcha) - Number(a.captcha)).map((t) => (
            <button key={t.id} className="lk !h-auto min-h-14 !justify-start px-4 py-2 text-left" aria-pressed={t.id === id} onClick={() => setId(t.id)}>
              <span className="dot shrink-0" style={{ background: t.captcha ? 'var(--color-down)' : 'var(--color-f)' }} />
              <span className="flex-1 min-w-0"><span className="block">{site(t.url)}</span><span className="block text-xs text-m truncate font-normal">{t.title}</span></span>
              {t.captcha ? <span className="shrink-0 rounded-[8px] px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white">Captcha: solve this</span> : t.id === id ? <span className="shrink-0 text-xs text-m">Showing</span> : null}
            </button>))}
        </div>
        <label className="flex items-center gap-2 text-sm min-h-11"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} className="w-5 h-5" />Show the whole page (a captcha is zoomed in by itself)</label>
        <p className="text-m text-sm">Tap the picture to click, drag on it to slide. Type below to send text. Solve the captcha or log in yourself; Snip goes on after.</p>
        {/* Zoomed in: Move pans the picture with one finger, Click sends taps and drags to the page. */}
        <div className="flex flex-wrap gap-2">
          <div className="segs" role="group" aria-label="Zoom">{[1, 2, 3].map((z) => <button key={z} className="seg min-h-11" aria-pressed={zoom === z} onClick={() => { setZoom(z); if (z === 1) setPanning(false); }}>{z === 1 ? 'Fit' : `${z}×`}</button>)}</div>
          {zoom > 1 ? <div className="segs" role="group" aria-label="Finger">{[false, true].map((m) => <button key={String(m)} className="seg min-h-11" aria-pressed={panning === m} onClick={() => setPanning(m)}>{m ? 'Move picture' : 'Click page'}</button>)}</div> : null}
        </div>
        <div className="card !p-0 overflow-auto max-h-[70vh] bg-black">
          {img ? <img src={img} alt="Live view of the browser tab" style={{ width: `${zoom * 100}%`, maxWidth: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }} onContextMenu={(e) => e.preventDefault()} onPointerDown={panning ? undefined : down} onPointerMove={panning ? undefined : move} onPointerUp={panning ? undefined : up} onPointerCancel={up} className={`block h-auto select-none ${panning ? 'touch-auto cursor-grab' : 'touch-none cursor-pointer'}`} draggable={false} /> : <span className="block p-6 text-m">Loading…</span>}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text) send({ type: 'text', text }).then(() => setText('')); }}>
          <input className="flex-1 min-w-0 rounded-[12px] bg-s border border-line px-4 min-h-12" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type into the page" aria-label="Text to type" autoComplete="off" />
          <button className="btn min-h-12" type="submit">Type</button>
        </form>
        <div className="grid grid-cols-5 gap-2">
          <button className="btn min-h-12" onClick={() => send({ type: 'key', key: 'Enter' })}>Enter</button>
          <button className="btn min-h-12" onClick={() => send({ type: 'key', key: 'Backspace' })} aria-label="Backspace">⌫</button>
          <button className="btn min-h-12" onClick={() => send({ type: 'key', key: 'Tab' })}>Tab</button>
          <button className="btn min-h-12" onClick={() => send({ type: 'scroll', dy: -500 })} aria-label="Scroll up"><Icon name="up" size={18} /></button>
          <button className="btn min-h-12" onClick={() => send({ type: 'scroll', dy: 500 })} aria-label="Scroll down"><Icon name="up" size={18} className="rotate-180" /></button>
        </div>
      </div>
    </Page>
  );
}
