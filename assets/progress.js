/*
 * Chessy Progress — a READ-ONLY descriptive snapshot of the training
 * data (roadmap #23): games, play patterns, cards, due cards, recent
 * reviews and per-cause tallies. No headline "accuracy" number, weakness
 * ranking or external rating claims. The practice signal shown
 * ("matched Chessy's saved move on first try") is labelled as exactly
 * that, because Train explicitly allows a different sound move.
 */
(function () {
  'use strict';
  if (typeof CoachStore === 'undefined' || typeof CoachReview === 'undefined') return;

  const $ = function (id) { return document.getElementById(id); };
  const CAUSE_LABELS = (window.CoachReflection && CoachReflection.CAUSE_LABELS) || {};
  const DAY = 86400000;

  function stat(dl, label, value) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    dl.appendChild(dt);
    dl.appendChild(dd);
  }

  // Storage health (#82): persistence state + approximate usage. Rendered
  // INDEPENDENTLY of the archive lists — eviction exposure and quota are at
  // their most relevant exactly when IndexedDB reads are failing. Missing
  // module (partial cache eviction) clears the block rather than leaving a
  // stale snapshot.
  function renderStorage() {
    const dl = $('storageStats');
    const note = $('storageNote');
    if (!dl) return Promise.resolve();
    if (typeof ChessyStorageHealth === 'undefined') {
      dl.innerHTML = '';
      if (note) note.hidden = true;
      return Promise.resolve();
    }
    return ChessyStorageHealth.snapshot().then(function (snap) {
      const d = ChessyStorageHealth.describe(snap);
      dl.innerHTML = '';
      stat(dl, 'Persistent storage', d.state);
      stat(dl, 'Storage used', d.usage);
      if (note) note.hidden = false;
    }).catch(function () {
      dl.innerHTML = '';
      stat(dl, 'Storage state unavailable', '—');
      if (note) note.hidden = true;
    });
  }

  let generation = 0;
  document.addEventListener('chessy:viewchange', function () {
    if (document.body.dataset.view !== 'progress') {
      generation++;
      if (window.ChessyRatingView) ChessyRatingView.clear();
    }
  });
  document.addEventListener('chessy:archivecleared', function () {
    generation++;
    if (window.ChessyRatingView) ChessyRatingView.clear();
    $('adaptiveStats').innerHTML = '';
    $('adaptiveNote').textContent = '';
  });

  async function renderAdaptive(records, cards, current) {
    const dl = $('adaptiveStats');
    const note = $('adaptiveNote');
    try {
      const profile = await ChessyAdaptive.profile(records, {
        liveId: ChessyPlayHistory.liveId(), current, withHistory: true,
        progress: count => { note.textContent = 'Reading your local games… ' + count + ' verified'; }
      });
      if (!current() || !profile) return;
      const games = profile.games;
      const level = ChessyLevelPresets.adaptive(profile.step);
      const latest = games.find(function (g) { return g.adaptive; });
      const change = latest && profile.step - latest.level;
      const trend = change ? (change > 0 ? ' · up 1' : ' · down 1') : '';
      stat(dl, 'Next level', level.label + trend);
      if (!games.length) {
        note.textContent = 'Adaptive starts at Medium. Finish a computer game with moves by both sides to see your estimated Elo and patterns. Skill trends start after four games.';
        return;
      }
      const wins = games.filter(function (g) { return g.outcome > 0; }).length;
      const losses = games.filter(function (g) { return g.outcome < 0; }).length;
      const draws = games.length - wins - losses;
      note.textContent = (games.length === 1 ? 'One completed game' :
        'Your last ' + games.length + ' completed games') + ' on this browser. ' +
        'Counts describe your play and can include deliberate sacrifices.';
      stat(dl, 'Results', wins + 'W · ' + draws + 'D · ' + losses + 'L');
      for (const row of ChessyPlayPatterns.summarize(games)) stat(dl, row.label, row.value);
      const causes = ChessyPlayPatterns.mistakeCounts(games, cards, CAUSE_LABELS);
      if (causes) stat(dl, 'Mistakes you marked', causes);
      if (window.ChessyRatingView && window.ChessyRating) {
        ChessyRatingView.render(ChessyRating.series(profile.results),
          ChessyPlayPatterns.trends(games, cards, CAUSE_LABELS));
      }
    } catch (e) {
      if (!current()) return;
      if (window.ChessyRatingView) ChessyRatingView.clear();
      dl.innerHTML = '';
      note.textContent = 'Playing history unavailable.';
    }
  }

  function renderProgress() {
    const seq = ++generation;
    function current() { return seq === generation; }
    if (window.ChessyRatingView) ChessyRatingView.clear();
    $('adaptiveStats').innerHTML = '';
    $('adaptiveNote').textContent = 'Reading your local games…';
    const storageDone = renderStorage();
    return Promise.all([ChessyPlayHistory.games(), CoachStore.listCards()]).then(function (r) {
      if (!current()) return;
      const games = r[0], cards = r[1];
      const now = Date.now();
      const dl = $('progressStats');
      dl.innerHTML = '';
      stat(dl, 'Games archived', games.length);
      stat(dl, 'Lesson cards', cards.length);
      stat(dl, 'Cards due now', cards.filter(function (c) { return c.due <= now; }).length);
      // "First try" means each card's FIRST attempt — counting every
      // attempt would report per-attempt correctness (a miss followed by
      // a correct retry is not a first-try success).
      const recent = [];
      const firstTries = [];
      for (const c of cards) {
        const attempts = c.attempts || [];
        for (const a of attempts) if (now - a.at <= 30 * DAY) recent.push(a);
        if (attempts.length && now - attempts[0].at <= 30 * DAY) firstTries.push(attempts[0]);
      }
      stat(dl, 'Reviews (30 days)', recent.length);
      stat(dl, 'Matched Chessy’s saved move on first try (30 days)',
        firstTries.length
          ? firstTries.filter(function (a) { return a.correct; }).length + '/' + firstTries.length
          : '—');
      const causes = $('causeStats');
      causes.innerHTML = '';
      const byCause = {};
      for (const c of cards) byCause[c.cause] = (byCause[c.cause] || 0) + 1;
      const keys = Object.keys(byCause);
      if (keys.length === 0) stat(causes, 'No lesson cards yet', '—');
      for (const k of keys) stat(causes, CAUSE_LABELS[k] || k, byCause[k]);
      return renderAdaptive(games, cards, current);
    }).catch(function () {
      if (!current()) return;
      $('adaptiveNote').textContent = 'Playing history unavailable.';
      const dl = $('progressStats');
      dl.innerHTML = '';
      stat(dl, 'Archive unavailable in this browser', '—');
      // Clear the cause tallies too: a prior successful snapshot left
      // beneath the failure message would present stale counts as current.
      $('causeStats').innerHTML = '';
    }).then(function () {
      // The view's render promise covers the storage block too (it never
      // rejects — renderStorage handles its own failures).
      return storageDone;
    });
  }

  CoachReview.registerView('progress', renderProgress);
})();
