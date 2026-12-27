/*
 * Progress receives newest-first { playerColor, history } from fresh rules
 * replays of standard-start Play games. These are aggregate observations
 * only. No engine scores, scan candidates or alternative moves are used.
 */
(function (global) {
  'use strict';
  const Chess = global.Chess;

  // Exact SAN prefixes. Prefer the deepest match, leaving unfamiliar lines
  // as the actual opening pair rather than guessing at transpositions.
  const openings = new Map([
    ['e4 c5', 'Sicilian Defense'],
    ['e4 e6', 'French Defense'],
    ['e4 c6', 'Caro-Kann Defense'],
    ['e4 d5', 'Scandinavian Defense'],
    ['e4 Nf6', 'Alekhine’s Defense'],
    ['e4 d6 d4 Nf6 Nc3 g6', 'Pirc Defense'],
    ['e4 e5 f4', 'King’s Gambit'],
    ['e4 e5 Nc3', 'Vienna Game'],
    ['e4 e5 Nf3 Nf6', 'Petrov Defense'],
    ['e4 e5 Nf3 d6', 'Philidor Defense'],
    ['e4 e5 Nf3 Nc6 Bb5', 'Ruy Lopez'],
    ['e4 e5 Nf3 Nc6 Bc4', 'Italian Game'],
    ['e4 e5 Nf3 Nc6 d4', 'Scotch Game'],
    ['d4 d5 c4', 'Queen’s Gambit'],
    ['d4 d5 c4 c6', 'Slav Defense'],
    ['d4 d5 Bf4', 'London System'],
    ['d4 d5 Nf3 Nf6 Bf4', 'London System'],
    ['d4 Nf6 c4 g6 Nc3 Bg7', 'King’s Indian Defense'],
    ['d4 Nf6 c4 e6 Nc3 Bb4', 'Nimzo-Indian Defense'],
    ['d4 f5', 'Dutch Defense'],
    ['c4 e5', 'English, reversed Sicilian'],
    ['c4 c5', 'Symmetrical English'],
    ['Nf3 d5 c4', 'Réti Opening']
  ]);

  function opening(history) {
    const line = history.slice(0, 6).map(function (entry) { return entry.san; });
    for (let n = line.length; n >= 2; n--) {
      const name = openings.get(line.slice(0, n).join(' '));
      if (name) return name;
    }
    return '1. ' + line.slice(0, 2).join(' ');
  }

  // Count actual attacks by the moved knight on two or more high-value
  // targets. No inference about whether the fork wins material.
  function knightFork(entry) {
    const move = entry.move;
    const board = Chess.applyMove(Chess.parseFen(entry.fen), move).board;
    let targets = 0;
    for (let i = 0; i < board.length; i++) {
      const piece = board[i];
      if (!piece || piece[0] === move.piece[0] || !'KQR'.includes(piece[1])) continue;
      const dx = i % 8 - move.to % 8;
      const dy = Math.floor(i / 8) - Math.floor(move.to / 8);
      if (dx * dx + dy * dy === 5 && ++targets === 2) return true;
    }
    return false;
  }

  function quiet(entry) {
    return !entry.move.captured && !entry.move.promotion && !/[+#]$/.test(entry.san);
  }

  function summarize(games) {
    const lines = { w: new Map(), b: new Map() };
    let moves = 0, captures = 0, checks = 0, forks = 0, knights = 0;
    let longGames = 0, castled = 0, queenOut = 0, center = 0;
    let twoTurnGames = 0, piecesTaken = 0, forksFaced = 0;
    for (const { playerColor, history } of games) {
      if (playerColor !== 'w' && playerColor !== 'b') continue;
      const first = playerColor === 'w' ? 0 : 1;
      if (history.length <= first) continue;
      const name = opening(history);
      const counts = lines[playerColor];
      counts.set(name, (counts.get(name) || 0) + 1);

      let turns = 0, earlyCastle = false, earlyQueen = false, loss = false;
      let dPawn = false, ePawn = false, facedFork = false;
      const home = playerColor === 'w' ? 48 : 8;
      for (let i = first; i < history.length; i += 2) {
        const entry = history[i], move = entry.move;
        turns++;
        if (move.captured) captures++;
        if (/[+#]$/.test(entry.san)) checks++;
        if ((move.promotion || move.piece[1]) === 'N') {
          knights++;
          if (knightFork(entry)) forks++;
        }
        if (turns <= 10) {
          if (move.castle) earlyCastle = true;
          if (move.piece[1] === 'Q') earlyQueen = true;
          if (move.piece[1] === 'P' && move.from === home + 3) dPawn = true;
          if (move.piece[1] === 'P' && move.from === home + 4) ePawn = true;
        }
        const reply = history[i + 1];
        if (reply && (reply.move.promotion || reply.move.piece[1]) === 'N' &&
            knightFork(reply)) facedFork = true;

        // Exclude trades and unfinished sequences. A sacrifice can still
        // meet this condition, so describe the event without grading it.
        if (turns > 1 && quiet(history[i - 2]) && quiet(entry)) {
          const taken = history[i - 1].move.captured;
          if (taken && taken[1] !== 'P') loss = true;
        }
      }
      moves += turns;
      if (turns >= 2) twoTurnGames++;
      if (loss) piecesTaken++;
      if (facedFork) forksFaced++;
      if (turns >= 10) {
        longGames++;
        if (earlyCastle) castled++;
        if (earlyQueen) queenOut++;
        if (dPawn && ePawn) center++;
      }
    }

    const rows = [];
    for (const color of ['w', 'b']) {
      let best, top = 0, total = 0;
      // Map insertion order breaks ties in favour of the most recent line.
      for (const [name, count] of lines[color]) {
        total += count;
        if (count > top) { best = name; top = count; }
      }
      if (total) rows.push({
        label: 'Top opening as ' + (color === 'w' ? 'White' : 'Black'),
        value: best + ' · ' + top + '/' + total
      });
    }
    function rate(label, count, total, unit) {
      if (total) rows.push({
        label: label,
        value: count + '/' + total + ' ' + unit + (total === 1 ? '' : 's')
      });
    }
    rate('Captures', captures, moves, 'move');
    rate('Checks', checks, moves, 'move');
    rate('Knight forks (king, queen, rook)', forks, knights, 'knight move');
    if (forksFaced) rate('Faced a knight fork', forksFaced, games.length, 'game');
    rate('Castled by move 10', castled, longGames, 'game');
    rate('Moved both center pawns by move 10', center, longGames, 'game');
    rate('Moved the queen by move 10', queenOut, longGames, 'game');
    rate('Piece taken between quiet moves', piecesTaken, twoTurnGames, 'game');
    return rows;
  }

  const api = Object.freeze({ summarize: summarize });
  global.ChessyPlayPatterns = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
