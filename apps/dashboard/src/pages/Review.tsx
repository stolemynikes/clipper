import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';

/** Skip reasons, same keys as SKIP_REASONS in apps/core/src/review/review.ts. */
export const SKIPS: Record<string, string> = { nothing: 'Nothing happens', layout: 'Bad layout', captions: 'Captions in the way', start: 'Slow start', length: 'Too long', rules: 'Breaks campaign rules' };
import { ago, PLATFORM, post, useOverview, useReview, type ReviewClip, type Suggestion } from '../api.ts';
import { Empty, Icon, Page, Skeleton, useToast } from '../ui.tsx';

const why = (r: string) => /clipped/.test(r) ? 'scissors' : /[Cc]hat/.test(r) ? 'chat' : /laugh|emote/i.test(r) ? 'smile' : /loud|volume|scream/i.test(r) ? 'volume' : /lower|website|away/i.test(r) ? 'alert' : 'check';
const LOOKS = [['zoom', 'Zoomed game'], ['whole', 'Whole screen']] as const;
const strength = (n: number) => n >= 8 ? ['Strong moment', 'text-up'] : n >= 5 ? ['Good moment', 'text-a'] : ['Weak moment', 'text-warn'];

function Checks({ c }: { c: ReviewClip }) {
  const rows: [boolean, string][] = [
    [c.maxSec == null || c.seconds <= c.maxSec, c.maxSec ? `${c.seconds} seconds, limit is ${c.maxSec}` : `${c.seconds} seconds long`],
    [Boolean(c.tag), c.tag ? `Tags ${c.tag}` : 'No streamer tag set'],
    ...c.warnings.map((w): [boolean, string] => [false, w]),
  ];
  return (
    <section className="card flex flex-col gap-3 min-w-0">
      <h2 className="text-[17px] font-semibold m-0 truncate">Campaign rules <span className="text-f font-medium">· {c.streamer}</span></h2>
      {rows.map(([ok, t], i) => <div key={i} className="flex items-start gap-3 text-sm"><Icon name={ok ? 'check' : 'alert'} className={ok ? 'text-up mt-px' : 'text-warn mt-px'} /><span className={ok ? 'text-m' : ''}>{t}</span></div>)}
    </section>
  );
}

