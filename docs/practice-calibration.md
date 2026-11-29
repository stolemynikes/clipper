# Judge calibration (night practice)

Claude scores a sample of practice clips blind and compares with gemma4:12b (docs/practice-plan.md).

## 2026-11-25, clips 126-141 (lacy, kaicenat)

**Speech (talk score):** Claude scored the 15 transcripts with speech blind, then compared.
- Within 0.2 of gemma: 14 of 15 (93%). Above the 65% bar: A/B scores are trusted.
- The one miss: #140 ("Oh, she's so hot..."): gemma 0.8, Claude 0.4. Gemma is a bit generous on loud
  reactions without a joke.

**Layout penalty:** -2 or -3 on all 16 clips. Checked frames by eye: the judge is mostly **right**.
- lacy: the stream's own chat overlay sits inside the gameplay crop (top-left of the game panel).
  Checked 2026-11-25 on 4 full frames: the overlay is top-right of the source (x 0.72-0.93, y < 0.18) and
  the center crop catches its left edge.
  Our caption sometimes lands on top of it. This is a crop problem, not a judge problem.
- kaicenat (no cam layout): "top of the head cut off" in several frames.

## Proposals for the owner (morning, not changed at night)

1. **Gameplay crop per streamer without the chat overlay** (lacy): move or narrow the game crop in
   `config/streamers.yaml` so the overlay is outside. Built: A/B proposal `crop-lacy` (`gameCrop`, crop below the
   overlay, zoom 1.2x), tested only on lacy practice clips.
2. **No-cam framing** (kaicenat): keep more headroom when the face tracker centers the face.
   Open: nocam picks a 16:9 window by motion (`best_window` in `workers/face_track.py`), not by the face, so
   `FACE_Y` does not apply. Needs a frame check of the kaicenat clips before a knob is built.
3. **Judge prompt:** keep as is. Optional: ask "is there a joke or surprise?" so loud talk alone scores lower.
4. **Pair judge reasons:** on `captions-lower` the judge sometimes says one edit has "larger" or "smaller"
   captions while both use the same size (only the height differs). The pick may still be fine, but the reason
   is made up. Optional: tell the judge what is the same in both, so the reason names the real difference.

## captions-lower frames (checked 05:40)

The render is correct: captions sit 150 px lower, fully on screen, not behind the tag. The judge prefers the
current height (new 2, old 10 after 12 pairs). That is a valid result, not a bug.

## Night results (08:06, all four proposals at 24 pairs)

| Proposal | New wins | Likely range | A/A check | Read |
|---|---|---|---|---|
| 2 words per line | 11 of 24 (46%) | 28-65% | ok | unclear, keep 3 |
| Captions 150 px lower | 8 of 24 (33%) | 18-53% | ok | leans worse, keep current |
| Style "pop" | 12 of 24 (50%) | 31-69% | **biased** (8 of 10 first) | not trusted |
| Style "clean" | 14 of 24 (58%) | 38-75% | ok | leans better, not proven |

5. **Style "pop" cannot be judged from still frames:** in the frames pop looks almost the same as bold; the
   difference is mostly the word animation. The judge then has nothing to compare and falls back on the first
   clip. Proposal: judge animated styles on a short frame sequence (or skip them in A/B and measure by views).
6. **More pairs for "clean":** 24 pairs cannot separate 58% from 50%. Run it another night (about 60 pairs
   needed for a clear answer at this effect size).

## Audio judge (Nov 25): not viable

gemma4:12b lists `audio` and hears content: on an 8 s study clip it quoted "you think I didn't see this?" and laughter, matching Whisper.
It cannot judge sound quality:
- Pair test (clean vs. the same clip with loud white noise, both orders, plus A/A): it answered "1" all three times.
- Single rating 1-10: clean, light noise and loud noise all scored 8, noise "some".

