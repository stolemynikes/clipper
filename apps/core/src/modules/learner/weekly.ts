// Daily study per kind (gaming, talk, music): top Shorts of the past 2 days, plus the best and up to 3 weak Shorts of their channels (patterns.ts).
// Gaming tops also: What titles, pacing and captions win now.
// Feeds the title prompt (example titles) and caption chunking (words per line). Downloads are for analysis only and deleted after.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../../env.ts';
import { readHardwareConfig } from '../../hardware.ts';
import { logger } from '../../log.ts';
import { runCmd } from '../../proc.ts';
import { activeStreamers, isFootage, loadSettings, type StreamerConfig } from '../../config.ts';
import { channelShorts, hasYoutubeKey, type Short, topShorts } from '../../youtube.ts';
import { stopWhisper } from '../editor/whisper.ts';
import { askJson, useGpu } from '../judge/judge.ts';
import { CATEGORIES, type Kind, LABELS, type Row, saveRows, setNow, studied } from './patterns.ts';
import { factLines, shortFacts, type ShortFacts } from './short-analysis.ts';

const log = logger('weekly');
const DAY = 86_400_000;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const file = () => join(paths.dataDir, 'study', 'weekly.json');

export const weeklyDue = (now = Date.now()) => !existsSync(file()) || now - statSync(file()).mtimeMs > DAY; // daily: owner wants it learning all day

type Picked = { v: Short; kind: Kind; group: Row['group'] };

/** Per kind: one search.list (100 quota units) for the top Shorts, then 2 units per contrast channel. ~100 downloads + Whisper a day, mostly 30-60 min on the GPU. */
export async function weeklyShorts() {
  if (!hasYoutubeKey()) return log.info('weekly study skipped: no YOUTUBE_API_KEY');
  const model = readHardwareConfig()?.whisperModelVod ?? 'medium';
  const dir = join(paths.dataDir, 'study', 'weekly');
  mkdirSync(dir, { recursive: true });
  try {
    // Per campaign: one search.list (100 units) for its topic over 7 days (a single artist or streamer has few Shorts in 2), hashtags only, no downloads.
    for (const s of activeStreamers()) {
      const q = campaignQuery(s);
      if (!q) continue;
      try { saveTagScores(`campaign:${s.name}`, tagCounts(await topShorts(q, new Date(Date.now() - 7 * DAY), 50, { relevanceLanguage: 'en', regionCode: 'US' }), q)); }
      catch (e) { log.warn(`weekly: ${s.name} hashtags skipped: ${(e as Error).message.slice(0, 120)}`); }
    }
    for (const kind of Object.keys(CATEGORIES) as Kind[]) {
      const c = CATEGORIES[kind], name = c.label.toLowerCase();
      setNow({ what: `Finding popular ${name} Shorts`, kind, step: 'Searching YouTube', done: 0, total: 0 });
      // relevanceLanguage only ranks; keep Shorts whose uploader set English audio (unset = unknown, skipped).
      const found = await topShorts(c.query, new Date(Date.now() - 2 * DAY), 50, { ...(c.category && { videoCategoryId: c.category }), relevanceLanguage: 'en', regionCode: 'US' });
      try { saveTagScores(kind, tagCounts(found, c.query)); } catch (e) { log.warn(`weekly: hashtag scores skipped: ${(e as Error).message.slice(0, 120)}`); }
      const tops = found.filter((x) => x.lang.startsWith('en')).slice(0, c.top);
      const picks: Picked[] = tops.map((v) => ({ v, kind, group: 'top' }));
      const seen = studied(kind), channels = [...new Set(tops.map((v) => v.channelId))].slice(0, 8);
      for (const ch of channels) { // contrast inside one channel: same audience and style, so the difference is the clip itself
        try {
          const own = (await channelShorts(ch)).filter((v) => !seen.has(v.id)); // sorted by views
          if (own.length < 8) continue;
          const q = Math.floor(own.length / 4);
          // up to 3 weak ones from the bottom quarter: 1 a channel took ~4 days to reach NEED flops
          const best = own.slice(0, q).find((v) => !tops.some((t) => t.id === v.id)), weak = own.slice(-q).slice(-3);
          if (best) picks.push({ v: best, kind, group: 'top' });
          for (const v of weak) picks.push({ v, kind, group: 'flop' });
        } catch (e) { log.warn(`weekly: channel list failed: ${(e as Error).message.slice(0, 120)}`); }
      }
      const facts: { p: Picked; f: ShortFacts; laugh: number; cheer: number }[] = [];
      for (const [i, p] of picks.entries()) {
        setNow({ what: `Studying ${name} Shorts`, kind, step: 'Downloading and listening', done: i, total: picks.length });
        const mp4 = join(dir, `${p.v.id}.mp4`);
        try {
          if (!existsSync(mp4)) await runCmd('yt-dlp', ['-q', '--no-warnings', '-f', 'b[height<=1280]/b/bv*+ba', '--merge-output-format', 'mp4', '-o', mp4, p.v.url], { timeoutMs: 10 * 60_000 });
          const f = await shortFacts(p.v, mp4, model);
          let laugh = 0, cheer = 0;
          try {
            const m = JSON.parse(await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'music_detect.py'), JSON.stringify({ input: mp4 })], { timeoutMs: 5 * 60_000 }));
            laugh = m.laughMax ?? 0; cheer = m.cheerMax ?? 0;
          } catch (e) { log.warn(`weekly: sound check skipped ${p.v.id}: ${(e as Error).message.slice(0, 120)}`); }
          facts.push({ p, f, laugh, cheer });
          log.info(`weekly ${kind}/${p.group}: ${p.v.views} views "${p.v.title}"`);
        } catch (e) { log.warn(`weekly: skipped ${p.v.id}: ${(e as Error).message.slice(0, 150)}`); }
        finally { for (const f of readdirSync(dir)) if (f.startsWith(p.v.id)) rmSync(join(dir, f), { force: true }); }
      }
      stopWhisper(); // Whisper and the LLM don't both fit in 12 GB VRAM
      const gpu = await useGpu(loadSettings().judge?.awayMin ?? 10), rows: Row[] = [];
      for (const [i, { p, f, laugh, cheer }] of facts.entries()) {
        setNow({ what: `Learning why ${name} Shorts work`, kind, step: 'Labeling with the local model', done: i, total: facts.length });
        const l = await labelShort(f, kind, gpu).catch((e) => { log.warn(`weekly: label skipped ${f.id}: ${(e as Error).message.slice(0, 120)}`); return null; });
        if (!l) continue;
        // shortcut: a 0.3 YAMNet peak as "audible" is a guess; tune once rows show how the scores spread.
        rows.push({ id: f.id, kind, group: p.group, at: new Date().toISOString(), views: f.views, labels: l.labels, question: l.question,
          hook: f.hook.split(' ').filter(Boolean).length >= 2, laugh: laugh >= 0.3, cheer: cheer >= 0.3, fast: f.wordsPerSec >= 3, laughScore: +laugh.toFixed(3), cheerScore: +cheer.toFixed(3) });
      }
      saveRows(rows);
      if (kind === 'gaming') writeGaming(facts.filter((x) => tops.includes(x.p.v)).map((x) => x.f));
    }
  } finally { setNow(null); }
}

