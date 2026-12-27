/*
 * Progress receives newest-first { id, playerColor, history, outcome } from fresh rules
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

  function tally(games) {
    const lines = { w: new Map(), b: new Map() };
    let moves = 0, captures = 0, checks = 0, forks = 0, knights = 0;
    let longGames = 0, castled = 0, queenOut = 0, center = 0;
    let twoTurnGames = 0, piecesTaken = 0, forksFaced = 0;
    let forkGames = 0, developed = 0;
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
      const rank = playerColor === 'w' ? 56 : 0;
      const unmoved = new Set([rank + 1, rank + 2, rank + 5, rank + 6]);
      let minorPieces = 0, madeFork = false;
      for (let i = first; i < history.length; i += 2) {
        const entry = history[i], move = entry.move;
        turns++;
        if (move.captured) captures++;
        if (/[+#]$/.test(entry.san)) checks++;
        if ((move.promotion || move.piece[1]) === 'N') {
          knights++;
          if (knightFork(entry)) { forks++; madeFork = true; }
        }
        if (turns <= 10) {
          // Each original bishop or knight counts once. If it was taken
          // at home, a replacement visiting that square cannot count.
          if (i > 0) unmoved.delete(history[i - 1].move.to);
          if (unmoved.delete(move.from)) minorPieces++;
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
      if (madeFork) forkGames++;
      if (turns >= 10) {
        longGames++;
        if (earlyCastle) castled++;
        if (earlyQueen) queenOut++;
        if (minorPieces >= 3) developed++;
        if (dPawn && ePawn) center++;
      }
    }

    return {
      lines, moves, captures, checks, forks, knights, forkGames, forksFaced,
      longGames, castled, developed, queenOut, center, piecesTaken, twoTurnGames
    };
  }

  function summarize(games) {
    const { lines, moves, captures, checks, forks, knights, forksFaced,
      longGames, castled, queenOut, center, piecesTaken, twoTurnGames } = tally(games);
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

  const mistakes = new Set([
    'threat-scan', 'candidates', 'evaluation', 'calculation', 'efficiency', 'impulse'
  ]);

  // Only an exact matching human decision contributes a player-owned
  // cause. Keep per-move counts for the summary and distinct games for
  // trends. A game without a lesson provides no evidence of self-review.
  function lessons(games, cards) {
    const sources = new Map(games.map(g => [g.id, g]));
    const seen = new Set(), reviewed = new Set();
    const counts = new Map(), byGame = new Map();
    for (const card of cards) {
      if (!card || typeof card.gameId !== 'string' || !Number.isInteger(card.ply)) continue;
      const g = sources.get(card.gameId);
      const entry = g && g.history[card.ply];
      const key = card.gameId + ':' + card.ply;
      if (!entry || seen.has(key) || entry.move.piece[0] !== g.playerColor ||
          entry.san !== card.playedSan || entry.fen !== card.fenBefore) continue;
      const cause = card.cause;
      if (!mistakes.has(cause) && cause !== 'match' && cause !== 'sound-alternative') continue;
      seen.add(key);
      reviewed.add(g.id);
      if (!mistakes.has(cause)) continue;
      counts.set(cause, (counts.get(cause) || 0) + 1);
      if (!byGame.has(cause)) byGame.set(cause, new Set());
      byGame.get(cause).add(g.id);
    }
    return { counts, byGame, reviewed: reviewed.size };
  }

  function mistakeCounts(games, cards = [], causeLabels = {}) {
    return Array.from(lessons(games, cards).counts, function ([cause, n]) {
      return (causeLabels[cause] || cause) + ' × ' + n;
    }).join(' · ');
  }

  function fraction(count = 0, total = 0) { return { count, total }; }

  // A win earns one point and a draw earns half. Compare the same opening
  // and side, preferring a line represented in both windows. Without a
  // common line, show the most frequent recent line with no earlier rate.
  function openingTrend(recent, earlier) {
    function scores(games) {
      const map = new Map();
      for (const g of games) {
        const side = g.playerColor === 'w' ? 'White' : 'Black';
        const label = opening(g.history) + ' as ' + side + ' · points';
        const result = map.get(label) || fraction();
        result.total++;
        result.count += (1 + g.outcome) / 2;
        map.set(label, result);
      }
      return map;
    }
    const before = scores(earlier);
    const now = scores(recent);
    let best, most = 0;
    for (const [label, results] of now) {
      const prior = before.get(label);
      const priority = results.total + (prior ? prior.total + recent.length : 0);
      if (priority > most) { best = label; most = priority; }
    }
    return { group: 'Openings', label: best, earlier: before.get(best) || fraction(), recent: now.get(best) };
  }

  function trends(games, cards = [], causeLabels = {}) {
    // Two adjacent windows of up to ten games. With an odd sample the
    // oldest game is excluded, leaving every recent game in the comparison.
    const size = Math.min(10, Math.floor(games.length / 2));
    if (size < 2) return { size: 0, rows: [] };
    const recent = games.slice(0, size), earlier = games.slice(size, 2 * size);
    const rows = [openingTrend(recent, earlier)];
    const past = tally(earlier), now = tally(recent);
    function compare(group, label, metric, base) {
      rows.push({ group, label,
        earlier: fraction(past[metric], base ? past[base] : size),
        recent: fraction(now[metric], base ? now[base] : size)
      });
    }
    compare('Tactics', 'Played a knight fork', 'forkGames');
    compare('Tactics', 'Faced a knight fork', 'forksFaced');
    compare('Strategy', 'Castled by move 10', 'castled', 'longGames');
    compare('Strategy', 'Moved 3+ minor pieces by move 10', 'developed', 'longGames');
    compare('Mistakes', 'Piece taken between quiet moves', 'piecesTaken', 'twoTurnGames');

    const a = lessons(earlier, cards), b = lessons(recent, cards);
    const recurring = [];
    for (const cause of mistakes) {
      const before = a.byGame.get(cause), after = b.byGame.get(cause);
      const left = before ? before.size : 0, right = after ? after.size : 0;
      if (left + right >= 2) recurring.push({
        group: 'Mistakes', label: 'You marked “' + (causeLabels[cause] || cause) + '”',
        earlier: fraction(left, a.reviewed), recent: fraction(right, b.reviewed)
      });
    }
    recurring.sort((x, y) => (y.earlier.count + y.recent.count) - (x.earlier.count + x.recent.count));
    return { size, rows: rows.concat(recurring.slice(0, 2)) };
  }

  const api = Object.freeze({ summarize, mistakeCounts, trends });
  global.ChessyPlayPatterns = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
