import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardText, songFades, soundFacts, withCard } from './clip-job.ts';

test('withCard adds a 2.5 s title card, stripped of ASS codes and emoji; none leaves the .ass as is', () => {
  const ass = '[Events]\nDialogue: 0,0:00:00.00,0:00:05.00,Tag,,0,0,0,,x\n';
  assert.equal(withCard(ass, null), ass);
  assert.equal(withCard(ass, '  '), ass);
  const out = withCard(ass, 'Mumford & Sons {x} \\N × Chris Stapleton 🔥', 400);
  assert.ok(out.endsWith('\nDialogue: 5,0:00:00.00,0:00:02.50,Hook,,0,0,0,,{\\pos(540,400)\\fad(200,400)}Mumford & Sons x N × Chris Stapleton\n'), out);
});

test('songFades fades in 0.3 s and out over the last second', () => {
  assert.equal(songFades(30), 'afade=t=in:d=0.3,afade=t=out:st=29.00:d=1');
});

test('soundFacts: real near-silence and swells are named; a steady song says it never drops out', () => {
  const steady = Array(20).fill(-20);
  assert.equal(soundFacts(steady), 'Sound (measured): the sound never drops out (no silent moment).');
  const hush = [-20, -20, -20, -20, -40, -42, -41, -20, -12, -12, -20, -20];
  assert.match(soundFacts(hush), /near silence at 4s/);
  assert.match(soundFacts(hush), /swells \d+ dB louder at [56]s/);
  assert.doesNotMatch(soundFacts(hush), /never drops out/);
  assert.equal(soundFacts([-20, -20]), 'Sound: unknown.');
});

test('cardText: a brief asking for on-screen text always gets a card, the title when the hook was dropped', () => {
  const must = ['Keep live audio', 'Must include on-screen text'];
  assert.equal(cardText({ title: 'Rehearsal 🎶', hook: '', footageText: false }, must), 'Rehearsal 🎶');
  assert.equal(cardText({ title: 'T', hook: 'A × B · CMAs', footageText: true }, must), 'A × B · CMAs');
  assert.equal(cardText({ title: 'T', hook: 'A × B · CMAs', footageText: true }, ['Keep live audio']), null);
  assert.equal(cardText({ title: 'T', hook: '', footageText: false }, undefined), null);
  assert.equal(cardText(null, must), null);
});
