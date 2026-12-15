import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inputCalls } from './remote.ts';

test('inputCalls maps phone taps, keys and text to CDP input', () => {
  const tap = inputCalls({ type: 'tap', x: 0.5, y: 0.25 }, 1000, 800);
  assert.deepEqual(tap.map(([, p]: any) => [p.type, p.x, p.y]), [['mouseMoved', 500, 200], ['mousePressed', 500, 200], ['mouseReleased', 500, 200]]);
  assert.throws(() => inputCalls({ type: 'tap', x: 2, y: 0 }, 1000, 800));
  assert.equal((inputCalls({ type: 'key', key: 'Enter' }, 1, 1)[0][1] as any).text, '\r');
  assert.throws(() => inputCalls({ type: 'key', key: 'F12' }, 1, 1)); // only the few keys the page offers
  assert.equal((inputCalls({ type: 'text', text: 'x'.repeat(900) }, 1, 1)[0][1] as any).text.length, 500);
  assert.equal((inputCalls({ type: 'scroll', dy: 99999 }, 100, 100)[0][1] as any).deltaY, 3000);
});
