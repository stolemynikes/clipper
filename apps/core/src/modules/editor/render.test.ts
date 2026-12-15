import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionSpot, chatSpot, clearOfText, duckFilter, coldOpenArgs, faceTrouble, ffmpegArgs, filterGraph, jumpCutArgs, jumpCuts, parseSilence, quietMusic, speechInMusic, duckMixArgs, stackTop, teaserSpan } from './render.ts';
import { headlineLines } from './render.ts';

test('facecam layout stacks 768 + 1152 = 1920 and burns subs', () => {
  const g = filterGraph({ cam: { x: 0.75, y: 0, w: 0.25, h: 0.25 } }, 'subs.ass', '../fonts');
  assert.match(g, /crop=iw\*0\.25:ih\*0\.25:iw\*0\.75:ih\*0/);
  assert.match(g, /scale=1080:768/);
  assert.match(g, /scale=1080:1152/);
  assert.match(g, /vstack,ass=subs\.ass:fontsdir=\.\.\/fonts\[v\]$/);
});

test('no facecam: plain center crop', () => {
  assert.equal(filterGraph({}, 's.ass', 'f'),
    '[0:v]crop=ih*9/16:ih,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,ass=s.ass:fontsdir=f[v]');
});

test('detected content rect replaces the center crop', () => {
  const g = filterGraph({ cam: { x: 0, y: 0.05, w: 0.35, h: 0.39 }, content: { x: 0.4, y: 0, w: 0.53, h: 1 } }, 's.ass', 'f');
  assert.match(g, /\[b\]crop=iw\*0\.53:ih\*1:iw\*0\.4:ih\*0,scale=1080:1152/);
  assert.match(filterGraph({ content: { x: 0.3, y: 0, w: 0.32, h: 1 } }, 's.ass', 'f'), /^\[0:v\]crop=iw\*0\.32:ih\*1:iw\*0\.3:ih\*0,scale=1080:1920/);
});

test('encoder choice', () => {
  assert.ok(ffmpegArgs('i', 'o', 'g', 'h264_nvenc').includes('h264_nvenc'));
  assert.ok(ffmpegArgs('i', 'o', 'g', 'libx264').includes('libx264'));
});

test('nocam: whole content on a blurred background, centered', () => {
  const g = filterGraph({ scene: 'nocam', content: { x: 0.1, y: 0, w: 0.75, h: 1 } }, 's.ass', 'f');
  assert.match(g, /boxblur/);
  assert.match(g, /\[b\]crop=iw\*0\.75:ih\*1:iw\*0\.1:ih\*0,scale=1080:-2/);
  assert.match(g, /overlay=0:\(H-h\)\/2,ass=s\.ass:fontsdir=f\[v\]$/);
});

test('trim: seek to the start and cut to the length', () => {
  assert.deepEqual(ffmpegArgs('i', 'o', 'g', 'libx264', 11.5).slice(4, 8), ['-ss', '11.50', '-i', 'i']);
  assert.deepEqual(ffmpegArgs('i', 'o', 'g', 'libx264', 11.5, null, 30).slice(4, 10), ['-ss', '11.50', '-t', '30.00', '-i', 'i']);
});

test('cam + static screen: whole frame on blur below the cam', () => {
  const g = filterGraph({ scene: 'cam', cam: { x: 0, y: 0, w: 0.2, h: 0.2 }, content: { x: 0, y: 0, w: 1, h: 1 }, fit: 'full' }, 's.ass', 'f');
  assert.match(g, /\[c\]scale=1080:1152.*boxblur/);
  assert.match(g, /\[d\]crop=iw\*1:ih\*1:iw\*0:ih\*0,scale=1080:-2/);
  assert.match(g, /\[top\]\[bot\]vstack/);
});

test('stack: cam + whole game side as one block centered on blur', () => {
  const l = { scene: 'cam' as const, cam: { x: 0, y: 0, w: 0.2, h: 0.2 }, content: { x: 0.258, y: 0, w: 0.742, h: 1 }, fit: 'stack' as const };
  assert.match(filterGraph(l, 's.ass', 'f'), /\[top\]\[g\]vstack\[st\];\[bg\]\[st\]overlay=0:\(H-h\)\/2,ass=s\.ass/);
  assert.equal(stackTop(l), 167); // game 1080x818: (1920-768-818)/2
  assert.equal(stackTop({ cam: l.cam, content: l.content }), 0);
});

