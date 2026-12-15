// Title and hook for a clip from its transcript, via local Ollama. The caller falls back to fallbackTitle() when this fails.
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { and, desc, eq, isNotNull, ne } from 'drizzle-orm';
import { isFootage, loadSettings, type StreamerConfig } from '../../config.ts';
import type { Db } from '../../db/client.ts';
import { clips, moments, sources } from '../../db/schema.ts';
import { logger } from '../../log.ts';
import { enqueue } from '../../queue/queue.ts';
import { stopWhisper } from '../editor/whisper.ts';
import { pickStyle, styleStats } from '../learner/title-style.ts';
import type { Kind } from '../learner/patterns.ts';
import { kindFor, tweaks } from '../practice/proposals.ts';
import { sourceContext } from '../vod-clipper/analyze.ts';
import { frames } from '../judge/judge.ts';

const log = logger('titles');
const OLLAMA = process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434';

export type TitleOut = { title: string; hook: string; footageText?: boolean; scene?: string };

/** Clean model output: one line, no tags or hashtags, capped. Throws on empty so the caller uses the fallback. */
export function cleanTitle(raw: Partial<TitleOut>, max = 70, hookMax = 40): TitleOut {
  const fix = (s: unknown, n: number) => {
    const t = String(s ?? '').replace(/[<>#\n\r"]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}…` : t;
  };
  const out = { title: fix(raw.title, max), hook: fix(raw.hook, hookMax) };
  if (out.title.length < 4) throw new Error('model gave no usable title');
  return out;
}

export type TitleStyle = 'mild' | 'bold';
const STYLE: Record<TitleStyle, string> = {
  mild: 'Clickbait that delivers: open a curiosity gap about the most surprising, emotional or dramatic part, but hide the payoff (tease who, what or how it ends, do not tell it). One word in CAPS is allowed.',
  bold: 'Maximum clickbait: the most extreme true framing, big emotion and stakes, cliffhanger, hide the payoff completely ("He LOST it when...", "This went TOO far"). Up to two words in CAPS, "..." at the end is allowed.',
};

/** Facts for a music clip title. Brief notes are left out on purpose: the model copied "crossover sounds even better live" into titles as if the clip showed it. */
export function songContext(url: string, cfg: StreamerConfig, lyrics: string, sound = '') {
  const r = cfg.campaign?.rules as { hashtags?: unknown } | undefined;
  const tags = Array.isArray(r?.hashtags) ? r.hashtags.join(' ') : '';
  return `File name: ${basename(url).replace(/\.\w+$/, '')}\nNames from the campaign hashtags: ${tags}\n${sound}\nLyrics heard: ${lyrics || '(none)'}`;
}

/** Music page tone for live music: name the artists, say only what the frames and sound show. No drama clickbait. */
export function musicPrompt(context: string, withFrames = false) {
  return `You write post titles for a music page that shares short vertical clips of live music (TikTok, YouTube Shorts, Reels).
${withFrames ? 'The images are frames from the clip, in time order. Text drawn on top (captions, @tags, #AD) is not part of the scene.\n' : ''}What is known about this clip:
"""${context.slice(0, 2000)}"""

Return JSON with:
- "scene": ${withFrames ? 'what the frames show, one of "stage performance", "backstage", "rehearsal", "at home", "crowd", "on a TV or screen", "other", plus a few words (who, what). A TV or monitor inside a room means "on a TV or screen", even when the TV shows a stage' : '"unknown"'}.
- "moment": one plain sentence: who does what in this clip, only facts from the ${withFrames ? 'frames and the ' : ''}text above. The file name may hint at the scene (backstage, at home, rehearsal).
- "title": 30-60 characters, a story hook about what happens in the clip. It must be true for the scene: never call backstage, rehearsal or at-home footage a performance or "live at" an event. Footage of a TV or screen is someone watching the broadcast: say so ("watching ... on TV"), never "live on stage". Only claim what the Sound line or lyrics show: silent, quiet, hush, drops, explodes, gets loud only when the Sound line says so. Never claim crowd, audience, tears or reactions unless the frames show them. Never mention seconds, timestamps or "the N-second mark". Never use the word "crossover". Hashtag names only tell who is who, not what the clip shows. No hashtags. End with exactly one emoji from: 🔥 🎶 🤯.
- "hook": a title card shown for the first 2 seconds, max 8 words: the artists and the event, e.g. "Mumford & Sons × Chris Stapleton · CMAs". Names only from the campaign hashtags or the lyrics, never from the file name (it holds uploader notes and typos).${withFrames ? `
- "footage_text": "yes" if the frames already show text drawn on the video (a caption, subtitle, @tag, hashtag or sticker added on top of the footage), else "no". Text inside the filmed scene (a TV screen, a sign, a logo on the TV) does not count.` : ''}`;
}

export function titlePrompt(transcript: string, streamer: string, style: TitleStyle = 'mild', top = tweaks().titleExamples ?? []) {
  // Top titles from an approved study proposal: style examples only, never facts for this clip. Hashtags and "| Channel" tails cut so other streamers' names don't leak in.
  const week = top.length ? `\n  Most-viewed gaming Shorts this week were titled (copy the style, not the content): ${top.map((t) => `"${t.replace(/\|.*$|#\S+/g, '').replace(/["\n]/g, ' ').trim().slice(0, 80)}"`).join(', ')}.` : '';
  return `You write titles for short vertical gaming clips (TikTok, YouTube Shorts) of the streamer ${streamer}.
Transcript of the clip:
"""${transcript.slice(0, 2000)}"""

Return JSON with:
- "moment": one plain sentence: what really happens in this clip, only facts from the transcript.
- "title": 30-50 characters, in the language of the transcript. ${STYLE[style]} Use stakes, conflict, a specific number or name from the transcript, or a reaction ("He did NOT expect this", "Why chat turned on Lacy"). Put the strongest words first.
  Like the most-viewed clipper Shorts: name ${streamer} in the first 3 words and name the other people from the transcript ("Clix EXPOSED for faking...", "Silky Shows Up 2 Days Late..."); drama words (EXPOSED, argue, couldn't believe) only when true.${week}
  The title must be true for the "moment" sentence. Never promise anything that is not in the transcript: YouTube removes titles that mislead about the video.
  No hashtags, no quotes, not the word "streamer". End with exactly one emoji from: 😭 💀 😂 🥀.
- "hook": max 6 words shown on screen in the first second, same language, a teaser that makes people stay (not the same words as the title). Vary the wording: avoid "actually".`;
}

