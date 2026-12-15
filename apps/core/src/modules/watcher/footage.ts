// Footage campaigns: the brand gives its own videos (a Drive or Dropbox folder) instead of a Twitch channel.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clipStreamers, type StreamerConfig } from '../../config.ts';
import type { Db } from '../../db/client.ts';
import { sources } from '../../db/schema.ts';
import { paths } from '../../env.ts';
import { logger } from '../../log.ts';
import { runCmd } from '../../proc.ts';
import { enqueue } from '../../queue/queue.ts';
import { ensureStreamer } from './watcher.ts';

const log = logger('footage');
const VIDEO = /\.(mp4|mov|mkv|webm|m4v)$/i;
// Windows' own bsdtar reads zip; a GNU tar earlier on PATH (Git Bash) does not. shortcut: Linux VPS needs unzip here.
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const MAX_BYTES = 20 * 2 ** 30; // one brand folder was 55 GB; a few videos are enough to clip from
const PER_PASS = 3; // new videos per campaign per watch pass: a 50-file folder must not flood the queue

/** Every footage folder link in a brief: Google Drive (folder or file) or Dropbox. Briefs often mix an overlays folder
 *  with the real footage, so all are kept; only videos count. Others (frame.io, Mega, WeTransfer) are not supported yet. */
export function footageLinks(text: string): string[] {
  return [...new Set(text.match(/https:\/\/drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders|file\/d)\/[\w-]{10,}|https:\/\/(?:www\.)?dropbox\.com\/(?:scl\/f[io]|s|sh)\/[^\s"'<>)\]]+/gi) ?? [])];
}

/** Dropbox share link as a direct download (a folder comes as one zip). */
export const dropboxDirect = (url: string) => { const u = new URL(url); u.searchParams.set('dl', '1'); return u.toString(); };

/** Downloads each folder once into data/footage/<name>/<n>/ (marker .done). Returns the video files, also in subfolders. */
export async function fetchFootage(name: string, urls: string[]): Promise<string[]> {
  const files: string[] = [];
  for (const [i, url] of urls.entries()) files.push(...await fetchOne(join(paths.dataDir, 'footage', name, String(i)), url));
  return files;
}

/** Windows-safe relative path: no reserved characters, each part short (Drive names run past MAX_PATH). */
export const safePath = (rel: string) => rel.split('/').map((part, i, all) => {
  const clean = part.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '_';
  const ext = i === all.length - 1 ? (/\.[a-z0-9]{2,4}$/i.exec(clean)?.[0] ?? '') : '';
  return clean.length > 70 ? clean.slice(0, 70 - ext.length).trimEnd() + ext : clean;
}).join('/');

/** Drive folder, a few files per pass: list it, then fetch missing videos one by one, so one file Drive refuses
 * (quota, odd name) no longer stops the whole folder, and a 228-file folder fills up over several passes. */
async function driveFolder(dir: string, url: string, signal: AbortSignal) {
  const list = JSON.parse(await runCmd(paths.pythonBin, ['-m', 'gdown', '--json', url], { timeoutMs: 300_000 })) as { url: string; path: string }[];
  let got = 0, failed = 0;
  for (const f of list.filter((f) => VIDEO.test(f.path))) {
    if (failed >= 3) { log.warn('footage folder: Drive refuses files (quota), trying again next pass'); break; } // shared campaign folders hit Drive's download quota; don't hammer all 228
    const target = join(dir, safePath(f.path));
    if (got >= PER_PASS || signal.aborted || dirBytes(dir) > MAX_BYTES) break;
    if (existsSync(target) && statSync(target).size > 0) continue;
    mkdirSync(join(target, '..'), { recursive: true });
    try { await runCmd(paths.pythonBin, ['-m', 'gdown', '--quiet', f.url, '-O', target], { timeoutMs: 3600_000, signal }); got++; failed = 0; }
    catch (err) { failed++; rmSync(target, { force: true }); log.warn('footage file skipped', { file: safePath(f.path), error: String(err).split('\n').slice(-2).join(' ').slice(0, 200) }); }
  }
}

async function fetchOne(dir: string, url: string): Promise<string[]> {
  const done = join(dir, '.done'), driveDir = url.includes('drive.google.com') && url.includes('/folders/');
  const fresh = !existsSync(done) || readFileSync(done, 'utf8') !== url;
  if (fresh) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); }
  if (driveDir) { // every pass: a few more files
    const stop = new AbortController();
    await driveFolder(dir, url, stop.signal).catch((err) => log.warn('footage folder list failed', { error: String(err).split('\n').slice(-2).join(' ').slice(0, 200) }));
    writeFileSync(done, url);
  } else if (fresh) {
    const timeoutMs = 2 * 3600_000;
    // gdown has no size limit: stop it once the folder passes MAX_BYTES and keep what came.
    const stop = new AbortController();
    const watch = setInterval(() => { if (dirBytes(dir) > MAX_BYTES) { log.warn('footage folder over 20 GB, stopping download'); stop.abort(); } }, 15_000);
    if (url.includes('drive.google.com')) { // a single Drive file; folders go through driveFolder
      await runCmd(paths.pythonBin, ['-m', 'gdown', '--fuzzy', '--quiet', url, '-O', dir + '/'], { timeoutMs, signal: stop.signal })
        .catch((err) => log.warn('footage download incomplete', { error: String(err).split('\n').slice(0, 2).join(' ').slice(0, 200) }));
    } else {
      const zip = join(dir, 'footage.download');
      try { await runCmd('curl', ['-sSL', '--fail', '--max-filesize', String(MAX_BYTES), '-o', zip, dropboxDirect(url)], { timeoutMs }); } finally { clearInterval(watch); }
      // Folder links give a zip; a file link gives the video itself. Windows tar reads zip.
      const head = Buffer.alloc(2), fd = openSync(zip, 'r'); readSync(fd, head, 0, 2, 0); closeSync(fd);
      if (head.toString() === 'PK') { await runCmd(TAR, ['-xf', zip, '-C', dir]); rmSync(zip); }
      else renameSync(zip, join(dir, 'footage.mp4'));
    }
    clearInterval(watch);
    writeFileSync(done, url);
  }
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : VIDEO.test(e.name) ? [join(d, e.name)] : []);
  return walk(dir).filter((f) => statSync(f).size > 0).sort();
}