test('music ducking: music stem down only where someone talks', () => {
  const words = [{ s: 2, e: 3 }, { s: 3.2, e: 4 }, { s: 10, e: 11 }];
  const r = (x: [number, number][]) => x.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]);
  assert.deepEqual(r(speechInMusic([[0, 12]], words)), [[1.7, 3.3], [2.9, 4.3], [9.7, 11.3]]);
  assert.deepEqual(r(speechInMusic([[2.5, 3.5]], words)), [[2.5, 3.3], [2.9, 3.5]]);
  assert.deepEqual(speechInMusic([[5, 9]], words), []);
  assert.deepEqual(quietMusic([[0, 12]], words), [[0, 1.7], [4.3, 9.7], [11.3, 12]]);
  assert.deepEqual(quietMusic([[2.5, 3.5]], words), []);
  assert.equal(duckFilter(speechInMusic([[0, 12]], words)), "volume='1-0.5*clip(min((t-1.70)/0.5,(4.30-t)/0.5),0,1)':eval=frame"); // 9.7-11.3 too short
  assert.match(duckMixArgs('c.mp4', 'v.wav', 'm.wav', 'o.mp4', 'volume=0.5').join(' '), /\[2:a\]volume=0\.5\[m\];\[1:a\]\[m\]amix=inputs=2:normalize=0,aresample=48000\[a\] -map 0:v -map \[a\] -c:v copy/);
  assert.equal(duckFilter([]), null);
  assert.equal(duckFilter([[0, 1.7]]), null); // too short to duck: avoids pumping
  assert.equal(duckFilter([[0, 1.7], [2.5, 4]]), "volume='1-0.5*clip(min((t-0.00)/0.5,(4.00-t)/0.5),0,1)':eval=frame"); // gap bridged
  assert.ok(ffmpegArgs('a', 'b', 'g', 'libx264', 0, 'volume=0.5').join(' ').includes('-af volume=0.5,loudnorm=I=-14'));
  assert.ok(ffmpegArgs('a', 'b', 'g', 'libx264').join(' ').includes('-af loudnorm=I=-14'));
});

test('twitch chat layer: second input, faded and delayed, under the captions', () => {
  const g = filterGraph({ cam: { x: 0, y: 0, w: 0.2, h: 0.2 } }, 's.ass', 'f', { at: 12.5, dur: 9, x: 30, y: 1000 });
  assert.match(g, /vstack\[pre\];\[1:v\]setpts=PTS-STARTPTS,trim=duration=9\.00,fade=in:st=0:d=0\.3:alpha=1,fade=out:st=8\.50:d=0\.5:alpha=1,setpts=PTS\+12\.50\/TB\[ch\];\[pre\]\[ch\]overlay=30:1000:eof_action=pass,ass=s\.ass:fontsdir=f\[v\]$/);
  const a = ffmpegArgs('in.mp4', 'out.mp4', g, 'libx264', 5, null, 30, 'chat.mov');
  assert.deepEqual(a.slice(a.indexOf('-i'), a.indexOf('-filter_complex')), ['-i', 'in.mp4', '-i', 'chat.mov']);
  assert.ok(a.indexOf('-ss') < a.indexOf('-i')); // seek applies to the clip source only
});

test('chatSpot: fullcam close-up (lacy 912) goes above the hair, beside-face and small faces keep the default', () => {
  const content = { x: 0.34, y: 0, w: 0.316, h: 1 };
  const lacy = { scene: 'fullcam' as const, content, face: { x: 0.34 + 0.18 * 0.316, y: 0.47, w: 0.6 * 0.316, h: 0.34 } };
  assert.equal(chatSpot(lacy, 1300), 150);
  assert.equal(chatSpot({ ...lacy, face: { ...lacy.face, y: 0.2, h: 0.2 } }, 1300), Math.round(0.4 * 1920 + 16)); // room under the chin
  assert.equal(chatSpot({ ...lacy, face: { ...lacy.face, y: 0.12, h: 0.6 } }, 1300), null); // fills the frame: no spot
  assert.equal(chatSpot({ ...lacy, face: { x: 0.34 + 0.7 * 0.316, y: 0.3, w: 0.25 * 0.316, h: 0.2 } }, 1300), 400); // face on the right
  assert.equal(chatSpot({ scene: 'cam', cam: content, content }, 1300), 400);
});

