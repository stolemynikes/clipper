// Snip's own pre-sort: the local model suggests keep or skip per clip, like Claude did by hand.
// The owner still decides; agreement with their decisions shows when it can be trusted (see agreement()).
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { clips } from '../../db/schema.ts';

export interface Suggestion { verdict: 'keep' | 'skip'; note: string; model?: string; at?: number }
export interface Example { title: string | null; transcript: string | null; kept: boolean; reason?: string | null }

export const PRESORT_FORMAT = { type: 'object', properties: { verdict: { type: 'string', enum: ['keep', 'skip'] }, note: { type: 'string' } }, required: ['verdict', 'note'] };

const said = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').slice(0, 220) || '(no speech)';

/** Prompt: the owner's recent decisions as examples, then this clip. Images: 6 frames in time order. */
export function presortPrompt(streamer: string, clip: { title: string | null; transcript: string | null; seconds: number; viewerClips: number; heard?: string }, examples: Example[]): string {
  const ex = examples.map((e) => `- "${e.title ?? 'no title'}" | said: ${said(e.transcript)} -> ${e.kept ? 'KEEP' : `SKIP${e.reason ? ` (${e.reason})` : ''}`}`).join('\n');
  return `You pre-sort short vertical clips (TikTok/Shorts) cut from ${streamer}'s streams or videos. The owner keeps a clip only if something actually happens that a stranger would watch to the end: a clear reaction, a punchline, a fail, a surprise, real emotion or a strong line. They skip setup and small talk, thanking subs or gifts, instructions, dark or unreadable shots, clips without speech where nothing visible happens, and clips that stop before the payoff.
${ex ? `\nThe owner's recent decisions on this streamer:\n${ex}\n` : ''}
The images are 6 frames from this clip, in time order. Length ${clip.seconds}s. Viewers made ${clip.viewerClips} Twitch clips of this moment.
Title: "${clip.title ?? 'none'}"
Said: ${said(clip.transcript)}
Heard (audio detector): ${clip.heard || 'nothing special'}

Most clips should be skipped; keep only clear moments. Return JSON: "verdict" keep or skip, "note" one short plain sentence why (max 15 words, no scores).`;
}

/** Owner's last decisions for this streamer, as prompt examples (balanced: both kept and skipped). */
export function examples(db: Db, streamerId: number, n = 12): Example[] {
  const rows = db.$client.prepare(`select c.title, c.transcript, c.status, json_extract(c.compliance, '$.skipReason') reason from clips c
    join moments m on m.id = c.moment_id join sources so on so.id = m.source_id
    where so.streamer_id = ? and c.status in ('approved', 'posted', 'rejected') order by c.id desc limit 200`).all(streamerId) as { title: string | null; transcript: string | null; status: string; reason: string | null }[];
  const kept = rows.filter((r) => r.status !== 'rejected').slice(0, n / 2), skipped = rows.filter((r) => r.status === 'rejected').slice(0, n / 2);
  return [...kept, ...skipped].map((r) => ({ title: r.title, transcript: r.transcript, kept: r.status !== 'rejected', reason: r.reason }));
}

export function saveSuggestion(db: Db, clipId: number, key: 'snip' | 'claude', s: Suggestion) {
  const clip = db.select().from(clips).where(eq(clips.id, clipId)).get();
  if (!clip) return;
  db.update(clips).set({ compliance: { ...(clip.compliance as object), [key]: { ...s, note: s.note.slice(0, 200), at: Date.now() } } as any }).where(eq(clips.id, clipId)).run();
}

/** The audio detector's findings (YAMNet laugh/cheer/music) in plain words, so the model 'hears' the clip. */
export function heard(m: { laughMax?: number; cheerMax?: number; musicRatio?: number } | null | undefined): string {
  if (!m) return '';
  const lvl = (x = 0) => (x >= 0.6 ? 'loud ' : x >= 0.3 ? '' : null);
  return [lvl(m.laughMax) !== null && `${lvl(m.laughMax)}laughing`, lvl(m.cheerMax) !== null && `${lvl(m.cheerMax)}cheering or screaming`, (m.musicRatio ?? 0) >= 0.3 && 'music most of the time']
    .filter(Boolean).join(', ');
}

export interface Agreement { who: 'snip' | 'claude'; keep: { n: number; right: number }; skip: { n: number; right: number } }

/** How often a suggestion matched the owner's final decision, split by what was suggested. */
export function agreement(rows: { who: 'snip' | 'claude'; verdict: string; status: string }[]): Agreement[] {
  return (['snip', 'claude'] as const).map((who) => {
    const a: Agreement = { who, keep: { n: 0, right: 0 }, skip: { n: 0, right: 0 } };
    for (const r of rows.filter((x) => x.who === who)) {
      const side = r.verdict === 'keep' ? a.keep : a.skip;
      side.n++;
      if ((r.status === 'rejected') === (r.verdict === 'skip')) side.right++;
    }
    return a;
  }).filter((a) => a.keep.n + a.skip.n > 0);
}

export const agreementRows = (db: Db) => db.$client.prepare(`select 'snip' who, json_extract(compliance, '$.snip.verdict') verdict, status from clips
  where status in ('approved', 'posted', 'rejected') and json_extract(compliance, '$.snip.verdict') is not null
  union all select 'claude', json_extract(compliance, '$.claude.verdict'), status from clips
  where status in ('approved', 'posted', 'rejected') and json_extract(compliance, '$.claude.verdict') is not null`).all() as { who: 'snip' | 'claude'; verdict: string; status: string }[];
