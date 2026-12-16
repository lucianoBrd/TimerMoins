import test from 'node:test';
import assert from 'node:assert/strict';
// Data URL keeps this standalone test independent of package.json's module type.
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../public/engine.js', import.meta.url), 'utf8');
const { DEFAULT_CONFIGS, buildTimeline, validateConfig, formatTime, TimerEngine } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

function clocked(mode = 'tabata', config = DEFAULT_CONFIGS[mode]) {
  let milliseconds = 100000;
  const events = [];
  const now = () => milliseconds;
  const engine = new TimerEngine(mode, config, { now, onEvent: event => events.push(event) });
  return { engine, events, now, advance: seconds => { milliseconds += seconds * 1000; } };
}

test('observed Tabata preset is 09:50, ends on work then cooldown', () => {
  const phases = buildTimeline('tabata', DEFAULT_CONFIGS.tabata);
  assert.equal(phases.reduce((s, p) => s + p.duration, 0), 590);
  assert.deepEqual(phases.map(p => p.kind), [
    'prepare', 'work', 'rest', 'work', 'rest', 'work', 'rest', 'work', 'restBetween',
    'work', 'rest', 'work', 'rest', 'work', 'rest', 'work', 'restBetween',
    'work', 'rest', 'work', 'rest', 'work', 'rest', 'work', 'cooldown',
  ]);
});

test('zero inter-cycle recovery falls back to rest; zeros add no phases', () => {
  const phases = buildTimeline('tabata', { prepare: 0, work: 1, rest: 2, rounds: 1, cycles: 2, restBetween: 0, cooldown: 0 });
  assert.deepEqual(phases.map(p => [p.kind, p.duration]), [['work', 1], ['rest', 2], ['work', 1]]);
  assert.deepEqual(buildTimeline('rounds', { prepare: 0, work: 1, rest: 0, rounds: 2, cooldown: 0 }).map(p => p.kind), ['work', 'work']);
});

test('rounds has no rest after the final work interval', () => {
  assert.equal(buildTimeline('rounds', DEFAULT_CONFIGS.rounds).reduce((s, p) => s + p.duration, 0), 200);
  assert.deepEqual(buildTimeline('rounds', DEFAULT_CONFIGS.rounds).map(p => p.kind), ['prepare', 'work', 'rest', 'work', 'rest', 'work', 'rest', 'work', 'cooldown']);
});

test('phase boundaries and delayed snapshots use elapsed timestamps', () => {
  const c = clocked();
  assert.equal(c.engine.snapshot().phase.kind, 'prepare');
  c.engine.start();
  c.advance(5);
  assert.equal(c.engine.snapshot().phase.kind, 'work');
  c.advance(88.125);
  const s = c.engine.snapshot();
  assert.equal(s.elapsed, 93.125);
  assert.equal(s.phase.kind, 'rest');
  assert.equal(s.phaseRemaining, 1.875);
  assert.equal(s.roundsLeft, 2);
  assert.equal(s.cyclesLeft, 3);
});

test('pause excludes all wall time spent paused and resume does not drift', () => {
  const c = clocked();
  c.engine.start();
  c.advance(3.125);
  assert.equal(c.engine.pause().elapsed, 3.125);
  c.advance(100);
  assert.equal(c.engine.snapshot().elapsed, 3.125);
  c.engine.start();
  c.advance(1.875);
  assert.equal(c.engine.snapshot().phase.kind, 'work');
  assert.equal(c.engine.snapshot().elapsed, 5);
});

test('round and cycle counters follow work, recovery and final cooldown boundaries', () => {
  const c = clocked();
  c.engine.start();
  const counters = () => { const s = c.engine.snapshot(); return [s.phase?.kind, s.roundsLeft, s.cyclesLeft]; };
  assert.deepEqual(counters(), ['prepare', 4, 3]);
  c.advance(5);
  assert.deepEqual(counters(), ['work', 4, 3]);
  c.advance(30);
  assert.deepEqual(counters(), ['rest', 3, 3]);
  c.advance(135);
  assert.deepEqual(counters(), ['restBetween', 4, 2]);
  c.advance(30);
  assert.deepEqual(counters(), ['work', 4, 2]);
  c.advance(360);
  assert.deepEqual(counters(), ['cooldown', 0, 0]);
});

test('phase and last-three countdown events are ordered and emitted once', () => {
  const c = clocked('rounds', { prepare: 3, work: 4, rounds: 1, rest: 0, cooldown: 0 });
  c.engine.start();
  c.advance(7);
  assert.equal(c.engine.snapshot().status, 'complete');
  c.engine.snapshot();
  assert.deepEqual(c.events.map(e => [e.type, e.elapsed]), [
    ['phase', 0], ['countdown', 0], ['countdown', 1], ['countdown', 2],
    ['phase', 3], ['countdown', 4], ['countdown', 5], ['countdown', 6], ['complete', 7],
  ]);
});

test('completion clamps elapsed and reset restores initial counters', () => {
  const c = clocked();
  c.engine.start();
  c.advance(900);
  const s = c.engine.snapshot();
  assert.equal(s.status, 'complete');
  assert.equal(s.elapsed, 590);
  assert.equal(s.remaining, 0);
  assert.equal(s.phase, null);
  assert.equal(c.events.filter(e => e.type === 'complete').length, 1);
  assert.equal(c.engine.reset().status, 'idle');
  assert.equal(c.engine.snapshot().roundsLeft, 4);
});

