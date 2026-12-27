/*
 * Difficulty-preset contract: stable storage IDs, explicit target bands,
 * monotonic work budgets, no depth-0 Easy case on the frozen position family,
 * and frozen pre-removal WASM signatures below the first shipped budget.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const bench = require('../experiments/wasm/bench.js');
const Presets = require('../assets/level-presets.js');

let passed = 0;
let failed = 0;
function check(ok, label, detail) {
  if (ok) {
    passed++;
    console.log('  ok  ' + label);
  } else {
    failed++;
    console.error('FAIL  ' + label + (detail ? ' — ' + detail : ''));
  }
}

(async function () {
  const expected = [
    // [id, label, target, nodeLimit, maxDepth, timeMs]
    ['1', 'Easy', '1500', 10000, 2, 5000],
    ['2', 'Medium', '1700', 10000, 30, 5000],
    ['3', 'Hard', '1900', 36000, 30, 5000],
    ['5', 'Expert', '2100', 230000, 30, 5000],
    ['master', 'Master', '2300+', null, 111, 8000]
  ];
  check(JSON.stringify(Presets.ORDER) ===
      JSON.stringify(expected.map(function (row) { return row[0]; })),
    'legacy difficulty IDs and display order stay stable');
  check(expected.every(function (row) {
    const preset = Presets.get(row[0]);
    return preset && Object.isFrozen(preset) &&
      preset.label === row[1] && preset.target === row[2] &&
      preset.nodeLimit === row[3] &&
      preset.maxDepth === row[4] &&
      preset.timeMs === row[5] &&
      preset.quiesce === true;
  }), 'all five target bands map to the declared immutable search presets');
  check(Presets.get('unknown') === null && Object.isFrozen(Presets.LEVELS),
    'unknown IDs fail closed and the preset table is immutable');

  const adaptiveNodes = [
    10000, 10000, 10000, 10000, 10000, 13774, 18974, 26135, 36000,
    57235, 90995, 144668, 230000, 460000, 920000, 1840000, null
  ];
  check(adaptiveNodes.every(function (nodes, step) {
    const cfg = Presets.adaptive(step);
    return Presets.validStep(step) && Object.isFrozen(cfg) &&
      cfg.label === 'Adaptive ' + (step + 1) + '/17' && !cfg.target &&
      cfg.nodeLimit === nodes && cfg.quiesce === true &&
      cfg.maxDepth === (step < 4 ? 2 + step : step === 16 ? 111 : 30) &&
      cfg.timeMs === (step <= 12 ? 5000 : [5750, 6500, 7250, 8000][step - 13]);
  }), '17 adaptive steps interpolate fixed budgets without claiming ratings');
  check(adaptiveNodes.every(function (nodes, step) {
    const timed = Presets.forClock('adaptive', 2000, 3000, step);
    const untimed = Presets.forClock('adaptive', null, 0, step);
    return timed.timeMs === 500 && Object.isFrozen(timed) &&
      timed.nodeLimit === nodes && timed.maxDepth === untimed.maxDepth &&
      untimed.timeMs === Presets.adaptive(step).timeMs &&
      Presets.forClock('adaptive', 0, 0, step).timeMs === 1;
  }), 'adaptive games share clock and retry limits without changing the step');
  check(Presets.get('adaptive') === null &&
    [undefined, null, false, '4', [4], {}, -1, 4.5, 17, NaN, Infinity].every(function (step) {
      return !Presets.validStep(step) && Presets.adaptive(step) === null &&
        Presets.forClock('adaptive', null, 0, step) === null;
    }), 'adaptive play requires a valid numeric step even without a clock');

  const wasmPath = path.join(__dirname, '..', 'assets', 'chessy-ai-fast.wasm');
  const wasm = await bench.loadWasmEngine(wasmPath, 'shipped');
  const easy = Presets.get('1');
  const shallow = [];
  const nondeterministic = [];
  const frozenRegressions = [];
  for (const [name, fen] of bench.POSITIONS) {
    const opts = {
      maxDepth: easy.maxDepth,
      nodeLimit: easy.nodeLimit,
      timeMs: easy.timeMs,
      quiesce: easy.quiesce
    };
    const wasmResult = wasm.search(fen, opts);
    if (wasmResult.depth < 1 || !wasmResult.move) shallow.push(name);
    const repeatDiffs = bench.signatureDifferences(
      wasm.search(fen, opts), wasmResult);
    if (repeatDiffs.length) {
      nondeterministic.push(name + ': ' + repeatDiffs.join('; '));
    }

    // The first shipped level starts at 10k nodes. Preserve the reviewed r69
    // tree at a 5k checkpoint without retaining a second search
    // implementation solely as an oracle.
    const frozenOpts = {
      maxDepth: 30,
      nodeLimit: 5000,
      timeMs: 0,
      quiesce: true
    };
    const expectedFrozen = bench.frozenSignature(name, frozenOpts);
    const frozenDiffs = expectedFrozen
      ? bench.signatureDifferences(
        wasm.search(fen, frozenOpts), expectedFrozen)
      : ['missing frozen signature'];
    if (frozenDiffs.length) {
      frozenRegressions.push(name + ': ' + frozenDiffs.join('; '));
    }
  }
  check(shallow.length === 0,
    'Easy completes at least depth 1 across all frozen position families',
    shallow.join(', '));
  check(nondeterministic.length === 0,
    'Easy is deterministic across repeated WASM searches',
    nondeterministic.slice(0, 3).join(' | '));
  check(frozenRegressions.length === 0,
    'the 5k checkpoint matches frozen r69 signatures across all families',
    frozenRegressions.slice(0, 3).join(' | '));

  const expert = Presets.get('5');
  const expertShortfalls = [];
  for (const [name, fen] of bench.POSITIONS) {
    const result = wasm.search(fen, {
      maxDepth: expert.maxDepth,
      nodeLimit: expert.nodeLimit,
      timeMs: expert.timeMs,
      quiesce: expert.quiesce
    });
    if (!result.move || result.nodes !== expert.nodeLimit ||
        result.stopReason !== 'node-limit') {
      expertShortfalls.push(name + ': ' + result.stopReason +
        ' at ' + result.nodes + ' nodes');
    }
  }
  check(expertShortfalls.length === 0,
    'Expert reaches its full node target across the frozen WASM families',
    expertShortfalls.slice(0, 3).join(' | '));

  // Work never decreases with the level in any family, stays within each
  // cap, and strictly increases in total. (Easy and Medium share a 10k cap,
  // so a tactical family where depth 2 does not fit is legitimately equal.)
  let previousTotal = 0;
  let previousByFamily = null;
  let monotonic = true;
  for (const id of Presets.ORDER.slice(0, 4)) {
    const preset = Presets.get(id);
    let total = 0;
    const byFamily = bench.POSITIONS.map(function (row) {
      const result = wasm.search(row[1], {
        maxDepth: preset.maxDepth,
        nodeLimit: preset.nodeLimit,
        timeMs: preset.timeMs,
        quiesce: preset.quiesce
      });
      if (result.nodes > preset.nodeLimit || result.depth < 1) monotonic = false;
      total += result.nodes;
      return result.nodes;
    });
    if (total <= previousTotal || (previousByFamily && byFamily.some(function (n, i) {
      return n < previousByFamily[i];
    }))) monotonic = false;
    previousTotal = total;
    previousByFamily = byFamily;
  }
  check(monotonic, 'Easy through Expert perform non-decreasing, bounded, strictly larger total work');

  // Keep the binary read in this contract so a missing release asset fails
  // here even if the separate digest test is accidentally omitted.
  check(fs.statSync(wasmPath).size > 0, 'the default backend asset is present');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})().catch(function (error) {
  console.error('FAIL: ' + (error && error.stack || error));
  process.exitCode = 1;
});
