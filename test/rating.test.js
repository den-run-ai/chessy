/* Offline provisional Elo. All outcomes are already from the player's side. */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { series } = require('../assets/rating.js');

function game(outcome, level = 4, patch = {}) {
  return { id: 'one', createdAt: 1700000000000, playerColor: 'w', adaptive: true,
    outcome, level, ...patch };
}

function run(results, level = 4) {
  return series(results.map((outcome, i) => game(outcome, level, { id: String(i), createdAt: i })));
}

test('no phantom prior, and invalid inputs cannot distort the next valid point', () => {
  const invalid = [
    { level: NaN }, { level: Infinity }, { level: 1.1 }, { level: -1 }, { level: 17 },
    { level: 11, adaptive: false }, { level: '4' }, { adaptive: 'false' },
    { outcome: NaN }, { outcome: '0' }, { outcome: -2 }, { outcome: 0.5 },
    { playerColor: 'both' }, { id: 2 }, { id: '' }, { createdAt: Infinity },
    { createdAt: Number.MAX_SAFE_INTEGER }, { createdAt: -1 }, { createdAt: 3.5 },
    { createdAt: '200' }
  ].map(patch => game(-1, 4, patch));
  assert.deepEqual(series(null), []);
  assert.deepEqual(series([]), []);
  assert.deepEqual(series([undefined, null, ...invalid]), []);
  assert.deepEqual(series([...invalid, game(0)]), series([game(0)]));
});

test('first-game mean and 90% interval agree with independent one-point quadrature', () => {
  // Reference values from a Gaussian density integrated at one Elo point
  // spacing. Allow one unit of rounding and half the shipped 20-point grid.
  for (const [level, result, mean, p05, p95] of [
    [0, 1, 1874, 1433, 2357], [4, 0, 1700, 1338, 2062],
    [12, -1, 1589, 1078, 2054], [16, 1, 2202, 1735, 2635]
  ]) {
    const [point] = series([game(result, level)]);
    assert.equal(point.delta, null);
    assert.ok(Math.abs(point.rating - mean) <= 1);
    assert.ok(Math.abs(point.low - p05) <= 10);
    assert.ok(Math.abs(point.high - p95) <= 10);
  }
});

test('all target anchors and intermediate levels count actual opponent strength', () => {
  for (const outcome of [-1, 0, 1]) {
    let previous;
    for (let level = 0; level <= 16; level++) {
      const [point] = series([game(outcome, level)]);
      assert.equal(point.opponent, 1500 + level * 50);
      if (previous) assert.ok(point.rating > previous.rating);
      if (level % 4 === 0) {
        const [fixed] = series([game(outcome, level, { adaptive: false, playerColor: 'b' })]);
        assert.equal(fixed.rating, point.rating);
        assert.equal(fixed.low, point.low);
        assert.equal(fixed.high, point.high);
      }
      previous = point;
    }
  }
});

test('each point uses only past games, preserving order at equal times and human color', () => {
  const rows = Object.freeze([
    Object.freeze(game(0, 4, { history: ['e4'], ai: { score: 99 } })),
    Object.freeze(game(1, 4, { playerColor: 'b', id: 'two' })),
    Object.freeze(game(-1, 4, { id: 'three' }))
  ]);
  const result = series(rows);
  assert.deepEqual(result.slice(0, 2), series(rows.slice(0, 2)));
  assert.deepEqual(result.map(p => p.id), ['one', 'two', 'three']);
  assert.equal(result[0].rating, 1700);
  assert.equal(result[1].playerColor, 'b');
  assert.ok(result[1].delta > 0 && result[2].delta < 0);
  assert.ok(!('ai' in result[0]) && !('history' in result[0]));
  for (let i = 1; i < result.length; i++) {
    assert.equal(result[i].delta, result[i].rating - result[i - 1].rating);
  }
});

test('repeated evidence narrows the range while recent form can change the estimate', () => {
  const draws = run(Array(100).fill(0));
  const width = p => p.high - p.low;
  assert.equal(draws[99].rating, 1700);
  assert.ok(width(draws[99]) > 0 && width(draws[99]) < width(draws[0]));
  const wins = Array(40).fill(1);
  const losses = Array(40).fill(-1);
  assert.ok(run([...losses, ...wins]).at(-1).rating > 1700);
  assert.ok(run([...wins, ...losses]).at(-1).rating < 1700);
});

test('extreme streaks stay finite and respond to a reversal', () => {
  for (const result of [-1, 1]) {
    const points = run([...Array(2000).fill(result), -result], result === 1 ? 16 : 0);
    assert.equal(points.length, 2001);
    assert.ok(points.every(({ low, rating, high }) =>
      [low, rating, high].every(Number.isInteger) &&
      0 <= low && low <= rating && rating <= high && high <= 3400));
    assert.equal(Math.sign(points.at(-1).delta), -result);
  }
});