/** The local LLM picks up to 2 reasons from the fixed list; free text would not add up across Shorts. */
async function labelShort(f: ShortFacts, kind: Kind, gpu: boolean): Promise<{ labels: string[]; question: boolean }> {
  const j = await askJson(loadSettings().titles?.model ?? 'gemma4:12b', gpu,
    `A YouTube Short (${CATEGORIES[kind].label.toLowerCase()}). Title: "${f.title}"\nWhat is said: "${f.text || '(no speech)'}"\n\n` +
    `Pick at most 2 reasons from this list that best say why people watch it: ${LABELS.join(', ')}. ` +
    'Also say if someone in it asks the viewer a direct question (not a question to another person in the video).',
    { type: 'object', properties: { labels: { type: 'array', items: { type: 'string', enum: [...LABELS] } }, question: { type: 'boolean' } }, required: ['labels', 'question'] });
  return { labels: [...new Set((j.labels ?? []) as string[])].filter((x) => (LABELS as readonly string[]).includes(x)).slice(0, 2), question: j.question === true };
}

function writeGaming(out: ShortFacts[]) {
  const caps = out.filter((f) => f.look?.subs.present);
  const sum = [
    `# Top gaming Shorts, week of ${new Date().toISOString().slice(0, 10)} (${out.length} studied)\n`,
    `Median ${median(out.map((f) => f.durationSec)) ?? '?'}s, ${median(out.map((f) => f.wordsPerSec)) ?? '?'} words/s, ${median(out.map((f) => f.look?.cutsPerSec ?? 0)) ?? '?'} cuts/s.`,
    `Captions on ${caps.length}/${out.length}; position ${['top', 'middle', 'bottom'].map((p) => `${p} ${caps.filter((f) => f.look!.subs.position === p).length}`).join(', ')}.`,
    `Title header on screen: ${out.filter((f) => f.look?.subs.header).length}/${out.length}.\n`,
  ].join('\n');
  writeFileSync(join(paths.dataDir, 'study', 'weekly.md'), sum + '\n' + out.map((f) => `### ${f.views.toLocaleString('en-US')} views · ${f.channel} · ${f.title}\n${f.url}\n\n${factLines(f)}\n`).join('\n'));
  writeFileSync(file(), JSON.stringify({ at: new Date().toISOString(), shorts: out }, null, 1));
}

