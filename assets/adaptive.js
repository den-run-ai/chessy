/*
 * The archive is the local player history. Rebuild from its current revisions
 * instead of keeping a second ledger that could outlive Undo, Restore or Delete.
 * No engine scores, scan rows, imported games or opponent moves as player moves.
 */
(function (global) {
  'use strict';
  const presets = global.ChessyLevelPresets;
  const START = 4; // Medium
  const WINDOW = 20;
  const DRAW = '1/2-1/2';

  // A legal move list alone cannot establish who won. Board endings must
  // agree with replay. In computer games only the human can resign.
  function matchesEnding(game, state, humanWin) {
    const status = Chess.gameStatus(state);
    if (status.over) return game.reason === status.reason && game.result === status.result;
    if (game.reason === 'draw agreement') return game.result === DRAW;
    if (game.reason === 'resignation') return game.result === (humanWin === '1-0' ? '0-1' : '1-0');
    if (!['300+3', '900+10', '1800+20'].includes(game.timeControl)) return false;
    const winner = state.turn === 'w' ? 'b' : 'w';
    if (!Chess.canMate(state.board, winner)) {
      return game.reason === 'time forfeit (no mating material)' && game.result === DRAW;
    }
    return game.reason === 'time forfeit' && game.result === (winner === 'w' ? '1-0' : '0-1');
  }

  function sample(game) {
    if (!game || game.source !== 'play' || game.setupFen ||
        game.result === '*' || CoachStore.validateGameReplayRecord(game) ||
        !game.id.trim() || game.plies < 2 || !Number.isSafeInteger(game.createdAt) ||
        game.createdAt < 0 || game.createdAt > 8640000000000000) return null;
    const color = game.mode === 'ai-b' ? 'w' : game.mode === 'ai-w' ? 'b' : null;
    if (!color || game.playerColor !== color) return null;
    const adaptive = game.difficulty === 'adaptive';
    const level = adaptive ? game.adaptiveStep :
      (presets.get(game.difficulty) ? presets.ORDER.indexOf(String(game.difficulty)) * 4 : -1);
    if (!presets.validStep(level) || ChessyArchive.suppressesEnding(
      game.id, game.sans, game.result, game.reason)) return null;
    let state;
    try { state = CoachStore.replayGame(game); } catch (e) { return null; }
    const humanWin = color === 'w' ? '1-0' : '0-1';
    if (!matchesEnding(game, state, humanWin)) return null;
    return {
      id: game.id, createdAt: game.createdAt, playerColor: color, history: state.history, adaptive, level,
      outcome: game.result === DRAW ? 0 : game.result === humanWin ? 1 : -1
    };
  }

  // Fixed games help choose a starting point. Once Adaptive has a result,
  // fixed practice cannot change that level or age it out of the window.
  function nextStep(games, lastAdaptive) {
    if (lastAdaptive) {
      const next = lastAdaptive.level + lastAdaptive.outcome;
      return presets.validStep(next) ? next : lastAdaptive.level;
    }
    let step = START;
    for (let i = games.length - 1; i >= 0; i--) {
      const game = games[i];
      // Beating an easier preset or losing to a harder one is expected.
      if ((game.outcome > 0 && game.level >= step) ||
          (game.outcome < 0 && game.level <= step)) {
        if (presets.validStep(step + game.outcome)) step += game.outcome;
      }
    }
    return step;
  }

  // listGames is newest first. For a new game, look for the latest
  // Adaptive result first, skipping intervening fixed-level practice.
  // For the rating chart retain a compact result for each game. Only the
  // recent pattern window needs move histories. Play never requests a chart.
  // Yield between replays so a slow history read can be cancelled.
  async function profile(records, { liveId, nextOnly, current, withHistory, progress } = {}) {
    const results = withHistory && !nextOnly ? [] : null;
    const games = [];
    let lastAdaptive = null;
    let since = Date.now(), notice = since;
    const ordered = nextOnly ? records.filter(r => r && r.difficulty === 'adaptive')
      .concat(records.filter(r => r && r.difficulty !== 'adaptive')) : records;
    for (const record of ordered) {
      if (current && !current()) return null;
      if (!record || record.id === liveId ||
          (!results && games.length === WINDOW && record.difficulty !== 'adaptive')) continue;
      const game = sample(record);
      if (game) {
        if (results) {
          const { id, createdAt, playerColor, level, adaptive, outcome } = game;
          results.push({ id, createdAt, playerColor, level, adaptive, outcome });
        }
        if (games.length < WINDOW) games.push(game);
        if (!lastAdaptive && game.adaptive) lastAdaptive = game;
        if ((nextOnly && lastAdaptive) ||
            (!results && games.length === WINDOW && (nextOnly || lastAdaptive))) break;
      }
      if (Date.now() - since > 12) {
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        since = Date.now();
        if (current && !current()) return null;
        if (progress && results && since - notice > 500) {
          progress(results.length);
          notice = since;
        }
      }
    }
    const snapshot = { step: nextStep(games, lastAdaptive), games };
    if (results) snapshot.results = results.reverse();
    return snapshot;
  }

  global.ChessyAdaptive = Object.freeze({ START, profile });
})(typeof window !== 'undefined' ? window : globalThis);
