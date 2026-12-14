import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { ago, money, PLATFORM, post, useDiscover, type DiscoverCampaign } from '../api.ts';
import { Empty, Icon, Page, Skeleton, useToast } from '../ui.tsx';

const JOINED = 'Already joined';
const FILTERS: [string, (c: DiscoverCampaign) => boolean][] = [['Can join', (c) => !c.why], ['Joined', (c) => c.why === JOINED], ['All', () => true]];
const PLATS = ['tiktok', 'youtube', 'instagram'];
const best = (c: DiscoverCampaign) => Math.max(0, ...c.pays.map((p) => p.ratePer1k));
const SORTS: [string, (a: DiscoverCampaign, b: DiscoverCampaign) => number][] = [
  ['Most budget', (a, b) => b.left - a.left], ['Best pay', (a, b) => best(b) - best(a)], ['Most time', (a, b) => (b.daysLeft ?? -1) - (a.daysLeft ?? -1)]];
const rate = (p: DiscoverCampaign['pays'][number], pool: boolean) => pool ? 'Share of pool' : `${money(p.ratePer1k)} per 1K${p.maxPerClip ? ` · max ${money(p.maxPerClip)}` : ''}`;

/** Every Content Rewards campaign from the last look. Joinable ones get a Join button; the rest say in plain words why not. */
export function Discover() {
  const { data, isLoading } = useDiscover(), qc = useQueryClient(), toast = useToast();
  const [f, setF] = useState(0), [busy, setBusy] = useState(false), [plat, setPlat] = useState(''), [sort, setSort] = useState(0);
  const all = (data?.campaigns ?? []).filter((c) => !plat || c.pays.some((p) => p.platform === plat));
  const rows = all.filter(FILTERS[f][1]).sort(SORTS[sort][1]);
  const n = (i: number) => all.filter(FILTERS[i][1]).length;

  // One toast when a join this page started finishes.
  const watching = useRef(new Set<string>());
  useEffect(() => {
    for (const c of all) {
      if (c.joining) { watching.current.add(c.id); continue; }
      if (!watching.current.delete(c.id)) continue;
      if (c.why === JOINED) { toast({ text: `Joined ${c.name}. ${c.streamer ? 'Studying top clips now.' : 'Switch it on to make clips from their videos.'}`, tone: 'up' }); qc.invalidateQueries({ queryKey: ['campaigns'] }); }
      else toast({ text: `Could not join ${c.name}`, tone: 'down' });
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const scan = async () => {
    setBusy(true);
    try { await post('/discover/scan'); toast({ text: 'Looking through Content Rewards. This takes a few minutes.', tone: 'info' }); await qc.invalidateQueries({ queryKey: ['discover'] }); }
    catch { toast({ text: 'That did not work. Try again.', tone: 'down' }); }
    setBusy(false);
  };
  const join = async (c: DiscoverCampaign) => {
    try { await post(`/discover/${c.id}/join`); watching.current.add(c.id); toast({ text: `Joining ${c.name}…`, tone: 'info' }); await qc.invalidateQueries({ queryKey: ['discover'] }); }
    catch { toast({ text: 'That did not work. Try again.', tone: 'down' }); }
  };

  const scanning = Boolean(data?.scanning || busy);
  return (
    <Page back={<a href="#/campaigns" className="text-sm text-m no-underline flex items-center gap-1 w-fit hover:text-t transition-colors"><Icon name="back" size={16} />Campaigns</a>}
      kicker={data?.at ? `Last looked ${ago(Date.parse(data.at))} · ${n(0)} you can join` : 'Content Rewards'} title="Discover campaigns"
      right={<button className="btn btn-1" onClick={scan} disabled={scanning} aria-busy={scanning}>{scanning ? <span className="spin" aria-hidden /> : <Icon name="search" size={16} />}{scanning ? 'Looking…' : 'Look for campaigns'}</button>}>
      {data?.scanError && !scanning ? <p className="card !py-3 text-sm text-warn m-0 shrink-0 flex items-center gap-2" role="alert"><Icon name="alert" size={16} />The last look failed. Is the Content Rewards Chrome open and logged in?</p> : null}
      <div className="segs shrink-0 self-start" role="group" aria-label="Filter">{FILTERS.map(([l], i) => <button key={l} className="seg" aria-pressed={f === i} onClick={() => setF(i)}>{l} <span className="num text-f">{data ? n(i) : ''}</span></button>)}</div>
      <div className="flex flex-wrap gap-3 shrink-0">
        <div className="segs" role="group" aria-label="Platform">{['', ...PLATS].map((k) => <button key={k || 'all'} className="seg" aria-pressed={plat === k} onClick={() => setPlat(k)}>{k ? PLATFORM[k].split(' ')[0] : 'Any platform'}</button>)}</div>
        <div className="segs" role="group" aria-label="Sort">{SORTS.map(([l], i) => <button key={l} className="seg" aria-pressed={sort === i} onClick={() => setSort(i)}>{l}</button>)}</div>
      </div>
      {isLoading ? <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-48" />)}</div>
        : !rows.length ? <div className="card flex flex-1"><Empty icon="search" title={data?.at ? 'Nothing here' : 'No campaigns yet'}
          text={data?.at ? 'No campaigns match this filter. New ones show up every day.' : 'Press "Look for campaigns". Snip opens Content Rewards like a person would and lists everything.'} /></div>
        : <div className="scroll flex-1 min-h-0 -mr-2 pr-2"><div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 min-[2200px]:grid-cols-4 gap-4 content-start pb-6">
          <AnimatePresence initial={false}>{rows.map((c) => <Card key={c.id} c={c} onJoin={() => join(c)} />)}</AnimatePresence>
        </div></div>}
    </Page>
  );
}

/** A failed join in plain words, not a stack trace. */
const joinFail = (e: string) => /card not found/i.test(e) ? 'Snip could not find this campaign on Content Rewards. Look for campaigns again, then retry.'
  : /timeout|timed out/i.test(e) ? 'Content Rewards or the brief reader took too long. Try again.'
  : e.replace(/^Error:\s*/, '').split('\n')[0].slice(0, 140);

function Card({ c, onJoin }: { c: DiscoverCampaign; onJoin: () => void }) {
  const leftPct = c.budget ? Math.max(0, Math.min(100, (c.left / c.budget) * 100)) : 0;
  return (
    <motion.section layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
      className={`card flex flex-col gap-4 ${c.why && c.why !== JOINED ? 'opacity-75' : ''}`}>
      <div className="flex items-start gap-3">
        <span className="av !w-10 !h-10 !rounded-[12px] !text-sm" aria-hidden>{(c.streamer ?? c.name)[0].toUpperCase()}</span>
        <div className="flex flex-col min-w-0 flex-1"><span className="font-semibold leading-snug line-clamp-2">{c.name}</span>
          <span className="text-sm text-m truncate">{c.streamer ? `twitch.tv/${c.streamer}` : !c.why || c.why === JOINED ? 'Their own videos' : 'No Twitch channel'}{c.org ? ` · ${c.org}` : ''}</span></div>
        <a href={c.url} target="_blank" rel="noreferrer" className="btn !w-11 !h-11 !p-0 shrink-0 justify-center" aria-label={`Open ${c.name} on Content Rewards`} title="Open on Content Rewards"><Icon name="link" size={16} /></a>
      </div>
      {c.about ? <p className="text-sm text-m m-0 line-clamp-2" title={c.about}>{c.about}</p> : null}
      <ul className="flex flex-col gap-1.5 m-0 p-0 list-none text-sm">
        {c.pays.length ? c.pays.map((p) => <li key={p.platform} className="flex justify-between gap-3"><span className="text-m">{PLATFORM[p.platform] ?? p.platform}</span><span className="num">{rate(p, c.pool)}</span></li>)
          : <li className="text-m">No paying platform listed</li>}
      </ul>
      <div className="flex flex-col gap-1.5 mt-auto">
        <div className="flex justify-between text-[13px]"><span className="text-m">{c.pool ? 'Pool' : 'Budget'} left{c.daysLeft != null ? <span title="Guess from how fast the money was spent since launch, not an end date"> · {c.daysLeft > 90 ? 'lasts 90+ days' : c.daysLeft < 1 ? 'about to run out' : `runs out in ~${c.daysLeft} ${c.daysLeft === 1 ? 'day' : 'days'}`}</span> : null}</span><span className="num">{money(c.left)} of {money(c.budget)}</span></div>
        <div className="bar" role="progressbar" aria-valuenow={Math.round(leftPct)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget left"><i style={{ width: `${leftPct}%`, background: leftPct < 15 ? 'var(--color-warn)' : undefined }} /></div>
      </div>
      {c.joinError && !c.joining && c.why !== JOINED ? <p className="text-[13px] text-warn m-0 break-words">Last try failed: {joinFail(c.joinError)}</p> : null}
      {c.why === JOINED ? <a href={c.streamer ? `#/campaigns/${c.streamer}` : '#/campaigns'} className="btn no-underline"><Icon name="check" size={16} />Joined · open campaign</a>
        : c.why ? <p className="text-[13px] text-m m-0 flex items-start gap-2"><span className="dot shrink-0 mt-[5px]" style={{ background: 'var(--color-f)' }} />{c.why}</p>
        : <button className="btn btn-1" onClick={onJoin} disabled={c.joining} aria-busy={c.joining}>{c.joining ? <><span className="spin" aria-hidden />Joining…</> : <><Icon name="plus" size={16} />Join</>}</button>}
    </motion.section>
  );
}