/** What the editor and title writer take from the last weekly study; empty until it has run. */
// Topic-free tags only: the study mixes games (#leagueoflegends, #rust, #chess), and a game tag on another game's clip misleads.
const NEUTRAL = new Set(['twitch', 'kick', 'gaming', 'gamer', 'clips', 'twitchclips', 'kickclips', 'streamer', 'streamers', 'streaming', 'livestream', 'funny', 'funnymoments', 'comedy', 'viral', 'highlights', 'memes']);

/** Neutral hashtags that 3+ top Shorts from 2+ channels use, minus any channel or streamer name (no other streamers' tags) and the ones we always add. Max 3. */
export function genericHashtags(shorts: Pick<ShortFacts, 'channel' | 'hashtags'>[], names: string[] = []) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const banned = [...shorts.map((f) => norm(f.channel)), ...names.map(norm)].filter((n) => n.length >= 3);
  const seen = new Map<string, Set<string>>(), uses = new Map<string, number>();
  for (const f of shorts) for (const h of new Set(f.hashtags.map(norm))) { uses.set(h, (uses.get(h) ?? 0) + 1); seen.set(h, (seen.get(h) ?? new Set()).add(f.channel)); }
  return [...uses].filter(([h, n]) => NEUTRAL.has(h) && n >= 3 && seen.get(h)!.size >= 2 && !banned.some((b) => h.includes(b) || b.includes(h)))
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => `#${h}`);
}

const ALWAYS = new Set(['shorts', 'short', 'youtubeshorts', 'shortsfeed', 'shortsvideo', 'fyp', 'foryou', 'foryoupage', 'reels', 'subscribe', 'shortvideo', 'ytshorts', 'youtube', 'video']); // added by us (or a synonym), or not about the video; generic tags like #viral go through the lift test
const tagFile = () => join(paths.dataDir, 'study', 'hashtags.json');
/** lift: average views of Shorts with the tag / without it, same searches (2 = twice the views). Absent when the day has no baseline. */
export type TagScore = { tag: string; score: number; shorts: number; channels: number; lift?: number };
const ALL = '*'; // TagCount key holding every Short of the search: the baseline for lift (never a tag: norm strips '*')

/** Per tag: the Shorts that use it, as [video id, channel, log10 views]; key '*' holds every Short. Kept per day so 7 days pool without counting a Short twice. */
export type TagCount = Record<string, [string, string, number][]>;

