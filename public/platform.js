/** Browser services. Permissions are requested only by explicit user actions. */
export const defaultSettings = {
  sound: true, soundName: 'Censor', volume: 0.5, voice: true, voiceURI: '',
  ducking: true, ticking: true, vibration: false, torch: false,
  screenFlash: false, rotation: true, pale: false, format: 'seconds',
};

const browser = typeof window !== 'undefined';
const nav = typeof navigator !== 'undefined' ? navigator : {};
export const capabilities = Object.freeze({
  audio: browser && Boolean(window.AudioContext || window.webkitAudioContext),
  speech: browser && 'speechSynthesis' in window,
  vibration: typeof nav.vibrate === 'function',
  torch: Boolean(nav.mediaDevices?.getUserMedia),
  wakeLock: Boolean(nav.wakeLock?.request),
  notifications: browser && 'Notification' in window,
  fullscreen: typeof document !== 'undefined' && Boolean(document.documentElement.requestFullscreen),
});

let screenLock = null;
export async function requestWakeLock() {
  try {
    if (!capabilities.wakeLock || document.visibilityState !== 'visible') return false;
    if (screenLock && !screenLock.released) return true;
    screenLock = await nav.wakeLock.request('screen');
    const requested = screenLock;
    requested.addEventListener('release', () => { if (screenLock === requested) screenLock = null; });
    return true;
  } catch { return false; }
}
export async function releaseWakeLock() {
  const lock = screenLock;
  screenLock = null;
  try { if (lock && !lock.released) await lock.release(); } catch { /* OS may already have released it. */ }
}

export class Feedback {
  constructor(getSettings = () => defaultSettings) {
    this.getSettings = getSettings;
    this.context = null;
    this.gain = null;
    this.buffers = new Map();
    this.sources = new Set();
    this.tickSource = null;
    this.tickPending = null;
    this.stream = null;
    this.torchTrack = null;
    this.torchTimer = null;
    this.torchGeneration = 0;
    this.catalogPromise = null;
    this.lastError = '';
    this.stopped = 0;
  }

  settings() { return { ...defaultSettings, ...this.getSettings() }; }
  volume(value) {
    const number = Number(value ?? this.settings().volume);
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0.5;
  }

  async unlock() {
    try {
      if (!capabilities.audio) return false;
      if (!this.context || this.context.state === 'closed') {
        this.context = new (window.AudioContext || window.webkitAudioContext)();
        this.gain = this.context.createGain();
        this.gain.connect(this.context.destination);
      }
      if (this.context.state === 'suspended') await this.context.resume();
      this.lastError = '';
      return this.context.state === 'running';
    } catch (error) { this.lastError = error.message; return false; }
  }

  async buffer(name) {
    if (this.buffers.has(name)) return this.buffers.get(name);
    const promise = (async () => {
      if (!this.catalogPromise) {
        this.catalogPromise = fetch(new URL('./assets/catalog.json', import.meta.url))
          .then(response => { if (!response.ok) throw new Error('Catalogue audio indisponible'); return response.json(); });
      }
      const catalog = await this.catalogPromise;
      const entry = catalog.sounds.find(item => item.name === name);
      if (!entry) throw new Error(`Son inconnu : ${name}`);
      const response = await fetch(new URL(`./${entry.path}`, import.meta.url));
      if (!response.ok) throw new Error('Son indisponible');
      return this.context.decodeAudioData(await response.arrayBuffer());
    })();
    this.buffers.set(name, promise);
    try { return await promise; }
    catch (error) { this.buffers.delete(name); this.catalogPromise = null; throw error; }
  }

  async sound(name = 'Censor', volume) {
    const generation = this.stopped;
    try {
      if (!this.settings().sound || !await this.unlock()) return false;
      const buffer = await this.buffer(name);
      if (generation !== this.stopped) return false;
      const source = this.context.createBufferSource();
      const gain = this.context.createGain();
      source.buffer = buffer;
      gain.gain.value = this.volume(volume);
      source.connect(gain).connect(this.gain);
      this.sources.add(source);
      source.onended = () => { this.sources.delete(source); source.disconnect(); gain.disconnect(); };
      source.start();
      return true;
    } catch (error) { this.lastError = error.message; return false; }
  }

