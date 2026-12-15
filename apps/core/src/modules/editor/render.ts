// ffmpeg 9:16 render: facecam on top (1080x768), gameplay below (1080x1152), captions burned in.
export interface Rect { x: number; y: number; w: number; h: number } // fractions of the source frame

export interface Layout { scene?: 'cam' | 'fullcam' | 'nocam'; cam?: Rect | null; content?: Rect | null; fit?: 'full' | 'stack'; faces?: number; face?: Rect; pan?: [number, number][]; text?: Rect[]; aspect?: number } // from workers/face_track.py; pan: fullcam crop-left keyframes [t, x] (followPath); text + aspect: workers/text_zones.py

const BOX = { x: 16, w: 560, h: 340 }; // chat box / card stack in a 1080x1920 frame (CHAT_BOX)
const TOP_SAFE = 150; // below the platform's top tabs

const CAP_HALF = 90; // captions are ~2 lines centered on captionY
const CAP_MAX = 1560; // lowest caption center: above the app's bottom-left text

/** fullcam face in output pixels (head = top of the hair), or null when there is no face to keep clear. */
function faceBand(layout: Layout) {
  const f = layout.face, c = layout.content;
  if (layout.scene !== 'fullcam' || !f || !c) return null;
  const y = (f.y - c.y) / c.h * 1920, h = f.h / c.h * 1920;
  // BlazeFace box starts at the brows: hair sits ~0.45 box heights above (measured on lacy, 912)
  return { x0: (f.x - c.x) / c.w * 1080, x1: (f.x + f.w - c.x) / c.w * 1080, head: y - 0.45 * h, chin: y + h };
}

/** fullcam: caption center y off the face: under the chin, else over the hair, else as low as allowed (covers only the chin). */
export function captionSpot(layout: Layout, def = 1300): number {
  const b = faceBand(layout);
  if (!b) return def;
  if (b.chin + 16 + CAP_HALF <= CAP_MAX) return Math.max(def, Math.round(b.chin + 16 + CAP_HALF));
  if (b.head - 16 - CAP_HALF >= TOP_SAFE) return Math.round(b.head - 16 - CAP_HALF);
  return CAP_MAX;
}

/** Burned-in source text (layout.text) as output-pixel boxes. fullcam: content fills 9:16; nocam: content 1080 wide, centered on the blur. */
function textBoxes(l: Layout) {
  const c = l.content;
  if (!l.text?.length || !c || l.cam) return [];
  const h = l.scene === 'fullcam' ? 1920 : 1080 * c.h / (c.w * (l.aspect ?? 16 / 9)), top = (1920 - h) / 2;
  return l.text.map((t) => ({ x0: (t.x - c.x) / c.w * 1080, x1: (t.x + t.w - c.x) / c.w * 1080, y0: top + (t.y - c.y) / c.h * h, y1: top + (t.y + t.h - c.y) / c.h * h }));
}

/** Caption center y moved off burned-in source text: the nearest spot just above or below a text box that covers
 *  neither text nor the fullcam face (so above the hair when the text sits right under the chin) and stays inside the safe
 *  area; y itself when it is clear or nothing fits. */
export function clearOfText(l: Layout, y: number): number {
  const boxes = textBoxes(l).filter((b) => b.x1 > 140 && b.x0 < 940 && b.y1 > 0 && b.y0 < 1920); // captions span ~x 140-940
  const f = faceBand(l);
  const avoid = f ? [...boxes, { y0: f.head, y1: f.chin }] : boxes;
  const clear = (v: number, bs: { y0: number; y1: number }[]) => bs.every((b) => v + CAP_HALF <= b.y0 || v - CAP_HALF >= b.y1);
  if (clear(y, boxes)) return y;
  const spots = avoid.flatMap((b) => [Math.round(b.y0 - 16 - CAP_HALF), Math.round(b.y1 + 16 + CAP_HALF)])
    .filter((v) => v - CAP_HALF >= TOP_SAFE && v <= CAP_MAX && clear(v, avoid));
  return spots.length ? spots.reduce((p, q) => (Math.abs(q - y) < Math.abs(p - y) ? q : p)) : y;
}

/** On-screen title center y, or null when it would cover the face. cam: over the streamer's chest at the cam panel's bottom
 *  (captions sit at the seam below); fullcam: above the hair; nocam: over the blurred bg above the content. */
export function hookSpot(layout: Layout): number | null {
  if (layout.cam) return 690 + stackTop(layout);
  const b = faceBand(layout);
  if (!b) return 470;
  return b.head - 16 - 80 >= TOP_SAFE ? Math.round(b.head - 16 - 80) : null; // title wraps to 2 lines max: ~80 px half
}

