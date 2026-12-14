// node src/scripts/redo-render.ts [--hook="card text"] [--review] <momentId...>: render reviewed moments again into their existing clip rows, then judge + review as usual.
import { openDb } from '../db/client.ts';
import { renderClip } from '../modules/editor/clip-job.ts';

const args = process.argv.slice(2), hook = args.find((a) => a.startsWith('--hook='))?.slice(7), review = args.includes('--review');
const ids = args.filter((a) => !a.startsWith('--')).map(Number);
if (!ids.length || ids.some((n) => !n)) { console.error('usage: node src/scripts/redo-render.ts [--hook=text] [--review] <momentId...>'); process.exit(1); }
const db = openDb();
for (const momentId of ids) await renderClip(db, { momentId, redo: true, hook, review });