export function Review({ focus }: { focus?: number }) {
  const { data, isLoading, error } = useReview();
  const qc = useQueryClient(), toast = useToast();
  const auto = useOverview().data?.autoPost ?? false; // posting off: Keep only saves the clip
  const [busy, setBusy] = useState(false), [gone, setGone] = useState<number[]>([]), [skipped, setSkipped] = useState<number | null>(null); // last skipped clip, waiting for an optional reason
  const [only, setOnly] = useState<string | null>(null);
  // Later and tapping Up next only reorder this page; the clip stays pending_review and a reload shows the normal order
  const [later, setLater] = useState<number[]>([]), [first, setFirst] = useState<number | null>(null);
  const left = (data ?? []).filter((c) => !gone.includes(c.id));
  const counts = Object.entries(left.reduce<Record<string, number>>((m, c) => ({ ...m, [c.streamer]: (m[c.streamer] ?? 0) + 1 }), {}));
  const pick = only && counts.some(([n]) => n === only) ? only : null; // campaign done: back to all
  const rank = (id: number) => id === first ? 0 : later.includes(id) ? 3 + later.indexOf(id) : id === focus ? 1 : 2;
  const list = left.filter((c) => !pick || c.streamer === pick).sort((a, b) => rank(a.id) - rank(b.id));
  const c = list[0];
  const chips = counts.length > 1 && (
    <div className="segs self-stretch md:self-start flex-nowrap overflow-x-auto md:flex-wrap shrink-0 [scrollbar-width:none]" role="group" aria-label="Campaign">
      <button className="seg whitespace-nowrap" aria-pressed={!pick} onClick={() => setOnly(null)}>All <span className="num text-f">{left.length}</span></button>
      {counts.map(([n, k]) => <button key={n} className="seg whitespace-nowrap" aria-pressed={pick === n} onClick={() => setOnly(n)}>{n} <span className="num text-f">{k}</span></button>)}
    </div>
  );

  const swap = async (look: 'zoom' | 'whole') => {
    if (!c || c.swapping || look === c.look) return;
    try {
      await post(`/clip/${c.id}/look/${look}`);
      toast({ text: `Making it with the ${look === 'whole' ? 'whole screen' : 'zoomed game'}. Takes about a minute.`, tone: 'info' });
    } catch { toast({ text: 'That did not work. Try again.', tone: 'down' }); }
    qc.invalidateQueries({ queryKey: ['review'] });
  };

  const decide = useCallback(async (keep: boolean) => {
    if (!c || busy || c.swapping) return; // a swap still writes the file: keep would post the old one
    setBusy(true);
    try {
      await post(`/clip/${c.id}/${keep ? 'approve' : 'reject'}`);
      setSkipped(keep ? null : c.id);
      setGone((g) => [...g, c.id]);
      toast({ text: keep ? (auto ? `Kept ${c.streamer} clip. It goes out next.` : `Kept. It waits under Campaigns, Ready to post.`) : `Skipped ${c.streamer} clip`, tone: keep ? 'up' : 'down' });
      qc.invalidateQueries({ queryKey: ['overview'] });
    } catch { toast({ text: 'That did not work. Try again.', tone: 'down' }); }
    finally { setBusy(false); }
  }, [c, busy, qc, toast, auto]);

  const because = useCallback(async (reason: string) => {
    if (!skipped) return;
    setSkipped(null);
    try { await post(`/clip/${skipped}/reason/${reason}`); toast({ text: `Noted: ${SKIPS[reason].toLowerCase()}`, tone: 'info' }); }
    catch { toast({ text: 'Could not save the reason.', tone: 'down' }); }
  }, [skipped, toast]);

  const defer = useCallback(() => {
    if (!c || list.length < 2) return;
    setFirst(null);
    setLater((l) => [...l.filter((x) => x !== c.id), c.id]);
  }, [c, list.length]);

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'k' || e.key === 'K') decide(true);
      if (e.key === 's' || e.key === 'S') decide(false);
      if (e.key === 'Escape') setSkipped(null);
      const r = Object.keys(SKIPS)[Number(e.key) - 1];
      if (skipped && r) because(r);
      if (e.key === 'l' || e.key === 'L') defer();
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [decide, defer, skipped, because]);

  if (error) return <Page title="Review"><div className="card"><Empty icon="alert" title="Can't load clips" text="The worker on the PC seems to be off." /></div></Page>;
  if (isLoading) return <Page title="Review"><div className="flex gap-6"><Skeleton className="w-[396px] h-[704px] max-h-[70vh]" /><Skeleton className="flex-1 h-96" /></div></Page>;
  if (!c) return <Page title="Review"><div className="card flex flex-1"><Empty icon="check" title="All caught up" text="New clips show up here by themselves. Snip sends a ping when there are more." /></div></Page>;

  const [sLabel, sTone] = strength(c.strength), total = gone.length + list.length;
  return (
    <Page compact kicker={`${c.streamer} · ${gone.length + 1} of ${total} · ${ago(c.at).toLowerCase()}`} title={c.title ?? `${c.streamer} clip`}>
      {chips}
      <Advice claude={c.claude} snip={c.snip} />
      <div className="flex flex-col md:flex-row gap-6 md:flex-1 md:min-h-0">
        <div className="flex flex-col gap-4 md:w-fit md:max-w-[396px] shrink-0 md:min-h-0">
          <div className="relative">
          <AnimatePresence mode="wait">
            <motion.video key={`${c.id}-${c.v}`} src={`/clip/${c.id}.mp4?v=${c.v}`} controls playsInline autoPlay preload="metadata"
              initial={{ opacity: 0, scale: .98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, transition: { duration: .12 } }}
              className={`h-[calc(100dvh-390px)] min-h-[280px] w-auto max-w-full mx-auto aspect-[9/16] md:mx-0 ${chips ? 'md:h-[min(704px,calc(100vh/var(--z,1)-250px))]' : 'md:h-[min(704px,calc(100vh/var(--z,1)-180px))]'} rounded-[20px] bg-black object-contain border border-line`} />
          </AnimatePresence>
          {c.swapping ? <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} role="status" className="absolute inset-0 rounded-[20px] bg-bg/70 backdrop-blur-sm flex flex-col items-center justify-center gap-3 text-sm"><span className="spin" style={{ width: 24, height: 24, borderRadius: 12 }} />Making the new layout…</motion.div> : null}
          </div>
          {c.look !== 'none' ? (
            <div className="flex flex-col gap-2">
              <span className="kicker">Layout · tap to try the other one</span>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Layout">
                {LOOKS.map(([k, label]) => <button key={k} className="lk" aria-pressed={c.look === k} disabled={c.swapping} onClick={() => swap(k)}><Icon name={k === 'zoom' ? 'zoom' : 'expand'} />{label}</button>)}
              </div>
            </div>
          ) : null}
          {list.length > 1 ? (
            <div className="flex flex-col gap-2 min-h-0">
              <span className="kicker">Up next · {list.length - 1}</span>
              <div className="scroll flex flex-col gap-1">{list.slice(1, 6).map((n) => <button key={n.id} onClick={() => setFirst(n.id)} className="flex justify-between gap-3 text-sm text-m min-h-11 md:min-h-8 items-center text-left bg-transparent border-0 p-0 cursor-pointer hover:text-t transition-colors"><span className="truncate">{n.streamer} · {n.title ?? 'Untitled'}</span><span className="text-f num shrink-0">{n.seconds}s</span></button>)}</div>
            </div>
          ) : null}
        </div>

        <div className="flex-1 min-w-0 max-w-[960px] flex flex-col gap-4 pb-20 md:pb-0 md:scroll md:min-h-0">
          {c.hook ? <div className="text-m text-sm">On screen: <span className="text-t font-medium">{c.hook}</span></div> : null}
          <section className="card flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3"><h2 className="text-[17px] font-semibold m-0">Why Snip picked this</h2><span className={`pill ${sTone}`}>{sLabel}</span></div>
            {c.reasons.map((r) => <div key={r} className="flex items-center gap-3"><span className="tile"><Icon name={why(r)} size={18} /></span><span className="text-[15px] font-semibold">{r}</span></div>)}
            <a href={c.source} target="_blank" rel="noreferrer" className="text-sm text-a no-underline flex items-center gap-2 w-fit"><Icon name="link" size={14} />Watch it in the stream</a>
          </section>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <Checks c={c} />
            <section className="card flex flex-col gap-3 min-w-0">
              <h2 className="text-[17px] font-semibold m-0">Will post to</h2>
              {c.platforms.length ? c.platforms.map((p) => <div key={p} className="flex items-center gap-3 text-sm"><span className="dot bg-a" />{PLATFORM[p] ?? p}</div>) : <span className="text-sm text-f">None: the campaign's platforms are off in Settings</span>}
              <span className="text-[13px] text-f">Each gets its own title and caption.</span>
            </section>
          </div>
          {Object.keys(c.captions ?? {}).length ? (
            <section className="card flex flex-col gap-3 min-w-0">
              <h2 className="text-[17px] font-semibold m-0">Caption</h2>
              {Object.entries(c.captions ?? {}).map(([p, text]) => (
                <div key={p} className="flex flex-col gap-1 min-w-0">
                  <span className="kicker">{PLATFORM[p] ?? p}{p === 'youtube' ? ' · description' : ''}</span>
                  <p className="m-0 text-[15px] whitespace-pre-wrap break-words">{text || <span className="text-f">Empty</span>}</p>
                </div>
              ))}
            </section>
          ) : null}
          <div className="grid grid-cols-[1fr_auto_1fr] gap-3 mt-auto fixed bottom-20 inset-x-0 z-30 px-4 py-3 bg-bg/95 backdrop-blur border-t-1 border-line md:static md:p-0 md:bg-transparent md:backdrop-blur-none md:border-0">
            {/* After a skip, the next clip plays at once; why (optional, one tap) is asked for the clip just skipped. */}
            {skipped ? (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .15 }} className="col-span-3 flex flex-wrap items-center gap-2" role="group" aria-label="Why was the last clip skipped?">
                <span className="kicker mr-1">Skipped. Why?</span>
                {Object.entries(SKIPS).map(([k, label], i) => <button key={k} className="h-9 px-3 rounded-full border border-line bg-s text-[13px] font-medium text-t cursor-pointer hover:border-a active:scale-[.97] transition" onClick={() => because(k)}>{label}<span className="kbd hidden md:inline ml-1.5">{i + 1}</span></button>)}
                <button className="h-9 w-9 rounded-full border-0 bg-transparent text-m cursor-pointer hover:text-t flex items-center justify-center" aria-label="No reason" onClick={() => setSkipped(null)}><Icon name="x" size={16} /></button>
              </motion.div>
            ) : null}
            <button className="btn big" disabled={busy || c.swapping} onClick={() => decide(false)}><Icon name="x" />Skip <span className="kbd hidden md:inline">S</span></button>
            <button className="btn big" disabled={busy || list.length < 2} onClick={defer} aria-label="Later: review this clip at the end"><Icon name="clock" /><span className="hidden md:inline">Later</span> <span className="kbd hidden md:inline">L</span></button>
            <button className="btn btn-1 big" disabled={busy || c.swapping} onClick={() => decide(true)}><Icon name="check" />{auto ? 'Keep and post' : 'Keep'} <span className="kbd hidden md:inline">K</span></button>
          </div>
        </div>
      </div>
    </Page>
  );
}

/** Claude's and Snip's keep/skip advice in one quiet line: agreement says it once, a split shows both. */
function Advice({ claude, snip }: { claude: Suggestion | null; snip: Suggestion | null }) {
  const all = ([['Claude', claude], ['Snip', snip]] as const).filter(([, s]) => s) as [string, Suggestion][];
  if (!all.length) return null;
  const same = all.length === 2 && all[0][1].verdict === all[1][1].verdict;
  const rows = same ? [['Claude and Snip', all[0][1]] as [string, Suggestion]] : all;
  return (
    <div className="flex flex-col gap-1 md:max-w-[396px] shrink-0">
      {rows.map(([who, s]) => (
        <p key={who} className="m-0 text-[14px] leading-snug line-clamp-2">
          <span className={`font-semibold ${s.verdict === 'keep' ? 'text-[var(--color-up)]' : 'text-[var(--color-down)]'}`}>{who}: {s.verdict === 'keep' ? 'keep' : 'skip'}</span>
          <span className="text-m"> · {s.note}</span>
        </p>
      ))}
    </div>
  );
}
