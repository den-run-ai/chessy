/* Offline Progress charts. The native range exposes every plotted game to
 * keyboards and assistive technology without making each dot a tab stop. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const chart = $('eloChart');
  const slider = $('ratingGame');
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const LEFT = 42, RIGHT = 12, TOP = 12, BOTTOM = 174;
  let series = [];
  let selected = 0;
  let cursor = null;

  function svg(name, attrs, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    chart.appendChild(node);
    return node;
  }

  function draw() {
    const width = chart.clientWidth;
    if (!series.length || width <= LEFT + RIGHT) return;
    const last = series.length - 1;
    const inner = width - LEFT - RIGHT;
    chart.replaceChildren();
    chart.setAttribute('viewBox', '0 0 ' + width + ' 204');
    let low = Infinity, high = -Infinity;
    for (const p of series) {
      low = Math.min(low, p.low, p.rating);
      high = Math.max(high, p.high, p.rating);
    }
    // Round the scale outward to a stable set of readable axis labels.
    const tick = Math.max(50, Math.ceil((high - low) / 200) * 50);
    low = Math.floor(low / tick) * tick;
    high = Math.max(low + tick, Math.ceil(high / tick) * tick);
    const x = i => LEFT + inner * (last ? i / last : 0.5);
    const y = value => TOP + (BOTTOM - TOP) * (high - value) / (high - low);
    for (let value = low; value <= high; value += tick) {
      svg('line', { x1: LEFT, x2: width - RIGHT, y1: y(value), y2: y(value), class: 'elo-grid' });
      svg('text', { x: LEFT - 8, y: y(value) + 4, 'text-anchor': 'end' }, value);
    }
    if (last) {
      const coords = key => series.map((p, i) => x(i).toFixed(1) + ',' + y(p[key]).toFixed(1));
      const band = coords('high').concat(coords('low').reverse()).join(' ');
      svg('polygon', { points: band, class: 'elo-band' });
      svg('polyline', { points: coords('rating').join(' '), class: 'elo-line' });
      // Keep individual dots distinct. The selector still reaches every game.
      if (inner / last >= 9) {
        series.forEach((p, i) => svg('circle', {
          cx: x(i), cy: y(p.rating), r: 3, class: 'elo-dot'
        }));
      }
      const oldest = date.format(series[0].createdAt);
      const newest = date.format(series[last].createdAt);
      svg('text', { x: LEFT, y: 196 }, oldest === newest ? 'Game 1' : oldest);
      svg('text', { x: width - RIGHT, y: 196, 'text-anchor': 'end' },
        oldest === newest ? 'Game ' + series.length : newest);
    } else {
      svg('text', { x: x(0), y: 196, 'text-anchor': 'middle' }, date.format(series[0].createdAt));
    }
    const stem = svg('line', { class: 'elo-stem' });
    const dot = svg('circle', { class: 'elo-selected', r: 5 });
    cursor = function (i) {
      const p = series[i];
      stem.setAttribute('x1', x(i));
      stem.setAttribute('x2', x(i));
      stem.setAttribute('y1', y(p.low));
      stem.setAttribute('y2', y(p.high));
      dot.setAttribute('cx', x(i));
      dot.setAttribute('cy', y(p.rating));
    };
    cursor(selected);
  }

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function interval(p) { return p.low + '–' + p.high; }

  function select(index) {
    const p = series[index];
    if (!p) return;
    selected = index;
    if (cursor) cursor(index);
    const number = index + 1;
    slider.value = number;
    $('ratingPrev').disabled = index === 0;
    $('ratingNext').disabled = number === series.length;
    const result = ['Loss', 'Draw', 'Win'][p.outcome + 1];
    const side = p.playerColor === 'w' ? 'White' : 'Black';
    const level = p.adaptive ? 'Adaptive' :
      ChessyLevelPresets.get(ChessyLevelPresets.ORDER[p.level / 4]).label;
    const when = 'Game ' + number + ' of ' + series.length + ' · ' + date.format(p.createdAt);
    const match = result + ' as ' + side + ' vs ' + level + ' (' + p.opponent + ')';
    const delta = p.delta === null ? '' : ' (' + (p.delta > 0 ? '+' : '') + p.delta + ')';
    const estimate = 'Elo ' + p.rating + delta + ' · range ' + interval(p);
    $('ratingDetail').replaceChildren(element('span', when), element('strong', match), element('span', estimate));
    slider.setAttribute('aria-valuetext', [when, match, estimate].join('. '));
  }

  slider.addEventListener('input', () => select(slider.valueAsNumber - 1));
  $('ratingPrev').addEventListener('click', () => select(selected - 1));
  $('ratingNext').addEventListener('click', () => select(selected + 1));
  $('ratingReview').addEventListener('click', function () {
    if (series[selected]) CoachReview.openArchivedGame(series[selected].id);
  });
  chart.addEventListener('click', function (event) {
    const bounds = chart.getBoundingClientRect();
    const fraction = (event.clientX - bounds.left - LEFT) / (bounds.width - LEFT - RIGHT);
    select(Math.round(Math.max(0, Math.min(1, fraction)) * (series.length - 1)));
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(draw).observe(chart);
  else window.addEventListener('resize', draw);

  // Show numerator and denominator next to each bar. Missing evidence
  // stays distinct from an observed zero, including for unreviewed games.
  function valueCell({ count, total }) {
    const td = element('td');
    if (!total) {
      td.textContent = '—';
      td.setAttribute('aria-label', 'No sample');
      return td;
    }
    td.textContent = count + '/' + total;
    const fill = element('span');
    fill.style.width = (100 * count / total) + '%';
    const track = element('div');
    track.appendChild(fill);
    td.appendChild(track);
    return td;
  }

  function renderTrends({ size, rows }) {
    const note = $('trendsNote');
    const container = $('trendsRows');
    if (!size) {
      note.textContent = 'Finish four computer games to compare your openings, tactics, strategy and mistakes.';
      return;
    }
    note.textContent = 'Last ' + size + ' games compared with the previous ' + size +
      '. A dash means there were no qualifying games.';
    const table = element('table');
    const head = table.createTHead().insertRow();
    for (const label of ['Pattern', 'Earlier', 'Recent']) {
      const th = element('th', label);
      th.scope = 'col';
      head.appendChild(th);
    }
    let section, body;
    for (const row of rows) {
      if (section !== row.group) {
        section = row.group;
        body = table.createTBody();
        const group = element('th', section);
        group.colSpan = 3;
        group.scope = 'rowgroup';
        body.insertRow().appendChild(group);
      }
      const th = element('th', row.label);
      th.scope = 'row';
      body.insertRow().append(th, valueCell(row.earlier), valueCell(row.recent));
    }
    const help = element('details');
    help.append(element('summary', 'How to read these counts'),
      element('p', 'Opening points count a win as 1 and a draw as ½. Other rows count games with that pattern. A higher count can reflect a change of style or a deliberate sacrifice.'),
      element('p', 'Strategy includes games where you made ten moves. Forks count a knight attacking at least two kings, queens or rooks. Recurring lesson causes count only games with a lesson you saved for your own move.'));
    container.replaceChildren(table, help);
  }

  function clear() {
    series = [];
    selected = 0;
    cursor = null;
    $('playInsights').hidden = $('ratingPanel').hidden = $('skillTrends').hidden = true;
    for (const id of ['eloChart', 'currentElo', 'eloRange', 'ratingNote', 'ratingDetail', 'trendsRows', 'trendsNote']) {
      $(id).replaceChildren();
    }
    slider.removeAttribute('aria-valuetext');
    slider.max = slider.value = 1;
  }

  function render(points, trends) {
    clear();
    if (!points.length) return;
    series = points;
    const latest = points[points.length - 1];
    $('currentElo').textContent = latest.rating;
    $('eloRange').textContent = interval(latest);
    $('ratingNote').textContent = 'Provisional · ' + points.length +
      (points.length === 1 ? ' computer game' : ' computer games') + ' in this browser';
    slider.max = points.length;
    slider.disabled = points.length === 1;
    renderTrends(trends);
    $('playInsights').hidden = $('ratingPanel').hidden = $('skillTrends').hidden = false;
    select(points.length - 1);
    draw();
  }

  window.ChessyRatingView = Object.freeze({ render, clear });
})();
