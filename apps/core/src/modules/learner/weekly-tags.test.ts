import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campaignQuery, poolTags, tagCounts, tagScores } from './weekly.ts';

test('tagScores keeps tags shared across channels, drops filler, channel names, one-channel tags, the search words and other languages', () => {
  let n = 0;
  const s = (channel: string, title: string, views = 1000, lang = 'en') => ({ id: `v${n++}`, channel, title, description: '', views, lang });
  const shorts = [
    s('Stagecast', 'Live set #countrymusic #fyp #stagecast', 1e4), s('Riffline', 'Wow #countrymusic #shorts #stagecast', 1e4), s('Crowdcam', 'Crowd #CountryMusic', 1e4),
    s('Stagecast', 'Encore #cma'), s('Stagecast', 'Again #cma'), s('Stagecast', 'More #cma'),
    s('Riffline', 'Echo #liveperformance'), s('Crowdcam', 'Echo #LivePerformance'), s('Stagecast', 'Echo #liveperformance'),
    s('Riffline', 'Hindi #komedi', 1000, 'hi'), s('Crowdcam', 'Hindi #komedi', 1000, 'hi'), s('Stagecast', 'Hindi #komedi', 1000, 'hi'),
  ];
  assert.deepEqual(tagScores(shorts, 'live performance').map((t) => [t.tag, t.shorts, t.channels]), [['#countrymusic', 3, 3]]); // #cma, #liveperformance: no more views than the rest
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

test('poolTags ranks by lift: a generic tag on high-view Shorts wins, one everyone uses on flops loses', () => {
  const sh = (id: string, ch: string, views: number, tags: string) => ({ id, channel: ch, title: tags, description: '', views, lang: 'en' });
  const day = tagCounts([sh('a', 'A', 1e6, '#viral #folk'), sh('b', 'B', 1e6, '#viral #folk'), sh('c', 'C', 1e6, '#viral #folk'),
    sh('d', 'D', 1e3, '#folk #trending'), sh('e', 'E', 1e3, '#folk #trending'), sh('f', 'F', 1e3, '#trending')]);
  const out = poolTags([day]);
  assert.deepEqual(out.map((t) => t.tag), ['#viral', '#folk']); // #trending: fewer views than Shorts without it
  assert.ok(out[0].lift! > 100);
  assert.equal(poolTags([{ x: [['a', 'A', 3], ['b', 'B', 3], ['c', 'C', 3]] }])[0].lift, undefined); // old days without baseline: no lift
});
