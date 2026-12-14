import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatGaps, parseChat, songStart, spansOf } from './analyze.ts';

test('parseChat maps TwitchDownloader comments', () => {
  assert.deepEqual(parseChat({ comments: [{ content_offset_seconds: 12.5, message: { body: 'KEKW' } }, { content_offset_seconds: 13 }] }),
    [{ t: 12.5, text: 'KEKW', user: '' }, { t: 13, text: '', user: '' }]);
  assert.deepEqual(parseChat({}), []);
});

test('chatGaps finds silent stretches, also at the start and end', () => {
  assert.deepEqual(chatGaps([700, 710, 5000.5, 5010], 6000), [[0, 700], [710, 5001], [5010, 6000]]);
  assert.deepEqual(chatGaps([10, 300, 590], 900), []);
});

test('heatWindows reads the heatmap 10s after each window centre, 0 outside it', async () => {
  const { heatWindows } = await import('./analyze.ts');
  const heat = [{ start_time: 0, end_time: 20, value: 0.2 }, { start_time: 20, end_time: 40, value: 1 }];
  assert.deepEqual(heatWindows(heat, 40, 10), [0.2, 1, 1, 0]); // centres 5,15,25,35 -> 15,25,35,45
});

test('analyzedAs: practice moments do not block real clips, real ones do', async () => {
  const { analyzedAs } = await import('./analyze.ts');
  const { openDb } = await import('../../db/client.ts');
  const { enqueue } = await import('../../queue/queue.ts');
  const { moments, sources } = await import('../../db/schema.ts');
  const db = openDb(':memory:');
  const src = db.insert(sources).values({ url: 'https://www.twitch.tv/videos/1' }).returning().get();
  assert.equal(analyzedAs(db, src.id, false), false);
  const pm = db.insert(moments).values({ sourceId: src.id, startSec: 0, endSec: 30, score: 1, signals: {} }).returning().get();
  enqueue(db, 'practice.render', { momentId: pm.id, practice: true });
  assert.equal(analyzedAs(db, src.id, true), true);
  assert.equal(analyzedAs(db, src.id, false), false);
  const rm = db.insert(moments).values({ sourceId: src.id, startSec: 60, endSec: 90, score: 1, signals: {} }).returning().get();
  enqueue(db, 'clip.render', { momentId: rm.id });
  assert.equal(analyzedAs(db, src.id, false), true);
});

test('songStart: music opens 1 s before the biggest loudness rise before the peak, else unchanged', () => {
  const lim = { minSec: 15, maxSec: 60 }, m = { start: 40, end: 100, score: 1, peakAt: 85, signals: {} } as Parameters<typeof songStart>[0];
  // 5 s windows: verse at -30 dB, chorus jumps to -18 dB at window 12 (60 s), small step at window 10
  const audio = Array.from({ length: 20 }, (_, i) => (i >= 12 ? -18 : i >= 10 ? -28 : -30));
  assert.equal(songStart(m, audio, 5, lim).start, 59);
  assert.equal(songStart(m, audio.map(() => -20), 5, lim), m); // flat: no section found
  assert.equal(songStart(m, [], 5, lim), m); // whole short video: no loudness read
});

test('spansOf keeps chapters of the wanted game, undefined without chapters', () => {
  const ch = [{ start_time: 0, end_time: 991, title: 'Just Chatting' }, { start_time: 991, end_time: 9425, title: 'Chess' }, { start_time: 9425, end_time: 17497, title: 'Fortnite' }];
  assert.deepEqual(spansOf(ch, ['fortnite']), [[9425, 17497]]);
  assert.deepEqual(spansOf(ch, ['Minecraft']), []);
  assert.equal(spansOf([], ['Fortnite']), undefined);
});
