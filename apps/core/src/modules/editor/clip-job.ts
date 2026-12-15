import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { eq } from 'drizzle-orm';
import { GENRES, isFootage, loadSettings, type StreamerConfig } from '../../config.ts';
import type { Db } from '../../db/client.ts';
import { clips, moments } from '../../db/schema.ts';
import { paths } from '../../env.ts';
import { readHardwareConfig } from '../../hardware.ts';
import { logger } from '../../log.ts';
import { runCmd } from '../../proc.ts';
import { enqueue } from '../../queue/queue.ts';
import { sourceContext } from '../vod-clipper/analyze.ts';
import { MIN_BURST } from '../vod-clipper/scoring.ts';
import { loudness } from '../watcher/footage.ts';
import { burstChat, type ChatLine, matchChat } from './chat-overlay.ts';
import { RUN_ON_SEC, trimWindow } from './trim.ts';
import { CHAT_BOX, CHAT_LAG, renderTwitchChat, vodIdOf } from './twitch-chat.ts';
import { checkClip, isSteadyMusic, MUSIC_WARN, needsDisclosure, type Music } from '../compliance/compliance.ts';
import { findDuplicate } from '../compliance/duplicate.ts';
import { accountStats } from '../../review/setup.ts';
import { captionSpot, chatSpot, clearOfText, brandArgs, coldOpenArgs, headlineLines, jumpCutArgs, jumpCuts, parseSilence, SILENCE_AF, duckFilter, faceTrouble, ffmpegArgs, filterGraph, followPath, hookSpot, type Layout, quietMusic, speechInMusic, duckMixArgs, type Rect, stackTop, teaserSpan } from './render.ts';
import { buildAss, type Word } from './subtitles.ts';
import { briefOf, fewWords, makeTitle, songContext, takenTitles } from '../publisher/titles.ts';
import { frames } from '../judge/judge.ts';
import { pickStyle, styleStats } from '../learner/title-style.ts';
import { transcribe } from './whisper.ts';
import { activeProposals, proposals, type Change, isLength, kindFor, tweaks } from '../practice/proposals.ts';
import { keepWindow, tried } from '../practice/practice.ts';
import { defaultLook, type Look, withLook } from './look.ts';

const log = logger('editor');
const fwd = (p: string) => p.replaceAll('\\', '/');
const WEBSITE_PENALTY = 0.5;
const CHAT_HOLD = 10; // s the Twitch chat box stays at least
const SILENT_DB = -50; // peak below this = mic off / muted stream start: nothing worth clipping
const MUSIC_DUCK = 0.25; // -12 dB on the music stem: -6 dB on the full mix left songs at ~60% loudness after loudnorm
const CARD_SEC = 2.5; // performance title card: artists + event, then the clean performance

/** Adds the performance title card (first CARD_SEC s, soft fade) to a built .ass; unchanged without a card. */
export function withCard(ass: string, card: string | null | undefined, y = 470): string {
  const text = card?.replace(/[{}\\]|\p{Extended_Pictographic}|️/gu, '').replace(/\s+/g, ' ').trim();
  return text ? `${ass.trimEnd()}\nDialogue: 5,0:00:00.00,0:00:0${CARD_SEC.toFixed(2)},Hook,,0,0,0,,{\\pos(540,${y})\\fad(200,400)}${text}\n` : ass;
}

/** Card text for music footage. A brief that asks for on-screen text always gets one, over the footage's own text too, and the title when the hook was dropped (unknown name). */
export function cardText(t: { title?: string | null; hook?: string | null; footageText?: boolean } | null | undefined, notes: unknown): string | null {
  const must = Array.isArray(notes) && notes.some((n) => /on-?screen (text|title)/i.test(String(n)));
  return !t ? null : must ? t.hook || t.title || null : t.footageText ? null : t.hook || null;
}

/** Song cut points: short fade in, longer fade out, so the clip never starts or stops with a click. */
export const songFades = (durSec: number) => `afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, durSec - 1).toFixed(2)}:d=1`;

/** Measured sound events (dB per second of the clip) the title may claim; "never drops out" stops made-up silence. */
export function soundFacts(db: number[]): string {
  if (db.length < 4) return 'Sound: unknown.';
  const mid = [...db].sort((a, b) => a - b)[db.length >> 1], out: string[] = [];
  let run = 0;
  for (let i = 1; i < db.length - 1; i++) { // first/last second are fades
    run = db[i] < mid - 15 ? run + 1 : 0;
    if (run === 2) out.push(`the sound drops to near silence at ${i - 1}s`);
  }
  let rise = 6, at = -1;
  for (let i = 2; i < db.length; i++) if (db[i] - db[i - 2] > rise) { rise = db[i] - db[i - 2]; at = i - 2; }
  if (at >= 0) out.push(`the music swells ${Math.round(rise)} dB louder at ${at}s`);
  if (!out.some((f) => f.includes('silence'))) out.push('the sound never drops out (no silent moment)');
  return `Sound (measured): ${out.join('; ')}.`;
}

/** Cam box + content crop per clip (cams differ per streamer and per scene), measured on the kept part [start, end]. */
async function detectLayout(src: string, hint: StreamerConfig["facecam"], start: number, end: number): Promise<Layout> {
  try {
    const out = await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'face_track.py'),
      JSON.stringify({ input: src, hint, start, end, model: join(paths.rootDir, 'assets', 'models', 'blaze_face_short_range.tflite') })]);
    const r = JSON.parse(out) as Layout & { scene: string };
    log.info(`layout: ${r.scene}`);
    return r;
  } catch (e) {
    // No face found = no cam on top: a guessed cam box shows a blurry wall when the scene has no webcam.
    log.warn(`face_track failed, showing the whole frame: ${(e as Error).message}`);
    return { scene: 'nocam', cam: null, content: { x: 0, y: 0, w: 1, h: 1 } };
  }
}