/** Product demos (bloxclips/ForgeGUI): the owner wants plain "what happens" titles, not curiosity-gap clickbait ("100,000 Balloons was TOO much" undersold a 1,000,000 counter). */
export function demoPrompt(transcript: string) {
  return `You write titles for short vertical clips (TikTok, YouTube Shorts) that show a game or build being made with an AI tool.
${transcript.slice(0, 2000)}

Return JSON with:
- "moment": one plain sentence: what visibly happens or gets built, from first to last frame.
- "title": 30-60 characters. Say plainly what happens and its result, like "Lifting the tallest building with 1,000,000 balloons" or "Building a basketball court 100x bigger". Use a number only when it is the point of the clip (the goal or the result, like a counter going to 1,000,000 or a "100x" request), copied exactly from the screen; never add a score or percentage just to have a number, never "to reach a score of". Say what is built or changed, not the colours. Start with a capital letter. No CAPS words, no hype words (crazy, insane, unreal, bold, wild), no "...", no emoji, no hashtags.
- "hook": max 6 words shown on screen in the first second: the goal or challenge, e.g. "Can 1,000,000 balloons lift it?".`;
}

const words = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
/** Same or nearly the same words in any order ("The raw energy of this CMA stage collaboration" = "The pure energy of ..."): 70%+ shared, ignoring emoji, case and punctuation. */
export const isDuplicate = (title: string, taken: string[]) => {
  const a = words(title);
  return taken.some((t) => { const b = words(t), shared = [...a].filter((w) => b.has(w)).length; return shared / (a.size + b.size - shared || 1) >= 0.7; });
};
export const avoidLine = (taken: string[]) => taken.length ? `\nThese titles are already used for other clips of this campaign. Write a new one with other words and another angle (who, what, the scene), never one of these: ${taken.slice(0, 30).map((t) => `"${t.replace(/["\n]/g, ' ')}"`).join(', ')}.` : '';

