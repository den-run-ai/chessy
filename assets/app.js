/*
 * Chessy UI — board rendering, interaction, game flow, persistence.
 */
(function () {
  'use strict';

  // Filled glyph set for both colors (colored via CSS) — the outline set
  // renders inconsistently across platforms and is hard to read when small.
  // U+FE0E forces text presentation: iOS otherwise renders the pawn (which,
  // unlike the other pieces, has an emoji form) as a full-color emoji that
  // ignores CSS color, so White's pawns show up black.
  const TXT = '︎';
  const GLYPHS = {
    wK: '♚' + TXT, wQ: '♛' + TXT, wR: '♜' + TXT, wB: '♝' + TXT, wN: '♞' + TXT, wP: '♟' + TXT,
    bK: '♚' + TXT, bQ: '♛' + TXT, bR: '♜' + TXT, bB: '♝' + TXT, bN: '♞' + TXT, bP: '♟' + TXT
  };
  const STORAGE_KEY = 'chessy-game-v1';
  const PIECE_NAMES = { P: 'pawn', N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };

  function difficultyLabel() {
    return ChessyLevelPresets.forClock(settings.difficulty, null, 0, settings.adaptiveStep).label;
  }

  const MODE_LABELS = {
    pvp: 'Two players', 'ai-b': 'White vs computer', 'ai-w': 'Black vs computer'
  };
  const TC_LABELS = { '300+3': '5+3', '900+10': '15+10', '1800+20': '30+20' };

  const boardEl = document.getElementById('board');
  const statusEl = document.getElementById('status');
  const moveListEl = document.getElementById('moveList');
  const setupSummaryEl = document.getElementById('setupSummary');
  const newGameDialog = document.getElementById('newGameDialog');
  const newGameWarningEl = document.getElementById('newGameWarning');
  const newGameStatusEl = document.getElementById('newGameStatus');
  const newGameStartEl = document.getElementById('newGameStart');
  const newGameDiscardEl = document.getElementById('newGameDiscard');
  const newGameCancelEl = document.getElementById('newGameCancel');
  const clocksEl = document.getElementById('clocks');
  const clockWhiteEl = document.getElementById('clockWhite');
  const clockBlackEl = document.getElementById('clockBlack');
  const replayClockSnapshotEl = document.getElementById('replayClockSnapshot');
  const replayClockLabelEl = document.getElementById('replayClockLabel');
  const replayClockWhiteEl = document.getElementById('replayClockWhite');
  const replayClockBlackEl = document.getElementById('replayClockBlack');
  const capturedByWhiteEl = document.getElementById('capturedByWhite');
  const capturedByBlackEl = document.getElementById('capturedByBlack');
  const promotionDialog = document.getElementById('promotionDialog');
  const promotionChoices = document.getElementById('promotionChoices');
  const offerDrawEl = document.getElementById('offerDraw');
  const resignEl = document.getElementById('resign');
  const endGameDialog = document.getElementById('endGameDialog');
  const endGameTitleEl = document.getElementById('endGameTitle');
  const endGameDetailEl = document.getElementById('endGameDetail');
  const endGameConfirmEl = document.getElementById('endGameConfirm');
  const endGameCancelEl = document.getElementById('endGameCancel');
  const gameOverDialog = document.getElementById('gameOverDialog');
  const undoEl = document.getElementById('undo');
  const replayStartEl = document.getElementById('replayStart');
  const replayBackEl = document.getElementById('replayBack');
  const replayFwdEl = document.getElementById('replayFwd');
  const replayLiveEl = document.getElementById('replayLive');
  const aiErrorEl = document.getElementById('aiError');
  const aiRetryEl = document.getElementById('aiRetry');

  let state = Chess.newGameState();
  let selected = null;        // selected square index
  let promotionPending = null; // owns one picker for one exact live position
  let flipped = false;
  let aiThinking = false;
  // Rules-independent endings are semantic and validated, never an arbitrary
  // persisted result string. fullStatus() derives their score and archive
  // reason while Chess.gameStatus() remains a rules-only boundary.
  let manualEnding = null;    // {kind:'resignation',color:'w|b'} | {kind:'draw-agreement'}
  let endAttempt = null;      // owns a paused resign/draw confirmation
  let archiveRetractionActive = false;
  // Owns the frozen live game while a New Game request is release-gated,
  // committing its incomplete checkpoint, or awaiting a failure decision.
  // Object identity, not just gameId, prevents a stale attempt from resuming
  // a newer attempt for the same game.
  let checkpointAttempt = null;
  let squares = [];           // 64 DOM cells, index = board index

  // Game settings are chosen in the New Game dialog and fixed for the game's
  // lifetime — the dialog's radio groups are just an edit buffer, so opening
  // and cancelling it never affects the running game.
  const firstAdaptiveStep = window.ChessyAdaptive ? ChessyAdaptive.START : 4;
  const settings = { mode: 'ai-b', difficulty: '2', adaptiveStep: undefined, timeControl: 'none' };

  function getChoice(name) {
    const el = newGameDialog.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : null;
  }

  function setChoice(name, value) {
    const el = newGameDialog.querySelector('input[name="' + name + '"][value="' + value + '"]');
    if (el) el.checked = true;
  }
  const TIME_CONTROLS = { none: true, '300+3': true, '900+10': true, '1800+20': true };
  function releaseToken(value) {
    return typeof value === 'string' && value.length <= 32 &&
      value.trim() === value && /^r\d+$/.test(value)
      ? value : null;
  }
  function currentRelease() {
    return releaseToken(window.CHESSY_RELEASE);
  }

  // ---- Chess clocks (Fischer increment) ----
  // clocks.wMs/bMs hold the remaining time as of the LAST completed move;
  // the running side's display subtracts the time since turnStartedAt. Each
  // move records {thinkMs, wMs, bMs} on its history entry, so think times
  // survive undo/restore and feed the PGN %clk log.
  const clocks = { wMs: null, bMs: null };   // null = untimed game
  let turnStartedAt = null;
  let timeForfeit = null;                    // color that overstepped, or null
  let clockTicker = null;

  function tcParts() {
    if (settings.timeControl === 'none') return null;
    const p = settings.timeControl.split('+');
    return { baseMs: Number(p[0]) * 1000, incMs: Number(p[1]) * 1000 };
  }

  function resetClocks() {
    const tc = tcParts();
    clocks.wMs = tc ? tc.baseMs : null;
    clocks.bMs = tc ? tc.baseMs : null;
    timeForfeit = null;
    turnStartedAt = Date.now();
    if (clockTicker) { clearInterval(clockTicker); clockTicker = null; }
    if (tc) clockTicker = setInterval(tickClock, 200);
  }

  // Record think time and remaining clocks on the entry for the move that
  // was just played (state has already advanced, so the mover is the side
  // NOT to move now). Callers admit the move before changing the board and
  // pass that same instant here: applying the move must not charge a later
  // clock reading or turn an on-time move into a flag.
  function punchClock(now) {
    if (clocks.wMs === null) return;
    const mover = state.turn === 'w' ? 'b' : 'w';
    const key = mover + 'Ms';
    const elapsed = Math.max(0, now - turnStartedAt);
    turnStartedAt = now;
    if (elapsed >= clocks[key]) {
      forfeit(mover); // zeroes the clock; caller's render/status flow shows it
    } else {
      clocks[key] = clocks[key] - elapsed + tcParts().incMs;
    }
    state.history[state.history.length - 1].clock =
      { thinkMs: elapsed, wMs: clocks.wMs, bMs: clocks.bMs };
  }

  // A flag falls: the opponent wins if any legal sequence from the FULL
  // current position could let them checkmate (a helpmate suffices — the
  // flagger's own pieces may block escape squares, so they must NOT be
  // removed before testing); otherwise the game is drawn (FIDE 6.9).
  // forfeit() only sets the state; flag() also presents the game end.
  function forfeit(color) {
    const winner = color === 'w' ? 'b' : 'w';
    timeForfeit = { color: color, draw: !Chess.canMate(state.board, winner) };
    clocks[color === 'w' ? 'wMs' : 'bMs'] = 0;
    if (aiThinking) cancelAi();
  }

  function flag(color) {
    forfeit(color);
    selected = null;
    render();
    showGameOver(fullStatus());
  }

  function tickClock() {
    if (clocks.wMs === null || turnStartedAt === null ||
        fullStatus().over) return;
    const remaining = liveRemaining(state.turn);
    if (remaining <= 0) flag(state.turn);
    else if (isViewing() && remaining <= 20000) setViewPly(null);
    else renderClocks();
  }

  function liveRemaining(color, now) {
    const stored = color === 'w' ? clocks.wMs : clocks.bMs;
    if (stored === null) return null;
    if (turnStartedAt === null || fullStatus().over || color !== state.turn) return stored;
    return stored - Math.max(0, (now === undefined ? Date.now() : now) - turnStartedAt);
  }

  function manualEndingStatus(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const keys = Object.keys(value).sort().join(',');
    if (value.kind === 'resignation' &&
        keys === 'color,kind' && (value.color === 'w' || value.color === 'b')) {
      return {
        over: true,
        result: value.color === 'w' ? '0-1' : '1-0',
        reason: 'resignation'
      };
    }
    if (value.kind === 'draw-agreement' && keys === 'kind') {
      return { over: true, result: '1/2-1/2', reason: 'draw agreement' };
    }
    return null;
  }

  // Game status including app-level time forfeit (the rules engine itself
  // knows nothing about clocks or player-agreed endings).
  function fullStatus() {
    if (timeForfeit) {
      return {
        over: true,
        result: timeForfeit.draw ? '1/2-1/2' : (timeForfeit.color === 'w' ? '0-1' : '1-0'),
        reason: timeForfeit.draw ? 'time forfeit (no mating material)' : 'time forfeit'
      };
    }
    const manual = manualEndingStatus(manualEnding);
    if (manual) return manual;
    return Chess.gameStatus(state);
  }

  // Replay: number of plies currently shown (0 = start position), or null
  // for the live game. Purely a view — the live game state is untouched, so
  // browsing is always safe, even while the AI is thinking.
  let viewPly = null;

  function isViewing() { return viewPly !== null && viewPly < state.history.length; }

  function setViewPly(k) {
    cancelPromotion();
    viewPly = (k === null || k >= state.history.length) ? null : Math.max(0, k);
    selected = null;
    render();
  }

  // Play search is Rust/WASM-only and worker-only. A failed worker is
  // terminated and the exact unchanged position is tried once in a fresh
  // worker. A second failure stops visibly; it never substitutes a JavaScript
  // move or blocks the UI with a main-thread search.
  const MAX_AI_ATTEMPTS = 2;
  let aiRequestId = 0;        // stale replies (after new game/undo/mode change) are dropped
  let aiPending = null;       // config/provenance for the in-flight search
  let aiWatchdog = null;      // guards against an alive-but-SILENT worker (see maybeAiMove)
  let aiFailure = null;       // final recoverable failure; board is unchanged
  let aiFailurePausedClock = false;

  function createAiWorker() {
    if (typeof Worker === 'undefined') return null;
    try {
      // The worker joins the page's release unit: its URL carries the
      // page's release token, and it forwards the token to importScripts, so
      // a page never runs a worker (or engine) from another release.
      const w = new Worker('assets/ai-worker.js' +
        (window.CHESSY_RELEASE ? '?r=' + window.CHESSY_RELEASE : ''));
      w.onmessage = function (e) {
        const data = e.data;
        if (aiWorker !== w || !aiPending || !data ||
            data.id !== aiPending.id || !aiThinking) return;
        if (data.error) {
          recoverAiSearch(w, data.error);
          return;
        }
        applyAiMove(e.data.move, e.data);
      };
      w.onerror = function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (aiWorker === w && aiThinking) recoverAiSearch(w, 'worker-error');
        else if (aiWorker === w) {
          try { w.terminate(); } catch (e) { /* already dead */ }
          aiWorker = null;
        }
      };
      return w;
    } catch (e) { return null; }
  }
  let aiWorker = null;

  function cancelAi() {
    // Actually stop an abandoned search — a terminated slow search would
    // otherwise keep burning CPU and delay the next request.
    if (aiThinking && aiWorker) {
      try { aiWorker.terminate(); } catch (e) { /* already dead */ }
      aiWorker = null;
    }
    clearTimeout(aiWatchdog);
    aiRequestId++;
    aiThinking = false;
    aiPending = null;
  }

  function setAiFailure(reason) {
    aiFailure = reason || 'worker-error';
    // Do not let an infrastructure error silently consume the rest of a
    // timed game's clock while the user decides between Retry and New game.
    if (clocks.wMs !== null && turnStartedAt !== null && !fullStatus().over) {
      const color = state.turn;
      const remaining = liveRemaining(color);
      if (remaining > 0) {
        clocks[color + 'Ms'] = remaining;
        turnStartedAt = null;
        if (clockTicker) { clearInterval(clockTicker); clockTicker = null; }
        aiFailurePausedClock = true;
      }
    }
    aiErrorEl.hidden = false;
  }

  function clearAiFailure(resumeClock) {
    aiFailure = null;
    aiErrorEl.hidden = true;
    if (aiFailurePausedClock && resumeClock && clocks.wMs !== null &&
        !fullStatus().over) {
      turnStartedAt = Date.now();
      if (!clockTicker) clockTicker = setInterval(tickClock, 200);
    }
    aiFailurePausedClock = false;
  }

  // ---- Setup board DOM (8 rows × 8 cells, order = board index a8..h1) ----
  // ARIA grid pattern: the board is a role=grid of role=row/role=gridcell
  // with a single roving tab stop — Tab enters the board once, arrow keys
  // move within it (see the board keydown handler). Row wrappers use
  // display:contents so the squares stay direct CSS-grid items.
  let focusSquare = 52; // e2 — a natural first piece for White

  function buildBoard() {
    boardEl.innerHTML = '';
    squares = [];
    for (let r = 0; r < 8; r++) {
      const row = document.createElement('div');
      row.className = 'board-row';
      row.setAttribute('role', 'row');
      for (let c = 0; c < 8; c++) {
        const i = r * 8 + c;
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'square ' + ((r + c) % 2 === 0 ? 'light' : 'dark');
        cell.dataset.index = i;
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-label', Chess.sqName(i));
        cell.tabIndex = i === focusSquare ? 0 : -1;
        cell.addEventListener('click', function () { onSquareClick(i); });
        // Coordinate labels on the edge squares.
        if (c === 0) {
          const rank = document.createElement('span');
          rank.className = 'coord rank';
          rank.textContent = 8 - r;
          cell.appendChild(rank);
        }
        if (r === 7) {
          const file = document.createElement('span');
          file.className = 'coord file';
          file.textContent = 'abcdefgh'[c];
          cell.appendChild(file);
        }
        const glyph = document.createElement('span');
        glyph.className = 'piece';
        cell.appendChild(glyph);
        row.appendChild(cell);
        squares.push(cell);
      }
      boardEl.appendChild(row);
    }
  }

  function setFocusSquare(i, focus) {
    squares[focusSquare].tabIndex = -1;
    focusSquare = i;
    squares[i].tabIndex = 0;
    if (focus) squares[i].focus();
  }

  function humanColors() {
    switch (settings.mode) {
      case 'ai-b': return ['w'];       // human plays White, AI plays Black
      case 'ai-w': return ['b'];
      default: return ['w', 'b'];
    }
  }

  function aiColor() {
    if (settings.mode === 'ai-b') return 'b';
    if (settings.mode === 'ai-w') return 'w';
    return null;
  }

  function render() {
    const status = fullStatus();
    const viewing = isViewing();
    // The displayed position: a historical one while browsing, else live
    // (history[k].fen is the position BEFORE move k = after k plies).
    const vs = viewing ? Chess.parseFen(state.history[viewPly].fen) : state;
    const shown = viewing ? viewPly : state.history.length;
    const lastMove = shown > 0 ? state.history[shown - 1].move : null;
    const legal = !viewing && selected !== null ? Chess.legalMovesFrom(state, selected) : [];
    const inChk = viewing ? Chess.inCheck(vs, vs.turn)
                          : (status.check || status.reason === 'checkmate');
    const kingInCheck = inChk ? vs.board.indexOf(vs.turn + 'K') : -1;

    for (let i = 0; i < 64; i++) {
      const cell = squares[i];
      const p = vs.board[i];
      cell.querySelector('.piece').textContent = p ? GLYPHS[p] : '';
      cell.classList.toggle('white-piece', !!p && p[0] === 'w');
      cell.classList.toggle('black-piece', !!p && p[0] === 'b');
      cell.classList.toggle('selected', !viewing && i === selected);
      cell.classList.toggle('last-move',
        !!lastMove && (i === lastMove.from || i === lastMove.to));
      cell.classList.toggle('check', i === kingInCheck);
      // A capture is a property of the MOVE, not of the destination square:
      // en-passant captures land on an empty square and used to be shown
      // (and announced) as quiet moves.
      const target = legal.find(function (m) { return m.to === i; });
      cell.classList.toggle('hint', !!target && !target.captured);
      cell.classList.toggle('hint-capture', !!target && !!target.captured);

      // Announce square, piece, and interaction state to assistive tech.
      let label = Chess.sqName(i);
      label += p ? ', ' + (p[0] === 'w' ? 'white' : 'black') + ' ' + PIECE_NAMES[p[1]] : ', empty';
      if (!viewing && i === selected) label += ', selected';
      if (target) label += target.captured ? ', capture available' : ', legal move';
      if (i === kingInCheck) label += ', in check';
      if (lastMove && (i === lastMove.from || i === lastMove.to)) label += ', last move';
      cell.setAttribute('aria-label', label);
      cell.setAttribute('aria-selected', (!viewing && i === selected) ? 'true' : 'false');
    }
    boardEl.classList.toggle('flipped', flipped);

    const n = state.history.length;
    replayStartEl.disabled = shown === 0;
    replayBackEl.disabled = shown === 0;
    replayFwdEl.disabled = shown >= n;
    replayLiveEl.disabled = !viewing;
    undoEl.disabled = archiveRetractionActive;
    // Ending a historical position would be ambiguous: these controls always
    // apply to the live game. They remain available while Chessy is thinking
    // so a player can resign or propose a draw without waiting for the worker.
    const endingDisabled = status.over || viewing || !!checkpointAttempt ||
      !!endAttempt || archiveRetractionActive;
    offerDrawEl.disabled = endingDisabled;
    resignEl.disabled = endingDisabled;

    setupSummaryEl.textContent = MODE_LABELS[settings.mode] +
      (aiColor() ? ' · ' + difficultyLabel() : '') +
      (TC_LABELS[settings.timeControl] ? ' · ' + TC_LABELS[settings.timeControl] : '');

    renderStatus(status);
    renderClocks();
    renderMoves();
    renderCaptured();
    return save();
  }

  function fmtClock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  // While the user is in a coach view (Review), a running timed game's
  // clocks keep ticking invisibly and can flag — surface them as a
  // persistent banner that returns to Play (#34). Untimed games need no
  // banner: nothing in Play can end without the player acting there.
  const liveNoteEl = document.getElementById('liveGameNote');
  let lastLiveRunning = null;

  function updateLiveNote() {
    const inPlay = !document.body.dataset.view || document.body.dataset.view === 'play';
    const running = clocks.wMs !== null && turnStartedAt !== null &&
      !fullStatus().over;
    liveNoteEl.dataset.active = running ? 'true' : 'false';
    if (inPlay || !running) {
      liveNoteEl.hidden = true;
    } else {
      liveNoteEl.hidden = false;
      liveNoteEl.textContent = '⏱ Timed game running — White ' + fmtClock(liveRemaining('w')) +
        ' · Black ' + fmtClock(liveRemaining('b')) + ' — return to Play';
    }
    if (running !== lastLiveRunning) {
      lastLiveRunning = running;
      document.dispatchEvent(new CustomEvent('chessy:livegamechange', {
        detail: { active: running }
      }));
    }
  }

  // Moved-on generation: bumped on every view change AND on Undo (a
  // same-game mutation — it voids the very ending a queued handoff would
  // open), so work parked behind a slow asynchronous settle (the
  // game-over Review handoff) can tell whether the user moved on in the
  // meantime. New game/Rematch are covered by the game id changing.
  let movedOnSeq = 0;
  document.addEventListener('chessy:viewchange', function () { movedOnSeq++; });

  liveNoteEl.addEventListener('click', function () {
    if (window.CoachReview) CoachReview.showView('play');
    // Returning to Play hides this (focused) banner via updateLiveNote:
    // hand focus to the board's roving tab stop instead of leaving it on
    // a hidden element (keyboard users would drop to the document body).
    setFocusSquare(focusSquare, true);
  });
  document.addEventListener('chessy:viewchange', updateLiveNote);

  // The ticker calls this alone (not render()) so the 5 Hz tick never
  // rebuilds the move list or rewrites localStorage.
  function renderClocks() {
    updateLiveNote();
    const timed = clocks.wMs !== null;
    clocksEl.hidden = !timed;
    replayClockSnapshotEl.hidden = !timed || !isViewing();
    if (!timed) return;

    // The primary clocks always belong to the live game. Replacing them with
    // a historical snapshot while browsing made a running clock invisible,
    // including its active-side and low-time warnings (#34).
    const w = liveRemaining('w');
    const b = liveRemaining('b');
    const running = turnStartedAt !== null && !fullStatus().over;
    clockWhiteEl.querySelector('b').textContent = fmtClock(w);
    clockBlackEl.querySelector('b').textContent = fmtClock(b);
    clockWhiteEl.classList.toggle('active', running && state.turn === 'w');
    clockBlackEl.classList.toggle('active', running && state.turn === 'b');
    clockWhiteEl.classList.toggle('low', w < 20000);
    clockBlackEl.classList.toggle('low', b < 20000);

    // Historical clocks remain useful evidence, but are explicitly secondary
    // and labelled so they cannot be mistaken for the ticking game clocks.
    if (isViewing()) {
      const snap = viewPly > 0 ? state.history[viewPly - 1].clock : null;
      const base = tcParts().baseMs;
      const moveLabel = viewPly === 0 ? 'at the start position'
        : 'after ' + (Math.floor((viewPly - 1) / 2) + 1) +
          ((viewPly - 1) % 2 === 0 ? '. ' : '… ') +
          state.history[viewPly - 1].san;
      replayClockLabelEl.textContent = 'Replay clocks ' + moveLabel;
      replayClockWhiteEl.textContent = fmtClock(snap ? snap.wMs : base);
      replayClockBlackEl.textContent = fmtClock(snap ? snap.bMs : base);
    }
  }

  function renderStatus(status) {
    if (isViewing()) {
      const label = viewPly === 0 ? 'start position'
        : (Math.floor((viewPly - 1) / 2) + 1) + ((viewPly - 1) % 2 === 0 ? '. ' : '… ') +
          state.history[viewPly - 1].san;
      statusEl.textContent = 'Reviewing ' + label + ' (' + viewPly + '/' + state.history.length + ')';
      return;
    }
    if (status.over) {
      const winner = status.result === '1-0' ? 'White wins' :
                     status.result === '0-1' ? 'Black wins' : 'Draw';
      statusEl.textContent = winner + ' — ' + status.reason + ' (' + status.result + ')';
    } else {
      const side = state.turn === 'w' ? 'White' : 'Black';
      let text = side + ' to move';
      if (aiThinking) text = 'Computer is thinking…';
      else if (aiFailure && state.turn === aiColor()) {
        text = 'Computer engine unavailable — position unchanged';
      }
      else if (status.check) text = side + ' is in check!';
      statusEl.textContent = text;
    }
  }

  function renderMoves() {
    // textContent only — history is restored from origin-shared localStorage,
    // so it must never be interpreted as HTML.
    moveListEl.innerHTML = '';
    const shown = isViewing() ? viewPly : state.history.length;
    for (let i = 0; i < state.history.length; i += 2) {
      const li = document.createElement('li');
      for (const j of [i, i + 1]) {
        const entry = state.history[j];
        if (!entry) { li.appendChild(document.createElement('span')); continue; }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ply' + (j === shown - 1 ? ' current' : '');
        btn.textContent = entry.san;
        btn.addEventListener('click', function () { setViewPly(j + 1); });
        li.appendChild(btn);
      }
      moveListEl.appendChild(li);
    }
    // Scroll only WITHIN the move list — scrollIntoView would also scroll
    // every ancestor including the page, yanking the board off-screen on
    // phones after every move.
    const current = moveListEl.querySelector('.current');
    if (current) {
      const top = current.offsetTop, bottom = top + current.offsetHeight;
      if (top < moveListEl.scrollTop) moveListEl.scrollTop = top;
      else if (bottom > moveListEl.scrollTop + moveListEl.clientHeight) {
        moveListEl.scrollTop = bottom - moveListEl.clientHeight;
      }
    } else {
      moveListEl.scrollTop = moveListEl.scrollHeight;
    }
  }

  function renderCaptured() {
    const byWhite = [], byBlack = [];
    const upto = isViewing() ? viewPly : state.history.length;
    for (let i = 0; i < upto; i++) {
      const cap = state.history[i].move.captured;
      if (!cap) continue;
      (cap[0] === 'b' ? byWhite : byBlack).push(GLYPHS[cap]);
    }
    capturedByWhiteEl.textContent = byWhite.join(' ');
    capturedByBlackEl.textContent = byBlack.join(' ');
  }

  // ---- Interaction ----
  // Arrow-key navigation within the board (WAI grid pattern): the roving tab
  // stop follows the focused square, directions match the VISUAL board (so
  // they invert when flipped), Home/End jump to the row edges. Handled keys
  // stop propagating so the document-level replay bindings don't also fire.
  boardEl.addEventListener('keydown', function (e) {
    const t = e.target;
    if (!t || !t.dataset || t.dataset.index === undefined) return;
    const i = Number(t.dataset.index);
    let r = Math.floor(i / 8), c = i % 8;
    const dir = flipped ? -1 : 1;
    if (e.key === 'ArrowUp') r -= dir;
    else if (e.key === 'ArrowDown') r += dir;
    else if (e.key === 'ArrowLeft') c -= dir;
    else if (e.key === 'ArrowRight') c += dir;
    else if (e.key === 'Home') c = flipped ? 7 : 0;
    else if (e.key === 'End') c = flipped ? 0 : 7;
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (r >= 0 && r < 8 && c >= 0 && c < 8) setFocusSquare(r * 8 + c, true);
  });

  function onSquareClick(i) {
    setFocusSquare(i); // keep the roving tab stop on the last-touched square
    // While reviewing, a board tap returns to the live position.
    if (isViewing()) { setViewPly(null); return; }
    if (archiveRetractionActive || aiThinking || fullStatus().over) return;
    if (!humanColors().includes(state.turn)) return;

    const p = state.board[i];
    if (selected === null) {
      if (p && p[0] === state.turn) { selected = i; render(); }
      return;
    }
    if (i === selected) { selected = null; render(); return; }
    if (p && p[0] === state.turn) { selected = i; render(); return; }

    const candidates = Chess.legalMovesFrom(state, selected).filter(function (m) { return m.to === i; });
    if (candidates.length === 0) { selected = null; render(); return; }

    if (candidates[0].promotion) {
      choosePromotion(state.turn, function (type) {
        const move = candidates.find(function (m) { return m.promotion === type; });
        commitMove(move);
      });
    } else {
      commitMove(candidates[0]);
    }
  }

  function cancelPromotion() {
    promotionPending = null;
    if (promotionDialog.open) promotionDialog.close();
  }

  function choosePromotion(color, cb) {
    const pending = { gameId: gameId, state: state };
    promotionPending = pending;
    promotionChoices.innerHTML = '';
    ['Q', 'R', 'B', 'N'].forEach(function (type) {
      const btn = document.createElement('button');
      btn.className = 'promo-btn ' + (color === 'w' ? 'white' : 'black');
      btn.textContent = GLYPHS[color + type];
      // The glyph is the filled (visually "black") codepoint for both colors
      // and colored via CSS, so a screen reader would announce the wrong
      // piece color — name the action explicitly instead.
      btn.setAttribute('aria-label', 'Promote to ' + PIECE_NAMES[type]);
      btn.addEventListener('click', function () {
        // The clock keeps running while this modal is open. A flag, Undo,
        // replay, or New Game can retire it before a queued click arrives;
        // an old button must neither move a piece nor close a newer picker.
        if (promotionPending !== pending) return;
        if (!promotionDialog.open || gameId !== pending.gameId ||
            state !== pending.state || fullStatus().over || aiThinking ||
            archiveRetractionActive || checkpointAttempt || endAttempt ||
            isViewing()) {
          cancelPromotion();
          return;
        }
        const remaining = liveRemaining(state.turn);
        cancelPromotion();
        // Check before committing: the next 200 ms ticker may not have
        // observed the flag yet. An expired choice must not alter the board,
        // win an increment, or change the archived terminal position.
        if (remaining !== null && remaining <= 0) {
          flag(state.turn);
          return;
        }
        cb(type);
      });
      promotionChoices.appendChild(btn);
    });
    promotionDialog.showModal();
  }

  promotionDialog.addEventListener('cancel', function () {
    promotionPending = null;
    selected = null;
    render();
  });

  function commitMove(move) {
    const moveTime = Date.now();
    const remaining = liveRemaining(state.turn, moveTime);
    if (remaining !== null && remaining <= 0) {
      flag(state.turn);
      return;
    }
    state = Chess.playMove(state, move);
    punchClock(moveTime);
    selected = null;
    viewPly = null;
    render();
    const status = fullStatus();
    if (status.over) { showGameOver(status); return; }
    maybeAiMove();
  }

  // Every level uses the same quiescent Rust/WASM engine. Adaptive's
  // budget step was chosen at game creation and is frozen until the next game.
  // Timed games reserve clock for move delivery and an identical-request retry.
  function aiConfig(remaining) {
    const tc = tcParts();
    return ChessyLevelPresets.forClock(settings.difficulty,
      remaining, tc ? tc.incMs : 0, settings.adaptiveStep);
  }

  function openingSeed(fen) {
    if (state.history.length >= 12) return null;
    // A fresh game UUID supplies variety; the exact position makes retries,
    // Undo and reload reproducible without adding a new save format. Keep
    // the signed 32-bit telemetry representation used by older saved games;
    // dispatch converts the same bits to the WASM API's unsigned seed.
    const identity = gameId + '\n' + fen;
    let seed = 2166136261;
    for (let i = 0; i < identity.length; i++) {
      seed = Math.imul(seed ^ identity.charCodeAt(i), 16777619);
    }
    return seed | 0;
  }

  function maybeAiMove() {
    if (archiveRetractionActive || checkpointAttempt ||
        state.turn !== aiColor() || fullStatus().over) return;
    clearAiFailure(true);
    aiThinking = true;
    // Read the clock once: a second read could cross zero and hand the
    // budget a negative remainder after this check passed.
    const remaining = liveRemaining(state.turn);
    if (remaining !== null && remaining <= 0) { flag(state.turn); return; }
    const cfg = aiConfig(remaining);
    const fen = Chess.toFen(state);
    const seed = openingSeed(fen);
    aiPending = {
      id: ++aiRequestId,
      fen: fen,
      attempts: 0,
      depth: cfg.maxDepth,
      quiesce: cfg.quiesce,
      timeMs: cfg.timeMs,
      nodeLimit: cfg.nodeLimit,
      seed: seed,
      randomize: seed !== null,
      release: currentRelease(),
      started: Date.now()
    };
    render();
    dispatchAiAttempt();
  }

  function dispatchAiAttempt() {
    const pending = aiPending;
    if (!pending || !aiThinking || pending.id !== aiRequestId) return;
    if (pending.attempts >= MAX_AI_ATTEMPTS) {
      finishAiFailure('worker-error');
      return;
    }
    pending.attempts++;

    // Reuse a healthy worker after a successful move. Every failed attempt is
    // terminated by recoverAiSearch(), so attempt two is necessarily fresh.
    if (!aiWorker) aiWorker = createAiWorker();
    const worker = aiWorker;
    if (!worker) {
      // Constructor/Worker support failures use the same bounded policy.
      setTimeout(function () {
        if (aiPending !== pending || pending.id !== aiRequestId || !aiThinking) return;
        recoverAiSearch(null, 'worker-error');
      }, 0);
      return;
    }

    clearTimeout(aiWatchdog);
    aiWatchdog = setTimeout(function () {
      if (aiWorker !== worker || aiPending !== pending || !aiThinking) return;
      recoverAiSearch(worker, 'watchdog');
    }, pending.timeMs + 3000);

    try {
      worker.postMessage({
        id: pending.id,
        fen: pending.fen,
        maxDepth: pending.depth,
        timeMs: pending.timeMs,
        nodeLimit: pending.nodeLimit,
        quiesce: pending.quiesce,
        rootSeed: pending.randomize ? pending.seed >>> 0 : null,
        positions: state.positions,
        wasmUrl: 'chessy-ai-fast.wasm' +
          (window.CHESSY_RELEASE ? '?r=' + window.CHESSY_RELEASE : '')
      });
    } catch (e) {
      recoverAiSearch(worker, 'worker-error');
    }
  }

  function recoverAiSearch(worker, reason) {
    if (!aiPending || !aiThinking) return;
    if (worker && aiWorker !== worker) return;
    clearTimeout(aiWatchdog);
    if (aiWorker) {
      try { aiWorker.terminate(); } catch (e) { /* already dead */ }
      aiWorker = null;
    }
    if (aiPending.attempts < MAX_AI_ATTEMPTS) {
      // Yield so a loud failure cannot recurse through two constructors in one
      // stack and so the thinking/error status remains paintable.
      const pending = aiPending;
      setTimeout(function () {
        if (aiPending !== pending || pending.id !== aiRequestId || !aiThinking) return;
        dispatchAiAttempt();
      }, 0);
      return;
    }
    finishAiFailure(reason);
  }

  function finishAiFailure(reason) {
    clearTimeout(aiWatchdog);
    if (aiWorker) {
      try { aiWorker.terminate(); } catch (e) { /* already dead */ }
      aiWorker = null;
    }
    aiRequestId++;
    aiThinking = false;
    aiPending = null;
    setAiFailure(reason);
    render();
  }

  function applyAiMove(move, result) {
    if (!aiPending || !aiThinking || !result || result.engine !== 'wasm') {
      recoverAiSearch(aiWorker, 'wasm-search-error');
      return;
    }
    // Re-resolve against this state's legal moves (the worker's move object
    // came from a FEN round-trip; also guards against any state drift).
    const local = move && Chess.legalMoves(state).find(function (m) {
      return m.from === move.from && m.to === move.to && m.promotion === move.promotion;
    });
    if (!local || Chess.toFen(state) !== aiPending.fen) {
      recoverAiSearch(aiWorker, 'wasm-search-error');
      return;
    }
    const moveTime = Date.now();
    const remaining = liveRemaining(state.turn, moveTime);
    if (remaining !== null && remaining <= 0) {
      flag(state.turn);
      return;
    }
    clearTimeout(aiWatchdog);
    aiThinking = false;
    viewPly = null;
    state = Chess.playMove(state, local);
    punchClock(moveTime);
    if (aiPending) {
      const totalMs = Date.now() - aiPending.started;
      // Record enough evidence to reproduce or explain a Master incident.
      // Total elapsed time includes a failed first worker when the fresh-worker
      // retry produced the accepted move.
      state.history[state.history.length - 1].ai = ChessyAiTelemetry.sanitizeTelemetry({
        release: aiPending.release,
        // `depth` is the deepest COMPLETED iteration. Zero is meaningful.
        depth: result.depth != null ? result.depth : 0,
        attemptedDepth: result.attemptedDepth,
        maxDepth: aiPending.depth,
        quiesce: aiPending.quiesce,
        timeMs: aiPending.timeMs,
        nodeLimit: aiPending.nodeLimit,
        seed: aiPending.seed,
        randomize: aiPending.randomize,
        ms: totalMs,
        elapsedMs: totalMs,
        searchMs: result.elapsedMs,
        nodes: result.nodes,
        qnodes: result.qnodes,
        cutoffs: result.cutoffs,
        researches: result.researches,
        score: result.score,
        // The WASM ABI score is always from White's point of view (mate is
        // encoded in that same scalar); record the contract at the caller too.
        scorePov: 'white',
        pvUci: result.pvUci,
        rootOrderUci: result.rootOrderUci,
        pvSource: result.pvSource,
        stopReason: result.stopReason,
        ttSaturated: result.ttSaturated === true,
        source: 'worker',
        fallbackReason: null,
        engine: 'wasm',
        engineFallback: null
      });
      aiPending = null;
    }
    render();
    const status = fullStatus();
    if (status.over) showGameOver(status);
  }

  function showGameOver(status) {
    cancelPromotion();
    const title = status.result === '1-0' ? 'White wins!' :
                  status.result === '0-1' ? 'Black wins!' : 'Draw';
    document.getElementById('gameOverTitle').textContent = title;
    document.getElementById('gameOverDetail').textContent =
      'By ' + status.reason + ' · ' + status.result;
    // Stamp (and persist) the completion time on the FIRST presentation:
    // a re-shown ending keeps it, and a later boot's reconcile archives
    // under this time, not the restart time.
    if (!gameEndedAt) { gameEndedAt = Date.now(); save(); }
    // Open the dialog BEFORE the archive attempt: a SYNCHRONOUS failure
    // (missing archive module) must land in the now-open dialog's note,
    // not be routed behind it.
    gameOverDialog.showModal();
    archiveCurrentGame(status);
  }

  // Finished games feed the coaching archive (assets/archive.js) — keyed on
  // this game's UUID, so re-offering the same ending is an idempotent
  // overwrite. A FAILED write is surfaced in the game-over dialog: an
  // archive that silently drops games would corrupt every later statistic.
  const archiveNoteEl = document.getElementById('archiveNote');
  const archiveBootNoteEl = document.getElementById('archiveBootNote');

  // The page-level note is sticky ("this game could not be archived") but
  // OWNED: it remembers which game the latest-shown failure blames ('*'
  // when no single game is attributable — a missing module, a multi-game
  // drain failure). A later SUCCESSFUL write for the owning game clears
  // the note — the record it warned about now exists — while a '*' owner
  // keeps it sticky for the session.
  let bootNoteOwner = null;

  function showArchiveFailure(noteEl, ownerId) {
    // The dialog may have CLOSED while the write was in flight (Close/
    // Rematch clicked, or a slow first open): report where the user can
    // still see it.
    const el = (noteEl === archiveNoteEl && !gameOverDialog.open)
      ? archiveBootNoteEl : noteEl;
    if (el === archiveBootNoteEl) bootNoteOwner = ownerId || '*';
    el.hidden = false;
    el.textContent = 'This game could not be archived (storage unavailable).';
  }

  function showArchiveRetractionFailure(ownerId) {
    bootNoteOwner = ownerId || '*';
    archiveBootNoteEl.hidden = false;
    archiveBootNoteEl.textContent =
      "This game's withdrawn result could not be removed (storage unavailable).";
  }

  function showMalformedRetractionFailure(ownerId) {
    bootNoteOwner = ownerId || '*';
    archiveBootNoteEl.hidden = false;
    archiveBootNoteEl.textContent =
      "This game's withdrawn result is hidden because its archive recovery data is damaged.";
  }

  function clearArchiveFailure(ownerId) {
    if (bootNoteOwner !== ownerId) return;
    bootNoteOwner = null;
    archiveBootNoteEl.hidden = true;
  }

  // The CURRENT archive attempt: the game-over "Review game" handoff
  // awaits it, so clicking the button while the write is still in flight
  // opens the record that just landed — or the game list if it failed
  // (it resolves null then).
  let archiveAttempt = Promise.resolve(null);

  function archiveCurrentGame(status) {
    // A missing archive module (e.g. partial cache eviction took store.js
    // or archive.js) is a FAILURE, not silence — the game will not be
    // recorded. (Synchronous, so showGameOver opens the dialog FIRST.)
    if (!window.ChessyArchive) {
      showArchiveFailure(archiveNoteEl, gameId);
      archiveAttempt = Promise.resolve(null);
      return;
    }
    // The dialog's note resets per presentation; the page note clears
    // only through ownership (see clearArchiveFailure).
    archiveNoteEl.hidden = true;
    const idAtCall = gameId;
    const seqAtCall = ++archiveSeq;
    archiveAttempts.set(idAtCall, seqAtCall);
    archiveAttempt = ChessyArchive.record(state, settings, status, idAtCall,
      { endedAt: gameEndedAt, startedRelease: startedRelease })
      .then(function (storedId) {
        // The game's record exists now — withdraw any page-note blame for
        // it. Only as the game's LATEST attempt: a superseded attempt's
        // success says nothing about the revision that replaced it.
        if (archiveAttempts.get(idAtCall) === seqAtCall) clearArchiveFailure(idAtCall);
        return storedId;
      }, function () {
        if (archiveAttempts.get(idAtCall) !== seqAtCall) {
          // A NEWER attempt superseded this one (undo → revised finish
          // re-archived under the SAME game id). That attempt owns the
          // outcome — reporting this stale failure would blame a dialog
          // whose own (revised) record may have committed fine.
          return;
        }
        if (gameId !== idAtCall) {
          // A failure landing after a NEWER game replaced this one must
          // not show inside the newer game's dialog — that would blame
          // the wrong game. Route it to the page note (the record stays
          // parked for boot recovery either way).
          showArchiveFailure(archiveBootNoteEl, idAtCall);
        } else {
          showArchiveFailure(archiveNoteEl, idAtCall);
        }
        return null;
      });
  }

  // ---- Controls ----
  // A fresh UUID on every New game/Rematch: it is the archive record's KEY,
  // so an identical game played twice is two records, while the same ending
  // re-displayed (or replayed after reload + undo) overwrites one record.
  let gameId = null;
  // Release active when this game instance began. Old saves legitimately have
  // null here; never relabel their historical moves with the release that
  // merely happened to restore them. Each new AI move also carries its own
  // release, so a game resumed after an update remains attributable.
  let startedRelease = currentRelease();
  // When the game FIRST ended, persisted with the save: the archive's
  // createdAt must be the completion time even when the write is only
  // reconciled on a much later boot (chronology, not restart time).
  let gameEndedAt = null;
  // Monotonic archive-attempt generation plus, per game id, the seq of
  // that game's LATEST attempt: a settlement (success or failure) may act
  // only while its attempt is still the game's newest — a superseded
  // attempt (undo → revised finish re-archived under the SAME game id)
  // has handed the outcome to its successor. The boot reconcile also
  // consults this map: a live attempt for the restored game supersedes
  // the boot snapshot.
  let archiveSeq = 0;
  const archiveAttempts = new Map(); // gameId → seq of the latest attempt

  function newGameId() {
    return (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }

  // In a computer game only the fixed human side can invoke these controls,
  // including while the worker is searching for the other side. In hot-seat
  // play, the side whose turn it is owns the action.
  function actionColor() {
    return aiColor() ? humanColors()[0] : state.turn;
  }

  function freezeEndClock() {
    const running = clocks.wMs !== null && turnStartedAt !== null &&
      !fullStatus().over;
    if (!running) return { ok: true, running: false };
    const color = state.turn;
    const remaining = liveRemaining(color);
    // A draw/resignation control cannot rescue a side whose flag has already
    // fallen between visible clock ticks.
    if (remaining <= 0) return { ok: false, running: true };
    clocks[color + 'Ms'] = remaining;
    turnStartedAt = null;
    if (clockTicker) { clearInterval(clockTicker); clockTicker = null; }
    return { ok: true, running: true };
  }

  function resumeEndAttempt(attempt) {
    if (!attempt || endAttempt !== attempt) return;
    endAttempt = null;
    if (gameId !== attempt.gameId || state !== attempt.state ||
        fullStatus().over) return;
    if (attempt.clockWasRunning && clocks.wMs !== null &&
        turnStartedAt === null) {
      turnStartedAt = Date.now();
      if (!clockTicker) clockTicker = setInterval(tickClock, 200);
    }
    if (attempt.restartAi) maybeAiMove();
    else render();
  }

  function cancelEndPrompt() {
    const attempt = endAttempt;
    if (!attempt) return;
    endGameDialog.close();
    resumeEndAttempt(attempt);
  }

  function openEndPrompt(kind) {
    if (endAttempt || fullStatus().over || isViewing()) return;
    cancelPromotion();
    const frozen = freezeEndClock();
    if (!frozen.ok) {
      flag(state.turn);
      return;
    }
    const actor = actionColor();
    const restartAi = aiThinking;
    cancelAi();
    endAttempt = {
      kind: kind,
      color: actor,
      gameId: gameId,
      state: state,
      clockWasRunning: frozen.running,
      restartAi: restartAi
    };
    selected = null;
    render(); // persists the exact frozen clock before the modal becomes usable

    const actorName = actor === 'w' ? 'White' : 'Black';
    const otherName = actor === 'w' ? 'Black' : 'White';
    if (kind === 'resignation') {
      const result = actor === 'w' ? '0-1' : '1-0';
      endGameTitleEl.textContent = 'Resign game?';
      endGameDetailEl.textContent =
        'Resign as ' + actorName + '? ' + otherName + ' will win (' + result + ').';
      endGameConfirmEl.textContent = 'Resign';
      endGameConfirmEl.classList.add('danger');
      endGameConfirmEl.classList.remove('primary');
    } else {
      endGameTitleEl.textContent = 'Offer a draw?';
      endGameDetailEl.textContent = aiColor()
        ? 'End this offline game as a draw by agreement?'
        : actorName + ' offers a draw. Record it only if ' + otherName + ' accepts.';
      endGameConfirmEl.textContent = 'Record agreed draw';
      endGameConfirmEl.classList.remove('danger');
      endGameConfirmEl.classList.add('primary');
    }
    endGameDialog.showModal();
    // The safe action gets initial focus so opening the dialog cannot make a
    // stray Enter key resign or score a draw.
    endGameCancelEl.focus();
  }

  function confirmEndPrompt() {
    const attempt = endAttempt;
    if (!attempt || gameId !== attempt.gameId || state !== attempt.state ||
        fullStatus().over) return;
    endAttempt = null;
    endGameDialog.close();
    manualEnding = attempt.kind === 'resignation'
      ? { kind: 'resignation', color: attempt.color }
      : { kind: 'draw-agreement' };
    clearAiFailure(false);
    selected = null;
    viewPly = null;
    render();
    showGameOver(fullStatus());
  }

  function startNewGame() {
    cancelPromotion();
    checkpointAttempt = null;
    endAttempt = null;
    manualEnding = null;
    if (endGameDialog.open) endGameDialog.close();
    gameId = newGameId();
    startedRelease = currentRelease();
    gameEndedAt = null;
    cancelAi();
    clearAiFailure(false);
    state = Chess.newGameState();
    selected = null;
    viewPly = null;
    flipped = settings.mode === 'ai-w'; // playing Black: show Black at bottom
    resetClocks();
    render();
    maybeAiMove();
  }

  // A long-open tab can outlive a deployment without ever becoming visible
  // again (the normal visibility update check therefore never runs). New
  // game and Rematch are safe release boundaries: check sw.js BEFORE they
  // replace the current save. If a newer worker takes control, the runtime
  // gate reloads this coherent-but-old page and returns false; render() has
  // already persisted the existing game, so the fresh page restores it.
  // Missing/failed service workers fail open, preserving fully offline play.
  let freshStartSeq = 0;
  function startOnCurrentRuntime(next, stillRequested, action) {
    const seq = ++freshStartSeq;
    const gate = window.ChessyRuntime;
    let checked;
    try {
      checked = gate && typeof gate.ensureCurrent === 'function'
        ? gate.ensureCurrent() : Promise.resolve(true);
    } catch (e) {
      checked = Promise.resolve(true);
    }
    function current() { return seq === freshStartSeq && stillRequested(); }
    // Failed update discovery still allows starting a local game.
    Promise.resolve(checked).catch(function () { return true; }).then(function (ready) {
      if (!ready || !current()) return;
      if (next.difficulty !== 'adaptive' || next.mode === 'pvp') {
        if (next.difficulty === 'adaptive') next.adaptiveStep = firstAdaptiveStep;
        action(seq);
        return;
      }
      if (newGameDialog.open) newGameStatusEl.textContent = 'Checking your recent games…';
      resolveAdaptiveStep(current).then(function (step) {
        if (!current()) return;
        next.adaptiveStep = step === null ? firstAdaptiveStep : step;
        next.historyUnavailable = step === null;
        action(seq);
      });
    });
    return seq;
  }

  // A quick rematch can beat the IndexedDB write, as can a New game
  // immediately after restoring a finished save. Read after both owners.
  // Exclude a reopened live game whose prior ending still exists in Review.
  let bootArchive = Promise.resolve();
  const playHistory = window.ChessyPlayHistory = {
    games: function () {
      return Promise.all([bootArchive, archiveAttempt]).then(function () {
        return CoachStore.listGames();
      });
    },
    liveId: function () { return fullStatus().over ? null : gameId; }
  };

  // A blocked archive must never trap a player in the setup dialog or
  // change the budget after play starts. The same guard covers a late read,
  // a cancelled setup, a second rematch click and a storage replacement.
  let archiveGeneration = 0;
  async function resolveAdaptiveStep(current) {
    const generation = archiveGeneration;
    let timer, done = false;
    function active() { return !done && current() && generation === archiveGeneration; }
    try {
      const limit = new Promise(function (resolve) {
        timer = setTimeout(function () { resolve(null); }, 2500);
      });
      const read = playHistory.games().then(function (records) {
        if (!active()) return null;
        return ChessyAdaptive.profile(records, {
          liveId: playHistory.liveId(), nextOnly: true, current: active
        });
      });
      const result = await Promise.race([read, limit]);
      return active() && result ? result.step : null;
    } catch (e) {
      return null;
    } finally {
      done = true;
      clearTimeout(timer);
    }
  }

  function chosenGameSettings() {
    return {
      mode: getChoice('mode') || settings.mode,
      difficulty: getChoice('difficulty') || settings.difficulty,
      timeControl: getChoice('timeControl') || settings.timeControl
    };
  }

  function applyAndStartNewGame(next) {
    settings.mode = next.mode;
    settings.difficulty = next.difficulty;
    settings.timeControl = next.timeControl;
    settings.adaptiveStep = next.adaptiveStep;
    document.getElementById('adaptiveWarning').hidden = !next.historyUnavailable;
    if (gameOverDialog.open) gameOverDialog.close();
    newGameDialog.close();
    startNewGame();
  }

  function hasIncompleteGame() {
    return state.history.length > 0 && !fullStatus().over;
  }

  function resetNewGamePrompt() {
    const willSave = hasIncompleteGame();
    newGameWarningEl.hidden = !willSave;
    newGameWarningEl.textContent = willSave
      ? 'Starting another game will save this one to Review as Incomplete.'
      : '';
    newGameStatusEl.textContent = '';
    newGameStartEl.textContent = willSave ? 'Save & start new game' : 'Start game';
    newGameStartEl.disabled = false;
    newGameCancelEl.disabled = false;
    newGameDiscardEl.hidden = true;
    newGameDiscardEl.disabled = false;
  }

  // Freeze the live turn as soon as Start is pressed — before the runtime
  // update gate and before IndexedDB. This makes the accepted position exact:
  // neither an AI reply nor a low clock can finish the game behind the modal.
  // A cancelled request resumes only when it still owns this exact attempt
  // object; a failed save stays frozen until Retry, Discard, or Cancel.
  // gameId alone is insufficient when a dialog is reopened.
  function pauseCheckpointClock() {
    if (clocks.wMs === null || fullStatus().over) return true;
    const color = state.turn;
    const remaining = liveRemaining(color);
    if (remaining <= 0) return false;
    clocks[color + 'Ms'] = remaining;
    turnStartedAt = null;
    if (clockTicker) { clearInterval(clockTicker); clockTicker = null; }
    renderClocks();
    save();
    return true;
  }

  function resumeCheckpointGame(attempt) {
    if (!attempt || checkpointAttempt !== attempt) return;
    checkpointAttempt = null;
    if (gameId !== attempt.gameId) return;
    if (clocks.wMs !== null && !fullStatus().over && turnStartedAt === null) {
      turnStartedAt = Date.now();
      if (!clockTicker) clockTicker = setInterval(tickClock, 200);
      renderClocks();
      save();
    }
    maybeAiMove();
  }

  function finishCheckpoint(attempt, runtimeSeq) {
    if (checkpointAttempt !== attempt || runtimeSeq !== freshStartSeq ||
        !newGameDialog.open || gameId !== attempt.gameId) return;

    if (!attempt.saveIncomplete) {
      checkpointAttempt = null;
      applyAndStartNewGame(attempt.next);
      return;
    }

    attempt.phase = 'saving';
    newGameStatusEl.textContent = 'Saving the current game to Review…';
    newGameCancelEl.disabled = true;

    let write;
    try {
      if (!window.ChessyArchive ||
          typeof ChessyArchive.recordAbandoned !== 'function') {
        throw new Error('archive unavailable');
      }
      write = ChessyArchive.recordAbandoned(
        attempt.state, attempt.settings, attempt.status, attempt.gameId,
        { archivedAt: attempt.archivedAt, startedRelease: attempt.startedRelease });
    } catch (e) {
      write = Promise.reject(e);
    }

    Promise.resolve(write).then(function (storedId) {
      if (checkpointAttempt !== attempt || runtimeSeq !== freshStartSeq ||
          !newGameDialog.open || gameId !== attempt.gameId) return;
      if (storedId !== attempt.gameId) throw new Error('checkpoint was not stored');
      if (archiveAttempts.get(attempt.gameId) === attempt.archiveSeq) {
        clearArchiveFailure(attempt.gameId);
      }
      // Defensive only: the clock and AI are frozen, but never replace a game
      // that somehow became terminal while the write was outside this module.
      if (fullStatus().over) {
        checkpointAttempt = null;
        newGameDialog.close();
        if (gameOverDialog.open) gameOverDialog.close();
        showGameOver(fullStatus());
        return;
      }
      checkpointAttempt = null;
      if (gameOverDialog.open) gameOverDialog.close();
      applyAndStartNewGame(attempt.next);
    }).catch(function () {
      if (checkpointAttempt !== attempt || runtimeSeq !== freshStartSeq ||
          !newGameDialog.open || gameId !== attempt.gameId) return;
      // Keep ownership, the clock, and any AI turn frozen while this modal
      // blocks play. Cancel explicitly resumes; Retry and Discard replace
      // this settled attempt from the same unchanged position.
      attempt.phase = 'failed';
      newGameStatusEl.textContent =
        'This game could not be saved. Try again, cancel, or start without saving it.';
      newGameStartEl.textContent = 'Try saving again';
      newGameStartEl.disabled = false;
      newGameCancelEl.disabled = false;
      newGameDiscardEl.hidden = false;
    });
  }

  function beginNewGameStart(next, discard) {
    if (archiveRetractionActive) {
      const waitSeq = freshStartSeq;
      newGameStatusEl.textContent = 'Finishing Undo before replacing this game…';
      newGameStartEl.disabled = true;
      newGameCancelEl.disabled = false;
      archiveAttempt.then(function () {
        if (waitSeq !== freshStartSeq || !newGameDialog.open) return;
        beginNewGameStart(next, discard);
      });
      return;
    }
    const status = fullStatus();
    const attempt = {
      gameId: gameId,
      state: state,
      settings: Object.assign({}, settings),
      status: status,
      startedRelease: startedRelease,
      archivedAt: Date.now(),
      next: next,
      saveIncomplete: !discard && state.history.length > 0 && !status.over,
      phase: 'runtime',
      runtimeSeq: null,
      archiveSeq: null
    };
    checkpointAttempt = attempt;
    cancelAi();
    if (!pauseCheckpointClock()) {
      checkpointAttempt = null;
      freshStartSeq++;
      newGameDialog.close();
      flag(state.turn);
      return;
    }
    if (attempt.saveIncomplete) {
      const seqAtCall = ++archiveSeq;
      archiveAttempts.set(attempt.gameId, seqAtCall);
      attempt.archiveSeq = seqAtCall;
      newGameStatusEl.textContent = 'Preparing the current game for Review…';
    } else {
      newGameStatusEl.textContent = 'Starting the new game…';
    }
    newGameStartEl.disabled = true;
    newGameCancelEl.disabled = false; // cancellation is safe while only the runtime gate is pending
    newGameDiscardEl.hidden = true;

    attempt.runtimeSeq = startOnCurrentRuntime(next, function () {
      return checkpointAttempt === attempt && newGameDialog.open;
    }, function (runtimeSeq) {
      finishCheckpoint(attempt, runtimeSeq);
    });
  }

  function updateDifficultyHelp() {
    const adaptive = getChoice('difficulty') === 'adaptive';
    document.getElementById('adaptiveHelp').hidden = !adaptive;
    document.getElementById('fixedHelp').hidden = adaptive;
  }
  newGameDialog.addEventListener('change', updateDifficultyHelp);

  // "New game" opens a setup dialog (which doubles as the restart
  // confirmation): settings only apply when Start is pressed, so changing
  // them and cancelling never affects the running game. A non-empty,
  // unfinished game is committed to Review before this one live-save slot is
  // replaced; a failed checkpoint keeps the game unless the player explicitly
  // chooses "Start without saving".
  document.getElementById('newGame').addEventListener('click', function () {
    cancelPromotion();
    freshStartSeq++; // invalidate a pending Rematch/start request
    setChoice('mode', settings.mode);
    setChoice('difficulty', settings.difficulty);
    updateDifficultyHelp();
    setChoice('timeControl', settings.timeControl);
    resetNewGamePrompt();
    newGameDialog.showModal();
  });

  offerDrawEl.addEventListener('click', function () {
    openEndPrompt('draw-agreement');
  });

  resignEl.addEventListener('click', function () {
    openEndPrompt('resignation');
  });

  endGameConfirmEl.addEventListener('click', confirmEndPrompt);
  endGameCancelEl.addEventListener('click', cancelEndPrompt);
  endGameDialog.addEventListener('cancel', function (e) {
    e.preventDefault();
    cancelEndPrompt();
  });

  aiRetryEl.addEventListener('click', function () {
    if (!aiFailure || aiThinking) return;
    clearAiFailure(true);
    maybeAiMove();
  });

  newGameStartEl.addEventListener('click', function () {
    // Snapshot choices and freeze the live turn synchronously; a slow update
    // check must observe neither later edits nor a later AI/clock position.
    beginNewGameStart(chosenGameSettings(), false);
  });

  newGameDiscardEl.addEventListener('click', function () {
    beginNewGameStart(chosenGameSettings(), true);
  });

  newGameCancelEl.addEventListener('click', function () {
    const attempt = checkpointAttempt;
    if (attempt && attempt.phase === 'saving') return;
    freshStartSeq++;
    newGameDialog.close();
    resumeCheckpointGame(attempt);
  });
  newGameDialog.addEventListener('cancel', function (e) {
    // Escape is the dialog's keyboard Cancel path. Fence an update/checkpoint
    // callback exactly like the visible button and resume any paused AI turn.
    const attempt = checkpointAttempt;
    if (attempt && attempt.phase === 'saving') {
      e.preventDefault();
      return;
    }
    freshStartSeq++;
    resumeCheckpointGame(attempt);
  });

  undoEl.addEventListener('click', function () {
    if (archiveRetractionActive) return;
    cancelPromotion();
    // Editing the game voids any queued Review-game handoff: the ending
    // it would open is being taken back (see movedOnSeq).
    movedOnSeq++;
    clearAiFailure(false);
    // Undo while the AI is thinking cancels the search and takes back the
    // human move that triggered it (it used to silently do nothing).
    if (aiThinking) cancelAi();
    viewPly = null;
    // A manual adjudication is itself the latest reversible action. Reopen
    // the exact position instead of unexpectedly taking a board move too.
    if (manualEnding) {
      const withdrawn = fullStatus();
      const idAtUndo = gameId;
      const sansAtUndo = state.history.map(function (h) { return h.san; });
      // Invalidate both the live write's late callbacks and a captured boot
      // re-offer before staging the durable retraction. The archive module
      // removes only this exact ending, including any parked/in-flight copy.
      const seqAtUndo = ++archiveSeq;
      archiveAttempts.set(idAtUndo, seqAtUndo);
      archiveRetractionActive = true;
      let retract;
      if (!window.ChessyArchive ||
          typeof ChessyArchive.retractEnding !== 'function') {
        retract = Promise.reject(new Error('archive retraction is unavailable'));
      } else {
        try {
          retract = ChessyArchive.retractEnding(
            idAtUndo, sansAtUndo, withdrawn.result, withdrawn.reason);
        } catch (e) {
          retract = Promise.reject(e);
        }
      }
      // A Review flow for this result may already be open behind Play. Rebuild
      // it immediately; Review filters the active tombstone even while the
      // conditional IndexedDB delete is still settling.
      if (window.CoachReview &&
          typeof CoachReview.resetToList === 'function') {
        CoachReview.resetToList().catch(function () {});
      }
      function resumeAfterRetraction() {
        archiveRetractionActive = false;
        if (gameId === idAtUndo && !manualEnding && !fullStatus().over &&
            clocks.wMs !== null && turnStartedAt === null) {
          turnStartedAt = Date.now();
          if (!clockTicker) clockTicker = setInterval(tickClock, 200);
        }
        render();
        maybeAiMove();
      }
      archiveAttempt = Promise.resolve(retract).then(function () {
        if (archiveAttempts.get(idAtUndo) === seqAtUndo) {
          clearArchiveFailure(idAtUndo);
        }
        resumeAfterRetraction();
        return null;
      }, function () {
        if (archiveAttempts.get(idAtUndo) === seqAtUndo) {
          showArchiveRetractionFailure(idAtUndo);
        }
        resumeAfterRetraction();
        return null;
      });
      manualEnding = null;
      gameEndedAt = null;
      selected = null;
      const reopenedSaved = render();
      if (!reopenedSaved && window.ChessyArchive &&
          typeof ChessyArchive.retainRetraction === 'function') {
        ChessyArchive.retainRetraction(
          idAtUndo, sansAtUndo, withdrawn.result, withdrawn.reason);
      }
      return;
    }
    // Against the AI, undo the AI reply too so it's the human's turn again.
    state = Chess.undoMove(state);
    if (aiColor() && state.turn === aiColor() && state.history.length) {
      state = Chess.undoMove(state);
    }
    // Clocks rewind to their recorded state after the new last move (a time
    // forfeit is undone with the move that preceded it).
    if (clocks.wMs !== null) {
      const last = state.history[state.history.length - 1];
      const base = tcParts().baseMs;
      clocks.wMs = last && last.clock ? last.clock.wMs : base;
      clocks.bMs = last && last.clock ? last.clock.bMs : base;
      timeForfeit = null;
      turnStartedAt = Date.now();
    }
    selected = null;
    // Taking back an ending voids its completion time: a DIFFERENT finish
    // reached after this undo must archive under ITS OWN time (a replayed
    // identical ending keeps the original createdAt in the store anyway).
    gameEndedAt = null;
    render(); // persists the cleared endedAt via save()
    // If undo landed on the AI's turn (e.g. undoing the computer's opening
    // move while playing Black), let it move again instead of deadlocking.
    maybeAiMove();
  });

  document.getElementById('flip').addEventListener('click', function () {
    flipped = !flipped;
    render();
  });

  document.getElementById('gameOverClose').addEventListener('click', function () {
    freshStartSeq++;
    gameOverDialog.close();
  });

  document.getElementById('gameOverReview').addEventListener('click', function () {
    freshStartSeq++;
    gameOverDialog.close();
    // Hand off to the coaching Review of this game's archived record —
    // AFTER the archive attempt settles, so the record is there to open.
    // Fall back to the on-board replay if Review is unavailable.
    if (window.CoachReview) {
      // The attempt resolves with the id ACTUALLY stored; a FAILED write
      // resolves null and must land on the game list — falling back to
      // gameId could open a PREVIOUS archived ending of this instance
      // (undo → different finish whose replacement write failed), a
      // wrong game.
      const idAtClick = gameId;
      const seqAtClick = movedOnSeq;
      archiveAttempt.then(function (storedId) {
        // The user may have MOVED ON while a slow write settled — started
        // a new game, navigated between views, or undone the ending. ANY
        // of these invalidates the handoff (checking the final view
        // instead would both eat the handoff when the dialog opened
        // outside Play — a timed game flagging in Review — and fire it
        // despite a Review → Play round trip). The game stays one click
        // away in the Review list.
        if (gameId !== idAtClick || movedOnSeq !== seqAtClick) return;
        CoachReview.openArchivedGame(storedId);
      });
      return;
    }
    setViewPly(0); // start reviewing from the first position
    // Move focus to the forward control so arrow keys drive the replay
    // (the dialog would otherwise hand focus back to the last board square).
    replayFwdEl.focus();
  });

  document.getElementById('gameOverRematch').addEventListener('click', function () {
    const next = Object.assign({}, settings);
    startOnCurrentRuntime(next, function () { return gameOverDialog.open; }, function () {
      applyAndStartNewGame(next);
    });
  });

  // ---- Replay navigation ----
  function stepView(delta) {
    const n = state.history.length;
    const cur = isViewing() ? viewPly : n;
    setViewPly(Math.min(n, Math.max(0, cur + delta)));
  }

  replayStartEl.addEventListener('click', function () { setViewPly(0); });
  replayBackEl.addEventListener('click', function () { stepView(-1); });
  replayFwdEl.addEventListener('click', function () { stepView(1); });
  replayLiveEl.addEventListener('click', function () { setViewPly(null); });

  document.addEventListener('keydown', function (e) {
    if (promotionDialog.open || endGameDialog.open ||
        gameOverDialog.open || newGameDialog.open) return;
    // Replay keys drive the LIVE game board — not the coach views.
    if (document.body.dataset.view && document.body.dataset.view !== 'play') return;
    const t = e.target;
    if (t && (t.tagName === 'SELECT' || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (!state.history.length) return;
    if (e.key === 'ArrowLeft') { stepView(-1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { stepView(1); e.preventDefault(); }
    else if (e.key === 'Home') { setViewPly(0); e.preventDefault(); }
    else if (e.key === 'End') { setViewPly(null); e.preventDefault(); }
  });

  // ---- PGN export (standard format; optional per-move debug log) ----
  function pad2(n) { return String(n).padStart(2, '0'); }

  function downloadPgn(withLog) {
    const ai = 'Chessy AI (' + difficultyLabel() + ')';
    const names = settings.mode === 'ai-b' ? { White: 'Human', Black: ai } :
                  settings.mode === 'ai-w' ? { White: ai, Black: 'Human' } :
                  { White: 'Human', Black: 'Human' };
    const now = new Date();
    const tags = Object.assign({
      Date: now.getFullYear() + '.' + pad2(now.getMonth() + 1) + '.' + pad2(now.getDate()),
      TimeControl: settings.timeControl === 'none' ? '-' : settings.timeControl
    }, names);
    // The engine's PGN result only knows board-level endings; app-level
    // endings pass their real score and the standard PGN termination value.
    const st = fullStatus();
    if (st.over) tags.Result = st.result;
    if (timeForfeit) tags.Termination = 'time forfeit';
    else if (manualEnding) tags.Termination = 'normal';
    const pgn = Chess.toPgn(state, tags, withLog);

    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
    a.download = 'chessy-' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) +
                 '-' + pad2(now.getHours()) + pad2(now.getMinutes()) +
                 (withLog ? '-debug' : '') + '.pgn';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  document.getElementById('exportPgn').addEventListener('click', function () { downloadPgn(false); });
  document.getElementById('exportPgnLog').addEventListener('click', function () { downloadPgn(true); });

  // The 5 Hz clock tick deliberately never writes localStorage (see
  // renderClocks), so the last full save can be many seconds stale. Persist
  // the LIVE remaining time at the moments the page may go away — otherwise
  // a reload refunds everything since the last render, and reloading
  // becomes a way to win time back on a running clock.
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') save();
  });

  // A cleared ending we could not durably fence — the save must not recreate
  // it on the next pagehide/visibilitychange, or the next boot re-archives it
  // onto the restored data. Keyed by a local ending signature so an Undo →
  // different finish (a new ending) still saves normally.
  const suppressedEndings = new Set();
  let bootRecoveryInvalidated = false;
  function localEndingKey(id, sans, result, reason) {
    return String(id) + '' + sans.join(',') + '' +
      (result || '') + '' + (reason || '');
  }

  // Archive cleared (Delete-all / Restore, from data-controls): the current
  // finished game is still in this session's live save and would be re-archived
  // on the next boot. Fence its exact ending so record() refuses it. If the
  // fence cannot be persisted — localStorage full, OR the archive module is
  // absent (partial cache eviction) — remove the saved game to free space,
  // retry the (tiny) fence, and suppress re-saving THIS ending for the rest of
  // the session so a later pagehide/visibilitychange save() can't recreate it
  // unfenced. An unfinished game is not a resurrection risk (not archived until
  // it finishes) and is left alone.
  document.addEventListener('chessy:archivecleared', function (e) {
    bootRecoveryInvalidated = true;
    archiveGeneration++;
    if (!gameId) return;
    const st = fullStatus();
    if (!st.over) return;
    const sans = state.history.map(function (h) { return h.san; });
    let fenced = false;
    if (window.ChessyArchive && ChessyArchive.fenceEnding) {
      fenced = ChessyArchive.fenceEnding(gameId, sans, st.result, st.reason);
    }
    if (!fenced) {
      let removed = false;
      try { localStorage.removeItem(STORAGE_KEY); removed = true; } catch (e2) { /* nothing else to do */ }
      if (window.ChessyArchive && ChessyArchive.fenceEnding) {
        fenced = ChessyArchive.fenceEnding(gameId, sans, st.result, st.reason); // retry, space now freed
      }
      suppressedEndings.add(localEndingKey(gameId, sans, st.result, st.reason));
      // Report back to the caller (data-controls fenceRecovery): the save is
      // durably neutralized only if we FENCED it or REMOVED it. If neither
      // persisted (localStorage fully unavailable), the caller qualifies its
      // success so the user knows a reload could still resurrect it.
      if (!fenced && !removed && e && e.detail) e.detail.neutralized = false;
    }
  });

  // ---- Persistence ----
  function save() {
    // A cleared ending we couldn't durably fence must not be re-persisted (a
    // pagehide/visibilitychange save would recreate the resurrection vector).
    // Only pay for the check when something is actually suppressed.
    if (suppressedEndings.size) {
      const st = fullStatus();
      if (st.over && suppressedEndings.has(localEndingKey(
          gameId, state.history.map(function (h) { return h.san; }), st.result, st.reason))) {
        return true;
      }
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        fen: Chess.toFen(state),
        history: state.history,
        positions: state.positions,
        mode: settings.mode,
        difficulty: settings.difficulty,
        adaptiveStep: settings.adaptiveStep,
        timeControl: settings.timeControl,
        clocks: clocks.wMs !== null
          ? { wMs: liveRemaining('w'), bMs: liveRemaining('b') } : null,
        timeForfeit: timeForfeit,
        manualEnding: manualEnding,
        flipped: flipped,
        // Persisted so the archive's idempotent overwrite survives
        // reloads: a reload → undo → replayed ending is the SAME game
        // instance and must keep its record key — and its original
        // completion time, for a boot-time reconcile's createdAt.
        gameId: gameId,
        startedRelease: startedRelease,
        endedAt: gameEndedAt
      }));
      return true;
    } catch (e) {
      // Storage unavailable (private mode, quota, etc.) — play can continue,
      // but callers performing durability-sensitive transitions need to know.
      return false;
    }
  }

  // Restore a saved game by REPLAYING it through the engine rather than
  // trusting the stored blob: every recorded move must be legal from the
  // start position and the final FEN must match, or the save is rejected.
  // This validates the whole schema in one stroke, rebuilds the repetition
  // table and SANs from scratch, and migrates any stale derived data.
  function validSavedRootOrder(ai, legal) {
    // Missing rootOrderUci is the backwards-compatible marker for telemetry
    // saved before root-order capture. Once present, however, it must be the
    // exact legal-root permutation for THIS pre-move position. The generic
    // sanitizer intentionally filters malformed/duplicate entries; using it
    // as the trust boundary would turn poisoned evidence into a shorter list
    // that cannot reproduce the search and that the archive later rejects.
    if (!Object.prototype.hasOwnProperty.call(ai, 'rootOrderUci')) return true;
    const order = ai.rootOrderUci;
    if (!Array.isArray(order) || order.length !== legal.length) return false;
    const expected = new Set(legal.map(function (move) {
      return Chess.sqName(move.from) + Chess.sqName(move.to) +
        (move.promotion ? move.promotion.toLowerCase() : '');
    }));
    return order.every(function (uci) {
      return typeof uci === 'string' && expected.delete(uci);
    }) && expected.size === 0;
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (typeof data.fen !== 'string' || !Array.isArray(data.history)) return false;
      let s = Chess.newGameState();
      for (const entry of data.history) {
        if (!entry || typeof entry !== 'object' || !entry.move) return false;
        const legal = Chess.legalMoves(s);
        const m = legal.find(function (x) {
          return x.from === entry.move.from && x.to === entry.move.to &&
                 (x.promotion || null) === (entry.move.promotion || null);
        });
        if (!m) return false;
        if (entry.ai && typeof entry.ai === 'object') {
          if (!validSavedRootOrder(entry.ai, legal)) return false;
        }
        s = Chess.playMove(s, m);
        if (entry.ai && typeof entry.ai === 'object') {
          // New releases retain full forensic evidence; legacy
          // {depth,quiesce,ms} entries normalize with the added fields null.
          const ai = ChessyAiTelemetry.sanitizeTelemetry(entry.ai);
          if (ai) s.history[s.history.length - 1].ai = ai;
        }
        if (entry.clock && typeof entry.clock === 'object') {
          s.history[s.history.length - 1].clock = {
            thinkMs: Number(entry.clock.thinkMs) || 0,
            wMs: Number(entry.clock.wMs) || 0,
            bMs: Number(entry.clock.bMs) || 0
          };
        }
      }
      if (Chess.toFen(s) !== data.fen) return false;
      const hasManualEnding = data.manualEnding !== undefined &&
        data.manualEnding !== null;
      const restoredManualEnding = manualEndingStatus(data.manualEnding);
      if (hasManualEnding && !restoredManualEnding) return false;
      const restoredTimeForfeit = data.timeForfeit &&
        (data.timeForfeit.color === 'w' || data.timeForfeit.color === 'b')
        ? { color: data.timeForfeit.color, draw: !!data.timeForfeit.draw } : null;
      // These are mutually exclusive app-level adjudications and neither may
      // override a position that already ended under the board rules.
      if (restoredManualEnding &&
          (restoredTimeForfeit || Chess.gameStatus(s).over)) return false;
      // Do not expose the replayed position until every newly introduced
      // ending field has passed validation: a rejected save must still boot
      // into a genuinely fresh game, not its otherwise-valid board snapshot.
      state = s;
      manualEnding = restoredManualEnding ? Object.assign({}, data.manualEnding) : null;
      settings.mode = typeof data.mode === 'string' &&
        Object.prototype.hasOwnProperty.call(MODE_LABELS, data.mode)
        ? data.mode : 'ai-b';
      const adaptive = data.difficulty === 'adaptive' &&
        ChessyLevelPresets.validStep(data.adaptiveStep);
      settings.difficulty = adaptive ? 'adaptive' :
        (ChessyLevelPresets.get(data.difficulty) ? String(data.difficulty) : '2');
      settings.adaptiveStep = adaptive ? data.adaptiveStep : undefined;
      settings.timeControl = typeof data.timeControl === 'string' &&
        Object.prototype.hasOwnProperty.call(TIME_CONTROLS, data.timeControl)
        ? data.timeControl : 'none';
      const tc = tcParts();
      if (tc) {
        clocks.wMs = data.clocks && isFinite(data.clocks.wMs)
          ? Math.max(0, Number(data.clocks.wMs)) : tc.baseMs;
        clocks.bMs = data.clocks && isFinite(data.clocks.bMs)
          ? Math.max(0, Number(data.clocks.bMs)) : tc.baseMs;
        timeForfeit = restoredTimeForfeit;
        if (fullStatus().over) {
          turnStartedAt = null;
        } else {
          turnStartedAt = Date.now(); // time away from the app is not charged
          clockTicker = setInterval(tickClock, 200);
        }
      } else {
        clocks.wMs = null;
        clocks.bMs = null;
        timeForfeit = null;
        turnStartedAt = null;
      }
      flipped = !!data.flipped;
      gameId = typeof data.gameId === 'string' && data.gameId ? data.gameId : newGameId();
      startedRelease = releaseToken(data.startedRelease);
      gameEndedAt = Number.isFinite(data.endedAt) ? data.endedAt : null;
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---- Boot ----
  buildBoard();
  // No saved game: the implicit first game needs its own UUID too.
  if (!load()) {
    gameId = newGameId();
    startedRelease = currentRelease();
  }

  // A game restored in a FINISHED state may have missed its archive write:
  // the tab can die between the synchronous localStorage save and the
  // asynchronous IndexedDB commit, and nothing on the next boot calls
  // showGameOver() again. Re-offer the restored game — the idempotent
  // UUID-keyed archive makes this a no-op when the record already exists.
  // Zero-ply games too: a timed game can be forfeit before the first move.
  // The game-over dialog is CLOSED on boot, so a reconcile failure reports
  // to the always-visible page note instead of the dialog's.
  //
  // SNAPSHOT the restored game SYNCHRONOUSLY, before render() below makes
  // any control usable: an Undo or New game click must never be able to
  // replace the restored finish before it is captured. (archive.js is a
  // PRECEDING script tag, so by now the module has definitively loaded or
  // definitively failed — there is no "still fetching" window.)
  const bootStatus = fullStatus();
  const bootState = state;
  const bootId = gameId;
  const bootStartedRelease = startedRelease;
  const bootEndedAt = gameEndedAt;
  // settings is a shared mutable object — a New game started while the
  // drain below is in flight must not relabel the restored record.
  const bootSettings = Object.assign({}, settings);

  if (!window.ChessyArchive) {
    // Partial cache eviction can lose store.js/archive.js while the game
    // itself still runs — that is a failure to surface, not silence:
    // neither the restored finished game nor parked queue entries from an
    // earlier session can be recorded. (The queue key is archive.js's
    // constant, read directly — the module that owns it is the thing
    // that's missing.)
    let pendingParked = false;
    try {
      pendingParked = localStorage.getItem('chessy-pending-archive-v1') !== null;
    } catch (e) { /* storage unavailable */ }
    if (bootStatus.over) showArchiveFailure(archiveBootNoteEl, bootId);
    if (pendingParked) showArchiveFailure(archiveBootNoteEl);
  } else {
    // Drain the durability queue FIRST (a Rematch may have replaced the
    // main save while a write was in flight), THEN re-offer the restored
    // game — SEQUENTIALLY, so two writes to the restored game's record
    // never race, but INDEPENDENTLY: queue entries are per game, and one
    // game failing to commit must not cost the restored game its
    // reconcile (failed entries stay parked for the next boot).
    bootArchive = ChessyArchive.reconcilePending()
      .then(null, function (err) {
        // Blame the specific game where one is attributable, so a later
        // successful replacement write can withdraw the note.
        const ids = (err && err.failedGameIds) || [];
        if (err && err.malformedRetraction && ids.length === 1) {
          showMalformedRetractionFailure(ids[0]);
        } else {
          showArchiveFailure(archiveBootNoteEl, ids.length === 1 ? ids[0] : null);
        }
      })
      .then(function () {
        if (!bootStatus.over || bootRecoveryInvalidated) return;
        const bootSans = bootState.history.map(function (h) { return h.san; });
        const bootSuppressed = typeof ChessyArchive.suppressesEnding === 'function' &&
          ChessyArchive.suppressesEnding(
            bootId, bootSans, bootStatus.result, bootStatus.reason);
        if (bootSuppressed) {
          // Undo may have crashed (or failed to save) after parking its durable
          // retraction but before replacing the finished live save. Complete
          // the user-visible half now and never re-offer that stale snapshot.
          if (gameId === bootId && state === bootState && manualEnding) {
            manualEnding = null;
            gameEndedAt = null;
            if (clocks.wMs !== null && turnStartedAt === null) {
              turnStartedAt = Date.now();
              if (!clockTicker) clockTicker = setInterval(tickClock, 200);
            }
            const reopenedSaved = render();
            if (!reopenedSaved &&
                typeof ChessyArchive.retainRetraction === 'function') {
              ChessyArchive.retainRetraction(
                bootId, bootSans, bootStatus.result, bootStatus.reason);
            }
            maybeAiMove();
          }
          return;
        }
        // A LIVE attempt for the restored game (undo → revised finish
        // completed while the drain was slow) supersedes the boot
        // snapshot: recording the snapshot now would overwrite the newer
        // ending with the stale one.
        if (archiveAttempts.has(bootId)) return;
        const seqAtCall = ++archiveSeq;
        archiveAttempts.set(bootId, seqAtCall);
        return ChessyArchive.record(bootState, bootSettings, bootStatus, bootId,
          { endedAt: bootEndedAt, startedRelease: bootStartedRelease })
          .then(function () {
            if (archiveAttempts.get(bootId) === seqAtCall) clearArchiveFailure(bootId);
          }, function () {
            if (archiveAttempts.get(bootId) === seqAtCall) {
              showArchiveFailure(archiveBootNoteEl, bootId);
            }
          });
      });
  }

  // Bounded analyses-cache maintenance (#82): one best-effort pass per boot
  // catches a cache left over cap when a post-write prune failed or never
  // ran. Under cap it is a single count in one read-write transaction; it
  // only ever deletes recomputable analysis entries, and a failure (no
  // IndexedDB, a data operation holding the lock) is silently irrelevant to
  // Play and coaching.
  if (window.CoachStore && CoachStore.maintainAnalysesCache) {
    CoachStore.maintainAnalysesCache().catch(function () {});
  }

  render();
  maybeAiMove();
})();
