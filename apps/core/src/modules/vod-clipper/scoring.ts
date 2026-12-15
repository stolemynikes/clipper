// Scores fixed time windows of a VOD and picks the top-N clip-worthy moments.
// Pure functions: no I/O, so the money-deciding logic stays easy to test.

export interface ChatMessage { t: number; text: string; user?: string } // t = seconds from VOD start
export interface ViewerClip { offset: number; duration: number } // Twitch Clips API vod_offset

export interface ScoringConfig {
  windowSec: number;
  perHour?: number; // moments per hour of VOD (default 2), clamped to MIN_N..MAX_N
  leadInSec: [number, number];
  tailSec?: number; // keep this long after the peak window, so the reaction is in the clip
  weights: { chatRate: number; emoteScore: number; viewerClipHits: number; audioPeak: number };
  emotes: Record<string, number>;
}

// Owner kept 5 of 195 clips (2026-12-15): fewer, stronger moments per VOD save review time.
const MIN_N = 3, MAX_N = 8;
/** A window must beat the stream's normal level clearly; a score near 0 is noise, not a moment. */
export const MIN_SCORE = 1.5;
/** How many moments a VOD gets: long streams have more good moments, but not unlimited. */
export const momentCount = (durationSec: number, perHour = 2) => Math.min(MAX_N, Math.max(MIN_N, Math.round(perHour * durationSec / 3600)));

export interface ClipLimits { minSec: number; maxSec: number }

export interface Signals { chatRate: number; emoteScore: number; viewerClipHits: number; audioPeak: number }

export interface Moment { start: number; end: number; score: number; peakAt: number; signals: Signals }

export interface ScoreInput {
  durationSec: number;
  chat: ChatMessage[];
  viewerClips?: ViewerClip[];
  audio?: number[]; // optional loudness per window (any scale), index = window
  allowed?: [number, number][]; // only clip inside these [from, to] spans (seconds), e.g. the chapters of the campaign's game
}

export const MIN_BURST = 5; // chat messages in one window before chat or emotes can count as a spike

function zScores(values: number[]): number[] {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length);
  return values.map((v) => (sd === 0 ? 0 : (v - mean) / sd));
}

export function scoreWindows(input: ScoreInput, cfg: ScoringConfig): { score: number; signals: Signals }[] {
  const w = cfg.windowSec;
  const n = Math.max(1, Math.ceil(input.durationSec / w));
  const counts = new Array(n).fill(0);
  const emotes = new Array(n).fill(0);
  const clipHits = new Array(n).fill(0);

  for (const m of input.chat) {
    const i = Math.floor(m.t / w);
    if (i < 0 || i >= n) continue;
    counts[i]++;
    for (const word of m.text.split(/\s+/)) emotes[i] += cfg.emotes[word] ?? 0;
  }
  for (const c of input.viewerClips ?? []) {
    const first = Math.max(0, Math.floor(c.offset / w));
    const last = Math.min(n - 1, Math.floor((c.offset + c.duration - 1e-9) / w));
    for (let i = first; i <= last; i++) clipHits[i]++;
  }

  // A spike needs real chat: in a near-silent stream (ufb0ts: 3 messages in 6.5 h) one lone message is a huge z-score.
  const busy = (z: number, i: number) => (counts[i] >= MIN_BURST ? z : Math.min(z, 0));
  const chatZ = zScores(counts.map((c) => c / w)).map(busy);
  const emoteZ = zScores(emotes).map(busy);
  const audioZ = input.audio ? zScores(Array.from({ length: n }, (_, i) => input.audio![i] ?? 0)) : new Array(n).fill(0);
  const k = cfg.weights;

  return chatZ.map((_, i) => {
    const signals = { chatRate: chatZ[i], emoteScore: emoteZ[i], viewerClipHits: clipHits[i], audioPeak: audioZ[i] };
    const score = k.chatRate * signals.chatRate + k.emoteScore * signals.emoteScore
      + k.viewerClipHits * signals.viewerClipHits + k.audioPeak * signals.audioPeak;
    return { score, signals };
  });
}

// Best windows first; each becomes a clip ending at the peak window, starting leadIn before it
// (chat reacts late). Overlapping picks are merged while the result stays within maxSec.
export function pickMoments(input: ScoreInput, cfg: ScoringConfig, limits: ClipLimits): Moment[] {
  const w = cfg.windowSec;
  const windows = scoreWindows(input, cfg);
  const len = Math.min(limits.maxSec, Math.max(limits.minSec, cfg.leadInSec[1] + w));
  const order = windows.map((x, i) => ({ ...x, i })).filter((x) => x.score >= MIN_SCORE).sort((a, b) => b.score - a.score);
  const picked: Moment[] = [];
  const topN = momentCount(input.allowed ? input.allowed.reduce((s, [a, b]) => s + b - a, 0) : input.durationSec, cfg.perHour);

  for (const x of order) {
    if (picked.length >= topN) break;
    const span = input.allowed?.find(([a, b]) => x.i * w >= a && x.i * w < b);
    if (input.allowed && !span) continue;
    const end = Math.min(input.durationSec, span?.[1] ?? Infinity, (x.i + 1) * w + (cfg.tailSec ?? 0));
    const start = Math.max(0, span?.[0] ?? 0, end - len);
    if (end - start < limits.minSec) continue;
    const hit = picked.find((p) => start < p.end && end > p.start);
    if (!hit) {
      picked.push({ start, end, score: x.score, peakAt: x.i * w, signals: x.signals });
    } else if (Math.max(end, hit.end) - Math.min(start, hit.start) <= limits.maxSec) {
      hit.start = Math.min(start, hit.start);
      hit.end = Math.max(end, hit.end);
    }
  }
  return picked.sort((a, b) => b.score - a.score);
}
