import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { post, type Proposal, short, useProposals } from '../api.ts';
import { Empty, Icon, Page, Skeleton, useToast } from '../ui.tsx';
import { Switch } from './Settings.tsx';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const STATUS: Record<Proposal['status'], string> = { testing: 'Testing', ready: 'Ready to decide', approved: 'Live', rejected: 'Rejected' };
const label = (p: Proposal) => (p.status === 'approved' && p.off ? 'Off' : STATUS[p.status]);
/** Streamers a proposal is limited to; empty = all clips of its kind. */
const only = (p: Proposal) => Object.keys(p.change.gameCrop ?? {});
const nameOf = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One line per proposal, plain words: what the owner pastes to Claude. */
function summary(ps: Proposal[]) {
  return ps.map((p) => {
    const s = p.untested ? (p.evidence ?? 'from study, not tested') : p.score ? `wins ${p.score.wins} of ${p.score.n} (${pct(p.score.share)}, likely ${pct(p.score.low)}-${pct(p.score.high)})` : `${p.allPairs} of 20 tests`;
    const aa = p.aa.biased ? ', judge leans to one side: score not trusted' : p.aa.n ? `, judge check ${p.aa.n}x ok` : '';
    return `- ${p.title} [${label(p)}]: ${s}${aa}`;
  }).join('\n');
}

function Score({ p }: { p: Proposal }) {
  if (p.untested) return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-3">
        <span className="num text-5xl font-bold leading-none text-f">?</span>
        <span className="text-lg font-semibold text-warn">Not tested: real views decide</span>
      </div>
      <p className="text-sm text-m">{p.evidence ?? 'From study, not tested. The judge cannot rate this, so real views after posting will show if it helps.'}</p>
      {p.change.titleExamples?.length ? <ul className="text-sm flex flex-col gap-1 list-disc pl-5">{p.change.titleExamples.map((t) => <li key={t}>{t}</li>)}</ul> : null}
    </div>);
  if (!p.score) return <p className="text-sm text-m">{p.allPairs} of 20 tests done. The score shows after 20.</p>;
  const { wins, n, share, low, high } = p.score, unclear = low <= 0.5 && high >= 0.5;
  const tone = unclear ? 'text-warn' : share > 0.5 ? 'text-up' : 'text-down', bg = unclear ? 'bg-warn' : share > 0.5 ? 'bg-up' : 'bg-down';
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline gap-3">
        <span className={`num text-5xl font-bold leading-none ${tone}`}>{pct(share)}</span>
        <span className={`text-lg font-semibold ${tone}`}>{unclear ? 'Unclear' : share > 0.5 ? 'Better' : 'Worse'}</span>
      </div>
      {/* likely range as a band, 50% = no difference */}
      <div className="relative h-2 my-2 rounded-full bg-r" role="img" aria-label={`Likely between ${pct(low)} and ${pct(high)}, 50% means no difference`}>
        <div className={`absolute inset-y-0 rounded-full opacity-40 ${bg}`} style={{ left: pct(low), width: pct(high - low) }} />
        <div className={`absolute -inset-y-1 w-1 rounded-full ${bg}`} style={{ left: `calc(${pct(share)} - 2px)` }} />
        <div className="absolute -inset-y-1.5 left-1/2 w-px bg-m" />
      </div>
      <p className="text-sm font-semibold">New version wins {wins % 1 ? wins.toFixed(1) : wins} of {n}</p>
      <p className="text-sm text-m">Probably between {pct(low)} and {pct(high)}. {unclear ? 'That includes 50%, so it could still be luck.' : share > 0.5 ? 'Clearly better than the current version.' : 'Clearly worse than the current version.'}</p>
    </div>
  );
}

/** Real views of own posts before vs after going live: the check that matters for money. */
function Views({ v }: { v: NonNullable<Proposal['views']> }) {
  const { before: b, after: a, enough } = v, posts = (n: number) => `${n} post${n === 1 ? '' : 's'}`;
  if (b.n < enough || a.n < enough || b.median == null || a.median == null)
    return <p className="text-sm text-m">Real views: {posts(a.n)} since it went live, {posts(b.n)} in the 2 weeks before. The comparison shows once both have {enough}.</p>;
  const diff = a.median / Math.max(1, b.median) - 1;
  return (
    <p className="text-sm">Real views, typical post after 2 days: <span className="num font-semibold">{short(b.median)}</span> before ({posts(b.n)}), <span className="num font-semibold">{short(a.median)}</span> since ({posts(a.n)}).{' '}
      <span className="text-m">{Math.abs(diff) < 0.1 ? 'About the same.' : diff > 0 ? `${Math.round(diff * 100)}% more.` : `${Math.round(-diff * 100)}% fewer.`} Other things change too, so read it as a hint.</span></p>);
}

