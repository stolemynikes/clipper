import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aaBias, kindFor, type Pair, type Proposal, score, supersede, tweaks } from './proposals.ts';

const pairs = (n: number, pick: Pair['pick']): Pair[] => Array.from({ length: n }, (_, i) => ({ clipId: i, newFirst: i % 2 === 0, pick, why: '', at: 0 }));
const prop = (id: string, change: Proposal['change'], status: Proposal['status'], decided?: number): Proposal =>
  ({ id, title: id, why: '', change, status, decided, created: 0, pairs: [], aa: [], frames: [] });

test('score hides below 20 pairs, counts same as half, gives a Wilson interval', () => {
  assert.equal(score({ pairs: pairs(19, 'new') }), null);
  const s = score({ pairs: [...pairs(14, 'new'), ...pairs(4, 'old'), ...pairs(2, 'same')] })!;
  assert.equal(s.n, 20); assert.equal(s.wins, 15); assert.equal(s.share, 0.75);
  assert.ok(s.low > 0.5 && s.low < 0.75 && s.high > 0.75 && s.high < 1);
  const even = score({ pairs: [...pairs(10, 'new'), ...pairs(10, 'old')] })!;
  assert.ok(even.low < 0.5 && even.high > 0.5); // a coin flip must not look like a win
});

test('aaBias flags a judge that always picks the first clip', () => {
  assert.equal(aaBias({ aa: [{ pick: 1 }, { pick: 1 }, { pick: 1 }, { pick: 1 }, { pick: 1 }] }).biased, true);
  assert.equal(aaBias({ aa: [{ pick: 1 }, { pick: 2 }, { pick: 1 }, { pick: 2 }] }).biased, false);
  const b = aaBias({ aa: [{ pick: 0 }, { pick: 0 }, { pick: 1 }] });
  assert.equal(b.biased, false); assert.equal(b.sameShare, 2 / 3); // too few real picks to call it
});

test('tweaks uses only approved proposals, later approval wins', () => {
  assert.deepEqual(tweaks([prop('a', { wordsPerChunk: 2 }, 'testing'), prop('b', { captionShift: 150 }, 'rejected', 1)]), {});
  assert.deepEqual(tweaks([prop('a', { wordsPerChunk: 4 }, 'approved', 2), prop('b', { wordsPerChunk: 2, captionShift: 150 }, 'approved', 1)]), { wordsPerChunk: 4, captionShift: 150 });
});

test('tweaks merges gameCrop per streamer', () => {
  const c = (n: string, x: number) => ({ gameCrop: { [n]: { x, y: 0, w: 0.5, h: 1 } } });
  assert.deepEqual(Object.keys(tweaks([prop('a', c('lacy', 0.1), 'approved', 1), prop('b', c('brett', 0.2), 'approved', 2)]).gameCrop!), ['lacy', 'brett']);
  assert.equal(tweaks([prop('a', c('lacy', 0.1), 'approved', 1), prop('b', c('lacy', 0.3), 'approved', 2)]).gameCrop!.lacy.x, 0.3);
});

test('study titles become one untested proposal per study run, live only after approval', () => {
  const p = { ...prop('t', { titleExamples: ['A', 'B'] }, 'ready'), untested: true };
  assert.deepEqual(tweaks([p]), {});
  assert.deepEqual(tweaks([{ ...p, status: 'approved', decided: 1 }]), { titleExamples: ['A', 'B'] });
});

test('proposals count only for their own kind of clip; no kind = gaming', () => {
  const ps = [prop('a', { maxLen: 20 }, 'approved', 1), { ...prop('b', { leadSec: 6 }, 'approved', 2), kind: 'talk' as const }];
  assert.deepEqual(tweaks(ps), { maxLen: 20 });
  assert.deepEqual(tweaks(ps, 'talk'), { leadSec: 6 });
  assert.deepEqual(tweaks(ps, 'music'), {});
  assert.deepEqual([kindFor({ platform: 'twitch' }), kindFor({ platform: 'footage', genre: 'music' }), kindFor({ platform: 'footage', genre: 'podcast' })], ['gaming', 'music', 'talk']);
});

test('an approved proposal switched off is not used', () => {
  assert.deepEqual(tweaks([{ ...prop('a', { wordsPerChunk: 4 }, 'approved', 1), off: true }, prop('b', { captionShift: 150 }, 'approved', 2)]), { captionShift: 150 });
});

test('a newer study run replaces its older undecided proposal, keeps decided ones', () => {
  const u = (id: string, status: Proposal['status'] = 'ready') => ({ ...prop(id, {}, status), untested: true });
  const ps = [u('titles-2026-11-25', 'approved'), u('titles-2026-11-28'), u('hashtags-2026-11-28'), u('sound-duck-0.3')];
  assert.equal(supersede(ps, 'titles-2026-11-29'), true);
  assert.deepEqual(ps.map((p) => p.id), ['titles-2026-11-25', 'hashtags-2026-11-28', 'sound-duck-0.3']);
  assert.equal(supersede([u('titles-2026-11-30')], 'titles-2026-11-29'), false); // older run never beats a newer one
});
