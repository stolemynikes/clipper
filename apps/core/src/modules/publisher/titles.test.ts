import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StreamerConfig } from '../../config.ts';
import { avoidLine, hookFromNames, isDuplicate, musicPrompt, songContext } from './titles.ts';

test('isDuplicate ignores emoji, case and punctuation', () => {
  const taken = ['Mumford & Sons and Chris Stapleton take the stage 🔥'];
  assert.ok(isDuplicate('mumford & sons and chris stapleton take the stage 🎶', taken));
  assert.ok(isDuplicate('Chris Stapleton and Mumford & Sons take the stage 🔥', taken));
  assert.ok(!isDuplicate('Chris Stapleton joins Mumford & Sons on stage 🎶', taken));
  assert.equal(avoidLine([]), '');
  assert.match(avoidLine(taken), /never one of these: "Mumford/);
});

test('songContext gives names, never the brief notes', () => {
  const cfg = { campaign: { rules: { hashtags: ['#mumfordandsons', '#cmas'], notes: ['Clip must show crossover sounds even better live'] } } } as unknown as StreamerConfig;
  const ctx = songContext('E:/x/at home-pov.MOV', cfg, '');
  assert.match(ctx, /at home-pov/);
  assert.match(ctx, /#mumfordandsons #cmas/);
  assert.doesNotMatch(ctx, /crossover|even better live/);
  assert.match(ctx, /Lyrics heard: \(none\)/);
});

test('musicPrompt asks for the scene and bans timestamps', () => {
  const p = musicPrompt('ctx', true);
  assert.match(p, /frames from the clip/);
  assert.match(p, /backstage/);
  assert.match(p, /Never mention seconds/);
  assert.match(p, /on a TV or screen/);
  assert.doesNotMatch(musicPrompt('ctx'), /frames from the clip/);
});

test('hookFromNames rejects names from the file name', () => {
  const ctx = 'File name: Lainey and Mumford 2 Samy Fakkar\nNames from the campaign hashtags: #laineywilson #mumfordandsons #chrisstapleton #cmas\nLyrics heard: (none)';
  assert.ok(hookFromNames('Lainey × Mumford & Sons · CMAs', ctx));
  assert.ok(hookFromNames('Mumford & Sons x Chris Stapleton · CMAs', ctx));
  assert.ok(!hookFromNames('Lainey and Mumford 2 Samy Fakkar · CMAs', ctx));
  assert.ok(!hookFromNames('Lainey and Mumford 2 · CMAs', ctx));
});

test('hookFromNames needs the names in the scene the model saw', () => {
  const ctx = 'File name: x\nNames from the campaign hashtags: #mumfordandsons #chrisstapleton #cmas\nLyrics heard: (none)';
  assert.ok(!hookFromNames('Mumford & Sons × Chris Stapleton · CMAs', ctx, 'rehearsal, Lainey Wilson and Mumford & Sons'));
  assert.ok(hookFromNames('Mumford & Sons · CMAs', ctx, 'rehearsal, Lainey Wilson and Mumford & Sons'));
  assert.ok(hookFromNames('Mumford & Sons × Chris Stapleton · CMAs', ctx, 'stage performance, Mumford & Sons and Chris Stapleton'));
});

test('isDuplicate catches near-same titles', () => {
  const taken = ['The raw energy of this CMA stage collaboration 🎶'];
  assert.ok(isDuplicate('The pure energy of this CMA stage collaboration 🎶', taken));
  assert.ok(!isDuplicate('Watching the incredible performance on TV 🎶', taken));
});
