/* Progress derives the local Elo history from eligible archive revisions. */
'use strict';
require('./helper').run('rating', async function (t) {
  const { page, check } = t;
  const slider = page.locator('#ratingGame');
  const detail = async () => (await page.innerText('#ratingDetail')).replace(/,/g, '');
  const current = async () => Number((await page.innerText('#currentElo')).replace(/,/g, ''));

  async function openProgress(count) {
    await page.click('#tabProgress');
    await page.waitForSelector('#adaptiveStats dd');
    if (count) {
      await page.waitForSelector('#ratingPanel');
      await page.waitForFunction(n => Number(document.getElementById('ratingGame').max) === n, count);
    }
  }

  await openProgress(0);
  check(await page.isHidden('#ratingPanel'), 'no estimated Elo without completed games');
  await page.click('#tabPlay');

  // Black wins the first game. Later games must not rewrite that estimate.
  await page.evaluate(async function () {
    const mate = 'f3 e5 g4 Qh4#';
    window.playedGame = function (day, color, difficulty, line, extra) {
      const sans = line.split(' ');
      const game = {
        id: 'day-' + day, createdAt: new Date(2025, 0, day, 12).getTime(),
        mode: color === 'w' ? 'ai-b' : 'ai-w', playerColor: color,
        difficulty, source: 'play', timeControl: 'none', tags: {},
        sans, plies: sans.length, clocks: sans.map(() => null),
        reason: line === mate ? 'checkmate' : 'draw agreement',
        result: line === mate ? '0-1' : '1/2-1/2'
      };
      return CoachStore.putGame(Object.assign(game, extra));
    };
    await window.playedGame(1, 'b', '3', mate);
  });
  await openProgress(1);
  const first = await current();
  check(first > 1700 && await page.isDisabled('#ratingPrev') && await page.isDisabled('#ratingNext'),
    'a single win as Black raises the provisional estimate and has no adjacent games');
  check(await page.isVisible('#eloChart circle') && await page.isHidden('#skillTrends table'),
    'one game plots a point without suggesting a trend');
  await page.click('#tabPlay');

  // Insert in reverse date order, with enough games to exceed the pattern
  // window. Both windows contain a recurring line and ten-turn games.
  await page.evaluate(async function () {
    const add = window.playedGame;
    const mate = 'f3 e5 g4 Qh4#';
    const castle = 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 h3 a6 Bb3 Ba7 Nbd2 O-O Qe2 h6 O-O Qe7';
    const fork = 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7';
    await add(22, 'w', '1', mate);
    await add(21, 'b', '2', mate);
    for (let day = 20; day >= 3; day--) {
      const line = day % 4 === 0 ? 'e4 e5 Qh5 Nc6 Qg6 hxg6 d3' : day % 2 ? castle : fork;
      await add(day, 'w', '2', line);
    }
    await add(2, 'w', 'adaptive', 'e4 c5', { adaptiveStep: 6 });
    await add(23, 'w', '2', mate, { source: 'import' });
    await add(24, 'w', '2', mate, { mode: 'pvp', playerColor: 'both' });
    await add(25, 'w', '2', 'e4 e5', { result: '*', reason: 'abandoned' });
    await add(26, 'w', '2', 'e4 e4');
    await add(27, 'w', '2', mate, { result: '1-0' });
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await openProgress(22);
  const latest = await current();
  const bounds = (await page.innerText('#eloRange')).replace(/,/g, '').match(/\d{3,4}/g) || [];
  check(bounds.length === 2 && Number(bounds[0]) < latest && latest < Number(bounds[1]),
    'the displayed range brackets the current rating');
  const last = await detail();
  check(await slider.inputValue() === '22' && /Loss/i.test(last) && /White/.test(last) &&
      last.includes('1500') && last.includes(String(latest)) && await page.isDisabled('#ratingNext'),
    'the last eligible game is a White loss against Easy, excluding imported, local and invalid results');
  check(await page.isVisible('svg#eloChart') && await page.evaluate(() =>
      document.querySelector('#eloChart polyline').points.length === 22 &&
      document.querySelector('#eloChart polygon').points.length === 44),
    'the line and the shaded range cover all 22 results, including those outside the pattern window');
  const trends = await page.innerText('#skillTrends');
  const castled = page.locator('#skillTrends tr').filter({ hasText: 'Castled by move 10' });
  check(['Openings', 'Tactics', 'Strategy', 'Mistakes'].every(label => trends.includes(label)) &&
      (await castled.locator('td').allTextContents()).join(' ') === '5/5 4/4',
    'skill comparisons show earlier then recent rates, using only qualifying games');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    'the chart and trend rows fit a 320px phone');

  await page.click('#ratingPrev');
  check(await slider.inputValue() === '21' && /Win/i.test(await detail()),
    'Previous selects the preceding win');
  await page.click('#ratingNext');
  check(await detail() === last, 'Next restores the same game detail');
  await page.click('#eloChart');
  const picked = Number(await slider.inputValue());
  check(picked > 1 && picked < 22 && (await detail()).includes('Game ' + picked + ' of 22') &&
      (await slider.getAttribute('aria-valuetext')).includes('Game ' + picked + ' of 22'),
    'selecting the chart updates the slider and its accessible description');
  await slider.press('Home');
  const oldest = await detail();
  check(await slider.inputValue() === '1' && /Win/i.test(oldest) && /Black/.test(oldest) &&
      /Jan\w* 1\b/.test(oldest) && oldest.includes('1900') && oldest.includes(String(first)) &&
      await current() === latest && await page.isDisabled('#ratingPrev'),
    'keyboard reaches the original dated estimate without changing the current rating');
  await slider.press('ArrowRight');
  const second = await detail();
  check(await slider.inputValue() === '2' && /Draw/i.test(second) &&
      /Jan\w* 2\b/.test(second) && second.includes('1800') && /White/.test(second),
    'a step-6 Adaptive draw shows the correct date, player color and interpolated target');
  await page.click('#ratingReview');
  await page.waitForSelector('#reviewFlow');
  check(await page.evaluate(() => CoachReview.current().game.id === 'day-2'),
    'Review opens the selected game rather than the most recent one');

  // Playwright WebKit cannot emulate service-worker offline navigation.
  const offline = (process.env.BROWSER || 'chromium') === 'chromium';
  if (offline) {
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.context().setOffline(true);
  }
  await page.reload();
  await openProgress(22);
  check(await current() === latest && await detail() === last,
    'reload rebuilds the same estimate and game history' + (offline ? ' offline' : ''));
  if (offline) await page.context().setOffline(false);

  // Hold a pre-deletion Progress snapshot until a new, empty render owns
  // the screen. Its late resolution must not resurrect any history.
  await page.click('#tabPlay');
  await page.evaluate(async function () {
    const old = await CoachStore.listGames();
    const list = CoachStore.listGames;
    CoachStore.listGames = function () {
      CoachStore.listGames = list;
      return new Promise(resolve => { window.finishOldRead = () => resolve(old); });
    };
  });
  await page.click('#tabProgress');
  await page.waitForFunction(() => !!window.finishOldRead);
  check(await page.isHidden('#ratingPanel') && await page.isHidden('#skillTrends'),
    'a pending archive read clears the previous estimate and trends');
  await page.click('#tabReview');
  await page.click('#deleteAllBtn');
  await page.click('#deleteAllConfirm');
  await page.waitForFunction(() => document.getElementById('dataStatus').textContent.includes('deleted'));
  await openProgress(0);
  await page.evaluate(() => window.finishOldRead());
  check(await page.isHidden('#ratingPanel') && await page.isHidden('#skillTrends') &&
      await page.textContent('#currentElo') === '' && await page.textContent('#trendsRows') === '',
    'Delete removes rating and trends even when an old archive read settles late');
});