test('captionSpot: fullcam captions stay off the face', () => {
  const content = { x: 0.34, y: 0, w: 0.316, h: 1 };
  const lacy = { scene: 'fullcam' as const, content, face: { x: 0.34 + 0.18 * 0.316, y: 0.47, w: 0.6 * 0.316, h: 0.34 } };
  assert.equal(captionSpot(lacy), 503); // chin at 1555: over the hair (head 609)
  assert.equal(chatSpot(lacy, 503), null); // hair band holds the captions: no room for the box too
  assert.equal(captionSpot({ ...lacy, face: { ...lacy.face, y: 0.35, h: 0.35 } }), Math.round(0.7 * 1920 + 106)); // under the chin
  assert.equal(captionSpot({ ...lacy, face: { ...lacy.face, y: 0.1, h: 0.2 } }), 1300); // small high face: default
  assert.equal(captionSpot({ ...lacy, face: { ...lacy.face, y: 0.1, h: 0.85 } }), 1560); // fills the frame: lowest
  assert.equal(captionSpot({ scene: 'nocam', content }), 1300);
});

test('faceTrouble: real 912 frames before/after the crop fix', () => {
  const ok = [0.2667, 0.1778, 0.1528, 0.1722, 0.1861].map((x) => [{ x, y: 0.5, w: 0.6, h: 0.34 }]);
  assert.equal(faceTrouble(ok), null);
  assert.match(faceTrouble([[], [], [], [], []])!, /not found/); // old crop: face at the right edge, never detected
  assert.match(faceTrouble(ok.map(() => [{ x: 0.5, y: 0.5, w: 0.5, h: 0.3 }]))!, /edge/);
  assert.match(faceTrouble(ok.map(() => [{ x: 0.6, y: 0.5, w: 0.3, h: 0.2 }]))!, /off center/);
});

test('hookSpot: cam panel bottom, nocam above content, fullcam above hair or null', async () => {
  const { hookSpot } = await import('./render.ts');
  assert.equal(hookSpot({ scene: 'cam', cam: { x: 0, y: 0, w: 0.3, h: 0.3 }, content: { x: 0, y: 0, w: 1, h: 1 } }), 690);
  assert.equal(hookSpot({ scene: 'nocam', content: { x: 0, y: 0, w: 1, h: 1 } }), 470);
  const c = { x: 0.2, y: 0, w: 0.6, h: 1 };
  assert.equal(hookSpot({ scene: 'fullcam', content: c, face: { x: 0.4, y: 0.05, w: 0.1, h: 0.15 } }), null); // face near the top
  assert.ok((hookSpot({ scene: 'fullcam', content: c, face: { x: 0.4, y: 0.5, w: 0.1, h: 0.15 } }) ?? 0) >= 150);
});

test('followPath: still face = one key, moving face pans with dead zone, lost face holds', async () => {
  const { followPath, panExpr } = await import('./render.ts');
  const still = followPath([[0, 0.5], [0.5, 0.51], [1, 0.49], [1.5, 0.5]], 0.3, 0.35);
  assert.ok(still.every(([, x]) => x === still[0][1]) && still.length <= 2);
  const walk = followPath(Array.from({ length: 21 }, (_, i) => [i * 0.5, i < 10 ? 0.3 : i < 14 ? null : 0.7] as [number, number | null]), 0.3, 0.15);
  const xs = walk.map(([, x]) => x);
  assert.ok(Math.max(...xs) > 0.3 && Math.min(...xs) < 0.2 && xs.every((x) => x >= 0 && x <= 0.7)); // moved right, stayed inside the frame
  assert.ok(xs.every((x, i) => !i || x >= xs[i - 1])); // never swings back while the face was lost
  const e = panExpr([[0, 0.1], [2, 0.3]]);
  assert.equal(e, 'if(lt(t,0),0.1,if(lt(t,2),0.1+0.2*(t-0)/2,0.3))');
});