const HOOK_GLUE = new Set(['and', 'x', 'at', 'the', 'live', 'with', 'feat', 'ft', 'on', 'of', 'in']);
/** Music hook words must come from the hashtags or lyrics, not the file name ("Lainey and Mumford 2 Samy Fakkar" was an uploader's file name),
 *  and names must be in the scene the model saw (a rehearsal with Lainey Wilson got "Mumford & Sons × Chris Stapleton" from the hashtags). */
export function hookFromNames(hook: string, context: string, scene = ''): boolean {
  const squash = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const known = squash(context.replace(/^File name:.*$/m, '')), seen = squash(scene);
  // shortcut: words of 4 letters or less pass the scene check (CMAs, BET, live); a short first name ("Ella") slips through, list event tags if that bites.
  return hook.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((w) => HOOK_GLUE.has(w) || (known.includes(w) && (!seen || w.length <= 4 || seen.includes(w))));
}

/** Latest titles of this streamer's other clips, so a new title does not repeat one. */
export function takenTitles(db: Db, streamerId: number | null, exceptClipId = 0): string[] {
  if (!streamerId) return [];
  return db.select({ t: clips.title }).from(clips).innerJoin(moments, eq(moments.id, clips.momentId)).innerJoin(sources, eq(sources.id, moments.sourceId))
    .where(and(eq(sources.streamerId, streamerId), isNotNull(clips.title), ne(clips.id, exceptClipId))).orderBy(desc(clips.id)).limit(30).all().map((r) => r.t!);
}

