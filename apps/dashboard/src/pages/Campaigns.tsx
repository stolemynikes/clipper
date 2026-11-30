import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ago, count, money, PLATFORM, post, useCampaign, useCampaigns, useReady, type Campaign } from '../api.ts';
import { ReadyList, waiting } from './Ready.tsx';
import { Counter, Empty, Icon, Page, Skeleton, Stat, useMore, useToast } from '../ui.tsx';

const FILTERS: [string, (c: Campaign) => boolean][] = [['All', () => true], ['Running', (c) => c.on], ['Can join', (c) => c.open && !c.on], ['Ended', (c) => !c.open]];
const tone = (c: Campaign) => !c.open || c.closed ? 'var(--color-f)' : /^(making clips|on)$/i.test(c.status) ? 'var(--color-up)' : c.on ? 'var(--color-a)' : 'var(--color-warn)';
const ends = (c: Campaign) => !c.open ? 'Ended' : c.daysLeft === 1 ? 'Last day' : `${c.daysLeft} days`;
const pay = (c: Campaign) => c.pool ? `${money(c.pool)} pool` : c.ratePer1k ? `${money(c.ratePer1k)} per 1K` : '—';
const GENRE = { podcast: 'Podcast: cropped to the speaker, bold captions', music: 'Music: whole frame, no captions, song stays on', show: 'Show: whole frame on a blurred background, clean captions', product: 'Product: whole frame, clean captions' } as const;

/** Budget left as on the CR card; nothing when CR shows no budget. */
function BudgetBar({ c }: { c: Campaign }) {
  if (!c.budget || c.left == null) return null;
  const pct = Math.max(0, Math.min(100, (c.left / c.budget) * 100));
  return <div className="flex flex-col gap-1.5 w-[150px]">
    <span className="text-[13px] whitespace-nowrap">{money(c.left)} of {money(c.budget)} left</span>
    <div className="bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget left"><i style={{ width: `${pct}%`, background: pct < 15 ? 'var(--color-warn)' : undefined }} /></div>
  </div>;
}

export function Campaigns() {
  const { data, isLoading } = useCampaigns();
  const [f, setF] = useState(0), [q, setQ] = useState('');
  const rows = (data ?? []).filter(FILTERS[f][1]).filter((c) => `${c.name} ${c.title ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => Number(b.on) - Number(a.on) || Number(b.open) - Number(a.open) || a.daysLeft - b.daysLeft);
  const more = useMore(rows, 25);
  const n = (i: number) => (data ?? []).filter(FILTERS[i][1]).length;
  const running = n(1), join = n(2);

  return (
    <Page kicker={`${running} running · ${join} to join`} title="Campaigns" right={<a href="#/discover" className="btn btn-1 no-underline"><Icon name="search" size={16} />Discover campaigns</a>}>
      <div className="flex flex-wrap gap-3 items-center shrink-0">
        <input className="field w-[280px] max-w-full" type="search" placeholder="Search streamers" aria-label="Search streamers" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="segs" role="group" aria-label="Filter">{FILTERS.map(([l], i) => <button key={l} className="seg" aria-pressed={f === i} onClick={() => setF(i)}>{l} <span className="num text-f">{data ? n(i) : ''}</span></button>)}</div>
      </div>
      <section className="card !p-0 flex flex-col md:flex-1 md:min-h-0 overflow-hidden">
        {isLoading ? <div className="p-5 flex flex-col gap-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
          : !rows.length ? <Empty icon="flag" title="Nothing here" text="No campaigns match this filter." />
          : <div className="scroll flex-1 min-h-0">
            <table className="tbl">
              <thead><tr><th>Streamer</th><th className="hidden lg:table-cell">Platform</th><th className="hidden md:table-cell">Pays</th><th className="r hidden md:table-cell">Your views</th><th className="r hidden sm:table-cell">Earned</th><th className="hidden md:table-cell">Time left</th><th>Status</th><th aria-hidden /></tr></thead>
              <tbody>{more.shown.map((c) => (
                <tr key={c.name} className="cursor-pointer" onClick={() => { location.hash = `#/campaigns/${c.name}`; }}>
                  <td><a href={`#/campaigns/${c.name}`} className="no-underline font-medium flex items-center gap-3"><span className="av" aria-hidden>{c.name[0].toUpperCase()}</span><span className="flex flex-col min-w-0"><span className="flex items-center gap-3">{c.name}{c.genre ? <span className="pill capitalize">{c.genre}</span> : null}</span>{c.title ? <span className="block text-f text-[13px] font-normal truncate max-w-[44vw] md:max-w-[40ch]">{c.title}</span> : null}</span></a></td>
                  <td className="hidden lg:table-cell text-m">{c.platforms.length ? <span className="flex gap-2.5">{c.platforms.map((k) => <span key={k} title={PLATFORM[k] ?? k}><Icon name={k === 'x' ? 'xlogo' : k} size={18} label={PLATFORM[k] ?? k} /></span>)}</span> : <span className="capitalize">{c.site.replace(/_/g, ' ')}</span>}</td>
                  <td className="hidden md:table-cell num"><div className="flex items-center gap-4"><span className="whitespace-nowrap min-w-[96px]">{pay(c)}</span><BudgetBar c={c} /></div></td>
                  <td className="r hidden md:table-cell num">{count(c.views)}</td>
                  <td className={`r hidden sm:table-cell num font-semibold ${c.earned > 0 ? 'text-up' : 'text-m'}`}>{money(c.earned)}</td>
                  <td className="hidden md:table-cell w-[160px]"><div className="flex flex-col gap-1.5"><span className={`text-[13px] num whitespace-nowrap ${c.open && c.daysLeft <= 2 ? 'text-warn' : 'text-m'}`}>{ends(c)}</span>
                    {/* shortcut: no start date stored, bar assumes a 30-day campaign */}
                    <div className="bar"><i style={{ width: `${c.open ? Math.min(100, (c.daysLeft / 30) * 100) : 0}%`, background: c.daysLeft <= 2 ? 'var(--color-warn)' : undefined }} /></div></div></td>
                  <td><div className="flex flex-col items-start gap-1"><span className="pill"><span className="dot" style={{ background: tone(c) }} />{c.closed ? <><span className="md:hidden">Closed</span><span className="hidden md:inline">Submissions closed</span></> : c.status}</span>{!c.closed && c.hint ? <span className="hidden md:inline text-f text-[13px] whitespace-nowrap">{c.hint}</span> : null}</div></td>
                  <td className="r text-f w-8"><Icon name="next" size={16} /></td>
                </tr>))}
              </tbody>
            </table>
            {more.sentinel}
          </div>}
        {rows.length ? more.footer : null}
      </section>
      <p className="text-[13px] text-f m-0 shrink-0">Earned is an estimate from views. The campaign checks every clip before it pays.</p>
    </Page>
  );
}