test('teaserSpan: whole payoff words, 1..2.5 s; coldOpenArgs crossfades the teaser into the clip', () => {
  const w = [{ s: 5, e: 5.4 }, { s: 10.2, e: 10.6 }, { s: 10.7, e: 11.3 }, { s: 11.4, e: 12.1 }, { s: 12.2, e: 13.5 }];
  assert.deepEqual(teaserSpan(w, 10), [10.1, 12.25]); // stops before the word that would run past 2.5 s
  assert.equal(teaserSpan(w, 20), null); // nothing said after the peak
  assert.equal(teaserSpan([{ s: 10, e: 10.3 }], 10), null); // one short word is not a teaser
  const a = coldOpenArgs('in.mp4', 'out.mp4', [10.1, 12.25], 'libx264');
  assert.ok(a[a.indexOf('-filter_complex') + 1].includes('xfade=transition=fade:duration=0.3:offset=1.85'));
  const ad = coldOpenArgs('in.mp4', 'out.mp4', [10.1, 12.25], 'libx264', 0.3, 'ad.ass:fontsdir=f');
  assert.ok(ad[ad.indexOf('-filter_complex') + 1].includes('setpts=PTS-STARTPTS,ass=ad.ass:fontsdir=f[t]')); // #AD on the teaser only
});

test('jumpCuts: only quiet word gaps, padded, not in disclosure or payoff; parseSilence pairs start/end', () => {
  const w = [{ s: 0, e: 1 }, { s: 3, e: 4 }, { s: 6, e: 7 }, { s: 7.3, e: 8 }, { s: 12, e: 13 }];
  assert.deepEqual(parseSilence('lavfi.silence_start=1.1\nlavfi.silence_end=2.9\nlavfi.silence_start=8.2\n', 14), [[1.1, 2.9], [8.2, 14]]);
  const q: [number, number][] = [[1.1, 2.9], [4, 6], [8.2, 14]];
  assert.deepEqual(jumpCuts(w, q, 0, [9, 10]), [[1.2, 2.8], [4.2, 5.8], [8.2, 9], [10, 11.8]]); // payoff 9..10 kept
  assert.deepEqual(jumpCuts(w, q, 3, [9, 10]), [[4.2, 5.8], [8.2, 9], [10, 11.8]]); // nothing cut in the disclosure seconds
  assert.deepEqual(jumpCuts(w, [[4, 4.3]], 0, [99, 99]), []); // loud game in the gap: no cut
  assert.deepEqual(jumpCuts(w, [[0, 16]], 0, [9, 10], 1, 0.2, 16), [[1.2, 2.8], [4.2, 5.8], [8.2, 9], [10, 11.8], [13.6, 16]]); // pause cut: any sound, plus the tail
  assert.deepEqual(jumpCuts(w, [[0, 13.5]], 0, [99, 99], 1, 0.2, 13.5).at(-1), [8.2, 11.8]); // tail under 1 s stays
  const a = jumpCutArgs('in.mp4', 'out.mp4', [[1.2, 2.8]], 'libx264');
  assert.ok(a.includes("select='not(between(t,1.2,2.8))',setpts=N/FRAME_RATE/TB"));
});

test('clearOfText moves captions off burned-in source text, nearest side', () => {
  const nocam = { scene: 'nocam' as const, content: { x: 0, y: 0, w: 1, h: 1 }, aspect: 16 / 9, text: [{ x: 0.37, y: 0.69, w: 0.26, h: 0.16 }] };
  assert.equal(clearOfText(nocam, 1100), 969); // box at output y ~1076-1173 on a centered 16:9 band
  assert.equal(clearOfText(nocam, 1460), 1460); // already clear
  const full = { scene: 'fullcam' as const, content: { x: 0.2, y: 0, w: 0.6, h: 1 }, text: [{ x: 0.3, y: 0.65, w: 0.4, h: 0.1 }] };
  assert.equal(clearOfText(full, 1300), 1142);
  assert.equal(clearOfText({ ...full, text: [{ x: 0, y: 0.65, w: 0.15, h: 0.1 }] }, 1300), 1300); // text outside the crop
});

test('demo headline keeps every word in at most 4 short lines', () => {
  assert.deepEqual(headlineLines('Lifting the tallest building with 1,000,000 balloons'), ['LIFTING THE TALLEST', 'BUILDING WITH', '1,000,000 BALLOONS']);
  for (const l of headlineLines('Making a basketball court 100x better with AI')) assert.ok(l.length <= 22, l);
});
