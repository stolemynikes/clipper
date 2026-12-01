import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagScores } from './weekly.ts';

test('tagScores keeps tags shared across channels, drops filler, channel names and one-channel tags', () => {
  const s = (channel: string, title: string, views = 1000) => ({ channel, title, description: '', views });
  const shorts = [
    s('Stagecast', 'Live set #countrymusic #fyp #stagecast'), s('Riffline', 'Wow #countrymusic #shorts #stagecast'), s('Crowdcam', 'Crowd #CountryMusic'),
    s('Stagecast', 'Encore #cma'), s('Stagecast', 'Again #cma'), s('Stagecast', 'More #cma'),
  ];
  assert.deepEqual(tagScores(shorts), [{ tag: '#countrymusic', score: 9, shorts: 3, channels: 3 }]);
});