So the sound proposals (`sound-duck-0.3`, `sound-deadair-2`) stay untested by a judge. Real views after posting decide them.
Audio could still help as a content signal (laughter, shouting) later, not as an A/B judge.

## Open checks (Nov 25)

**Sleep at night:** power plan sleeps and hibernates never on AC (`STANDBYIDLE`/`HIBERNATEIDLE` AC = 0). DC (battery) is 10 min and does not apply to this desktop.

**music_detect.py (YAMNet):** controlled test. A study clip with musicRatio 0 got a synthetic instrumental track (chords + kick) mixed in. Speech is about -31.7 dB mean.

| Music level | musicRatio |
|---|---|
| none | 0.00 |
| about 3 dB under the voice | 0.86 |
| about 11 dB under the voice | 0.19 |
| louder than the voice | 1.00 |

- Instrumental music is caught. Quiet background music lands around MUSIC_WARN (0.15) and stays well under MUSIC_BLOCK (0.5). That fits: it warns and ducks, and does not block.
- Song test (Nov 28): a sung CC BY-NC ballad (ccMixter, private test only, deleted after) mixed under clip 913 at -3, -11 and -20 dB vs the voice.

  | Input | musicRatio mix | musicRatio music stem | vocalRatio (any input) | singing ≥ 0.1 on voice stem |
  |---|---|---|---|---|
  | song alone | 1.00 | 1.00 | 0 mix, 0.15 voice stem | 15% of frames |
  | clip only | 0.05 | 0.05 | 0 | 0% |
  | song -3 dB | 0.90 | 1.00 | 0 | 5% |
  | song -11 dB | 0.65 | 0.85 | 0 | 0% |
  | song -20 dB | 0.25 | 0.45 | 0 | 0% |

  - YAMNet scores this sung song as plain Music (~0.95). Singing/Vocal classes peak at 0.06 on the mix, so `vocalRatio` stays 0 even on the song alone.
  - On the voice stem the singer shows up (15%) only without speech. Under speech the stem frames read as Speech.
  - So the vocal-song block misses real sung songs. The music stem does catch quiet songs better (0.45 vs 0.25 at -20 dB).
  - YAMNet cannot tell a sung song from background music here. A fix needs a different detector (singing-specific model, or pitch stability on the voice stem). Not built: changes block behaviour, awaits owner go.
- Follow-up (Nov 28), two songs (male ballad, female ukulele song), same mixes under clip 913:
  - CED-base (sherpa-onnx audio tagging, stronger AudioSet model): singing peaks at 0.07–0.15 on the song alone and 0–0.15 under speech. Same failure as YAMNet. Model removed.
  - Held-note check on the voice stem (numpy autocorrelation pitch, a note = pitch within ±0.5 semitone for 0.2 s+; score = held time / voiced time):

    | Input | held ≥ 0.2 s | held ≥ 0.3 s | held ≥ 0.4 s |
    |---|---|---|---|
    | song 1 / song 2 alone | 0.52 / 0.59 | 0.21 / 0.46 | 0.18 / 0.29 |
    | song 1 / song 2 at -3 dB | 0.21 / 0.23 | 0.05 / 0.10 | 0.05 / 0 |
    | song 1 / song 2 at -11 dB | 0.09 / 0.16 | 0 / 0.05 | 0 / 0 |
    | own clips (913, 147, 934, 920, 914, 927, 936, 912, 488) | 0–0.29 | 0–0.21 | 0–0.11 |

  - Clips 912 and 936 are drawn-out speech ("tsunami goiiing", a high yell), 0.2–0.37 s per held note. Under speech the songs fall inside the range of our own clips, so no threshold separates them.
  - Conclusion: no tested detector tells a sung song from speech once the streamer talks over it. What does work: the music stem catches the song itself (0.85 at -11 dB, 0.45 at -20 dB). Proposal: let the music stem drive the music rule, with every music hit treated as a possible song (duck or block). Awaits owner go.
