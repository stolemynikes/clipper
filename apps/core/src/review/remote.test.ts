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
  const drag = inputCalls({ type: 'drag', path: [[0.1, 0.5, 0], [0.5, 0.5, 40], [0.9, 0.5, 1000]] }, 1000, 100);
  assert.deepEqual(drag.map(([m, p]: any) => m === 'wait' ? p.ms : `${p.type}@${p.x}`), ['mouseMoved@100', 'mousePressed@100', 40, 'mouseMoved@500', 200, 'mouseMoved@900', 'mouseReleased@900']);
  assert.throws(() => inputCalls({ type: 'drag', path: [[0.1, 0.5, 0]] }, 1000, 100));
  const live = [inputCalls({ type: 'press', x: 0.1, y: 0.5 }, 1000, 100), inputCalls({ type: 'move', path: [[0.2, 0.5, 30], [0.3, 0.5, 60]] }, 1000, 100), inputCalls({ type: 'release', x: 0.3, y: 0.5 }, 1000, 100)].flat();
  assert.deepEqual(live.map(([m, p]: any) => m === 'wait' ? p.ms : `${p.type}@${p.x}:${p.buttons ?? '-'}`), ['mouseMoved@100:-', 'mousePressed@100:1', 'mouseMoved@200:1', 30, 'mouseMoved@300:1', 'mouseReleased@300:0']);
  const zoomed = inputCalls({ type: 'tap', x: 0.5, y: 0.5, view: [600, 300, 400, 200] }, 2560, 1300); // picture zoomed on a captcha
  assert.deepEqual([(zoomed[0][1] as any).x, (zoomed[0][1] as any).y], [800, 400]);
});
