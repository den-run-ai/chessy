/*
 * Local, provisional Elo history. The uncertainty range is conditional on
 * Chessy's assumed opponent strengths. It cannot measure calibration error
 * against an outside rating pool. No model state is stored between calls.
 */
(function (global) {
  'use strict';
  const STEP = 20;
  const SIZE = 3400 / STEP + 1;

  function valid(game) {
    return game && typeof game.id === 'string' && game.id.trim() &&
      Number.isSafeInteger(game.createdAt) && game.createdAt >= 0 &&
      game.createdAt <= 8640000000000000 &&
      (game.playerColor === 'w' || game.playerColor === 'b') &&
      Number.isInteger(game.level) && game.level >= 0 && game.level <= 16 &&
      typeof game.adaptive === 'boolean' && (game.adaptive || game.level % 4 === 0) &&
      (game.outcome === -1 || game.outcome === 0 || game.outcome === 1);
  }

  // Elo defines expected points, not separate win, draw and loss odds.
  // Choose a symmetric draw probability peaking at 25% between equals.
  // Each outcome has a proper likelihood and P(win) + P(draw)/2 = p.
  function likelihood(p, outcome) {
    const draw = p * (1 - p);
    if (outcome === 0) return draw;
    return (outcome > 0 ? p : 1 - p) - draw / 2;
  }

  // Inputs are unique, replay-checked games in oldest-first order. Use
  // only the human's result and the level actually played. Keep full
  // precision internally so rounding the chart never changes later points.
  function series(samples) {
    if (!Array.isArray(samples) || !samples.length) return [];
    const points = [];
    const expected = new Map();
    // Broad Gaussian prior centered on Medium (SD 350). Never display
    // the prior as the player's rating before the first valid result.
    let weights = Float64Array.from({ length: SIZE }, (_, i) =>
      Math.exp(-0.5 * ((i * STEP - 1700) / 350) ** 2));
    let next = new Float64Array(SIZE);
    for (const game of samples) {
      if (!valid(game)) continue;
      const { id, createdAt, playerColor, level, adaptive, outcome } = game;
      // Interpolate the provisional targets, treating Master as 2300.
      const opponent = 1500 + 50 * level;
      if (!expected.has(opponent)) {
        expected.set(opponent, Float64Array.from({ length: SIZE }, (_, i) =>
          1 / (1 + 10 ** ((opponent - i * STEP) / 400))));
      }
      const probabilities = expected.get(opponent);
      const previous = points[points.length - 1];
      let total = 0, moment = 0;
      for (let i = 0; i < SIZE; i++) {
        // A small random walk allows skill to change between results.
        // Stay with probability 1/2, move 20 points either way with 1/4
        // each. At either edge the outward step stays at the boundary.
        const prior = previous ? (weights[Math.max(i - 1, 0)] + 2 * weights[i] +
          weights[Math.min(i + 1, SIZE - 1)]) / 4 : weights[i];
        next[i] = prior * likelihood(probabilities[i], outcome);
        total += next[i];
        moment += i * STEP * next[i];
      }
      // Posterior mean and equal-tailed 90% credible interval.
      let cumulative = 0, low = null, high = null;
      for (let i = 0; i < SIZE; i++) {
        next[i] /= total;
        cumulative += next[i];
        if (low === null && cumulative >= 0.05) low = i * STEP;
        if (high === null && cumulative >= 0.95) high = i * STEP;
      }
      const rating = Math.round(moment / total);
      points.push({ id, createdAt, playerColor, level, adaptive, outcome,
        opponent, rating, low, high, delta: previous ? rating - previous.rating : null });
      [weights, next] = [next, weights];
    }
    return points;
  }

  const api = Object.freeze({ series });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.ChessyRating = api;
})(typeof self !== 'undefined' ? self : globalThis);
