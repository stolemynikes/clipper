import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agreement, heard, presortPrompt } from './presort.ts';

test('agreement: splits by suggested side and counts matches with the final decision', () => {
  const a = agreement([
    { who: 'snip', verdict: 'skip', status: 'rejected' },
    { who: 'snip', verdict: 'skip', status: 'approved' },
    { who: 'snip', verdict: 'keep', status: 'posted' },
    { who: 'claude', verdict: 'keep', status: 'rejected' },
  ]);
  assert.deepEqual(a.find((x) => x.who === 'snip'), { who: 'snip', keep: { n: 1, right: 1 }, skip: { n: 2, right: 1 } });
  assert.deepEqual(a.find((x) => x.who === 'claude'), { who: 'claude', keep: { n: 1, right: 0 }, skip: { n: 0, right: 0 } });
});

test('heard: plain words from the audio detector, quiet parts left out', () => {
  assert.equal(heard({ laughMax: 0.41, cheerMax: 0.7, musicRatio: 0.05 }), 'laughing, loud cheering or screaming');
  assert.equal(heard({ laughMax: 0.05, musicRatio: 0.5 }), 'music most of the time');
  assert.equal(heard(null), '');
});

test('presortPrompt: shows the owner examples with skip reasons', () => {
  const p = presortPrompt('x', { title: 'T', transcript: null, seconds: 20, viewerClips: 2 }, [{ title: 'A', transcript: 'hi', kept: false, reason: 'nothing' }, { title: 'B', transcript: 'yo', kept: true }]);
  assert.match(p, /SKIP \(nothing\)/);
  assert.match(p, /-> KEEP/);
  assert.match(p, /Said: \(no speech\)/);
});