/** fullcam: top y of the chat box where it covers neither the streamer's head nor the captions; below the chin first, then above the hair.
 *  null = no free spot (box dropped). Other layouts keep their fixed spot (def). */
export function chatSpot(layout: Layout, captionY: number, def = 400): number | null {
  const b = faceBand(layout);
  if (!b) return def;
  if (b.x1 < BOX.x - 16 || b.x0 > BOX.x + BOX.w + 16) return def; // face is beside the box
  if (b.chin + 16 + BOX.h <= captionY - CAP_HALF) return Math.round(b.chin + 16);
  if (b.head - 16 - BOX.h >= TOP_SAFE && (captionY > b.head || TOP_SAFE + BOX.h + 16 <= captionY - CAP_HALF)) return TOP_SAFE;
  return null;
}

/** Rendered fullcam frames (face boxes as fractions of the 9:16 frame): why the face is not well framed, or null. */
export function faceTrouble(frames: Rect[][]): string | null {
  if (!frames.length) return null;
  const big = frames.map((fs) => fs.filter((f) => f.w >= 0.2).sort((a, b) => b.w - a.w)[0]);
  const seen = big.filter((f): f is Rect => !!f);
  if (seen.length < Math.ceil(frames.length * 0.4)) return 'face not found in most frames (cut off?)';
  const edge = seen.filter((f) => f.x <= 0.01 || f.x + f.w >= 0.99).length;
  if (edge >= 2) return 'face touches the frame edge';
  const cx = seen.map((f) => f.x + f.w / 2).sort((a, b) => a - b)[Math.floor(seen.length / 2)];
  return Math.abs(cx - 0.5) > 0.22 ? 'face off center' : null;
}

/** fit stack: cam (768) + whole game side scaled to 1080 wide, as one block centered on blur. Returns the block's top y (0 otherwise). */
export function stackTop(layout: Layout): number {
  if (layout.fit !== 'stack' || !layout.content) return 0;
  // shortcut: assumes a 16:9 source (Twitch, YouTube); read the real size if other sources come in.
  const gh = 2 * Math.round(540 * layout.content.h * 9 / (layout.content.w * 16));
  return Math.max(0, Math.round((1920 - 768 - gh) / 2));
}

const crop = (r: Rect) => `crop=iw*${r.w}:ih*${r.h}:iw*${r.x}:ih*${r.y}`;

const DEAD = 0.04; // the crop only moves when the face drifts this far (of frame width) from where it points: no jitter
/** Face centers every ~0.5 s (face_track.py track, null = lost) to crop-left keyframes [t, x] for a crop `cw` wide.
 *  Lost face holds the last spot; ±1 s average + dead zone keep it calm; points on a straight line are dropped. */
export function followPath(raw: [number, number | null][], cw: number, x0: number): [number, number][] {
  if (!raw.length) return [[0, x0]];
  let hold = raw.find(([, c]) => c != null)?.[1] ?? x0 + cw / 2;
  const cx = raw.map(([, c]) => (hold = c ?? hold));
  // median, not mean: one bad sample (hand, head turn) must not drag the crop
  const avg = cx.map((_, i) => { const w = cx.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b); return w[w.length >> 1]; });
  let cur = avg[0];
  const pts = avg.map((c, i): [number, number] => {
    if (Math.abs(c - cur) > DEAD) cur = c - Math.sign(c - cur) * DEAD;
    return [raw[i][0], +Math.min(Math.max(cur - cw / 2, 0), 1 - cw).toFixed(4)];
  });
  return pts.filter((p, i) => i === 0 || i === pts.length - 1 || Math.abs(p[1] - pts[i - 1][1]) + Math.abs(pts[i + 1][1] - p[1]) > 1e-4
    && Math.abs((p[1] - pts[i - 1][1]) / (p[0] - pts[i - 1][0]) - (pts[i + 1][1] - p[1]) / (pts[i + 1][0] - p[0])) > 1e-3);
}

/** ffmpeg crop x as a piecewise-linear function of t (x is evaluated per frame; w/h are not, so the crop only pans). */
export function panExpr(keys: [number, number][]): string {
  let e = String(keys[keys.length - 1][1]);
  for (let i = keys.length - 2; i >= 0; i--) {
    const [t0, a] = keys[i], [t1, b] = keys[i + 1];
    e = `if(lt(t,${t1}),${a}+${+(b - a).toFixed(4)}*(t-${t0})/${+(t1 - t0).toFixed(2)},${e})`;
  }
  return `if(lt(t,${keys[0][0]}),${keys[0][1]},${e})`;
}