  async beep(frequency = 880, duration = 0.12, volume) {
    const generation = this.stopped;
    try {
      if (!this.settings().sound || !await this.unlock()) return false;
      if (generation !== this.stopped) return false;
      const oscillator = this.context.createOscillator();
      const gain = this.context.createGain();
      const now = this.context.currentTime;
      oscillator.frequency.value = Number.isFinite(frequency) ? frequency : 880;
      oscillator.type = 'sine';
      gain.gain.setValueAtTime(this.volume(volume), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + Math.max(0.02, duration));
      oscillator.connect(gain).connect(this.gain);
      this.sources.add(oscillator);
      oscillator.onended = () => { this.sources.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(now);
      oscillator.stop(now + Math.max(0.02, duration));
      return true;
    } catch (error) { this.lastError = error.message; return false; }
  }

  countdown(value) {
    if (this.settings().voice) this.speak(String(value));
    return this.beep(value === 1 ? 1100 : 880, 0.1);
  }

  speak(text) {
    try {
      const settings = this.settings();
      if (!settings.voice || !capabilities.speech || !text) return false;
      window.speechSynthesis.cancel();
      this.restoreGain();
      const utterance = new SpeechSynthesisUtterance(String(text));
      const voices = window.speechSynthesis.getVoices();
      utterance.voice = voices.find(voice => voice.voiceURI === settings.voiceURI)
        || voices.find(voice => voice.lang.toLowerCase().startsWith('fr')) || null;
      utterance.lang = utterance.voice?.lang || 'fr-FR';
      utterance.volume = this.volume();
      // The browser can duck this app's audio only, never music in another app.
      utterance.onstart = () => {
        if (settings.ducking && this.gain && this.context) this.gain.gain.setTargetAtTime(0.25, this.context.currentTime, 0.03);
      };
      utterance.onend = utterance.onerror = () => this.restoreGain();
      window.speechSynthesis.speak(utterance);
      return true;
    } catch (error) { this.lastError = error.message; this.restoreGain(); return false; }
  }

  restoreGain() {
    try { if (this.gain && this.context) this.gain.gain.setTargetAtTime(1, this.context.currentTime, 0.03); } catch { /* Context can be closed. */ }
  }

  async tick() {
    if (!this.settings().ticking || !this.settings().sound) return false;
    if (this.tickSource) return true;
    if (this.tickPending) return this.tickPending;
    const generation = this.stopped;
    const pending = (async () => {
      try {
        if (!await this.unlock()) return false;
        const buffer = await this.buffer('tickTock');
        if (generation !== this.stopped) return false;
        const source = this.context.createBufferSource();
        const gain = this.context.createGain();
        source.buffer = buffer;
        source.loop = true;
        gain.gain.value = this.volume() * 0.25;
        source.connect(gain).connect(this.gain);
        this.tickSource = source;
        this.sources.add(source);
        source.onended = () => {
          if (this.tickSource === source) this.tickSource = null;
          this.sources.delete(source);source.disconnect();gain.disconnect();
        };
        source.start();
        return true;
      } catch (error) { this.lastError = error.message; return false; }
    })();
    this.tickPending = pending;
    try { return await pending; }
    finally { if (this.tickPending === pending) this.tickPending = null; }
  }

  flash() {
    if (browser) window.dispatchEvent(new CustomEvent('timer-flash'));
  }

  async phase(text) {
    const settings = this.settings();
    const audio = settings.sound ? this.sound(settings.soundName) : Promise.resolve(false);
    this.speak(text);
    if (settings.vibration && capabilities.vibration) {
      try { nav.vibrate([150, 70, 150]); } catch { /* Unsupported platform. */ }
    }
    if (settings.screenFlash) this.flash();
    if (settings.torch && this.torchTrack) await this.blinkTorch();
    return audio;
  }

  async enableTorch() {
    // Call only from the explicit torch-toggle event handler, never on startup.
    const generation = ++this.torchGeneration;
    try {
      if (!capabilities.torch) { this.lastError = 'Caméra indisponible dans ce navigateur'; return false; }
      if (this.torchTrack?.readyState === 'live') return true;
      const stream = await nav.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (generation !== this.torchGeneration) { stream.getTracks().forEach(track => track.stop()); return false; }
      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      if (!track?.getCapabilities?.().torch) {
        this.disableTorch();
        this.lastError = 'Le flash de la caméra n’est pas disponible sur cet appareil';
        return false;
      }
      await track.applyConstraints({ advanced: [{ torch: false }] });
      this.torchTrack = track;
      this.lastError = '';
      return true;
    } catch (error) { this.disableTorch(); this.lastError = error.message; return false; }
  }

  async blinkTorch() {
    try {
      if (!this.torchTrack || this.torchTrack.readyState !== 'live') return false;
      clearTimeout(this.torchTimer);
      const track = this.torchTrack;
      await track.applyConstraints({ advanced: [{ torch: true }] });
      this.torchTimer = setTimeout(() => {
        if (track.readyState === 'live') track.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
      }, 250);
      return true;
    } catch (error) { this.lastError = error.message; return false; }
  }

  disableTorch() {
    this.torchGeneration++;
    clearTimeout(this.torchTimer);
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.torchTrack = null;
  }

  stop() {
    this.stopped++;
    for (const source of this.sources) { try { source.stop(); } catch { /* Already ended. */ } }
    this.sources.clear();
    this.tickSource = null;
    this.tickPending = null;
    try { if (capabilities.speech) window.speechSynthesis.cancel(); } catch { /* Browser shutdown. */ }
    try { if (capabilities.vibration) nav.vibrate(0); } catch { /* Unsupported platform. */ }
    this.restoreGain();
    clearTimeout(this.torchTimer);
    if (this.torchTrack?.readyState === 'live') this.torchTrack.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
  }
}