/** fullcam: crop-left keyframes that follow the face over [start, end], or null when it stays put or tracking fails. */
async function facePan(src: string, layout: Layout, start: number, end: number): Promise<[number, number][] | null> {
  const c = layout.content!, cx = layout.face ? layout.face.x + layout.face.w / 2 : c.x + c.w / 2;
  try {
    const { track } = JSON.parse(await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'face_track.py'),
      JSON.stringify({ input: src, track: true, start, end, cx, model: join(paths.rootDir, 'assets', 'models', 'blaze_face_short_range.tflite') })])) as { track: [number, number | null][] };
    const keys = followPath(track, c.w, c.x);
    return keys.length > 1 ? keys : null;
  } catch (e) { log.warn(`face track failed, fixed crop: ${(e as Error).message}`); return null; }
}

/** Sets word.sp (speaker) from workers/diarize.py on [start, end]; words are relative to start. Never blocks the clip. */
async function tagSpeakers(src: string, start: number, end: number, words: Word[]): Promise<void> {
  try {
    const { segments } = JSON.parse(await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'diarize.py'), JSON.stringify({ input: src, start, end })])) as
      { segments: { start: number; end: number; speaker: number }[] };
    for (const w of words) {
      const overlap = (g: { start: number; end: number }) => Math.min(w.e, g.end) - Math.max(w.s, g.start);
      const best = segments.reduce<typeof segments[number] | null>((b, g) => (overlap(g) > (b ? overlap(b) : 0) ? g : b), null);
      if (best) w.sp = best.speaker;
    }
  } catch (e) { log.warn(`diarize failed, one caption colour: ${(e as Error).message}`); }
}

/** Face boxes per frame in a rendered clip (fractions of the 9:16 frame); [] when the check cannot run (never blocks). */
async function renderedFaces(file: string): Promise<Rect[][]> {
  try {
    const out = await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'face_track.py'),
      JSON.stringify({ check: true, input: file, model: join(paths.rootDir, 'assets', 'models', 'blaze_face_short_range.tflite') })]);
    return (JSON.parse(out) as { frames: Rect[][] }).frames;
  } catch (e) {
    log.warn(`face check failed: ${(e as Error).message}`);
    return [];
  }
}

/** Burned-in text boxes in the source over [start, end] (workers/text_zones.py); none when the check fails (never blocks). */
async function textZones(src: string, start: number, end: number): Promise<Pick<Layout, 'text' | 'aspect'>> {
  try {
    return JSON.parse(await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'text_zones.py'), JSON.stringify({ input: src, start, end })]));
  } catch (e) {
    log.warn(`text_zones failed, captions keep their spot: ${(e as Error).message}`);
    return {};
  }
}

const WHOLE: Layout = { scene: 'nocam', cam: null, content: { x: 0, y: 0, w: 1, h: 1 } };

/** Footage is not a stream: no facecam over gameplay. A podcast follows the speaker's face (fullcam crop);
 *  a show, film or product video shows the whole frame on blur. cfg.layout forces one. */
export async function footageLayout(src: string, cfg: StreamerConfig, start: number, end: number): Promise<Layout> {
  const want = cfg.layout ?? (cfg.genre && GENRES[cfg.genre].layout);
  if (want === 'whole') return WHOLE;
  const l = await detectLayout(src, null, start, end);
  if ((l.faces ?? 0) >= 2) return l; // two people: face_track already gives a crop around all faces (nocam on blur)
  return l.scene === 'fullcam' || (want === 'face' && l.content) ? { ...l, scene: 'fullcam', cam: null, fit: undefined } : WHOLE;
}

/** Background music share + spans (YAMNet). null when the check fails: compliance then warns. */
async function detectMusic(src: string): Promise<(Music & { musicSec: [number, number][]; stemSec?: [number, number][]; sfx?: [number, number, string][] }) | null> {
  try {
    return JSON.parse(await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'music_detect.py'), JSON.stringify({ input: src, stem: true })]));
  } catch (e) {
    log.warn(`music_detect failed: ${(e as Error).message}`);
    return null;
  }
}

/** Downloads only [from, to] of a VOD. Twitch goes through TwitchDownloaderCLI: it picks segments from the playlist, while
 *  ffmpeg's -ss trusts MPEG-TS timestamps, which wrap at 2^33/90 kHz (26.5 h), so ffmpeg searched forever past that point. */
async function downloadSection(url: string, from: number, to: number, final: string) {
  const out = final.replace(/\.mp4$/, '.part.mp4'); // a killed download leaves only the .part file, never a broken src.mp4
  await fetchSection(url, from, to, out);
  if (!existsSync(out) || statSync(out).size === 0) { rmSync(out, { force: true }); throw new Error('section download left no video'); }
  renameSync(out, final);
}