function dirBytes(d: string): number {
  try { return readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? dirBytes(join(d, e.name)) : statSync(join(d, e.name)).size), 0); } catch { return 0; } // file moved mid-walk
}

const probe = async (file: string) => Number(await runCmd('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])) || 0;

/** One pass over the active footage campaigns: download the folder, queue up to PER_PASS new videos. */
export async function watchFootage(db: Db) {
  for (const cfg of clipStreamers().filter((s) => s.platform === 'footage' && s.footage?.length)) {
    try { await watchOne(db, cfg); } catch (err) { log.error(`footage ${cfg.name} failed`, { error: String(err).slice(0, 300) }); }
  }
}

/** Smallest side in pixels; thin strips and banners can't become a vertical clip. */
const minSide = async (file: string) => Math.min(...(await runCmd('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file])).split(',').map(Number)) || 0;
export const MIN_SIDE = 400;

async function watchOne(db: Db, cfg: StreamerConfig) {
  const streamerId = ensureStreamer(db, cfg, cfg.name).id;
  let added = 0;
  for (const file of await fetchFootage(cfg.name, cfg.footage!)) {
    if (added >= PER_PASS) break;
    if (await minSide(file).catch(() => 0) < MIN_SIDE) continue; // banner, strip or no video stream
    const row = db.insert(sources).values({ url: file, streamerId, durationSec: Math.round(await probe(file)) }).onConflictDoNothing().returning().get();
    if (!row) continue;
    enqueue(db, 'vod.analyze', { sourceId: row.id, vodId: '' });
    added++;
  }
  if (added) log.info(`${cfg.name}: queued ${added} footage videos`);
}

/** Loudness (RMS dB) per window of a local file, via ffmpeg astats: one value per windowSec, no PCM in memory. */
export async function loudness(file: string, windowSec: number): Promise<number[]> {
  const out = await runCmd('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-af',
    `asetnsamples=n=${8000 * windowSec}:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`, '-f', 'null', '-'], { timeoutMs: 30 * 60_000 });
  return [...out.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map((m) => m[1] === '-inf' ? -100 : Number(m[1]));
}
