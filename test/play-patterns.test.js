/* Descriptive Progress rows use the human side of legal Play histories. */
'use strict';

const assert = require('node:assert/strict');
require('../assets/engine.js');
const { summarize, trends, mistakeCounts } = require('../assets/play-patterns.js');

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

// Trend windows run newest first. A draw earns half a game point. The
// earlier window must use the same opening AND color, even with ties.
const slow = 'Nf3 d5 Ng1 c5 Nf3 d4 Ng1 a6 e4 b5 Nf3 h6 Ng1 g6 h4 h5 a3 Bg7 b3 Nc6';
const games = [
  { ...game('w', italian), id: 'fork', outcome: 1 },
  { ...game('w', start + ' O-O'), id: 'castle', outcome: 0 },
  { ...game('b', 'e4 c5'), id: 'short', outcome: -1 },
  { ...game('b', italian), id: 'faced', outcome: 1 },
  { ...game('w', start), id: 'nine', outcome: -1 },
  { ...game('w', drop), id: 'dropped', outcome: 0 },
  { ...game('w', italian), id: 'ignored', outcome: 1 }
];
const empty = { size: 0, rows: [] };
assert.deepEqual(trends([]), empty);
assert.deepEqual(trends(games.slice(0, 3)), empty);
assert.deepEqual(trends(games), {
  size: 3,
  rows: [
    { group: 'Openings', label: 'Italian Game as White · points',
      earlier: { count: 0, total: 1 }, recent: { count: 1.5, total: 2 } },
    { group: 'Tactics', label: 'Played a knight fork',
      earlier: { count: 0, total: 3 }, recent: { count: 1, total: 3 } },
    { group: 'Tactics', label: 'Faced a knight fork',
      earlier: { count: 1, total: 3 }, recent: { count: 0, total: 3 } },
    { group: 'Strategy', label: 'Castled by move 10',
      earlier: { count: 0, total: 0 }, recent: { count: 1, total: 1 } },
    { group: 'Strategy', label: 'Moved 3+ minor pieces by move 10',
      earlier: { count: 0, total: 0 }, recent: { count: 1, total: 1 } },
    { group: 'Mistakes', label: 'Piece taken between quiet moves',
      earlier: { count: 1, total: 3 }, recent: { count: 0, total: 2 } }
  ]
});
assert.equal(trends(Array(24).fill(games[0])).size, 10);
const distinct = trends([
  { ...game('b', start + ' O-O Qe7'), outcome: 1 }, games[3],
  { ...game('w', slow), outcome: 0 }, games[4]
]).rows;
assert.deepEqual(distinct[0], {
  group: 'Openings', label: 'Italian Game as Black · points',
  earlier: { count: 0, total: 0 }, recent: { count: 2, total: 2 }
});
assert.equal(distinct[4].earlier.count, 0); // six moves by the same knight
assert.equal(distinct[4].earlier.total, 1);
assert.equal(distinct[4].recent.count, 1); // Black's three distinct minor pieces

function card(g, ply, cause) {
  const entry = g.history[ply];
  return { gameId: g.id, ply, cause, playedSan: entry.san, fenBefore: entry.fen };
}
const labels = { 'threat-scan': 'Missed a threat', impulse: 'Moved too fast' };
const cards = [
  card(games[0], 0, 'threat-scan'), card(games[0], 0, 'threat-scan'),
  card(games[0], 2, 'threat-scan'), card(games[1], 0, 'threat-scan'),
  card(games[2], 1, 'sound-alternative'), card(games[3], 1, 'impulse'),
  card(games[4], 0, 'impulse'), card(games[5], 0, 'match')
];
const withEvidence = trends(games, cards, labels);
assert.equal(withEvidence.rows.length, 8);
assert.deepEqual(withEvidence.rows.slice(6), [
  { group: 'Mistakes', label: 'You marked “Missed a threat”',
    earlier: { count: 0, total: 3 }, recent: { count: 2, total: 3 } },
  { group: 'Mistakes', label: 'You marked “Moved too fast”',
    earlier: { count: 2, total: 3 }, recent: { count: 0, total: 3 } }
]);
// Summary counts distinct moves. Trend counts distinct games. With no
// reviewed game in a window, suggest no trend from missing labels.
assert.equal(mistakeCounts(games, cards, labels), 'Missed a threat × 3 · Moved too fast × 2');
assert.equal(trends(games, cards.slice(0, 3), labels).rows.length, 6);
assert.deepEqual(trends(games, cards.slice(0, 4), labels).rows[6].earlier, { count: 0, total: 0 });
const stale = [
  null, {}, { ...cards[0], gameId: 'unrelated' }, { ...cards[0], cause: 'constructor' },
  { ...cards[0], playedSan: 'd4' }, { ...cards[0], fenBefore: games[0].history[1].fen },
  card(games[0], 1, 'impulse'), card(games[3], 0, 'impulse')
];
assert.equal(mistakeCounts(games, stale, labels), '');
const poisoned = cards.map(c => ({
  ...c, bestScore: 12345678, bestSan: 'secret', reflection: { private: 'hidden' }
}));
assert.deepEqual(trends(games, poisoned.concat(stale), labels), withEvidence);
console.log('Play pattern tests passed.');