export async function fetchSection(url: string, from: number, to: number, out: string) {
  // Footage: a local file. Stream copy, so the start snaps to the keyframe before `from`; the trim then cuts on sentences anyway.
  if (!/^https?:/i.test(url)) {
    const cut = (codec: string[]) => runCmd('ffmpeg', ['-y', '-v', 'error', '-ss', String(from), '-i', url, '-t', String(to - from), '-map', '0:v:0', '-map', '0:a:0?', ...codec, '-avoid_negative_ts', 'make_zero', out]);
    // ProRes/DNxHD .mov (brand kits) can't be copied into mp4: re-encode near-lossless instead.
    return void await cut(['-c', 'copy']).catch(() => cut(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k']));
  }
  const vodId = vodIdOf(url), timeoutMs = 15 * 60_000; // a stalled download fails the job instead of holding the queue
  if (vodId) {
    try {
      await runCmd(join(paths.toolsDir, 'TwitchDownloaderCLI.exe'), ['videodownload', '--id', vodId, '-b', `${from}s`, '-e', `${to}s`, '-q', '1080p60', '-o', out,
        '--collision', 'Overwrite', '--banner', 'false', '--log-level', 'Error', '--temp-path', process.env.TEMP ?? dirname(out)], { timeoutMs });
      return;
    } catch (e) { log.warn('TwitchDownloader failed, trying yt-dlp', { error: String(e).slice(0, 300) }); rmSync(out, { force: true }); }
  }
  await runCmd('yt-dlp', ['-q', '--no-warnings', '--force-overwrites', '-f', 'bv*[height<=1080]+ba/b[height<=1080]/b',
    '--download-sections', `*${from}-${to}`, '--merge-output-format', 'mp4', '-o', out, url], { timeoutMs });
}

/** retest: practice moment rendered before, raw window kept; encode only the proposals it has not tried.
 *  redo: render a reviewed moment again from scratch into its existing clip row (lost or badly framed clip.mp4).
 *  hook: redo only, replaces the generated hook (owner-checked card text, e.g. a wrong name in the scene).
 *  review: redo only, puts the clip back in the review list (e.g. skipped before the fix).
 *  look: owner swapped the layout on the review page; re-encode clip.mp4 only, title, status and review stay. */
export async function renderClip(db: Db, { momentId, practice, retest, proof, redo, look, hook, review }: { momentId: number; practice?: boolean; retest?: boolean; proof?: string[]; redo?: boolean; look?: Look; hook?: string; review?: boolean }) {
  const moment = db.select().from(moments).where(eq(moments.id, momentId)).get();
  if (!moment) throw new Error(`moment ${momentId} not found`);
  const prev = db.select().from(clips).where(eq(clips.momentId, momentId)).get(), old = redo || look ? undefined : prev;
  if (old && !(retest && practice) && !proof) return log.info(`moment ${momentId} already rendered`);
  const { source, cfg } = sourceContext(db, moment.sourceId);
  const settings = loadSettings();
  const hw = readHardwareConfig();
  const dir = join(paths.dataDir, 'clips', String(momentId));
  mkdirSync(dir, { recursive: true });
  // Picked on chat alone from a near-silent stream (before scoring.ts needed MIN_BURST): nothing happened, skip before the download.
  const sig = (moment.signals ?? {}) as Record<string, number>, chatIn = join(dir, 'chat.json');
  if (!prev && !proof && !look && !sig.viewerClipHits && (sig.chatRate ?? 0) >= 1 && existsSync(chatIn) && JSON.parse(readFileSync(chatIn, 'utf8')).length < MIN_BURST) {
    db.update(moments).set({ status: 'skipped' }).where(eq(moments.id, momentId)).run();
    return log.warn(`moment ${momentId} skipped: chat spike from fewer than ${MIN_BURST} messages`);
  }
  if (!proof && !look) db.update(moments).set({ status: 'rendering' }).where(eq(moments.id, momentId)).run();

  // Only the moment itself is downloaded, never the whole VOD.
  const src = join(dir, 'src.mp4'); // already there for a re-test or a study clip
  const had = existsSync(src);
  const srcEnd = moment.endSec + RUN_ON_SEC; // a few seconds extra so the last sentence can finish (owner 2026-11-30: clip ended on "BROCK WITH THE...")
  if (!existsSync(src) || statSync(src).size === 0) await downloadSection(source.url, moment.startSec, srcEnd, src);

  // a broken download fails here every retry; dropping it makes the next attempt download it again
  const t = await transcribe({ input: src, model: hw?.whisperModelVod ?? 'medium', language: null, hotwords: kindFor(cfg) === 'music' ? cfg.name : `${cfg.name} Twitch subs gifted chat` }).catch((e) => { rmSync(src, { force: true }); throw e; });
  const { peakDb } = t;
  // Keep only build-up + peak + reaction: start on a sentence, end after the reaction sentence.
  const sc = settings.scoring;
  const maxSec = cfg.campaign?.maxSec ?? settings.clip.maxSec;
  const peakRel = (moment.signals?.peakAt ?? moment.endSec - sc.windowSec - (sc.tailSec ?? 0)) - moment.startSec;
  // Performance style (music footage): the song plays as performed, so no cuts, no reordering, no burned-in hook; a short title card instead.
  const kind = kindFor(cfg), song = kind === 'music', noCuts = song ? { jumpCut: false, pauseCut: false, coldOpen: false, hookTitle: false } : {};
  const live = { ...withLook(tweaks(undefined, kind), cfg.name, look ?? (prev ? undefined : defaultLook(db, source.streamerId))), ...noCuts }; // only owner-approved proposals change live clips (practice-plan: freeze the automatic tweaks)
  const target = settings.clip.targetSec ?? [settings.clip.minSec, maxSec];
  const trimFor = (ch: Change) => trimWindow({ words: t.words, durationSec: srcEnd - moment.startSec, peakRel, windowSec: sc.windowSec,
    tailSec: sc.tailSec ?? 0, targetSec: [target[0], Math.max(target[0], ch.maxLen ?? target[1])], minSec: settings.clip.minSec, maxSec, leadSec: ch.leadSec, deadAirSec: ch.deadAirSec });
  const { start: lead, end: cut } = song ? { start: 0, end: Math.min(moment.endSec - moment.startSec, maxSec) } : trimFor(live); // song: the moment already starts on a section; sentence trims would cut mid-line
  const words = t.words.filter((w) => w.s >= lead && w.s < cut).map((w) => ({ ...w, s: w.s - lead, e: Math.min(w.e, cut) - lead }));
  if ((proof || look) && ((peakDb ?? 0) < SILENT_DB)) return log.warn(`${look ? 'look' : 'proof'} ${momentId}: silent`);
  if ((peakDb ?? 0) < SILENT_DB) {
    rmSync(src, { force: true });
    db.update(moments).set({ status: 'skipped' }).where(eq(moments.id, momentId)).run();
    return log.warn(`moment ${momentId} skipped: silent audio (${peakDb} dB)`);
  }

  const durationSec = cut - lead;
  const disclosure = needsDisclosure(cfg.campaign, settings.clip.disclosure) ? settings.clip.disclosureText : null;
  const transcript = words.map((w) => w.w).join(' ');
  const music = await detectMusic(src);
  // Stem share over the clip window, not the longer download: on moment 899 the section read 0.048, the clip 0.167.
  if (music?.stemSec) music.stemRatio = music.stemSec.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, cut) - Math.max(a, lead)), 0) / durationSec;
  // Kept on the moment (blocked ones too) so later moments of this stream can tell game music from a song.
  if (music && !proof) { moment.signals = { ...(moment.signals ?? {}), musicRatio: music.musicRatio }; db.update(moments).set({ signals: moment.signals }).where(eq(moments.id, momentId)).run(); }
  // shortcut: moments blocked before 3 others were measured stay skipped; re-queue them if game-music streams lose clips
  const steadyMusic = isSteadyMusic(db.select({ id: moments.id, s: moments.signals }).from(moments).where(eq(moments.sourceId, moment.sourceId)).all()
    .filter((m) => m.id !== momentId && typeof m.s?.musicRatio === 'number').map((m) => m.s!.musicRatio));
  const used = accountStats(db).filter((a) => a.streamer === cfg.name).reduce((n, a) => n + a.earned, 0);
  const compliance = checkClip({
    campaign: cfg.campaign, tag: cfg.tag, durationSec, limits: { minSec: settings.clip.minSec, maxSec: cfg.campaign?.maxSec ?? settings.clip.maxSec },
    disclosureRequired: needsDisclosure(cfg.campaign, settings.clip.disclosure), disclosure, music, ownAudio: isFootage(cfg), steadyMusic,
    transcript, duplicateOf: source.streamerId && !prev && !practice ? findDuplicate(db, source.streamerId, transcript) : null,
    budget: cfg.campaign?.budget ? { used, total: cfg.campaign.budget } : null,
    sourceDate: null, // shortcut: VOD air date not stored yet, add it in the watcher when a brief sets sourceFrom strictly
  });
  if ((proof || look) && !compliance.ok) return log.warn(`${look ? 'look' : 'proof'} ${momentId}: blocked ${compliance.blocks.join('; ')}`);
  if (!compliance.ok) {
    rmSync(src, { force: true });
    db.update(moments).set({ status: 'skipped' }).where(eq(moments.id, momentId)).run();
    return log.warn(`moment ${momentId} blocked: ${compliance.blocks.join('; ')}`);
  }

  // Practice: every testing proposal of this kind not tried on this window yet (tried.txt lets a later proposal re-test it).
  const was = practice ? tried(dir) : [], act = proof ? proposals().filter((p) => proof.includes(p.id)) : practice ? activeProposals(6, kind) : [];
  const props = act.filter((p) => !was.includes(p.id) && (!p.change.gameCrop || p.change.gameCrop[cfg.name]));
  if (practice && !proof) writeFileSync(join(dir, 'tried.txt'), [...new Set([...was, ...act.map((p) => p.id)])].join('\n'));
  if (old && !props.length) { if (!proof) keepWindow(dir); // proof never deletes: a review clip's dir has no tried.txt
    return log.info(`moment ${momentId}: nothing new to re-test`); }

  // layout: whole on a stream = IRL, no webcam: a found face would become a fake cam panel cropped from the room.
  let layout = isFootage(cfg) ? await footageLayout(src, cfg, lead, cut) : cfg.layout === 'whole' ? WHOLE : await detectLayout(src, cfg.facecam ?? null, lead, cut);
  if (isFootage(cfg) && !layout.cam) layout = { ...layout, ...await textZones(src, lead, cut) }; // reposted Shorts carry their own captions/title box
  // 2+ people on screen: caption colour per speaker, only when live or a tested proposal wants it (owner: test first).
  if ((layout.faces ?? 0) >= 2 && (live.speakerColors || props.some((p) => p.change.speakerColors))) await tagSpeakers(src, lead, cut, words);
  if (look && !layout.cam) { rmSync(src, { force: true }); if (prev) db.update(clips).set({ compliance: { ...prev.compliance, look: 'none' } }).where(eq(clips.id, prev.id)).run(); return log.warn(`look ${momentId}: no cam scene, one layout only`); }
  if (proof) log.info(`proof layout: ${JSON.stringify(layout)}; music spans: ${JSON.stringify(music?.musicSec ?? [])}; stem ${music?.stemRatio ?? '-'} ${JSON.stringify(music?.stemSec ?? [])} in ${lead.toFixed(1)}-${cut.toFixed(1)}`); // why a proposal does or does not change the output
  if (layout.fit === 'full' && !proof) {
    // Static page (website, tweet) under the cam: watches worse than gameplay or a face, so it ranks lower in review.
    db.update(moments).set({ score: moment.score * WEBSITE_PENALTY, signals: { ...(moment.signals ?? {}), website: 1 } }).where(eq(moments.id, momentId)).run();
  }
  const chatFile = join(dir, 'chat.json');
  const chatLines = existsSync(chatFile) ? JSON.parse(readFileSync(chatFile, 'utf8')) as ChatLine[] : [];
  // Chat going wild at the peak shows as a stack; single "he reacts to this" cards stay out of its way.
  // Off by default: a chat box eats the screen and top clips rarely show one; reacted-to messages (matchChat) still show.
  const burstOn = (ch: Change) => ch.chatBurst ?? settings.clip.chatBurst ?? false; // a proposal can test it either way
  const burst = burstOn(live) || props.some((p) => burstOn({ ...live, ...p.change })) ? burstChat(chatLines, lead, cut) : []; // chat going wild anywhere in the kept part; most clips get none
  const busy = burst.length ? [burst[0].s, burst[0].e] : null;
  // shortcut: one render for all platforms, masked if any enabled platform wants it; render variants if YouTube reach suffers.
  const censor = settings.clip.censor.platforms.some((p) => settings.platforms[p as keyof typeof settings.platforms]) ? settings.clip.censor.words : undefined;
  // Twitch VOD: the burst is the real Twitch chat (colors, badges, emotes) on a transparent layer; ASS rows only as fallback.
  let twitchChat: { file: string; at: number; dur: number } | null = null;
  const vodId = vodIdOf(source.url);
  if (busy && vodId) {
    // Chat stays at least CHAT_HOLD s (a 5s burst felt cut short); shown CHAT_LAG earlier, so it may run up to cut + CHAT_LAG.
    const [a, b] = [Math.max(busy[0], lead), Math.min(Math.max(busy[1], busy[0] + CHAT_HOLD), cut + CHAT_LAG)];
    try {
      if (b - a < 2) throw new Error('burst outside trimmed clip');
      const mov = await renderTwitchChat({ vodId, from: moment.startSec + a, to: moment.startSec + b, dir, banWords: censor });
      const at = Math.max(0, a - lead - CHAT_LAG);
      // Fade-out needs the real end: the render can be shorter than asked, and it must end before the clip does.
      const real = Number(await runCmd('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mov])) || b - a;
      twitchChat = { file: 'twitch-chat.mov', at, dur: Math.min(b - a, real, durationSec - at) };
    } catch (e) {
      log.warn(`twitch chat render failed, using caption chat: ${(e as Error).message}`);
    }
  }
  const chat = [...matchChat(t.words, chatLines).filter((c) => !busy || c.e <= busy[0] || c.s >= busy[1]), ...(twitchChat ? [] : burst)]
    .map((c) => ({ ...c, s: Math.max(0, c.s - lead), e: Math.min(c.e, cut) - lead })).filter((c) => c.e > 0.5 && c.s < durationSec);
  const calm = matchChat(t.words, chatLines).map((c) => ({ ...c, s: Math.max(0, c.s - lead), e: Math.min(c.e, cut) - lead })).filter((c) => c.e > 0.5 && c.s < durationSec); // burst off: only reacted-to cards

  const genre = isFootage(cfg) && cfg.genre ? GENRES[cfg.genre] : undefined;
  const title = look ? (prev?.hook || prev?.title ? { title: prev.title ?? '', hook: prev.hook ?? '', style: prev.titleStyle } : null) : old || proof ? null : cfg.genre === 'product' && prev?.title ? { title: prev.title, hook: prev.hook ?? '', style: prev.titleStyle } : await makeTitle(song ? songContext(source.url, cfg, transcript, soundFacts((await loudness(src, 1).catch(() => [])).slice(Math.floor(lead), Math.ceil(cut)))) : transcript, cfg.name, pickStyle(styleStats(db)), kind, song || cfg.genre === 'product' || fewWords(transcript) ? await frames(src, cut - lead, 360, (cfg.genre === 'product' ? [0.15, 0.5, 0.95] : [0.2, 0.5, 0.8]).map((f) => lead + (cut - lead) * f)).catch(() => []) : [], takenTitles(db, source.streamerId, prev?.id), briefOf(cfg), cfg.genre === 'product'); // A/B test, leans to the winner once clear. Hook not burned in: owner wants it as cover/thumbnail instead.
  if (hook && title) title.hook = hook;
  const sfx = (music?.sfx ?? []).map(([a, b, w]) => [a - lead, b - lead, w] as [number, number, string]).filter(([a]) => a >= 0);
  // A flagged stem ducks the whole window: per-frame stem spans miss frames between runs (moment 965 kept a loud song at 4-6 s).
  const musicRel = (isFootage(cfg) ? [] : [...music?.musicSec ?? [], ...((music?.stemRatio ?? 0) >= MUSIC_WARN ? [[lead, cut] as [number, number]] : [])]).map(([a, b]) => [Math.max(0, a - lead), b - lead] as [number, number]).filter(([, b]) => b > 0);
  // The music detector only hears music in the gaps (speech masks it), so any music span counts for the whole clip.
  const quiet = quietMusic(musicRel, words), talk = musicRel.length ? speechInMusic([[0, durationSec]], words) : [];
  // Default for third-party music: music stem -12 dB under speech and in the music-only gaps; game sound elsewhere untouched.
  const stemDuck = [...talk, ...quiet].sort((x, y) => x[0] - y[0]);
  // Sidechain duck (duck proposal): split the rendered sound into voice + music stems, music down only under speech.
  const duckTalk = async (out: string, spans: [number, number][], vol: number) => {
    await runCmd(paths.pythonBin, [join(paths.rootDir, 'workers', 'separate.py'), JSON.stringify({ input: out, vocals: 'voc.wav', music: 'mus.wav' })], { cwd: dir });
    await runCmd('ffmpeg', duckMixArgs(out, 'voc.wav', 'mus.wav', 'duck.mp4', duckFilter(spans, vol)!), { cwd: dir });
    renameSync(join(dir, 'duck.mp4'), join(dir, out)); rmSync(join(dir, 'voc.wav')); rmSync(join(dir, 'mus.wav'));
  };
  // nocam content sits at y~555-1365 on the blurred bg: captions just below it. fullcam: off the face. Shift capped above the app buttons.
  const capY = (ch: Change, l = layout) => {
    const y = Math.min(1560, (l.cam ? 900 + stackTop(l) : l.scene === 'nocam' ? 1460 : captionSpot(l)) + (ch.captionShift ?? 0));
    return l.cam ? y : clearOfText(l, y); // after the look's shift: that is where the captions really land
  };
  // Crop that pans with the person: only a one-face full-cam scene, and only when the face really moves (else a byte copy).
  const follow = layout.scene === 'fullcam' && (layout.faces ?? 1) < 2 && layout.content && (live.followFace || props.some((p) => p.change.followFace));
  const pan = follow ? await facePan(src, layout, lead, cut) : null;
  // cold open: a burned-in disclosure must open the clip (hard rule), so the teaser gets it too; the clip's own start keeps it after the crossfade
  const teaser = teaserSpan(words, peakRel - lead);
  const adInVideo = (cfg.campaign?.disclosureInVideo ?? settings.clip.disclosureInVideo) && disclosure;
  const openCold = async (out: string) => {
    let ad: string | undefined;
    if (adInVideo) {
      writeFileSync(join(dir, 'cold-ad.ass'), buildAss({ words: [], durationSec: teaser![1] - teaser![0], tag: '', disclosure, disclosureSec: teaser![1] - teaser![0] }));
      ad = `cold-ad.ass:fontsdir=${fwd(relative(dir, join(paths.rootDir, 'assets', 'fonts')))}`;
    }
    await runCmd('ffmpeg', coldOpenArgs(out, 'cold.mp4', teaser!, hw?.encoder ?? 'libx264', 0.3, ad), { cwd: dir }); renameSync(join(dir, 'cold.mp4'), join(dir, out));
  };
  // Jump cut on the rendered clip: true when something was cut. Burned-in disclosure seconds and the payoff stay whole.
  // all: pause cut (Nov 28 study) cuts every word gap of 1 s or more, music or game sound too, plus the tail after the last word.
  const cutQuiet = async (out: string, all = false) => {
    const quiet: [number, number][] = all ? [[0, durationSec]] : parseSilence(await runCmd('ffmpeg', ['-hide_banner', '-nostats', '-loglevel', 'error', '-i', out, '-vn', '-af', SILENCE_AF, '-f', 'null', '-'], { cwd: dir }), durationSec);
    const inVideo = (cfg.campaign?.disclosureInVideo ?? settings.clip.disclosureInVideo) && disclosure, pk = peakRel - lead;
    const cuts = all ? jumpCuts(words, quiet, inVideo ? settings.clip.disclosureSec : 0, [pk - 0.5, pk + 3], 1, 0.2, durationSec)
      : jumpCuts(words, quiet, inVideo ? settings.clip.disclosureSec : 0, [pk - 0.5, pk + 3]);
    if (!cuts.length) return false;
    await runCmd('ffmpeg', jumpCutArgs(out, 'cut.mp4', cuts, hw?.encoder ?? 'libx264'), { cwd: dir }); renameSync(join(dir, 'cut.mp4'), join(dir, out));
    log.info(`${out}: ${cuts.length} quiet pause(s) cut, ${cuts.reduce((t, [a, b]) => t + b - a, 0).toFixed(1)} s`);
    return true;
  };
  const encode = async (out: string, ch: Change) => {
    const own = ch.gameCrop?.[cfg.name] ?? (ch.wideGame ? { x: 0, y: 0, w: 1, h: 1, fit: 'stack' as const } : undefined); // only the plain cam scene: stack/full layouts already pick their own content
    // A streamer's own crop also replaces the auto stack (wide game beside the cam): it is measured to skip his overlays.
    const fits = (f: Layout['fit']) => !f || (f === 'stack' && !!ch.gameCrop?.[cfg.name]);
    const lay: typeof layout = own && layout.cam && fits(layout.fit) ? { ...layout, content: own, fit: own.fit } : ch.followFace && pan ? { ...layout, pan } : layout;
    const dy = stackTop(lay), chatTop = 1920 - dy - CHAT_BOX.h - 16; // a whole-frame proposal moves cam + game into a centered block
    const subs = out.replace('.mp4', '.ass');
    const captionY = capY(ch, lay), spot = chatSpot(lay, captionY); // fullcam: a free spot beside the head, null = no box
    writeFileSync(join(dir, subs), withCard(buildAss({
      words: !cfg.captionStyle && genre?.captions === null ? [] : ch.speakerColors ? words : words.map(({ sp: _, ...w }) => w), durationSec, tag: cfg.tag, tagCorner: cfg.tagCorner,
      // tag on the cam/game seam (owner 2026-11-30) unless the hook title sits there; else under/above the captions; stack: above the burst chat
      tagY: dy ? chatTop - 36 : layout.cam && !(ch.hookTitle && title?.hook) ? 768 : captionY > 1420 ? captionY - 130 : 1560, // music: the song speaks, no lyrics on screen
      disclosureSec: settings.clip.disclosureSec, chat: burstOn(ch) ? chat : settings.clip.chatCards ? calm : [], // reacted-to cards off unless clip.chatCards (owner 2026-11-30)
      // #ad goes in the post text + platform paid-promotion toggle; burned in only if the campaign brief asks for it.
      disclosure: (cfg.campaign?.disclosureInVideo ?? settings.clip.disclosureInVideo) ? disclosure : null,
      style: ch.captionStyle ?? cfg.captionStyle ?? genre?.captions ?? settings.clip.captionStyle,
      hook: ch.hookTitle ? title?.hook : null, hookKey: true, hookY: hookSpot(lay) ?? undefined, sfx: ch.sfxCaptions ? sfx : [],
      wordsPerChunk: ch.wordsPerChunk, // style default unless an approved proposal sets it
      censor,
      // stack: everything moves down with the centered block; chat sits on the game's bottom edge. Shift capped above the app buttons.
      captionY, chatY: layout.cam ? (dy ? chatTop : captionY > 1300 ? 820 : 1460) : spot ?? 150, burstY: layout.cam ? (dy ? chatTop : 1600) : spot ?? 150, // cam: chat line low on the game, above the tag
    }), song ? cardText(title, cfg.campaign?.rules?.notes) : null, hookSpot(lay) ?? undefined)); // footage with its own caption/@tags: no card on top of it, unless the brief asks for text
    // cwd = clip dir + relative forward-slash paths: avoids escaping "E:" inside the ffmpeg filter string.
    const graph = filterGraph(lay, subs, fwd(relative(dir, join(paths.rootDir, 'assets', 'fonts'))),
      twitchChat && burstOn(ch) && (layout.cam || spot != null) ? { at: twitchChat.at, dur: twitchChat.dur, x: 16, y: layout.cam ? (dy ? chatTop : 1564) : spot! } : undefined);
    // A duck proposal tests its own level under speech only; otherwise music clips get the -12 dB stem duck.
    const [spans, vol] = ch.duckVol !== undefined ? [talk, ch.duckVol] : [stemDuck, MUSIC_DUCK];
    const sidechain = !!duckFilter(spans);
    await runCmd('ffmpeg', ffmpegArgs('src.mp4', out, graph, hw?.encoder ?? 'libx264', lead, song ? songFades(durationSec) : null, durationSec,
      burstOn(ch) && (layout.cam || spot != null) ? twitchChat?.file ?? null : null, ch.lufs), { cwd: dir });
    if (sidechain) await duckTalk(out, spans, vol);
  };
  const pre = proof ? 'proof-' : 'clip-'; // proof never overwrites a real clip.mp4
  // Would be a byte copy of live: no plain cam scene for a crop, no music-only part to duck.
  const run = props.filter((p) => {
    const why = (p.change.gameCrop || p.change.wideGame) && (!layout.cam || (layout.fit && !(layout.fit === 'stack' && p.change.gameCrop?.[cfg.name]))) ? 'crop not used on this layout' : p.change.followFace && !pan ? 'no single moving face here'
      : p.change.jumpCut && (live.coldOpen || p.change.coldOpen) && teaser ? 'cold open already reorders this clip' : p.change.coldOpen && !teaser ? 'no clean payoff cut' : p.change.duckVol !== undefined && !duckFilter(talk) ? 'no talking over music here' : p.change.chatBurst !== undefined && !burst.length ? 'chat never goes wild here' : p.change.sfxCaptions && !sfx.length ? 'no laughs or screams here' : p.change.hookTitle && !title?.hook ? 'no hook' : p.change.hookTitle && hookSpot(layout) == null ? 'title would cover the face' : p.change.speakerColors && new Set(words.map((w) => w.sp).filter((x) => x != null)).size < 2 ? 'one speaker here' : null;
    if (why) log.info(`${p.id}: ${why}, skipped`);
    return !why;
  });
  if (old && !run.length) { if (!proof) keepWindow(dir); return log.info(`moment ${momentId}: nothing here the proposals can change`); }
  const liveOut = proof ? 'proof-live.mp4' : look ? 'look.mp4' : 'clip.mp4'; // look: the review page keeps playing the old clip until the swap
  await encode(liveOut, live);
  // fullcam: check the render itself. A cut-off or off-center face gets one re-crop on the measured face; the measured face
  // also moves the chat box off the head. Podcasts (2+ faces) are exempt: one face is off center there on purpose.
  for (let i = 0; layout.scene === 'fullcam' && (layout.faces ?? 1) < 2 && layout.content; i++) {
    const frames = await renderedFaces(join(dir, liveOut)), why = faceTrouble(frames), c: Rect = layout.content;
    const seen = frames.map((fs) => fs.filter((f) => f.w >= 0.2).sort((a, b) => b.w - a.w)[0]).filter((f): f is Rect => !!f);
    const med = (k: keyof Rect) => seen.map((f) => f[k]).sort((a, b) => a - b)[Math.floor(seen.length / 2)];
    const face = seen.length ? { x: c.x + med('x') * c.w, y: c.y + med('y') * c.h, w: med('w') * c.w, h: med('h') * c.h } : layout.face;
    const next: Layout = { ...layout, face, content: why && seen.length ? { ...c, x: Math.min(Math.max(face!.x + face!.w / 2 - c.w / 2, 0), 1 - c.w) } : c };
    const moved = capY(live, next) !== capY(live) || chatSpot(next, capY(live, next)) !== chatSpot(layout, capY(live));
    if (i || (!why || !seen.length) && !moved) {
      if (!why) break;
      if (proof) { log.warn(`proof ${momentId}: ${why}`); break; }
      rmSync(src, { force: true });
      db.update(moments).set({ status: 'skipped' }).where(eq(moments.id, momentId)).run();
      return log.warn(`moment ${momentId} skipped: ${why}`);
    }
    log.info(`reframe: ${why ?? 'captions/chat box moved off the face'}`);
    layout = next;
    await encode(liveOut, live);
  }
  if ((live.jumpCut || live.pauseCut) && !(live.coldOpen && teaser)) await cutQuiet(liveOut, !!live.pauseCut); // shortcut: jump cut and cold open never together (teaser times would shift), combine when both win
  if (live.coldOpen && teaser) await openCold(liveOut); // owner-accepted cold open
  const card = cfg.campaign?.endCard; // brief: brand logo + call to action at the end (ForgeGUI); Radar study: headline on top the whole clip
  if (card && !proof) {
    const dur = Number((await runCmd('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', liveOut], { cwd: dir })).trim());
    const lines = title?.title ? headlineLines(title.title) : [];
    writeFileSync(join(dir, 'headline.txt'), lines.join('\n')); writeFileSync(join(dir, 'cta.txt'), card.text);
    await runCmd('ffmpeg', brandArgs(liveOut, 'card.mp4', { image: isAbsolute(card.image) ? card.image : join(paths.rootDir, card.image), sec: card.sec ?? 3.5, dur, headline: lines.length > 0, encoder: hw?.encoder ?? 'libx264', font: fwd(relative(dir, join(paths.rootDir, 'assets', 'fonts', 'Montserrat-Bold.ttf'))) }), { cwd: dir });
    renameSync(join(dir, 'card.mp4'), join(dir, liveOut));
  }
  // Practice A/B: same moment again with the proposal on top of the live template; the judge compares the two.
  // Every testing proposal gets its own encode of this one download + transcript: several proposals per night instead of one.
  for (const p of [...run]) {
    if (!isLength(p.change)) {
      const f = `${pre}${p.id}.mp4`;
      await encode(f, { ...live, ...p.change });
      if ((p.change.jumpCut || p.change.pauseCut) && !await cutQuiet(f, !!p.change.pauseCut)) { rmSync(join(dir, f), { force: true }); run.splice(run.indexOf(p), 1); log.info(`${p.id}: no quiet pause here, skipped`); continue; }
      if (p.change.coldOpen || live.coldOpen && teaser) await openCold(f);
      continue;
    }
    // Length: only the cut moves, judged on the transcripts, so no encode needed.
    const v = trimFor({ ...live, ...p.change });
    const text = t.words.filter((w) => w.s >= v.start && w.s < v.end).map((w) => w.w).join(' ');
    writeFileSync(join(dir, `${pre}${p.id}.json`), JSON.stringify({ sec: v.end - v.start, text }));
  }
  if (proof) for (const f of [...(had ? [] : [src]), join(dir, 'twitch-chat.mov'), join(dir, 'twitch-chat.json')]) rmSync(f, { force: true });
  if (proof) return log.info(`proof ${momentId}: ${run.map((p) => p.id).join(', ')} rendered as proof-*.mp4`); // no DB change, no judge
  const shown = layout.cam ? (live.wideGame && !live.gameCrop?.[cfg.name] ? 'whole' : 'zoom') : 'none'; // the learning signal: which look the owner kept
  if (look) {
    const out = join(dir, `clip-${Date.now()}.mp4`); // new name: Windows can't rename over the clip.mp4 the review page is streaming
    renameSync(join(dir, liveOut), out); rmSync(join(dir, 'look.ass'), { force: true });
    for (const f of [src, join(dir, 'twitch-chat.mov'), join(dir, 'twitch-chat.json')]) rmSync(f, { force: true });
    try { rmSync(prev!.filePath, { force: true }); } catch { /* still open in the browser: left behind, harmless */ }
    db.update(clips).set({ filePath: out, durationSec, transcript, compliance: { ...prev!.compliance, music, look: shown, swapped: true } }).where(eq(clips.id, prev!.id)).run();
    return log.info(`clip ${prev!.id}: layout swapped to ${look}`);
  }
  if (run.length) writeFileSync(join(dir, 'proposals.txt'), run.map((p) => p.id).join('\n'));
  for (const f of [...(practice ? [] : [src]), join(dir, 'twitch-chat.mov'), join(dir, 'twitch-chat.json')]) rmSync(f, { force: true });

  if (old) db.update(clips).set({ filePath: join(dir, 'clip.mp4'), durationSec, transcript, compliance: { ...compliance, music, look: shown } }).where(eq(clips.id, old.id)).run();
  const row = { momentId, filePath: join(dir, 'clip.mp4'), durationSec, transcript, compliance: { ...compliance, music, look: shown }, title: title?.title, hook: title?.hook, titleStyle: title?.style };
  const clip = old ?? (prev ? db.update(clips).set({ ...row, createdAt: new Date(), ...(review && { status: 'pending_review' as const }) }).where(eq(clips.id, prev.id)).returning().get()
    : db.insert(clips).values({ ...row, ...(practice && { status: 'practice' as const }) }).returning().get());
  db.update(moments).set({ status: 'rendered' }).where(eq(moments.id, momentId)).run();
  enqueue(db, practice ? 'practice.judge' : 'clip.judge', { clipId: clip.id, ...(old && { retest: true }) }); // judge then asks for review (not for practice)
  log.info(`clip ${clip.id} rendered (${durationSec.toFixed(0)}s, ${words.length} words)`);
}
