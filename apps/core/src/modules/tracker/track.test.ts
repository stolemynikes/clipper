import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blank } from './track.ts';

test('blank engagement: many views, 0 comments, no shares', () => {
  assert.equal(blank({ views: 30_000, comments: 0, shares: 0 }), true);
  assert.equal(blank({ views: 30_000, comments: 0, shares: null }), true); // YouTube: no share count
  assert.equal(blank({ views: 30_000, comments: 2, shares: 0 }), false);
  assert.equal(blank({ views: 30_000, comments: 0, shares: 5 }), false);
  assert.equal(blank({ views: 30_000, comments: null, shares: null }), false); // unknown is not blank
  assert.equal(blank({ views: 900, comments: 0, shares: 0 }), false);
});