export function CampaignPage({ name }: { name: string }) {
  const { data: c, isLoading, error } = useCampaign(name);
  const qc = useQueryClient(), toast = useToast(), [busy, setBusy] = useState(false);
  const clips = useMore(c?.clips ?? [], 25);
  const ready = (useReady().data ?? []).filter((r) => r.streamer === name && waiting(r)), [tab, setTab] = useState<'clips' | 'ready' | null>(null);
  const shown = tab ?? (ready.length ? 'ready' : 'clips'); // open on Ready to post while something waits
  const back = <a href="#/campaigns" className="text-sm text-m no-underline flex items-center gap-1 w-fit hover:text-t transition-colors"><Icon name="back" size={16} />Campaigns</a>;
  if (error) return <Page back={back} title="Not found"><div className="card"><Empty icon="flag" title="No such campaign" text={`There is no campaign for ${name}.`} /></div></Page>;
  if (isLoading || !c) return <Page back={back} title={name}><div className="grid grid-cols-2 md:grid-cols-4 gap-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}</div></Page>;

  // Opt-in: off until the owner starts it. Study first (top clips), then the owner presses Make clips.
  const studying = c.stage === 'study', studied = Boolean(c.study?.finished);
  const act = async (what: 'on' | 'off' | 'clips') => {
    setBusy(true);
    try {
      await post(`/campaigns/${c.name}/${what}`);
      toast({ text: { off: `Stopped ${c.name}`, on: studying && !studied ? `Studying ${c.name}'s best clips first` : `Making ${c.name} clips`, clips: `Making ${c.name} clips` }[what], tone: what === 'off' ? 'down' : 'up' });
      qc.invalidateQueries();
    } catch { toast({ text: 'That did not work. Try again.', tone: 'down' }); }
    finally { setBusy(false); }
  };
  const share = c.pool && c.earned ? `${((c.earned / c.pool) * 100).toFixed(1)}% of the pool` : undefined;

  return (
    <Page back={back} kicker={`${c.closed ? 'Submissions closed' : c.status}${!c.closed && c.hint ? ` · ${c.hint.toLowerCase()}` : ''} · ${ends(c)}${c.open ? ' left' : ''}`} title={c.name}
      right={<div className="flex gap-3">
        {c.url ? <a className="btn" href={c.url} target="_blank" rel="noreferrer"><Icon name="link" size={16} />Open brief</a> : null}
        {c.open && c.on && studying ? <button className="btn btn-1" disabled={busy || !studied} title={studied ? undefined : 'Wait until the study is done'} onClick={() => act('clips')}>Make clips</button> : null}
        {c.open ? <button className={`btn ${c.on ? '' : 'btn-1'}`} disabled={busy} onClick={() => act(c.on ? 'off' : 'on')}>{c.on ? 'Stop' : studying && !studied ? 'Start study' : 'Start clips'}</button> : null}
      </div>}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 shrink-0">
        <Stat label={c.pool ? 'Pool' : 'Pays'}>{c.pool ? money(c.pool) : c.ratePer1k ? `${money(c.ratePer1k)}/1K` : '—'}</Stat>
        <Stat label="Your views"><Counter value={c.views} format={(n) => count(Math.round(n))} /></Stat>
        <Stat label="Your clips" sub={`${c.clips.filter((x) => x.submitted).length} sent to the campaign`}><Counter value={c.posts} format={(n) => count(Math.round(n))} /></Stat>
        <Stat label="Earned so far" sub={share}><span className={c.earned > 0 ? 'text-up' : ''}><Counter value={c.earned} format={money} /></span></Stat>
      </div>
      <div className="flex flex-col md:flex-row gap-6 md:flex-1 md:min-h-0">
        <div className="flex flex-col gap-4 flex-1 min-w-0 md:min-h-0">
        <div className="segs shrink-0 self-start" role="tablist" aria-label="Clips">
          {([['clips', 'Your clips', c.clips.length], ['ready', 'Ready to post', ready.length]] as const).map(([k, l, n]) => (
            <button key={k} role="tab" className="seg" aria-selected={shown === k} aria-pressed={shown === k} onClick={() => setTab(k)}>{l} <span className="num text-f">{n}</span></button>))}
        </div>
        {shown === 'ready' ? <ReadyList clips={ready} /> :
        <section className="card !p-0 flex flex-col flex-1 min-w-0 md:min-h-0 overflow-hidden">
          {c.clips.length ? <>
            <div className="scroll flex-1 min-h-0">
              <table className="tbl">
                <thead><tr><th>Your clips</th><th className="hidden md:table-cell">Posted on</th><th className="r">Views</th><th className="r">Earned</th></tr></thead>
                <tbody>{clips.shown.map((p) => (
                  <tr key={p.id}>
                    <td><div className="flex flex-col gap-1 min-w-0"><span className="font-medium truncate">{p.url ? <a href={p.url} target="_blank" rel="noreferrer" className="no-underline">{p.title ?? 'Untitled'}</a> : p.title ?? 'Untitled'}</span><span className="text-xs text-f">{p.postedAt ? ago(p.postedAt) : 'Not posted yet'}{p.submitted ? ' · sent' : ''}</span></div></td>
                    <td className="hidden md:table-cell text-m">{p.platform}</td>
                    <td className="r num">{count(p.views)}</td>
                    <td className={`r num font-semibold ${p.earned > 0 ? 'text-up' : 'text-m'}`}>{money(p.earned)}</td>
                  </tr>))}
                </tbody>
              </table>
              {clips.sentinel}
            </div>{clips.footer}</>
            : <Empty icon="upload" title="No clips posted yet" text="Kept clips for this campaign show up here with their views." />}
        </section>}
        </div>
        <div className="md:w-[340px] shrink-0 flex flex-col gap-4 md:min-h-0">
          <section className="card flex flex-col gap-3 shrink-0">
            <h2 className="text-[17px] font-semibold m-0">Payout</h2>
            <Row k="How it pays" v={c.pool ? 'Share of the pool, by views' : 'Per 1,000 views'} />
            {c.ratePer1k ? <Row k="Per 1K views" v={money(c.ratePer1k)} /> : null}
            {c.maxPerClip ? <Row k="Max per clip" v={money(c.maxPerClip)} /> : null}
            <Row k="Ends" v={new Date(c.endsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} />
          </section>
          {c.genre || c.disclosure ? <section className="card flex flex-col gap-3 shrink-0">
            <h2 className="text-[17px] font-semibold m-0">Snip also does</h2>
            {c.genre ? <Rule ok text={GENRE[c.genre]} /> : null}
            {c.disclosure ? <Rule ok text="#ad on every clip: Content Rewards rule (FTC)" /> : null}
          </section> : null}
          <section className="card flex flex-col gap-3 md:flex-1 md:min-h-0 scroll">
            <h2 className="text-[17px] font-semibold m-0">Rules</h2>
            <div className="flex flex-wrap gap-2">{c.platforms.map((p) => <span key={p} className="pill">{PLATFORM[p] ?? p}</span>)}</div>
            {c.tag ? <Rule ok text={`Tag ${c.tag}`} /> : null}
            {c.hashtags.length ? <Rule ok text={`Hashtags: ${c.hashtags.join(' ')}`} /> : null}
            {c.facts.map((f) => <Rule key={f} ok text={f} />)}
            {c.warnings.map((w) => <Rule key={w} text={w} />)}
          </section>
        </div>
      </div>
    </Page>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-3 text-sm"><span className="text-m">{k}</span><span className="num font-medium text-right">{v}</span></div>;
const Rule = ({ ok, text }: { ok?: boolean; text: string }) => <div className="flex items-start gap-3 text-sm"><Icon name={ok ? 'check' : 'alert'} className={`mt-px ${ok ? 'text-up' : 'text-warn'}`} /><span className={ok ? 'text-m' : ''}>{text}</span></div>;
