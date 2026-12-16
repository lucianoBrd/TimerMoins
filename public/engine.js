/**
 * TimerPlus timing core. All durations exposed by this module are in seconds;
 * only the injected clock and the versioned persistence record use milliseconds.
 * Call snapshot() to advance the clock and receive ordered, once-only events.
 * A stopwatch's elapsed includes preparation; phaseElapsed excludes it.
 * A long stopwatch catch-up emits at most 32 individual lap events. Older laps
 * are represented by one `laps-skipped` event with fromLap, toLap and count.
 */
const MAX_REPLAY_LAPS = 32;
export const DEFAULT_CONFIGS = Object.freeze({
  tabata: Object.freeze({ prepare: 5, work: 30, rest: 15, rounds: 4, cycles: 3, restBetween: 30, cooldown: 30 }),
  rounds: Object.freeze({ prepare: 5, work: 30, rest: 15, rounds: 4, cooldown: 30 }),
  stopwatch: Object.freeze({ prepare: 5, lap: 10 }),
});

export function validateConfig(mode, raw = {}) {
  if (!Object.hasOwn(DEFAULT_CONFIGS, mode)) throw new Error('Type de minuteur inconnu.');
  const defaults = DEFAULT_CONFIGS[mode];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Réglages du minuteur invalides.');
  const result = {};
  for (const key of Object.keys(defaults)) {
    const input = raw[key] === undefined ? defaults[key] : raw[key];
    const value = typeof input === 'string' && input.trim() !== '' ? Number(input) : input;
    const count = key === 'rounds' || key === 'cycles';
    const min = count || key === 'work' ? 1 : 0;
    const max = count ? 99 : 3599;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`La valeur « ${key} » doit être un entier entre ${min} et ${max}.`);
    }
    result[key] = value;
  }
  return result;
}

/** No trailing rest: inter-cycle recovery replaces the ordinary last-round rest. */
export function buildTimeline(mode, raw) {
  const c = validateConfig(mode, raw);
  const timeline = [];
  const cycles = mode === 'tabata' ? c.cycles : 1;
  const rounds = mode === 'stopwatch' ? 0 : c.rounds;
  const add = (kind, duration, round = 0, cycle = 0, roundsLeft = rounds, cyclesLeft = cycles) => {
    if (duration <= 0) return;
    timeline.push(Object.freeze({ key: `${kind}-${timeline.length}`, kind, duration, round, cycle, roundsLeft, cyclesLeft }));
  };
  add('prepare', c.prepare);
  if (mode === 'stopwatch') {
    add('stopwatch', Infinity, 0, 0, 0, 0);
    return timeline;
  }
  for (let cycle = 1; cycle <= cycles; cycle++) {
    for (let round = 1; round <= rounds; round++) {
      add('work', c.work, round, cycle, rounds - round + 1, cycles - cycle + 1);
      if (round < rounds) {
        add('rest', c.rest, round, cycle, rounds - round, cycles - cycle + 1);
      } else if (cycle < cycles) {
        const recovery = c.restBetween > 0;
        add(recovery ? 'restBetween' : 'rest', recovery ? c.restBetween : c.rest, round, cycle, rounds, cycles - cycle);
      }
    }
  }
  add('cooldown', c.cooldown, rounds, cycles, 0, 0);
  return timeline;
}

export function formatTime(seconds, format = 'seconds', countdown = false) {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const factor = format === 'tenths' ? 10 : format === 'hundredths' ? 100 : 1;
  // The epsilon avoids a spurious 00:02.01 at a mathematically exact boundary.
  const units = countdown ? Math.ceil(safe * factor - 1e-7) : Math.floor(safe * factor + 1e-7);
  const whole = Math.floor(units / factor);
  const minutes = Math.floor(whole / 60);
  const secs = String(whole % 60).padStart(2, '0');
  if (factor === 1) return `${String(minutes).padStart(2, '0')}:${secs}`;
  const fraction = String(units % factor).padStart(factor === 10 ? 1 : 2, '0');
  return `${factor === 10 ? minutes : String(minutes).padStart(2, '0')}:${secs}.${fraction}`;
}

export class TimerEngine {
  constructor(mode, config, { now = Date.now, onEvent = () => {} } = {}) {
    this.mode = mode;
    this.config = Object.freeze(validateConfig(mode, config));
    this.timeline = Object.freeze(buildTimeline(mode, this.config));
    this.total = this.timeline.reduce((sum, phase) => sum + phase.duration, 0);
    this._now = now;
    this._onEvent = onEvent;
    this._status = 'idle';
    this._elapsedMs = 0;
    this._startedAt = null;
    this._eventTime = -1;
    this._maxElapsed = 0;
  }

  start() {
    if (this._status === 'running') return this.snapshot();
    if (this._status === 'complete') this.reset();
    this._startedAt = this._now();
    this._status = 'running';
    return this.snapshot();
  }

  pause() {
    const current = this.snapshot();
    if (this._status === 'running') {
      this._elapsedMs = current.elapsed * 1000;
      this._startedAt = null;
      this._status = 'paused';
    }
    return this.snapshot();
  }

  reset() {
    this._status = 'idle';
    this._elapsedMs = 0;
    this._startedAt = null;
    this._eventTime = -1;
    this._maxElapsed = 0;
    return this.snapshot();
  }

