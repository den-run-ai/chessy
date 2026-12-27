/* The same local profile feeds Progress and New game. */
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
require('../assets/engine.js');
require('../assets/store.js');
globalThis.ChessyLevelPresets = require('../assets/level-presets.js');
globalThis.ChessyArchive = {
  suppressesEnding(id, sans, result, reason) {
    return id === 'withdrawn' && sans.join(' ') === 'f3 e5 g4 Qh4#' &&
      result === '0-1' && reason === 'checkmate';
  }
};
require('../assets/adaptive.js');
const { profile } = ChessyAdaptive;

let serial = 0;
function game(color, step, patch = {}) {
  return {
    id: String(++serial), createdAt: serial, source: 'play', playerColor: color,
    mode: color === 'w' ? 'ai-b' : 'ai-w', difficulty: 'adaptive', adaptiveStep: step,
    timeControl: 'none', sans: ['f3', 'e5', 'g4', 'Qh4#'], plies: 4,
    result: '0-1', reason: 'checkmate', ...patch
  };
}

function fixed(color, difficulty) {
  const record = game(color, 4, { difficulty });
  delete record.adaptiveStep;
  return record;
}

test('new players start at Medium, a result changes one step from the played budget', async () => {
  assert.deepEqual(await profile([]), { step: 4, games: [] });
  for (let step = 0; step <= 16; step++) {
    const win = game('b', step);
    const loss = game('w', step);
    const draw = game('b', step, {
      sans: ['e4', 'c5'], plies: 2, result: '1/2-1/2', reason: 'draw agreement'
    });
    assert.equal((await profile([win])).step, Math.min(16, step + 1));
    assert.equal((await profile([loss])).step, Math.max(0, step - 1));
    assert.equal((await profile([draw])).step, step);
  }
  // White win, delivered as the final human move.
  const white = game('w', 4, {
    sans: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'], plies: 7, result: '1-0'
  });
  assert.equal((await profile([white])).step, 5);
  assert.equal((await profile([game('b', 5), white])).step, 6);
  assert.equal((await profile([game('w', 6), game('b', 5), white])).step, 5);
});

test('fixed opponents inform calibration without rewarding routine wins or penalizing expected losses', async () => {
  assert.equal((await profile([fixed('b', '1')])).step, 4);
  assert.equal((await profile([fixed('w', 'master')])).step, 4);
  assert.equal((await profile([fixed('w', 2)])).step, 3);
  const rows = [fixed('b', '3'), game('b', 5), game('b', 4), fixed('w', '2')];
  assert.equal((await profile(rows)).step, 6);
  assert.equal((await profile(rows, { nextOnly: true })).step, 6);
  assert.equal((await profile(rows, { liveId: rows[0].id })).step, 6);
  assert.equal(await profile(rows, { current: () => false }), null);
});

test('fixed practice does not erase an Adaptive level outside the recent window', async () => {
  const oldest = game('b', 15);
  const rows = Array.from({ length: 25 }, () => fixed('w', '1')).concat(oldest);
  const result = await profile(rows);
  assert.equal(result.step, 16);
  assert.equal(result.games.length, 20);
  assert.equal(result.games.some(g => g.id === oldest.id), false);
  assert.equal((await profile(rows, { nextOnly: true })).step, 16);
});

test('history excludes imports, hot-seat, unfinished, withdrawn, incoherent and post-terminal games', async () => {
  const rows = [
    { source: 'import' }, { setupFen: Chess.START_FEN }, { mode: 'pvp' },
    { playerColor: 'w' }, { result: '*', reason: 'abandoned' }, { id: 'withdrawn' },
    { result: '1-0' }, { reason: 'resignation' }, { reason: 'draw agreement' },
    { difficulty: 'constructor' }, { adaptiveStep: -1 }, { adaptiveStep: '7' },
    { adaptiveStep: undefined }, { sans: ['e4', 'e4', 'g4', 'Qh4#'] },
    { plies: 2 }, { plies: { toString: null } }, { createdAt: NaN }, { id: '' },
    { sans: [], plies: 0, result: '1-0', reason: 'resignation' },
    { sans: ['e4'], plies: 1, result: '1-0', reason: 'resignation' },
    { sans: ['e4', 'e5'], plies: 2, reason: 'resignation' },
    { sans: ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8', 'e4'],
      plies: 9, result: '1/2-1/2', reason: 'draw agreement' }
  ].map(patch => game('b', 12, patch));
  assert.deepEqual(await profile(rows), { step: 4, games: [] });
  assert.equal((await profile(rows.concat([game('w', 7)]))).step, 6);
  assert.equal(CoachStore.validateGameRecord(game('w', 0)), null);
  assert.match(CoachStore.validateGameRecord(game('w', 17)), /invalid Adaptive/);
});

test('resigning and losing on the clock count only for the proper side', async () => {
  const base = { sans: ['e4', 'e5'], plies: 2 };
  const lost = game('w', 4, { ...base, reason: 'resignation' });
  assert.equal((await profile([lost])).step, 3);
  const timed = game('b', 4, { ...base, reason: 'time forfeit', timeControl: '300+3' });
  assert.equal((await profile([timed])).step, 5);
  assert.equal((await profile([{ ...timed, result: '1-0' }])).games.length, 0);
  assert.equal((await profile([{ ...timed, timeControl: 'none' }])).games.length, 0);
});

test('only the 20 newest qualifying games are summarized and no raw evidence enters the profile', async () => {
  const rows = Array.from({ length: 21 }, () => game('w', 3, { ai: [{ score: 999 }] }));
  rows.unshift(game('w', 9, { result: '*' }));
  const snapshot = await profile(rows);
  assert.equal(snapshot.games.length, 20);
  assert.equal(snapshot.games[19].id, rows[20].id);
  assert.equal(snapshot.games[0].history[1].san, 'e5');
  assert.ok(!JSON.stringify(snapshot).includes('score'));
});

test('only Progress requests full chronological results, with no moves outside the recent window', async () => {
  const oldest = game('b', 6);
  const fixedGames = Array.from({ length: 23 }, () => fixed('w', '3'));
  const live = game('w', 13);
  const rows = [live, game('w', 16, { id: 'withdrawn' }), ...fixedGames.reverse(),
    game('w', 4, { createdAt: 8640000000000001 }), game('w', 4, { id: '  ' }), oldest];
  const options = { withHistory: true, liveId: live.id };
  const snapshot = await profile(rows, options);
  assert.equal(snapshot.step, 7);
  assert.equal(snapshot.games.length, 20);
  assert.deepEqual(snapshot.results.map(g => g.id), [oldest, ...fixedGames.slice().reverse()].map(g => g.id));
  assert.deepEqual(snapshot.results[0], {
    id: oldest.id, createdAt: oldest.createdAt, playerColor: 'b', level: 6, adaptive: true, outcome: 1
  });
  assert.ok(snapshot.results.slice(1).every(g => !g.history && g.level === 8 && !g.adaptive && g.outcome === -1));
  const setup = await profile(rows, { ...options, nextOnly: true });
  assert.equal(setup.step, snapshot.step);
  assert.equal(setup.results, undefined);
  let ticks = 0;
  assert.equal(await profile(rows, { ...options, current: () => ++ticks < 12 }), null);
});