- Genre test (Nov 29): 8 ccMixter CC songs (2 rap, 2 rock, 2 pop, 2 EDM), 30 s from 40% into each song, mixed under clip 913. Cells are YAMNet musicRatio on the full mix / on the spleeter music stem:

  | Song | alone | -3 dB | -11 dB | -20 dB |
  |---|---|---|---|---|
  | EDM 1 | 1.0 / 1.0 | 1.0 / 1.0 | 0.85 / 1.0 | 0.15 / 0.5 |
  | EDM 2 | 1.0 / 1.0 | 1.0 / 1.0 | 0.65 / 0.9 | 0.15 / 0.2 |
  | rock 1 | 1.0 / 1.0 | 0.95 / 1.0 | 0.85 / 0.9 | 0.4 / 0.6 |
  | rock 2 | 0 / 0.05 | 0.2 / 0.45 | 0.35 / 0.65 | 0.55 / 0.65 |
  | pop 1 | 0.2 / 0.4 | 0.15 / 0.55 | 0.1 / 0.35 | 0 / 0.15 |
  | pop 2 | 1.0 / 1.0 | 0.9 / 1.0 | 0.65 / 0.85 | 0.25 / 0.4 |
  | rap 1 | 0 / 0 | 0.05 / 0.15 | 0.1 / 0.3 | 0.05 / 0.1 |
  | rap 2 | 0 / 0.15 | 0.2 / 0.5 | 0.1 / 0.25 | 0.05 / 0.1 |

  - Own clips (913, 147, 934, 920, 914, 927, 936, 912, 488): music stem 0–0.095, full mix 0–0.067.
  - The music stem beats the full mix for every genre. At a 0.15 stem threshold it catches EDM, rock and pop at every level, except pop 1 at -20 dB (on the line). Our own clips stay below 0.1.
  - Rap is the hole: YAMNet reads rap and its sparse beat as speech, so rap stays at 0.1–0.5 on the stem and is missed at -20 dB.
  - Rejected as song signals: speaker count from diarize on the voice stem (own clips 927 and 936 show 3 speakers, songs 1–4); YAMNet genre classes on the stem (all under 0.13, often "Animal" or "Roar"); music-stem level vs voice level (game sound lands in the music stem: clips 912 and 913 score as high as songs).
  - Songs and stems deleted after the test.
- gemma4 is no referee for music: on the 6 highest-musicRatio study clips it said "no music" 5 times.

## Sound and crop measurements (Nov 27)

**sound-duck-0.3:** proof renders on the 7 moments with the most music (913, 914, 920, 923, 925, 934, 147). The first version was skipped on every one with "no music without speech here": music always sits under the streamer's voice, so ducking only speech-free spans never applied.

Rebuilt as a sidechain duck (Nov 28). `workers/separate.py` (sherpa-onnx spleeter 2-stems) splits the rendered sound into voice and music stems. The music stem goes to 0.3 under every word (0.3 s margin), the voice stays as is, and the video is copied. The music detector only hears music between words (speech masks it), so any music span in the clip counts for the whole clip.

Measured on the stems of live vs. duck render (RMS per 0.1 s, speech = voice stem within 25 dB of its max):

| Moment | Music under speech (dB) | Voice (dB) | Music without speech (dB) |
|---|---|---|---|
| 913 | -42.9 to -57.6 | -19.0 to -19.1 | -36.4 to -36.2 |
| 914 | -61.8 to -68.9 | -19.1 to -19.3 | -40.8 to -41.4 |
| 920 | -48.7 to -61.2 | -16.8 to -16.9 | -40.2 to -39.2 |
| 934 | -48.0 to -53.2 | -22.3 to -22.1 | -45.1 to -49.0 |
| 147 | -64.9 to -72.0 | -20.5 to -20.0 | -58.8 to -67.7 |

