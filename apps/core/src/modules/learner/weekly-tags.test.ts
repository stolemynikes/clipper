import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campaignQuery, poolTags, tagCounts, tagScores } from './weekly.ts';

test('tagScores keeps tags shared across channels, drops filler, channel names, one-channel tags, the search words and other languages', () => {
  let n = 0;
  const s = (channel: string, title: string, views = 1000, lang = 'en') => ({ id: `v${n++}`, channel, title, description: '', views, lang });
  const shorts = [
    s('Stagecast', 'Live set #countrymusic #fyp #stagecast'), s('Riffline', 'Wow #countrymusic #shorts #stagecast'), s('Crowdcam', 'Crowd #CountryMusic'),
    s('Stagecast', 'Encore #cma'), s('Stagecast', 'Again #cma'), s('Stagecast', 'More #cma'),
    s('Riffline', 'Echo #liveperformance'), s('Crowdcam', 'Echo #LivePerformance'), s('Stagecast', 'Echo #liveperformance'),
    s('Riffline', 'Hindi #komedi', 1000, 'hi'), s('Crowdcam', 'Hindi #komedi', 1000, 'hi'), s('Stagecast', 'Hindi #komedi', 1000, 'hi'),
  ];
  assert.deepEqual(tagScores(shorts, 'live performance'), [{ tag: '#countrymusic', score: 9, shorts: 3, channels: 3 }]);
});

test('poolTags counts a Short seen on two days once, and adds new Shorts', () => {
  const day1 = tagCounts([{ id: 'a', channel: 'A', title: '#folk', description: '', views: 990, lang: 'en' }, { id: 'b', channel: 'B', title: '#folk', description: '', views: 990, lang: 'en' }]);
  const day2 = tagCounts([{ id: 'b', channel: 'B', title: '#folk', description: '', views: 990, lang: 'en' }, { id: 'c', channel: 'C', title: '#folk', description: '', views: 990, lang: 'en' }]);
  assert.deepEqual(poolTags([day1]), []);
  assert.deepEqual(poolTags([day1, day2]), [{ tag: '#folk', score: 9, shorts: 3, channels: 3 }]);
});

test('campaignQuery: first required hashtag, else the stream channel, never a footage provider', () => {
  assert.equal(campaignQuery({ platform: 'footage', genre: 'music', channel: 'the_clip_ship', campaign: { rules: { hashtags: ['#mumfordandsons', '#cmas'] } } } as never), 'mumfordandsons');
  assert.equal(campaignQuery({ platform: 'twitch', channel: 'clix', campaign: { rules: { hashtags: [] } } } as never), 'clix');
  assert.equal(campaignQuery({ platform: 'footage', genre: 'podcast', channel: 'prov', campaign: { rules: {} } } as never), null);
});
