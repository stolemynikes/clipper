import { useEffect, useRef, useState } from 'react';
import { post } from '../api.ts';
import { Empty, Icon, Page, useToast } from '../ui.tsx';

type Tab = { id: string; title: string; url: string };
const H = { 'x-clipper': '1' }; // the server refuses /api/remote without it, GETs too

/** Needs you: the CR Chrome tab live on the phone. Tap the picture to click, type below; the bot never does captchas or logins itself. */
export function Remote() {
  const [tabs, setTabs] = useState<Tab[] | null>(null), [id, setId] = useState(''), [img, setImg] = useState(''), [text, setText] = useState('');
  const toast = useToast(), busy = useRef(false);

  useEffect(() => {
    const load = () => fetch('/api/remote/tabs', { headers: H }).then((r) => r.json()).then((t: Tab[]) => { setTabs(t); setId((cur) => t.some((x) => x.id === cur) ? cur : t[0]?.id ?? ''); }).catch(() => setTabs([]));
    load(); const t = setInterval(load, 5000); return () => clearInterval(t);
  }, []);

  useEffect(() => { // about two frames a second; one request at a time so a slow phone link never piles up
    if (!id) return;
    let alive = true, url = '';
    const tick = async () => {
      if (!alive || busy.current || document.hidden) return;
      busy.current = true;
      try { const r = await fetch(`/api/remote/${id}/shot`, { headers: H, cache: 'no-store' }); if (r.ok && alive) { const u = URL.createObjectURL(await r.blob()); setImg(u); if (url) URL.revokeObjectURL(url); url = u; } }
      catch { /* next tick tries again */ } finally { busy.current = false; }
    };
    tick(); const t = setInterval(tick, 500);
    return () => { alive = false; clearInterval(t); if (url) URL.revokeObjectURL(url); };
  }, [id]);

  const send = (e: object) => post(`/api/remote/${id}/input`, e).catch((err) => toast({ text: `That did not reach the browser: ${(err as Error).message}`, tone: 'down' }));
  const tap = (ev: React.MouseEvent<HTMLImageElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    send({ type: 'tap', x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height });
  };

  if (tabs === null) return <Page title="Needs you"><div className="card flex flex-1"><Empty icon="clock" title="Looking for the browser…" text="" /></div></Page>;
  if (!tabs.length) return <Page title="Needs you"><div className="card flex flex-1"><Empty icon="check" title="Nothing needs you" text="The campaign browser is closed. When the bot gets stuck on a captcha or login, you get a push and the page shows up here." /></div></Page>;
  return (
    <Page title="Needs you" right={tabs.length > 1 ? <select className="btn" aria-label="Browser tab" value={id} onChange={(e) => setId(e.target.value)}>{tabs.map((t) => <option key={t.id} value={t.id}>{t.title || t.url}</option>)}</select> : null}>
      <div className="flex flex-col gap-3 min-h-0 flex-1">
        <p className="text-m text-sm">Tap the picture to click. Type below to send text. Solve the captcha or log in yourself; Snip goes on after.</p>
        <div className="card !p-0 overflow-auto min-h-0 flex-1 flex items-start justify-center bg-black">
          {img ? <img src={img} alt="Live view of the browser tab" onClick={tap} className="w-full h-auto cursor-pointer select-none" draggable={false} /> : <span className="p-6 text-m">Loading…</span>}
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