const cropFollow = (r: Rect, keys?: [number, number][]) => (keys && keys.length > 1 ? `crop=iw*${r.w}:ih*${r.h}:'iw*(${panExpr(keys)})':ih*${r.y}` : crop(r));
const fill = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`;

/** cam: cam on top (1080x768), content below (1080x1152; fit full: whole frame on blur). nocam: content whole, centered on a blurred
 * copy of itself (a 9:16 crop cuts off screens and menus). fullcam: content fills 9:16. */
/** chat: input 1 (transparent Twitch chat render) laid over the video from `at` for `dur` seconds, under the captions. */
export function filterGraph(layout: Layout, assFile: string, fontsDir: string, chat?: { at: number; dur: number; x: number; y: number }): string {
  const subs = `ass=${assFile}:fontsdir=${fontsDir}`;
  const end = chat
    // PTS-STARTPTS: the chat render does not start at t=0, so fade times would miss without it. trim: fade-out always fully inside.
    ? `[pre];[1:v]setpts=PTS-STARTPTS,trim=duration=${chat.dur.toFixed(2)},fade=in:st=0:d=0.3:alpha=1,fade=out:st=${Math.max(0, chat.dur - 0.5).toFixed(2)}:d=0.5:alpha=1,setpts=PTS+${chat.at.toFixed(2)}/TB[ch];`
      + `[pre][ch]overlay=${chat.x}:${chat.y}:eof_action=pass,${subs}[v]`
    : `,${subs}[v]`;
  const { cam, content } = layout;
  if (!cam && layout.scene === 'nocam' && content) {
    return `[0:v]split=2[a][b];[a]${fill(1080, 1920)},boxblur=30:2,eq=brightness=-0.2[bg];`
      + `[b]${crop(content)},scale=1080:-2,setsar=1[fg];[bg][fg]overlay=0:(H-h)/2${end}`;
  }
  if (!cam) return `[0:v]${content ? cropFollow(content, layout.pan) : 'crop=ih*9/16:ih'},${fill(1080, 1920)}${end}`;
  if (layout.fit === 'stack' && content) {
    // Cam and game stay joined; the spare height is split above and below (owner, Nov 2026).
    return `[0:v]split=3[a][b][c];[a]${crop(cam)},${fill(1080, 768)}[top];[b]${fill(1080, 1920)},boxblur=30:2,eq=brightness=-0.2[bg];`
      + `[c]${crop(content)},scale=1080:-2,setsar=1[g];[top][g]vstack[st];[bg][st]overlay=0:(H-h)/2${end}`;
  }
  return [
    `[0:v]split=2[a][b]`,
    `[a]${crop(cam)},${fill(1080, 768)}[top]`,
    ...(layout.fit === 'full' && content
      // Static screen (browser, tweet): whole frame on a blurred copy instead of a crop that cuts the page.
      ? [`[b]split=2[c][d]`, `[c]${fill(1080, 1152)},boxblur=30:2,eq=brightness=-0.2[bb]`,
        `[d]${crop(content)},scale=1080:-2,setsar=1[bf]`, `[bb][bf]overlay=0:(H-h)/2[bot]`]
      : [`[b]${content ? crop(content) : 'crop=ih*1080/1152:ih'},${fill(1080, 1152)}[bot]`]),
    `[top][bot]vstack${end}`,
  ].join(';');
}

/** Bitrate capped so a 60s clip stays under Telegram's 50MB bot upload limit. */
/** Music spans with nobody talking (0.3s margin around words): those parts get turned down. */
export function quietMusic(music: [number, number][], words: { s: number; e: number }[], pad = 0.3): [number, number][] {
  const out: [number, number][] = [];
  for (const [a0, b] of music) {
    let a = a0;
    for (const w of words) {
      if (w.e + pad <= a || w.s - pad >= b) continue;
      if (w.s - pad > a + 0.5) out.push([a, w.s - pad]);
      a = Math.max(a, w.e + pad);
    }
    if (b - a > 0.5) out.push([a, b]);
  }
  return out;
}

/** Parts of the music spans where someone talks (0.3s margin around words): the sidechain duck turns the music stem down there.
 *  Sorted, may overlap: duckFilter merges them. */
export function speechInMusic(music: [number, number][], words: { s: number; e: number }[], pad = 0.3): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of music) {
    for (const w of words) {
      const s = Math.max(a, w.s - pad), e = Math.min(b, w.e + pad);
      if (e > s) out.push([s, e]);
    }
  }
  return out;
}

/** Rendered clip's sound rebuilt from workers/separate.py stems: voice as is + music stem through the duck filter, video copied.
 *  No second loudnorm: the render is normalized already, and a second pass lifted the gaps between words (913 sounded louder, LRA 17.4 to 10.8). */
export const duckMixArgs = (input: string, vocals: string, music: string, output: string, duck: string): string[] => [
  '-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-i', vocals, '-i', music,
  '-filter_complex', `[2:a]${duck}[m];[1:a][m]amix=inputs=2:normalize=0,aresample=48000[a]`,
  '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output];

/** ffmpeg -af value that lowers volume inside the given spans (null when nothing to duck).
 * Gaps under 1.5s are bridged and spans under 2s skipped, with 0.5s ramps: no audible pumping. -6dB keeps game sound audible. */
export function duckFilter(spans: [number, number][], vol = 0.5, ramp = 0.5): string | null {
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = merged.at(-1);
    if (last && a - last[1] < 1.5) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const keep = merged.filter(([a, b]) => b - a >= 2);
  return keep.length
    ? keep.map(([a, b]) => `volume='1-${1 - vol}*clip(min((t-${a.toFixed(2)})/${ramp},(${b.toFixed(2)}-t)/${ramp}),0,1)':eval=frame`).join(',')
    : null;
}

/** Same loudness on every clip (TikTok/Shorts play around -14 LUFS); LRA 7 tames shouting and explosions. */
export const loudnorm = (lufs = -14) => `loudnorm=I=${lufs}:LRA=7:TP=-1.5,aresample=48000`; // a sound proposal may change lufs
export const LOUDNORM = loudnorm();

const videoCodec = (encoder: string) => encoder === 'h264_nvenc'
  ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-b:v', '5M', '-maxrate', '6M', '-bufsize', '10M']
  : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '6M', '-bufsize', '10M'];

/** Cold open: the first whole words of the payoff (clip seconds, from `peak`), 1..max s long. null = no clean cut there. */
export function teaserSpan(words: { s: number; e: number }[], peak: number, max = 2.5): [number, number] | null {
  const ws = words.filter((w) => w.s >= peak - 0.3);
  if (!ws.length) return null;
  const a = Math.max(0, ws[0].s - 0.1), last = ws.filter((w) => w.e + 0.15 - a <= max).pop();
  return last && last.e - a >= 1 ? [+a.toFixed(2), +(last.e + 0.15).toFixed(2)] : null;
}

/** Rendered clip with [a, b] of itself in front, joined by a short picture + sound crossfade.
 *  ad: "file.ass:fontsdir=dir" burned on the teaser only, so a required disclosure still opens the clip. */
/** Headline lines for the top of a demo clip: up to 3 lines of about 18 characters, upper case (the style of the most-viewed ForgeGUI Shorts). */
export function headlineLines(title: string): string[] {
  const width = Math.min(22, Math.max(16, Math.ceil(title.length / 3) + 4)); // three even lines; 22 still fits 1080 px at size 68
  const words = title.replace(/[^\p{L}\p{N}\s,.!?'%&+-]/gu, '').trim().toUpperCase().split(/\s+/).filter(Boolean), out: string[] = [];
  for (const w of words) if (out.length && (out[out.length - 1] + ' ' + w).length <= width) out[out.length - 1] += ' ' + w; else out.push(w);
  return out.slice(0, 4);
}

/** Brand pass on a finished demo clip (ForgeGUI brief + Radar study): headline on top the whole clip, and for the last sec seconds
 *  the logo badge and call to action over the final scene. Files: headline.txt and cta.txt are written by the caller (no escaping trouble). */
export function brandArgs(input: string, output: string, o: { image: string; sec: number; dur: number; headline: boolean; font: string; encoder: string }): string[] {
  const from = Math.max(0, o.dur - o.sec).toFixed(2), end = `enable='gte(t,${from})'`;
  const text = (file: string, size: number, y: string, en: string) => `drawtext=fontfile='${o.font}':textfile=${file}:text_align=C:fontsize=${size}:fontcolor=white:borderw=${Math.round(size / 10)}:bordercolor=black:line_spacing=8:x=(w-tw)/2:y=${y}:${en}`;
  const v = [
    `[1:v]crop=iw*0.74:ih*0.40:iw*0.13:ih*0.30,scale=760:-2,pad=iw+64:ih+64:32:32:white[logo]`,
    `[0:v]${o.headline ? `${text('headline.txt', 68, '300', `enable='lt(t,${from})'`)},` : ''}null[h]`,
    `[h][logo]overlay=(W-w)/2:H*0.40:${end}[l]`,
    `[l]${text('cta.txt', 80, 'h*0.40+330', end)},format=yuv420p[v]`,
  ].join(';');
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-loop', '1', '-i', o.image, '-filter_complex', v, '-map', '[v]', '-map', '0:a', '-shortest',
    '-c:v', o.encoder, '-b:v', '8M', '-c:a', 'copy', '-movflags', '+faststart', output];
}

export function coldOpenArgs(input: string, output: string, [a, b]: [number, number], encoder: string, fade = 0.3, ad?: string): string[] {
  const g = `[0:v]split[v0][v1];[v0]trim=${a}:${b},setpts=PTS-STARTPTS${ad ? `,ass=${ad}` : ''}[t];[v1]setpts=PTS-STARTPTS[m];`
    + `[t][m]xfade=transition=fade:duration=${fade}:offset=${+(b - a - fade).toFixed(2)},format=yuv420p[v];`
    + `[0:a]asplit[a0][a1];[a0]atrim=${a}:${b},asetpts=PTS-STARTPTS[ta];[a1]asetpts=PTS-STARTPTS[ma];[ta][ma]acrossfade=d=${fade}[a]`;
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-filter_complex', g, '-map', '[v]', '-map', '[a]',
    ...videoCodec(encoder), '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output];
}

/** silencedetect + ametadata print to stdout (runCmd only returns stdout): pairs of [start, end] seconds. */
export const SILENCE_AF = 'silencedetect=n=-32dB:d=0.8,ametadata=mode=print:file=-';
export function parseSilence(out: string, dur: number): [number, number][] {
  const r: [number, number][] = [];
  for (const m of out.matchAll(/silence_(start|end)=(-?[\d.]+)/g)) {
    if (m[1] === 'start') r.push([Math.max(0, +m[2]), dur]);
    else if (r.length) r[r.length - 1][1] = +m[2];
  }
  return r;
}

/** Spans to cut: a gap between words (no speech) that is also quiet (no loud game sound). Padded so word edges stay;
 *  never before `from` (disclosure) and never inside `protect` (the payoff). */
export function jumpCuts(words: { s: number; e: number }[], quiet: [number, number][], from: number, protect: [number, number], minGap = 0.8, pad = 0.2, end?: number): [number, number][] {
  const gaps: [number, number][] = [];
  for (let i = 1; i < words.length; i++) if (words[i].s - words[i - 1].e >= minGap) gaps.push([words[i - 1].e + pad, words[i].s - pad]);
  const last = words.at(-1)?.e;
  if (end !== undefined && last !== undefined && end - last >= minGap) gaps.push([last + 0.6, end]); // tail after the last word; 0.6 s so the clip does not end mid-breath
  const cuts: [number, number][] = [];
  for (const [ga, gb] of gaps) for (const [qa, qb] of quiet) {
    const a = Math.max(ga, qa, from), b = Math.min(gb, qb);
    const parts: [number, number][] = a < protect[1] && b > protect[0] ? [[a, Math.min(b, protect[0])], [Math.max(a, protect[1]), b]] : [[a, b]];
    for (const [x, y] of parts) if (y - x >= 0.4) cuts.push([+x.toFixed(2), +y.toFixed(2)]);
  }
  return cuts;
}

/** Rendered clip with the cut spans removed (burned-in captions move with the picture). */
export function jumpCutArgs(input: string, output: string, cuts: [number, number][], encoder: string): string[] {
  const keep = `not(${cuts.map(([a, b]) => `between(t,${a},${b})`).join('+')})`;
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', input,
    '-vf', `select='${keep}',setpts=N/FRAME_RATE/TB`, '-af', `aselect='${keep}',asetpts=N/SR/TB`,
    ...videoCodec(encoder), '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output];
}

export function ffmpegArgs(input: string, output: string, graph: string, encoder: string, startSec = 0, audioFilter: string | null = null, durSec: number | null = null, overlayInput: string | null = null, lufs = -14): string[] {
  const video = videoCodec(encoder);
  return ['-y', '-hide_banner', '-loglevel', 'error', ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []), ...(durSec ? ['-t', durSec.toFixed(2)] : []), '-i', input, ...(overlayInput ? ['-i', overlayInput] : []), '-filter_complex', graph, '-map', '[v]', '-map', '0:a?',
    '-af', audioFilter ? `${audioFilter},${loudnorm(lufs)}` : loudnorm(lufs),
    ...video, '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output];
}
