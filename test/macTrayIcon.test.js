'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cutOut } = require('../app/macTrayIcon');

test('menu-bar icon: the disc stays, the B is cut out, outside stays clear', () => {
  const px = (b, g, r, a) => [b, g, r, a];
  const out = cutOut(Buffer.from([...px(178, 250, 124, 255), ...px(138, 92, 38, 255), ...px(0, 0, 0, 0), ...px(89, 125, 62, 128), ...px(158, 171, 81, 255)]));
  const alpha = i => out[i * 4 + 3];
  assert.equal(alpha(0), 255, 'disc');
  assert.equal(alpha(1), 0, 'B');
  assert.equal(alpha(2), 0, 'outside');
  assert.ok(Math.abs(alpha(3) - 128) <= 2, 'the disc\'s soft edge');
  assert.ok(alpha(4) > 100 && alpha(4) < 155, 'the B\'s soft edge');
  assert.ok(out.every((v, i) => i % 4 === 3 || v === 0), 'black, so macOS colours it');
});