test('stopwatch preparation is followed by unbounded time and recurring laps', () => {
  const c = clocked('stopwatch', { prepare: 5, lap: 10 });
  c.engine.start();
  c.advance(4);
  assert.equal(c.engine.snapshot().phaseRemaining, 1);
  c.advance(26);
  const s = c.engine.snapshot();
  assert.equal(s.phase.kind, 'stopwatch');
  assert.equal(s.phaseElapsed, 25);
  assert.equal(s.lap, 3);
  assert.equal(s.lapProgress, 0.5);
  assert.equal(s.total, Infinity);
  assert.deepEqual(c.events.filter(e => e.type === 'lap').map(e => e.lap), [1, 2]);
  c.engine.snapshot();
  assert.equal(c.events.filter(e => e.type === 'lap').length, 2);
});

test('stopwatch with sound-each disabled still counts upwards', () => {
  const c = clocked('stopwatch', { prepare: 0, lap: 0 });
  c.engine.start();
  c.advance(3600.12);
  assert.equal(c.engine.snapshot().phaseElapsed, 3600.12);
  assert.equal(c.engine.snapshot().lap, 0);
  assert.equal(c.events.filter(e => e.type === 'lap').length, 0);
});

test('running restore accounts for closed-page time without replaying old events', () => {
  const c = clocked('stopwatch', { prepare: 2, lap: 5 });
  c.engine.start();
  c.advance(7);
  const saved = JSON.parse(JSON.stringify(c.engine.serialize()));
  c.advance(10);
  const events = [];
  const restored = TimerEngine.restore(saved, { now: c.now, onEvent: e => events.push(e) });
  assert.equal(restored.snapshot().phaseElapsed, 15);
  assert.deepEqual(events.filter(e => e.type === 'lap').map(e => e.lap), [2, 3]);
});

test('paused restore preserves paused elapsed and configuration is isolated', () => {
  const config = { ...DEFAULT_CONFIGS.tabata };
  const c = clocked('tabata', config);
  config.work = 999;
  c.engine.start();
  c.advance(4);
  c.engine.pause();
  const saved = c.engine.serialize();
  c.advance(1000);
  const restored = TimerEngine.restore(saved, { now: c.now });
  assert.equal(restored.snapshot().elapsed, 4);
  assert.equal(restored.snapshot().status, 'paused');
  assert.equal(restored.config.work, 30);
});

test('years of closed-page stopwatch time preserve exact state with bounded replay', () => {
  const c = clocked('stopwatch', { prepare: 5, lap: 1 });
  c.engine.start();
  const saved = c.engine.serialize();
  const years = 20 * 365 * 24 * 60 * 60;
  c.advance(years + 5.25);
  const events = [];
  const restored = TimerEngine.restore(saved, { now: c.now, onEvent: e => events.push(e) });
  const s = restored.snapshot();
  assert.equal(s.phaseElapsed, years + 0.25);
  assert.equal(s.lap, years + 1);
  assert.equal(s.lapProgress, 0.25);
  assert.equal(events.filter(e => e.type === 'lap').length, 32);
  assert.deepEqual(events.find(e => e.type === 'laps-skipped'), {
    type: 'laps-skipped', elapsed: 5 + years - 32, fromLap: 1, toLap: years - 32, count: years - 32,
  });
  assert.equal(events.at(-1).lap, years);
  const count = events.length;
  restored.snapshot();
  assert.equal(events.length, count);
  c.advance(1);
  restored.snapshot();
  assert.equal(events.at(-1).lap, years + 1);
});

test('a backwards clock correction does not rewind or stall a running workout', () => {
  const c = clocked();
  c.engine.start();
  c.advance(10);
  assert.equal(c.engine.snapshot().elapsed, 10);
  c.advance(-3600);
  assert.equal(c.engine.snapshot().elapsed, 10);
  c.advance(2);
  assert.equal(c.engine.snapshot().elapsed, 12);
  const restored = TimerEngine.restore(c.engine.serialize(), { now: c.now });
  c.advance(3);
  assert.equal(restored.snapshot().elapsed, 15);
});

test('formats seconds, tenths and hundredths with correct countdown rounding', () => {
  assert.equal(formatTime(65.999), '01:05');
  assert.equal(formatTime(65.001, 'seconds', true), '01:06');
  assert.equal(formatTime(65.19, 'tenths'), '1:05.1');
  assert.equal(formatTime(65.191, 'hundredths', true), '01:05.20');
  assert.equal(formatTime(59.999, 'hundredths', true), '01:00.00');
  assert.equal(formatTime(-2), '00:00');
});

test('invalid durations, counts and persistence cannot enter the engine', () => {
  for (const value of [-1, 3600, NaN, 1.2, '', null, true]) assert.throws(() => validateConfig('tabata', { work: value }));
  for (const value of [0, 100, 1.1]) assert.throws(() => validateConfig('tabata', { rounds: value }));
  assert.equal(validateConfig('tabata', { work: '15' }).work, 15);
  assert.throws(() => TimerEngine.restore({ version: 1, mode: 'tabata', status: 'running' }));
});