function Card({ p }: { p: Proposal }) {
  const qc = useQueryClient(), toast = useToast(), [busy, setBusy] = useState(false);
  const act = async (what: 'approve' | 'reject' | 'on' | 'off') => {
    setBusy(true);
    const done = { approve: 'Approved: new clips use this now', reject: 'Rejected', on: 'Switched on: new clips use this again', off: 'Switched off: new clips no longer use this' }[what];
    try { await post(`/proposals/${p.id}/${what}`); toast({ text: done, tone: what === 'approve' || what === 'on' ? 'up' : 'down' }); await qc.invalidateQueries({ queryKey: ['proposals'] }); }
    catch { toast({ text: 'That did not work. Try again.', tone: 'down' }); }
    finally { setBusy(false); }
  };
  const open = (p.status === 'testing' || p.status === 'ready') && (p.untested || p.allPairs >= 20); // no choice before the tests are done
  return (
    <section className="card flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1 min-w-0"><h2 className="text-lg font-semibold">{p.title}</h2><p className="text-sm text-m">{p.why}</p></div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="kicker">{label(p)}</span>
          {only(p).length ? <span className="text-xs px-2 py-0.5 rounded-full border border-line text-m">Only {only(p).map(nameOf).join(', ')}</span> : null}
        </div>
      </div>
      <Score p={p} />
      {p.views ? <Views v={p.views} /> : null}
      {p.aa.biased
        ? <p className="text-sm flex items-center gap-2"><Icon name="alert" size={16} /> The judge leans toward one side even when both clips are the same. Do not trust this score yet.</p>
        : p.aa.n ? <p className="text-sm text-m">Judge check: shown the same clip twice {p.aa.n} times, no lean found.</p> : null}
      {p.frames.length ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {p.frames.slice(0, 2).flatMap((f) => [['Now', f.old], ['New', f.new]].map(([label, file]) => (
            <figure key={file} className="flex flex-col gap-1">
              <img src={`/proposal-frame/${p.id}/${file}`} alt={`${label} version, practice clip ${f.clipId}`} loading="lazy" className="rounded-xl border border-line w-full aspect-[9/16] object-cover" />
              <figcaption className="kicker">{label}</figcaption>
            </figure>)))}
        </div>) : null}
      {open ? (
        <div className="flex gap-3">
          <button className="btn btn-1" disabled={busy} onClick={() => act('approve')}><Icon name="check" size={16} /> Approve</button>
          <button className="btn" disabled={busy} onClick={() => act('reject')}><Icon name="x" size={16} /> Reject</button>
        </div>) : p.status === 'approved' ? (
        <div className="flex items-center gap-3 text-sm">
          <Switch on={!p.off} label={`sw-${p.id}`} busy={busy} onClick={() => act(p.off ? 'on' : 'off')} />
          <span id={`sw-${p.id}`}>{p.off ? 'Off: new clips do not use this' : 'On: new clips use this'}</span>
        </div>) : null}
    </section>
  );
}

const KINDS: Record<Proposal['kind'], string> = { gaming: 'Streams and gaming', talk: 'Podcasts and shows', music: 'Music' };
const SHORT: Record<Proposal['kind'], string> = { gaming: 'Gaming', talk: 'Podcasts', music: 'Music' }; // all three tabs fit on a phone

/** Night practice results: each proposal is one editing change, tested by comparing the same moment rendered both ways. */
export function Proposals() {
  const { data } = useProposals(), toast = useToast(), [tab, setTab] = useState<Proposal['kind']>('gaming'), [who, setWho] = useState<string | null>(null);
  if (!data) return <Page title="Proposals"><div className="flex flex-col gap-3">{[1, 2].map((i) => <Skeleton key={i} className="h-48" />)}</div></Page>;
  const order = { ready: 0, testing: 1, approved: 2, rejected: 3 };
  const ps = [...data].filter((p) => p.kind === tab).sort((a, b) => order[a.status] - order[b.status]);
  const general = ps.filter((p) => !only(p).length), names = [...new Set(ps.flatMap(only))].sort();
  const mine = ps.filter((p) => only(p).length && (!who || only(p).includes(who)));
  const grid = (list: Proposal[]) => <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4 content-start">{list.map((p) => <Card key={p.id} p={p} />)}</div>;
  const copy = async () => { try { await navigator.clipboard.writeText(summary(ps)); toast({ text: 'Summary copied', tone: 'up' }); } catch { toast({ text: 'Copy failed', tone: 'down' }); } };
  return (
    <Page kicker="Learned from practice clips at night" title="Proposals" right={ps.length ? <button className="btn" onClick={copy}>Copy summary</button> : undefined}>
      <div className="flex gap-2 mb-4 overflow-x-auto -mx-1 px-1" role="tablist" aria-label="Kind of clip">
        {(Object.keys(KINDS) as Proposal['kind'][]).map((k) => (
          <button key={k} role="tab" className="seg whitespace-nowrap shrink-0" aria-selected={tab === k} aria-pressed={tab === k} onClick={() => { setTab(k); setWho(null); }}>
            <span className="sm:hidden">{SHORT[k]}</span><span className="hidden sm:inline">{KINDS[k]}</span> <span className="num text-f">{data.filter((p) => p.kind === k).length}</span></button>))}
      </div>
      {ps.length ? (
        <div className="scroll flex-1 min-h-0 -mr-2 pr-2"><div className="flex flex-col gap-8 pb-6">
          {general.length ? <div className="flex flex-col gap-3"><h2 className="kicker">For all clips</h2>{grid(general)}</div> : null}
          {names.length ? (
            <div className="flex flex-col gap-3">
              <h2 className="kicker">Per streamer</h2>
              <div className="segs w-fit flex-wrap" role="group" aria-label="Streamer">
                {[null, ...names].map((n) => <button key={n ?? 'all'} className="seg" aria-pressed={who === n} onClick={() => setWho(n)}>{n ? nameOf(n) : 'All streamers'}</button>)}
              </div>
              {grid(mine)}
            </div>) : null}
        </div></div>)
        : <Empty icon="smile" title="No proposals yet" text={`Turn on Practice at night in Settings. ${KINDS[tab]} proposals show up here after practice clips of that kind.`} />}
    </Page>
  );
}