923 and 925 were skipped: no music detected inside the clip window. Music under speech drops 5-15 dB and the voice does not change. Integrated loudness of the duck render vs. live (one loudnorm pass after the mix): 913 -15.2 vs. -13.5, 914 -14.8 vs. -13.4, 920 -13.4 vs. -13.1, 934 -14.8 vs. -14.8, 147 -14.2 vs. -14.6 LUFS. So up to 1.7 LU quieter, but it sounded louder: a second loudnorm after the mix squeezed the dynamics (913 LRA 17.4 to 10.8). Removed on Nov 28: 913 duck is now -13.2 LUFS, LRA 17.5, vs. live -13.5, LRA 17.4. The music stem also holds game sound, so that is ducked under speech too. A render takes about 5 minutes per moment.

**sound-deadair-2:** in 1 of the last 12 clips the first word comes after 2 s (4.52 s). Dead air at the start is rare, so the proposal applies to few clips.

**kaicenat gameCrop:** not measured. The streamer has no active campaign, so the proof render stops on the hard rule, and no rendered kaicenat clip is left on disk. Measure once a campaign is active again.

**IRL layout (Nov 28):** on 913 (lacy IRL) a small face (w 0.105, under FULLCAM_FACE_W) was taken for a webcam overlay, so the head showed twice. `handheld()` in `workers/face_track.py` now checks motion around the face: a webcam room moves 3-13, an IRL street 20-33 (threshold 15, and at least 0.7x the frame median). IRL now gets fullcam, or the group crop on blur with 2+ faces. The lacy gameplay sources (914, 920, 925, 934, 936) and darealboeshi (811, 830, 850) still get the cam layout.

## Music levels in study clips (Nov 28)

`workers/mix_levels.py` split all 231 study clips with views (Twitch clips and Shorts, 16 groups) into voice and music stems and measured RMS per 0.1 s (speech = voice stem within 25 dB of its loudest frame, energy means). Top = above the group's median views (104 top, 127 rest). p = permutation test, labels shuffled within each group, 2000 rounds. Results cache: `data/study/mix-levels.json` (not in git).

| Measure | Top median | Rest median | Top P25-P75 | p |
|---|---|---|---|---|
| Music under speech, vs. voice (dB) | -10.2 | -12.4 | -16.9 to -3.8 | 0.06 |
| Music in gaps, vs. voice (dB) | -9.0 | -12.0 | -19.9 to -3.1 | 0.17 |
| Share of time without speech | 0.29 | 0.45 | 0.14 to 0.56 | 0.005 |
| Share music-only time | 0.14 | 0.20 | 0.04 to 0.31 | 0.18 |
| Voice level (dB) | -20.7 | -20.6 | -27.1 to -17.0 | - |

- Top clips do not have quieter background. If anything it is louder (about 2 dB, not proven). The "music" stem holds game sound and crowd noise too, so this is mostly background energy, not songs.
- The clear signal is time without speech: top clips have about a third less of it. That supports trimming dead air (`sound-deadair-2`), not a harder duck.
- Our own renders already sit below the top range: 913 live has music -24 dB under the voice and -17 dB in gaps. A duck aimed at the top median would not turn anything down there. So the target-based duck was not built.

**Pauses (same 231 clips, same speech frames):**

| Measure | Top median | Rest median | p |
|---|---|---|---|
| Pauses of 1 s or more, per minute | 2.9 | 6.3 | 0.004 |
| Longest pause (s) | 1.5 | 2.4 | 0.03 |
| Clip length (s) | 30.0 | 29.9 | 0.81 |

Share of clips whose longest pause is 2 s or more: top 41%, rest 58%. 5 s or more: top 20%, rest 23%. So top clips have fewer short pauses, not just fewer very long ones. Dead air at the start and end reads 0 s for almost every clip: the speech cut (within 25 dB of the loudest voice frame) is too loose at the edges, so those two numbers are not usable. This supports an A/B on cutting pauses from about 1 s, including pauses with music.
