/* Descriptive Progress rows use the human side of legal Play histories. */
'use strict';

const assert = require('node:assert/strict');
require('../assets/engine.js');
const { summarize } = require('../assets/play-patterns.js');

function game(playerColor, line) {
  const state = Chess.replaySans(line ? line.split(' ') : []);
  return { playerColor, history: state.history };
}

function stats(...games) {
  return Object.fromEntries(summarize(games).map(row => [row.label, row.value]));
}

const white = 'Top opening as White';
const black = 'Top opening as Black';
const fork = 'Knight forks (king, queen, rook)';
const castle = 'Castled by move 10';
const piece = 'Piece taken between quiet moves';

// No sample until the player has moved. Opening ties prefer the newest
// line. Deeper matches and player roles are independent.
assert.deepEqual(summarize([game('w', ''), game('b', 'e4'), game('both', 'd4 d5')]), []);
assert.deepEqual(stats(game('w', 'a3')), {
  [white]: '1. a3 · 1/1', Captures: '0/1 move', Checks: '0/1 move'
});
const lines = stats(
  game('w', 'd4 d5 c4 c6'), game('w', 'd4 d5 c4 e6'), game('b', 'a3 h6'),
  game('b', 'e4 e6'), game('b', 'e4 c5'), game('b', 'e4 c5 Nf3')
);
assert.equal(lines[white], 'Slav Defense · 1/2');
assert.equal(lines[black], 'Sicilian Defense · 2/4');
assert.equal(stats(game('b', 'a3 h6 Nf3'))[black], '1. a3 h6 · 1/1');

// The knight on f7 attacks d8 and h8. This is not a check. The opponent's
// captures and moves do not enter either player's denominators.
const italian = 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7';
const sample = game('w', italian);
const untouched = JSON.stringify(sample);
assert.deepEqual(stats(sample), {
  [white]: 'Italian Game · 1/1',
  Captures: '2/6 moves', Checks: '0/6 moves',
  [fork]: '1/3 knight moves', [piece]: '0/1 game'
});
assert.equal(JSON.stringify(sample), untouched);
const defense = stats(game('b', italian));
assert.equal(defense[fork], '0/3 knight moves');
assert.equal(defense['Faced a knight fork'], '1/1 game');
assert.equal(defense.Captures, '1/5 moves');
assert.equal(stats(game('b', 'a3 e5 e4 Nf6 Nc3 Bc5 Nf3 Ng4 d4 exd4 Nxd4 Nxf2'))[fork],
  '1/3 knight moves');
assert.equal(stats(game('b', 'f3 e5 g4 Qh4#'), game('w', 'e4 d5 Bb5+')).Checks, '2/4 moves');

// An untraded queen for each color, an immediate trade, a pawn, and a
// sequence cut off before the reply. Only the first two qualify.
const drop = 'e4 e5 Qh5 Nc6 Qg6 hxg6 d3';
assert.equal(stats(
  game('w', drop), game('b', 'e4 e5 Nc3 Qh4 Nf3 Qg3 hxg3 d6'),
  game('w', 'e4 e5 Nf3 Nc6 Nxe5 Nxe5 d4'), game('w', 'e4 d5 d3 dxe4 Nf3'),
  game('w', 'e4 e5 Qh5 Nc6 Qg6 hxg6'), game('b', drop)
)[piece], '2/6 games');

// A player with only nine turns is excluded even if they already castled.
const start = 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 h3 a6 Bb3 Ba7 Nbd2 O-O Qe2 h6';
assert.equal(stats(game('b', start))[castle], undefined);
assert.equal(stats(game('w', start + ' O-O'), game('b', start),
  game('w', start + ' a4 Qe7 O-O'))[castle], '1/2 games');
const strategic = stats(game('b', start + ' O-O Qe7'), game('w', start + ' O-O'));
assert.equal(strategic['Moved both center pawns by move 10'], '2/2 games');
assert.equal(strategic['Moved the queen by move 10'], '2/2 games');
console.log('Play pattern tests passed.');
