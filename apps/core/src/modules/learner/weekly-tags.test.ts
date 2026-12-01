import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagScores } from './weekly.ts';

test('tagScores keeps tags shared across channels, drops filler, channel names, one-channel tags, the search words and other languages', () => {
  const s = (channel: string, title: string, views = 1000, lang = 'en') => ({ channel, title, description: '', views, lang });
  const shorts = [
    s('Stagecast', 'Live set #countrymusic #fyp #stagecast'), s('Riffline', 'Wow #countrymusic #shorts #stagecast'), s('Crowdcam', 'Crowd #CountryMusic'),
    s('Stagecast', 'Encore #cma'), s('Stagecast', 'Again #cma'), s('Stagecast', 'More #cma'),
    s('Riffline', 'Echo #liveperformance'), s('Crowdcam', 'Echo #LivePerformance'), s('Stagecast', 'Echo #liveperformance'),
    s('Riffline', 'Hindi #komedi', 1000, 'hi'), s('Crowdcam', 'Hindi #komedi', 1000, 'hi'), s('Stagecast', 'Hindi #komedi', 1000, 'hi'),
  ];
  assert.deepEqual(tagScores(shorts, 'live performance'), [{ tag: '#countrymusic', score: 9, shorts: 3, channels: 3 }]);
});