export async function generateTitle(transcript: string, streamer: string, model: string, style: TitleStyle = 'mild', kind: Kind = 'gaming', images: string[] = [], taken: string[] = [], demo = false): Promise<TitleOut> {
  const tw = tweaks(undefined, kind);
  const t0 = Date.now();
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    body: JSON.stringify({
      model, stream: false, think: false,
      keep_alive: '2m', // free VRAM soon: Whisper needs it for the next render
      format: { type: 'object', properties: { ...(kind === 'music' ? { scene: { type: 'string' }, ...(images.length ? { footage_text: { type: 'string' } } : {}) } : {}), moment: { type: 'string' }, title: { type: 'string' }, hook: { type: 'string' } }, required: [...(kind === 'music' ? ['scene'] : []), 'moment', 'title', 'hook'] },
      options: { temperature: 0.7 },
      messages: [{ role: 'user', content: (kind === 'music' ? musicPrompt(transcript, images.length > 0) : demo ? demoPrompt(transcript) : titlePrompt(transcript, streamer, style, tw.titleExamples ?? [])) + avoidLine(taken), ...(images.length ? { images } : {}) }],
    }),
  });
  if (!r.ok) throw new Error(`Ollama ${model} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
  const j = await r.json() as { message?: { content?: string } };
  const raw = JSON.parse(j.message?.content ?? '{}') as Partial<TitleOut> & { scene?: string; footage_text?: string };
  const out = { ...cleanTitle(raw, demo ? 70 : tw.titleMax, kind === 'music' ? 60 : 40), ...(raw.footage_text ? { footageText: /^y/i.test(raw.footage_text) } : {}), ...(raw.scene && images.length ? { scene: raw.scene } : {}) };
  log.info(`title by ${model} in ${Date.now() - t0} ms${raw.scene ? ` (scene: ${raw.scene.slice(0, 60)})` : ''}${out.footageText ? ' (footage has text)' : ''}`);
  return out;
}

/** Campaign notes as title context (footage only: a streamer's notes are rules, not facts about the video). */
export const briefOf = (cfg: StreamerConfig): string[] => (isFootage(cfg) ? ((cfg.campaign?.rules?.notes ?? []) as unknown[]).map(String) : []);

/** Too little speech to title from words: the title then comes from frames (silent product demos, bloxclips). */
export const fewWords = (t: string | null | undefined) => !t || t.split(' ').length < 8;
const SILENT = '(Nobody speaks in this clip. The images are frames from it, in order: title what visibly happens or gets built, using only what you see. No person is on screen: do not use any name as if it were a person.)';

/** Title + hook for a transcript, or null (then publish uses fallbackTitle). Runs before the final encode so the hook is burned in. */
export async function makeTitle(said: string | null, streamer: string, style: TitleStyle, kind: Kind = 'gaming', images: string[] = [], taken: string[] = [], brief: string[] = [], demo = false): Promise<(TitleOut & { style: TitleStyle }) | null> {
  if (fewWords(said) && !images.length) return null;
  const transcript = (fewWords(said) ? `${SILENT}${said ? ` Words heard: ${said}` : ''}` : said!)
    // the campaign brief names the product or show (bloxclips: ForgeGUI, an AI Roblox builder), so titles say what it really is
    + (brief.length && kind !== 'music' ? `\n\n(Campaign brief, background only: ${brief.join('; ').slice(0, 700)}. Use a product or show name from it when the clip shows it; never invent facts.)` : '');
  stopWhisper(); // Whisper and the LLM don't both fit in 12 GB VRAM; Whisper restarts on the next render
  try {
    const model = loadSettings().titles?.model ?? 'gemma4:12b';
    if (fewWords(said)) streamer = 'an unnamed creator'; // the account name is not a person on screen (bloxclips: "bloxclips has ZERO brain cells")
    let out = await generateTitle(transcript, streamer, model, style, kind, images, taken, demo);
    // cleanTitle cuts an over-long title with "…" (the emoji is lost): ask again like a repeat
    const badHook = (o: TitleOut) => kind === 'music' && !hookFromNames(o.hook, transcript, o.scene);
    for (let i = 0; i < 2 && (isDuplicate(out.title, taken) || out.title.endsWith('…') || badHook(out)); i++) {
      log.info(`title repeats, is too long or the hook uses unknown names, asking again: ${out.title} | ${out.hook}`);
      out = await generateTitle(transcript, streamer, model, style, kind, images, [out.title, ...taken], demo);
    }
    if (badHook(out)) out = { ...out, hook: '' }; // no card beats a wrong name on screen
    return { ...out, style };
  } catch (e) {
    log.warn(`no title, using the fallback: ${(e as Error).message}`);
    return null;
  }
}

/** Re-title job (older clips). New clips get their title inside the render job. */
export async function titleClip(db: Db, { clipId, keepHook = false, quiet = false }: { clipId: number; keepHook?: boolean; quiet?: boolean }, notify = !quiet) {
  const clip = db.select().from(clips).where(eq(clips.id, clipId)).get();
  if (!clip) return;
  const moment = db.select().from(moments).where(eq(moments.id, clip.momentId)).get()!;
  const { source, cfg } = sourceContext(db, moment.sourceId);
  const kind = kindFor(cfg);
  const song = kind === 'music';
  const dur = clip.durationSec ?? 20;
  const demo = cfg.genre === 'product';
  const images = (song || demo || fewWords(clip.transcript)) && existsSync(clip.filePath) ? await frames(clip.filePath, dur, 360, (demo ? [0.15, 0.5, 0.95] : [0.2, 0.5, 0.8]).map((f) => dur * f)).catch(() => []) : [];
  const t = await makeTitle(song ? songContext(source.url, cfg, clip.transcript ?? '') : clip.transcript, cfg.name, pickStyle(styleStats(db)), kind, images, takenTitles(db, source.streamerId, clipId), briefOf(cfg), demo);
  if (t) db.update(clips).set({ title: t.title, ...(keepHook && clip.hook ? {} : { hook: t.hook }), titleStyle: t.style }).where(eq(clips.id, clipId)).run();
  if (notify) enqueue(db, 'review.notify', { clipId });
}
