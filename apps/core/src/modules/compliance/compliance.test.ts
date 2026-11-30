import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkClip, needsDisclosure, type ComplianceInput } from './compliance.ts';

const base: ComplianceInput = {
  campaign: { endsAt: '2026-11-30', rules: { sourceFrom: '2026-01-01' } },
  tag: '@Clix', durationSec: 45, limits: { minSec: 15, maxSec: 60 },
  disclosureRequired: true, disclosure: '#ad', music: { musicRatio: 0, vocalRatio: 0 },
  transcript: 'oh my god he hit the shot', sourceDate: new Date('2026-11-20'), now: new Date('2026-11-24'),
};
const check = (o: Partial<ComplianceInput>) => checkClip({ ...base, ...o });

test('clean clip passes', () => {
  assert.deepEqual(check({}), { ok: true, blocks: [], warnings: [] });
});

test('no campaign or ended campaign blocks', () => {
  assert.match(check({ campaign: null }).blocks[0], /No active campaign/);
  assert.match(check({ now: new Date('2026-12-01T01:00:00') }).blocks[0], /ended/);
  assert.equal(check({ now: new Date('2026-11-30T20:00:00') }).ok, true); // last day still counts
});

test('source older than the brief allows blocks', () => {
  assert.match(check({ sourceDate: new Date('2025-12-31') }).blocks[0], /older/);
});

test('length limits', () => {
  assert.match(check({ durationSec: 10 }).blocks[0], /Too short/);
  assert.match(check({ durationSec: 75 }).blocks[0], /Too long/);
  assert.equal(check({ durationSec: 60.3 }).ok, true);
});

test('disclosure and tag are required', () => {
  assert.match(check({ disclosure: null }).blocks[0], /disclosure/);
  assert.equal(check({ disclosure: null, disclosureRequired: false }).ok, true);
  assert.match(check({ tag: '' }).blocks[0], /tag/);
});

test('gambling blocks, gaming slang does not', () => {
  assert.match(check({ transcript: 'use my Stake code for free spins' }).blocks[0], /Gambling/);
  assert.match(check({ transcript: 'we hit the casino tonight' }).blocks[0], /casino/);
  assert.equal(check({ transcript: 'swap your inventory slots, I will gamble on this fight' }).ok, true);
});

test('tag: a stream without one blocks; brand footage whose brief names no tag passes', () => {
  assert.match(check({ tag: '' }).blocks[0], /streamer tag/);
  assert.deepEqual(check({ tag: '', ownAudio: true }).blocks, []);
});

test('music: song blocks, some music warns', () => {
  assert.deepEqual(check({ music: { musicRatio: 0.9, vocalRatio: 0.8 }, ownAudio: true }).blocks, []); // brand footage: their own song
  assert.match(check({ music: { musicRatio: 0.3, vocalRatio: 0.2 } }).blocks[0], /song/);
  assert.match(check({ music: { musicRatio: 0.6, vocalRatio: 0 } }).blocks[0], /music/);
  const some = check({ music: { musicRatio: 0.24, vocalRatio: 0 } }); // clip 23: Team Falcons video in the background
  assert.equal(some.ok, true);
  assert.match(some.warnings[0], /background music/);
  const stem = check({ music: { musicRatio: 0.06, vocalRatio: 0, stemRatio: 0.31 } }); // clip 870: music under talk, only the stem shows it
  assert.equal(stem.ok, true);
  assert.match(stem.warnings[0], /background music/);
  assert.match(check({ music: null }).warnings[0], /did not run/);
});

test('steady music across the stream warns instead of blocks; vocals still block', async () => {
  const { isSteadyMusic } = await import('./compliance.ts');
  assert.equal(isSteadyMusic([0.9, 0.8, 0.96]), true);
  assert.equal(isSteadyMusic([0.9, 0.8]), false); // too few moments measured
  assert.equal(isSteadyMusic([0.9, 0.1, 0.0, 0.7]), false); // music in half: songs the streamer put on
  const game = check({ music: { musicRatio: 0.96, vocalRatio: 0 }, steadyMusic: true }); // silky Werewolf: soundtrack all stream
  assert.deepEqual(game.blocks, []);
  assert.match(game.warnings[0], /whole stream/);
  assert.match(check({ music: { musicRatio: 0.9, vocalRatio: 0.3 }, steadyMusic: true }).blocks[0], /song/);
});

test('budget used up and duplicates block', () => {
  assert.match(check({ budget: { used: 100, total: 100 } }).blocks[0], /budget/);
  assert.equal(check({ budget: { used: 99, total: 100 } }).ok, true);
  assert.equal(check({ budget: { used: 50, total: 0 } }).ok, true); // pool campaign: no budget set
  assert.match(check({ duplicateOf: 12 }).blocks[0], /clip 12/);
});

test('audience rule shows as a warning, not a block', () => {
  const r = check({ campaign: { endsAt: '2026-11-30', rules: { audience: '40% of views from US/UK/CA/AU' } } });
  assert.equal(r.ok, true);
  assert.match(r.warnings[0], /40% of views/);
});

test('needsDisclosure: CR FTC Terms need #ad, others follow the campaign or the default', () => {
  assert.equal(needsDisclosure({ platform: 'content_rewards' }, false), true);
  assert.equal(needsDisclosure({ platform: 'whop' }, false), false);
  assert.equal(needsDisclosure({ platform: 'whop', disclosure: true }, false), true);
  assert.equal(needsDisclosure(undefined, false), false);
});