/** Hashtags in title + description of the Shorts, minus filler, the search words, channel names and other languages. No thresholds: poolTags applies them. */
export function tagCounts(shorts: Pick<Short, 'id' | 'title' | 'description' | 'channel' | 'views' | 'lang'>[], query = ''): TagCount {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const echo = norm(query); // the search matched this text, so its tag is inflated
  shorts = shorts.filter((f) => f.lang.startsWith('en')); // our posts are English: other-language tags only add noise
  const banned = shorts.map((f) => norm(f.channel)).filter((n) => n.length >= 3);
  const out: TagCount = { [ALL]: shorts.map((f) => [f.id, f.channel, Math.log10(f.views + 10)]) };
  for (const f of shorts) for (const h of new Set((`${f.title} ${f.description}`.match(/#[\p{L}\p{N}_]+/gu) ?? []).map(norm))) {
    if (h.length < 3 || ALWAYS.has(h) || h === echo || banned.some((b) => h.includes(b) || b.startsWith(h))) continue; // startsWith: #joerogan on "Joe Rogan Clips"; a generic #podcast on "X Podcast" stays
    (out[h] ??= []).push([f.id, f.channel, Math.log10(f.views + 10)]);
  }
  return out;
}

/** Days of counts pooled per Short (latest day wins); 3+ Shorts from 2+ channels. With a baseline, ranked by lift (shrunk toward 1 for few Shorts) and only tags that beat the
 * Shorts without them; else by summed log views. Only tag, video id and channel are kept (API policy: no titles or descriptions past 30 days). */
export function poolTags(days: TagCount[], max = 10): TagScore[] {
  const acc = new Map<string, Map<string, [string, number]>>();
  for (const d of days) for (const [h, uses] of Object.entries(d)) for (const [id, ch, w] of uses) (acc.get(h) ?? acc.set(h, new Map()).get(h)!).set(id, [ch, w]);
  const all = acc.get(ALL); acc.delete(ALL);
  const mean = (ws: number[]) => ws.reduce((a, w) => a + w, 0) / ws.length;
  return [...acc].map(([tag, m]) => {
    const t: TagScore = { tag: `#${tag}`, score: +[...m.values()].reduce((a, [, w]) => a + w, 0).toFixed(1), shorts: m.size, channels: new Set([...m.values()].map(([c]) => c)).size };
    const rest = all ? [...all].filter(([id]) => !m.has(id)).map(([, [, w]]) => w) : [];
    if (!rest.length) return { t, rank: t.score };
    const d = mean([...m.values()].map(([, w]) => w)) - mean(rest); // log10 views gap
    return { t: { ...t, lift: +(10 ** d).toFixed(2) }, rank: d * m.size / (m.size + 5) };
  }).filter(({ t }) => t.shorts >= 3 && t.channels >= 2 && (t.lift ?? 2) > 1).sort((x, y) => y.rank - x.rank).slice(0, max).map(({ t }) => t);
}
export const tagScores = (shorts: Parameters<typeof tagCounts>[0], query = '', max = 10) => poolTags([tagCounts(shorts, query)], max);

export type SavedTags = { at: string; tags: TagScore[]; days?: Record<string, TagCount> };
/** Saves one study run under a kind ("music") or a campaign ("campaign:clix") and re-pools the last 7 days. */
export function saveTagScores(key: string, counts: TagCount, now = new Date()) {
  const all = savedTags(), from = new Date(now.getTime() - 7 * DAY).toISOString().slice(0, 10);
  const days = Object.fromEntries(Object.entries({ ...all[key]?.days, [now.toISOString().slice(0, 10)]: counts }).filter(([d]) => d > from));
  writeFileSync(tagFile(), JSON.stringify({ ...all, [key]: { at: now.toISOString(), tags: poolTags(Object.values(days)), days } }, null, 1));
}
/** Last pooled hashtag scores per kind or campaign, {} until the study ran. */
export function savedTags(): Record<string, SavedTags> {
  try { return JSON.parse(readFileSync(tagFile(), 'utf8')); } catch { return {}; }
}

/** What to search for a campaign's own hashtags: its first required hashtag, else the stream channel. Footage without hashtags has no topic word. */
export function campaignQuery(s: Pick<StreamerConfig, 'platform' | 'genre' | 'channel' | 'campaign'>): string | null {
  const h = (s.campaign?.rules?.hashtags as unknown[] | undefined)?.map(String).find((x) => x.replace('#', '').length >= 3);
  return h ? h.replace('#', '') : isFootage(s) ? null : s.channel;
}

/** Busiest 5-hour upload window of the top Shorts in US Eastern hours, or null unless 10+ Shorts and 40%+ of them fall inside it. */
export function peakWindow(utcHours: number[]): [number, number] | null {
  // shortcut: fixed UTC-5 (EST, Nov-Mar), off by one hour in summer; store publishedAt in ShortFacts if that matters.
  const et = utcHours.map((h) => (h + 19) % 24);
  const best = Array.from({ length: 20 }, (_, from) => ({ from, n: et.filter((h) => h >= from && h < from + 5).length })).sort((a, b) => b.n - a.n)[0];
  return et.length >= 10 && best.n / et.length >= 0.4 ? [best.from, best.from + 5] : null;
}
/** Share of top Shorts whose description links or credits the source stream. */
export const sourceShare = (descs: string[]) => descs.length ? descs.filter((d) => /twitch\.tv\/|kick\.com\/|clip from|source:|full video/i.test(d)).length / descs.length : null;

export function weeklyInsights(names: string[] = []): { at: string | null; titles: string[]; wordsPerLine: number | null; hashtags: string[]; titleLen: number | null; postHours: [number, number] | null; sourceShare: number | null } {
  try {
    const { at, shorts } = JSON.parse(readFileSync(file(), 'utf8')) as { at: string; shorts: ShortFacts[] };
    const wpl = shorts.map((f) => f.look?.subs.wordsPerLine).filter((x): x is number => !!x);
    // shortcut: wordsPerLine undercounts when captions highlight word by word (each color change counts as a new line); clamp 2-4.
    return { at, titles: [...shorts].sort((a, b) => b.views - a.views).slice(0, 5).map((f) => f.title), wordsPerLine: wpl.length >= 5 ? Math.min(4, Math.max(2, Math.round(median(wpl)))) : null,
      hashtags: genericHashtags(shorts, names), titleLen: shorts.length >= 5 ? Math.min(100, Math.max(30, median(shorts.map((f) => f.title.length)))) : null,
      postHours: peakWindow(shorts.map((f) => f.hour)), sourceShare: shorts.length >= 10 ? sourceShare(shorts.map((f) => f.description)) : null };
  } catch { return { at: null, titles: [], wordsPerLine: null, hashtags: [], titleLen: null, postHours: null, sourceShare: null }; }
}
