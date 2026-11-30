import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickLook, withLook } from './look.ts';

test('pickLook: 3 of the last 5 kept swaps win, else no change', () => {
  assert.equal(pickLook(['whole', 'whole', 'zoom', 'whole']), 'whole');
  assert.equal(pickLook(['whole', 'zoom']), undefined);
  assert.equal(pickLook(['zoom', 'zoom', 'whole', 'whole', 'zoom', 'whole', 'whole']), 'zoom'); // only the last 5 count
});

test('withLook: whole drops this streamer\'s crop only, zoom drops wideGame', () => {
  const live = { wideGame: true, gameCrop: { a: { x: 0, y: 0, w: 1, h: 1 }, b: { x: 0, y: 0, w: 1, h: 1 } } };
  assert.deepEqual(withLook(live, 'a', 'whole').gameCrop, { b: live.gameCrop.b });
  assert.equal(withLook(live, 'a', 'zoom').wideGame, false);
  assert.equal(withLook(live, 'a', 'zoom').gameCrop, live.gameCrop);
  assert.equal(withLook(live, 'a'), live);
});
