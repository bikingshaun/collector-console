import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAlert } from '../server/prices.js';

test('no ceiling or nothing for sale: no alert', () => {
  assert.equal(shouldAlert(20, null, undefined), false);
  assert.equal(shouldAlert(null, 30, undefined), false);
});

test('at or under the ceiling alerts the first time', () => {
  assert.equal(shouldAlert(30, 30, undefined), true);
  assert.equal(shouldAlert(25, 30, undefined), true);
  assert.equal(shouldAlert(31, 30, undefined), false);
});

test('same copy still under the ceiling does not alert again', () => {
  assert.equal(shouldAlert(25, 30, { price: 25, ceiling: 30 }), false);
  assert.equal(shouldAlert(27, 30, { price: 25, ceiling: 30 }), false);
});

test('a lower price, or a new ceiling, alerts again', () => {
  assert.equal(shouldAlert(22, 30, { price: 25, ceiling: 30 }), true);
  assert.equal(shouldAlert(25, 40, { price: 25, ceiling: 30 }), true);
});
