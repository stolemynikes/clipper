// Views, likes, comments and shares per post, from the official APIs with the account's own token. Feeds earnings on the Accounts page.
import { enqueue } from '../../queue/queue.ts';
import { and, count, desc, eq, gte, isNotNull } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { accounts, posts, stats } from '../../db/schema.ts';
import { logger } from '../../log.ts';
import type { Platform } from '../../review/setup.ts';
import { accessToken, hasToken } from '../publisher/oauth.ts';
import { tiktokApi } from '../publisher/publish.ts';
import { hasPostpeer, postpeerStats, statsDue } from '../publisher/postpeer.ts';
import { bark } from '../../review/review.ts';

const log = logger('tracker');
const TRACK_DAYS = 30;
type Row = { id: number; externalId: string; url: string | null };
type Count = { views: number; likes: number | null; comments?: number | null; shares?: number | null; url?: string };
const n = (x?: string | number) => (x == null ? null : Number(x));

/** Many views with no comments and no shares is what campaign owners read as bot traffic (r/WhopClipping, Nov 2026): warn before they reject. */
export const BLANK_VIEWS = 10_000;
export const blank = (c: Pick<Count, 'views' | 'comments' | 'shares'>) => c.views >= BLANK_VIEWS && c.comments === 0 && !c.shares;

export const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function youtube(token: string, rows: Row[]) {
  const out = new Map<string, Count>();
  for (const part of chunk(rows, 50)) {
    // No token (Studio uploads): public stats with the API key.
    const ids = part.map((p) => p.externalId).join(',');
    const r = token ? await fetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids}`, { headers: { authorization: `Bearer ${token}` } })
      : await fetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids}&key=${process.env.YOUTUBE_API_KEY ?? ''}`);
    if (!r.ok) throw new Error(`YouTube stats failed: ${r.status}`);
    for (const v of ((await r.json()) as { items?: { id: string; statistics: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }).items ?? []) {
      out.set(v.id, { views: Number(v.statistics.viewCount ?? 0), likes: n(v.statistics.likeCount), comments: n(v.statistics.commentCount) });
    }
  }
  return out;
}

async function tiktok(db: Db, token: string, rows: Row[]) {
  // A fresh post only has a publish id; TikTok gives the real post id once processing is done (never for private posts).
  for (const p of rows.filter((x) => x.externalId.startsWith('publish:'))) {
    const s = await tiktokApi<{ status: string; publicaly_available_post_id?: (string | number)[]; fail_reason?: string }>(
      token, 'post/publish/status/fetch/', { publish_id: p.externalId.slice(8) });
    const postId = s.publicaly_available_post_id?.[0]; // sic: TikTok's spelling
    if (s.status === 'FAILED') log.warn(`TikTok post ${p.id} failed: ${s.fail_reason ?? 'unknown'}`);
    if (postId) { p.externalId = String(postId); db.update(posts).set({ externalId: p.externalId }).where(eq(posts.id, p.id)).run(); }
  }
  const out = new Map<string, Count>();
  for (const part of chunk(rows.filter((x) => !x.externalId.startsWith('publish:')), 20)) {
    const d = await tiktokApi<{ videos: { id: string; view_count?: number; like_count?: number; comment_count?: number; share_count?: number; share_url?: string }[] }>(
      token, 'video/query/?fields=id,view_count,like_count,comment_count,share_count,share_url', { filters: { video_ids: part.map((p) => p.externalId) } });
    for (const v of d.videos) out.set(String(v.id), { views: v.view_count ?? 0, likes: v.like_count ?? null, comments: v.comment_count ?? null, shares: v.share_count ?? null, url: v.share_url });
  }
  return out;
}

/** One pass over posts from the last 30 days. One failing account does not stop the others. */
export async function trackOnce(db: Db, now = new Date()) {
  const since = new Date(now.getTime() - TRACK_DAYS * 86_400_000);
  const rows = db.select({ id: posts.id, externalId: posts.externalId, url: posts.url, postedAt: posts.postedAt, accountId: posts.accountId, platform: accounts.platform })
    .from(posts).innerJoin(accounts, eq(accounts.id, posts.accountId))
    .where(and(isNotNull(posts.externalId), gte(posts.postedAt, since))).all() as (Row & { postedAt: Date | null; accountId: number; platform: Platform })[];
  const flagged: number[] = [];
  const save = (p: Row, c: Count) => {
    const prev = db.select().from(stats).where(eq(stats.postId, p.id)).orderBy(desc(stats.measuredAt)).limit(1).get();
    if (blank(c) && !(prev && blank(prev))) flagged.push(p.id); // once per post, when it first looks blank
    db.insert(stats).values({ postId: p.id, views: c.views, likes: c.likes, comments: c.comments ?? null, shares: c.shares ?? null, measuredAt: now }).run();
    if (c.url && c.url !== p.url) {
      db.update(posts).set({ url: c.url }).where(eq(posts.id, p.id)).run();
      if (!p.url) enqueue(db, 'post.submit', { postId: p.id }); // link known only now
    }
  };
  if (hasPostpeer()) {
    for (const p of rows.filter((x) => x.externalId.startsWith('pp:'))) {
      const [{ n }] = db.select({ n: count() }).from(stats).where(eq(stats.postId, p.id)).all();
      if (!p.postedAt || !statsDue((now.getTime() - p.postedAt.getTime()) / 86_400_000, n)) continue;
      try { save(p, await postpeerStats(p.externalId.slice(3))); } catch (e) { log.warn(`stats for post ${p.id} failed: ${(e as Error).message}`); }
    }
  }
  const byAccount = new Map<number, typeof rows>();
  for (const r of rows.filter((x) => !x.externalId.startsWith('pp:'))) byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), r]);
  for (const [accountId, list] of byAccount) {
    // shortcut: browser-posted TikTok views are not tracked yet (no API token), read them from Studio when that matters
    if (list[0].platform === 'tiktok' && !hasToken(accountId)) continue;
    if ((list[0].platform as string) === 'x') continue; // shortcut: X views not tracked (no API on the free tier); read them on the post
    if ((list[0].platform as string) === 'instagram') continue; // shortcut: no Instagram stats route without PostPeer or the Graph API
    try {
      const token = list[0].platform === 'youtube' && !hasToken(accountId) ? '' : await accessToken(accountId, list[0].platform);
      const counts = list[0].platform === 'youtube' ? await youtube(token, list) : await tiktok(db, token, list);
      for (const p of list) {
        const c = counts.get(p.externalId);
        if (c) save(p, c);
      }
    } catch (e) {
      log.warn(`stats for account ${accountId} failed: ${(e as Error).message}`);
    }
  }
  if (flagged.length) await bark('Views with no comments or shares', `Post ${flagged.join(', ')}: ${BLANK_VIEWS / 1000}k+ views but 0 comments and 0 shares. Campaign owners may read this as bot traffic and reject it.`, { level: 'passive' })
    .catch((e) => log.warn(`blank-engagement push failed: ${(e as Error).message}`));
}