  snapshot() {
    const clock = this._status === 'running' ? this._now() : null;
    let raw = this._elapsedMs / 1000 + (this._status === 'running' ? Math.max(0, clock - this._startedAt) / 1000 : 0);
    if (this._status === 'running' && raw < this._maxElapsed) {
      // A system-clock correction must neither rewind the workout nor freeze it
      // until the old wall-clock time returns. Resume from the last observation.
      this._elapsedMs = this._maxElapsed * 1000;
      this._startedAt = clock;
      raw = this._maxElapsed;
    }
    const elapsed = Math.min(this.total, Math.max(raw, this._maxElapsed));
    this._maxElapsed = elapsed;
    const events = this._status === 'running' ? this._eventsBetween(this._eventTime, elapsed) : [];
    if (this._status === 'running') {
      this._eventTime = elapsed;
      if (elapsed >= this.total) {
        this._status = 'complete';
        this._elapsedMs = this.total * 1000;
        this._startedAt = null;
        events.push({ type: 'complete', elapsed: this.total });
      }
    }
    let start = 0;
    let index = 0;
    while (index < this.timeline.length && elapsed >= start + this.timeline[index].duration) {
      start += this.timeline[index].duration;
      index++;
    }
    const phase = this.timeline[index] ?? null;
    const phaseElapsed = phase ? Math.max(0, elapsed - start) : 0;
    const isStopwatch = phase?.kind === 'stopwatch';
    const lapLength = this.mode === 'stopwatch' ? this.config.lap : 0;
    const snapshot = {
      status: this._status,
      elapsed,
      remaining: this.total === Infinity ? Infinity : Math.max(0, this.total - elapsed),
      total: this.total,
      phase,
      next: this.timeline[index + 1] ?? null,
      index,
      phaseRemaining: phase ? Math.max(0, phase.duration - phaseElapsed) : 0,
      phaseElapsed,
      progress: phase && Number.isFinite(phase.duration) ? phaseElapsed / phase.duration : this._status === 'complete' ? 1 : 0,
      overallProgress: Number.isFinite(this.total) ? elapsed / this.total : 0,
      roundsLeft: phase?.roundsLeft ?? 0,
      cyclesLeft: phase?.cyclesLeft ?? 0,
      lap: isStopwatch && lapLength > 0 ? Math.floor(phaseElapsed / lapLength) + 1 : 0,
      lapProgress: isStopwatch && lapLength > 0 ? (phaseElapsed % lapLength) / lapLength : 0,
    };
    for (const event of events) this._onEvent(event);
    return snapshot;
  }

  _eventsBetween(previous, elapsed) {
    const events = [];
    let start = 0;
    for (let index = 0; index < this.timeline.length; index++) {
      const phase = this.timeline[index];
      if (start > elapsed) break;
      if (start > previous) events.push({ type: 'phase', elapsed: start, phase, index });
      if (phase.kind === 'stopwatch') {
        if (this.config.lap > 0) {
          let first = Math.max(1, Math.floor((previous - start) / this.config.lap) + 1);
          const last = Math.floor((elapsed - start) / this.config.lap);
          const count = last - first + 1;
          if (count > MAX_REPLAY_LAPS) {
            const toLap = last - MAX_REPLAY_LAPS;
            events.push({ type: 'laps-skipped', elapsed: start + toLap * this.config.lap, fromLap: first, toLap, count: count - MAX_REPLAY_LAPS });
            first = toLap + 1;
          }
          for (let lap = first; lap <= last; lap++) {
            events.push({ type: 'lap', elapsed: start + lap * this.config.lap, lap });
          }
        }
        break;
      }
      for (let seconds = Math.min(3, phase.duration); seconds >= 1; seconds--) {
        const time = start + phase.duration - seconds;
        if (time > previous && time <= elapsed) events.push({ type: 'countdown', elapsed: time, seconds, phase, index });
      }
      start += phase.duration;
    }
    return events;
  }

  serialize() {
    this.snapshot();
    return {
      version: 1,
      mode: this.mode,
      config: { ...this.config },
      status: this._status,
      elapsedMs: this._elapsedMs,
      startedAt: this._startedAt,
      eventTime: this._eventTime,
      maxElapsed: this._maxElapsed,
    };
  }

  static restore(record, options = {}) {
    if (!record || record.version !== 1 || !['idle', 'running', 'paused', 'complete'].includes(record.status)
      || !Number.isFinite(record.elapsedMs) || record.elapsedMs < 0
      || !Number.isFinite(record.eventTime) || record.eventTime < -1
      || !Number.isFinite(record.maxElapsed) || record.maxElapsed < 0
      || (record.status === 'running' && !Number.isFinite(record.startedAt))) {
      throw new Error('La sauvegarde du minuteur est invalide.');
    }
    const engine = new TimerEngine(record.mode, record.config, options);
    engine._status = record.status;
    engine._elapsedMs = Math.min(engine.total * 1000, record.elapsedMs);
    engine._startedAt = record.status === 'running' ? record.startedAt : null;
    engine._eventTime = record.eventTime;
    engine._maxElapsed = Math.min(engine.total, record.maxElapsed);
    return engine;
  }
}
