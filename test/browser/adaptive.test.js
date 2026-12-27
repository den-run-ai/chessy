/* Adaptive Play uses the local archive at game boundaries, including an
 * immediate rematch. Verify the actual worker budget and the offline UI. */
'use strict';
const fs = require('fs');
require('./helper').run('adaptive', async function (t) {
  const page = t.page, check = t.check;

  function save() {
    return page.evaluate(function () {
      return JSON.parse(localStorage.getItem('chessy-game-v1'));
    });
  }

  async function playOneTurn() {
    await t.mv('e2', 'e4');
    await page.waitForFunction(function () {
      const s = JSON.parse(localStorage.getItem('chessy-game-v1'));
      return s.history[1] && s.history[1].ai;
    });
    return (await save()).history[1].ai;
  }

  // A cancelled profile read must not replace the current game when the
  // delayed archive finally becomes available.
  const initial = await save();
  await page.click('#newGame');
  await t.pick('difficulty', 'adaptive');
  await page.evaluate(function () {
    const list = CoachStore.listGames;
    CoachStore.listGames = function () {
      CoachStore.listGames = list;
      return new Promise(function (resolve) { window.finishRead = resolve; });
    };
  });
  await page.click('#newGameStart');
  await page.waitForFunction(function () { return !!window.finishRead; });
  await page.click('#newGameCancel');
  await page.evaluate(function () { window.finishRead([]); });
  const cancelled = await save();
  check(cancelled.gameId === initial.gameId && cancelled.difficulty === '2',
    'Cancel fences a late profile read');

  await t.newGame({ mode: 'ai-b', difficulty: 'adaptive' });
  const first = await save();
  const ai = await playOneTurn();
  check(first.difficulty === 'adaptive' && first.adaptiveStep === 4 &&
      (await page.textContent('#setupSummary')).includes('Adaptive') &&
      ai.engine === 'wasm' && ai.nodeLimit === 10000 && ai.maxDepth === 30,
    'the first adaptive game starts at Medium with the real WASM budget');

  // Delay the actual IndexedDB commit beyond the rematch click.
  await page.evaluate(function () {
    window.ChessyRuntime = { ensureCurrent: function () { return Promise.resolve(true); } };
    const archive = CoachStore.archiveGame;
    CoachStore.archiveGame = function (game) {
      CoachStore.archiveGame = archive;
      return new Promise(function (resolve) {
        window.finishArchive = function () { resolve(archive(game)); };
      });
    };
  });
  await page.click('#resign');
  await page.click('#endGameConfirm');
  await page.click('#gameOverRematch');
  await page.evaluate(function () { window.finishArchive(); });
  await page.waitForFunction(function (id) {
    return JSON.parse(localStorage.getItem('chessy-game-v1')).gameId !== id;
  }, first.gameId);
  const rematch = await save();
  const archived = await page.evaluate(function (id) { return CoachStore.getGame(id); }, first.gameId);
  check(archived && archived.difficulty === 'adaptive' && archived.adaptiveStep === 4 &&
      archived.result === '0-1' && rematch.adaptiveStep === 3,
    'the loss is stored at its original step and lowers the rematch by one');

  // Playwright WebKit cannot emulate a SW-served offline reload. Exercise
  // the same restore and worker paths there with a regular reload.
  const offline = (process.env.BROWSER || 'chromium') === 'chromium';
  if (offline) {
    await page.waitForFunction(function () { return !!navigator.serviceWorker.controller; });
    await page.context().setOffline(true);
  }
  await page.reload();
  await page.waitForSelector('#board .square');
  const restored = await save();
  const reply = await playOneTurn();
  check(restored.gameId === rematch.gameId && restored.difficulty === 'adaptive' &&
      restored.adaptiveStep === 3 && reply.engine === 'wasm' && reply.maxDepth === 5,
    'reload preserves the reduced search depth' + (offline ? ' offline' : ''));

  // Feed Progress one matching lesson, one stale position and one AI turn.
  // Only the user's own matching diagnosis belongs in the profile.
  await page.evaluate(function (id) {
    const list = CoachStore.listCards;
    CoachStore.listCards = async function () {
      CoachStore.listCards = list;
      const moves = Chess.replaySans((await CoachStore.getGame(id)).sans).history;
      return [
        { gameId: id, ply: 0, playedSan: 'e4', fenBefore: moves[1].fen, cause: 'impulse' },
        { gameId: id, ply: 1, playedSan: moves[1].san, fenBefore: moves[1].fen, cause: 'evaluation' },
        { gameId: id, ply: 0, playedSan: 'e4', fenBefore: moves[0].fen, cause: 'threat-scan' }
      ];
    };
  }, first.gameId);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.click('#tabProgress');
  await page.waitForSelector('#adaptiveStats dd');
  const stats = await page.textContent('#adaptiveStats');
  check(stats.includes('Top opening as White') && stats.includes('0W · 0D · 1L'),
    'Progress includes the completed game’s result and opening');
  check(stats.includes('Missed a threat × 1') &&
      !stats.includes('Moved too fast') && !stats.includes('Judged it wrong'),
    'only matching human mistake labels contribute to the playing profile');
  check(await page.evaluate(function () {
    return document.documentElement.scrollWidth <= document.documentElement.clientWidth;
  }), 'adaptive history fits a narrow phone');
  if (offline) await page.context().setOffline(false);

  await page.click('#tabPlay');
  await t.newGame({ difficulty: '1' });
  const fixed = await playOneTurn();
  check(fixed.maxDepth === 2 && (await save()).difficulty === '1',
    'fixed Easy remains independent of adaptive play');
  await t.newGame({ difficulty: 'adaptive' });
  check((await save()).adaptiveStep === 3,
    'abandoned checkpoints do not change the adaptive step');

  await page.evaluate(function () {
    const list = CoachStore.listGames;
    CoachStore.listGames = function () {
      CoachStore.listGames = list;
      return Promise.reject(new Error('IndexedDB unavailable'));
    };
  });
  await t.newGame({ difficulty: 'adaptive' });
  check((await save()).adaptiveStep === 4 && await page.isVisible('#adaptiveWarning'),
    'an unavailable archive visibly falls back to the starting step');
  await playOneTurn();
  await t.inject(function () {
    const s = JSON.parse(localStorage.getItem('chessy-game-v1'));
    s.adaptiveStep = 17;
    localStorage.setItem('chessy-game-v1', JSON.stringify(s));
  });
  const invalid = await save();
  check(invalid.difficulty === '2' && invalid.adaptiveStep === undefined &&
      invalid.history.length === 2, 'invalid step restores as Medium without losing the position');

  await t.newGame({ mode: 'pvp', difficulty: 'adaptive' });
  await t.mv('e2', 'e4');
  await Promise.all([page.waitForEvent('download'), page.click('#exportPgn')]);
  await t.newGame({ mode: 'ai-b', difficulty: 'adaptive' });
  const local = await page.evaluate(async function () {
    return (await CoachStore.listGames()).find(function (g) { return g.mode === 'pvp'; });
  });
  check(local && await page.evaluate(function (g) {
    return CoachStore.validateGameRecord(g) === null;
  }, local), 'two-player games still export and archive with Adaptive selected');

  // Withdraw a second loss and abandon the reopened position. Recomputing
  // from the archive must count only the original loss.
  await playOneTurn();
  await page.click('#resign');
  await page.click('#endGameConfirm');
  await page.click('#gameOverClose');
  await page.click('#undo');
  await t.newGame({ difficulty: 'adaptive' });
  check((await save()).adaptiveStep === 3, 'Undo withdraws the previous ending from Adaptive');

  await page.click('#tabReview');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#backupBtn')]);
  const backup = fs.readFileSync(await download.path());
  const record = JSON.parse(backup).stores.games.find(g => g.id === first.gameId);
  check(record && record.adaptiveStep === 4, 'JSON backup includes the actual opponent step');
  await page.click('#deleteAllBtn');
  await page.click('#deleteAllConfirm');
  await page.waitForFunction(() => document.getElementById('dataStatus').textContent.includes('deleted'));
  await page.reload();
  await page.click('#tabPlay');
  await t.newGame({ difficulty: 'adaptive' });
  check((await save()).adaptiveStep === 4, 'clearing the local archive resets the next level');
  await page.click('#tabReview');
  await page.setInputFiles('#restoreFile', {
    name: 'games.json', mimeType: 'application/json', buffer: backup
  });
  await page.click('#restoreConfirm');
  await page.waitForFunction(() => document.getElementById('dataStatus').textContent.includes('Restored'));
  await page.click('#tabPlay');
  await t.newGame({ difficulty: 'adaptive' });
  check((await save()).adaptiveStep === 3, 'restore rebuilds the level without a separate profile');
});
