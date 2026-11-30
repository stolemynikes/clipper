import type { Db } from '../../db/client.ts';
import type { Change } from '../practice/proposals.ts';

/** Gameplay look beside the cam: zoomed game crop (default) or the whole screen. */
export type Look = 'zoom' | 'whole';
export const LOOKS: Look[] = ['zoom', 'whole'];

/** zoom: the live template minus wideGame (a streamer's approved crop stays); whole: the full game frame, own crop dropped. */
export function withLook(live: Change, streamer: string, look?: Look): Change {
  if (!look) return live;
  const { [streamer]: _, ...rest } = live.gameCrop ?? {};
  return look === 'whole' ? { ...live, wideGame: true, gameCrop: rest } : { ...live, wideGame: false };
}

/** Looks the owner swapped to and then kept, newest first: 3 of the last 5 make it this streamer's default. */
export function pickLook(kept: string[]): Look | undefined {
  const last = kept.slice(0, 5);
  return LOOKS.find((l) => last.filter((k) => k === l).length >= 3);
}

export function defaultLook(db: Db, streamerId: number | null): Look | undefined {
  if (streamerId == null) return undefined;
  const rows = db.$client.prepare(`select json_extract(c.compliance, '$.look') look from clips c join moments m on m.id = c.moment_id join sources s on s.id = m.source_id
    where s.streamer_id = ? and c.status in ('approved', 'posted') and json_extract(c.compliance, '$.swapped') and json_extract(c.compliance, '$.look') is not null
    order by c.id desc limit 5`).all(streamerId) as { look: string }[];
  return pickLook(rows.map((r) => r.look));
}
