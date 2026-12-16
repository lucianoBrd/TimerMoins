import { TimerEngine, DEFAULT_CONFIGS, validateConfig, buildTimeline, formatTime } from './engine.js';
import { Feedback, defaultSettings, requestWakeLock, releaseWakeLock } from './platform.js';
import { parseBackup } from './backup.js';

const $ = (s) => document.querySelector(s);
const e = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const copy = v => JSON.parse(JSON.stringify(v));
const MODES = {tabata:'Tabata',rounds:'Rounds',stopwatch:'Chronomètre'};
const FIELDS = {
  prepare:['Préparer','Compte à rebours avant de commencer'],
  work:['Exercice','Faire des exercices pendant'],
  rest:['Repos','Se reposer pendant'],
  rounds:['Rounds','Un round = un exercice + repos'],
  cycles:['Cycles','Un cycle correspond à N tours'],
  restBetween:['Repos entre les cycles','Intervalle de récupération'],
  cooldown:['Récupération',"Récupération après l’entraînement"],
  lap:['Tour de temps',"L’horloge émettra un son à chaque tour"],
};
const COLORS = ['#ffff28','#98ff34','#ff342a','#35a9df'];
const COLOR_NAMES = ['Jaune','Vert','Rouge','Bleu'];
const DEFAULT_COLORS = {prepare:0,work:1,rest:2,rounds:3,cycles:0,restBetween:0,cooldown:3,lap:1,stopwatch:1};
const SOUNDS = {
  'Air Horn':'Klaxon','Beep':'Bip','Bell Gong':'Son de la cloche','Boxing Gong':'Gong de boxe',
  'Censor':'Censure','Chinese Gong':'Gong chinois','Electromechanical Buzzer':'Sonnerie électromécanique',
  'Electronic Buzzer':'Sonnerie électronique','Gym Whistle':'Sifflet de gym','Hockey Buzzer':'Sonnerie de hockey',
  'Referee Whistle Long':"Long sifflet d’arbitre",'Referee Whistle':'Sifflet arbitre',
  'Sports Horn':'Signal sportif','Sports Whistle':'Sifflet sportif',
};
const STORE_KEY = 'timermoins-state-v1';
let storageOK = true;
function readStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return saved?.version === 1 ? saved : null;
  } catch { return null; }
}
const saved = readStore();
const state = {version:1,mode:MODES[saved?.mode] ? saved.mode : 'tabata',settings:{...defaultSettings},configs:{},colors:{},names:{},workouts:[]};
for (const key of Object.keys(defaultSettings)) {
  const v = saved?.settings?.[key];
  if (typeof v === typeof defaultSettings[key]) state.settings[key] = v;
}
state.settings.volume = Math.max(0, Math.min(1, state.settings.volume));
// A camera stream never survives a reload; enabling it again must be explicit.
state.settings.torch = false;
if (!Object.hasOwn(SOUNDS, state.settings.soundName)) state.settings.soundName = 'Censor';
if (!['seconds','tenths','hundredths'].includes(state.settings.format)) state.settings.format = 'seconds';
for (const mode of Object.keys(MODES)) {
  try { state.configs[mode] = validateConfig(mode, saved?.configs?.[mode]); }
  catch { state.configs[mode] = {...DEFAULT_CONFIGS[mode]}; }
  state.colors[mode] = {...DEFAULT_COLORS};
  for (const field of Object.keys(DEFAULT_COLORS)) {
    if (Number.isInteger(saved?.colors?.[mode]?.[field]) && saved.colors[mode][field] >= 0 && saved.colors[mode][field] <= 3) state.colors[mode][field] = saved.colors[mode][field];
  }
  state.names[mode] = typeof saved?.names?.[mode] === 'string' ? saved.names[mode].slice(0,80) : '';
}
for (const item of (Array.isArray(saved?.workouts) ? saved.workouts.slice(0,1000) : [])) {
  try {
    if (typeof item.id !== 'string' || !MODES[item.mode] || typeof item.name !== 'string') continue;
    state.workouts.push({id:item.id,mode:item.mode,name:item.name.slice(0,80),config:validateConfig(item.mode,item.config),colors:normalizeColors(item.colors)});
  } catch { /* Keep valid workouts when a single record is damaged. */ }
}
function normalizeColors(raw) {
  const colors = {...DEFAULT_COLORS};
  for (const key of Object.keys(colors)) if (Number.isInteger(raw?.[key]) && raw[key] >= 0 && raw[key] <= 3) colors[key] = raw[key];
  return colors;
}
let route = {name:'timer'};
let routeStack = [];
let draft = null;
let picker = null;
let editLibrary = false;
let installPrompt = null;
let offlineReady = false;
let toastTimeout;
let lastFrame = 0;
let lastSave = 0;
let lastTick = '';
let lastPhase = '';
const eventQueues = {tabata:[],rounds:[],stopwatch:[]};
const engines = {};
const feedback = new Feedback(() => state.settings);
for (const mode of Object.keys(MODES)) {
  const options = {onEvent:event=>eventQueues[mode].push(event)};
  try {
    engines[mode] = saved?.sessions?.[mode] ? TimerEngine.restore(saved.sessions[mode], options) : new TimerEngine(mode,state.configs[mode],options);
    if (JSON.stringify(engines[mode].config) !== JSON.stringify(state.configs[mode])) engines[mode] = new TimerEngine(mode,state.configs[mode],options);
  } catch { engines[mode] = new TimerEngine(mode,state.configs[mode],options); }
}
function persist() {
  try {
    const sessions = Object.fromEntries(Object.entries(engines).map(([mode,engine])=>[mode,engine.serialize()]));
    localStorage.setItem(STORE_KEY, JSON.stringify({...state,sessions}));
    storageOK = true;
  } catch {
    if (storageOK) toast('Le stockage est indisponible. Les modifications restent dans cette session.');
    storageOK = false;
  }
}
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(()=>$('#toast').classList.remove('visible'),4200);
}
function ask(title,message,yes='Oui') {
  return new Promise(resolve=>{
    const dialog = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    dialog.querySelector('[data-confirm=true]').textContent = yes;
    const close = answer => { dialog.close();dialog.removeEventListener('click',click);dialog.removeEventListener('cancel',cancel);resolve(answer); };
    const click = event => { if (event.target.dataset.confirm) close(event.target.dataset.confirm === 'true'); };
    const cancel = event => { event.preventDefault();close(false); };
    dialog.addEventListener('click',click);dialog.addEventListener('cancel',cancel);dialog.showModal();
  });
}
function icon(name) {
  const paths = {
    tabata:'<circle class="timer-fill" cx="24" cy="26" r="17"/><path d="M20 4h8M24 4v5M37 10l4 4"/><path class="timer-hand" d="M24 14v14l-3 4"/>',
    rounds:'<path d="M25 7a18 18 0 1 1-12 4M25 7v6M24 12v12l8 7"/>',
    stopwatch:'<circle cx="24" cy="25" r="18"/><circle cx="24" cy="25" r="1"/>',
    more:'<path d="M25 7a18 18 0 1 1-12 4M25 7v7"/>',
    intervals:'<path d="M25 7a18 18 0 1 1-12 4M25 7v7M24 13v11l7 6"/>',
    reset:'<path d="M33 13a16 16 0 1 0 6 15M33 13h-9M33 13v-9"/>',
    play:'<path d="M16 9l22 15-22 15Z"/>',
    pause:'<path d="M14 10h7v28h-7ZM28 10h7v28h-7Z"/>',
    gear:'<path d="m20 4 8 0 2 6 5 3 6-1 4 7-4 5 0 5 4 4-4 7-6-1-5 3-2 6h-8l-2-6-5-3-6 1-4-7 4-4v-5l-4-5 4-7 6 1 5-3Z" transform="translate(0 -2) scale(.95)"/><circle cx="23" cy="24" r="8"/>',
    volume:'<path d="M7 19h7l10-9v28L14 29H7ZM31 17q8 7 0 14M36 10q15 14 0 28"/>',
    star:'<path d="m24 3 6 14 15 1-12 10 4 16-13-8-13 8 4-16L3 18l15-1Z" fill="currentColor" stroke="none"/>',
    share:'<path d="M17 18H9v25h30V18h-8M24 31V3M15 12l9-9 9 9"/>',
    message:'<path d="M6 7h36v25H24L13 42V32H6ZM13 16h22M13 23h15"/>',
    download:'<path d="M24 3v27M14 20l10 10 10-10M7 32v11h34V32"/>',
    info:'<circle cx="24" cy="24" r="20"/><path d="M24 22v14M24 12v3"/>',
  };
  return `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]||paths.more}</svg>`;
}
function nav() {
  return `<nav class="bottom-nav" aria-label="Modes de minuteur">${[...Object.keys(MODES),'more'].map(mode=>`<button data-mode="${mode}" ${mode === state.mode?'aria-current="page"':''}>${icon(mode)}<span>${mode === 'more'?'Plus':MODES[mode]}</span></button>`).join('')}</nav>`;
}
function pageHeader(title,left='Retour',right='Fait',rightAction='close') {
  return `<header class="page-header">${left?`<button data-action="back">${left}</button>`:'<span></span>'}<h1>${e(title)}</h1>${right?`<button class="header-right" data-action="${rightAction}">${right}</button>`:'<span></span>'}</header>`;
}
function colorFor(kind) {
  const key = kind === 'stopwatch' ? 'lap' : kind;
  const colors = state.colors[state.mode] || DEFAULT_COLORS;
  const index = colors[key] ?? DEFAULT_COLORS[key] ?? 0;
  return ['var(--yellow)','var(--green)','var(--red)','var(--blue)'][index];
}
function phaseTitle(kind) { return kind === 'stopwatch'?'Chronomètre':FIELDS[kind]?.[0] || 'Exercice terminé'; }
function timerMarkup() {
  const mode = state.mode;
  return `<main class="screen timer-screen" aria-label="${MODES[mode]}">
    <header class="timer-header"><button class="icon-button" data-action="settings" aria-label="Paramètres">${icon('gear')}</button>
    <div class="timer-heading"><h1>${e(state.names[mode]||MODES[mode])}</h1><span class="total-time" id="total-time"></span></div>
    <button class="icon-button" data-action="intervals" aria-label="Intervalles">${icon('intervals')}</button>
    <button class="icon-button reset-button" data-action="reset" aria-label="Réinitialiser le minuteur">${icon('reset')}</button></header>
    <div class="timer-body ${mode !== 'tabata'?'single-counter':''}">
      <section class="phase"><h2 class="phase-name" id="phase-name"></h2><div class="phase-time" id="phase-time" role="timer" aria-live="off"></div><div class="phase-progress" id="phase-progress"></div></section>
      <section class="next-phase" aria-label="Intervalle suivant"><span class="next-name" id="next-name"></span><span class="next-time" id="next-time"></span></section>
      <section class="controls ${mode === 'stopwatch'?'stopwatch-controls':''}" aria-label="Commandes du minuteur">
      ${mode !== 'stopwatch'?'<div class="counter"><div class="counter-number" id="rounds-left"></div><div class="counter-caption">Rounds restants</div></div>':''}
      <button class="play-control" data-action="play" aria-label="Commencer"><span class="play-ring" id="play-icon">${icon('play')}</span><span class="play-caption" id="play-caption">Commencer</span></button>
      ${mode === 'tabata'?'<div class="counter cycles"><div class="counter-number" id="cycles-left"></div><div class="counter-caption">Cycles restants</div></div>':''}
      </section></div></main>`;
}
function compactTime(value) { return value<60?`:${String(value).padStart(2,'0')}`:formatTime(value); }
function intervalRows(config,colors) {
  return Object.keys(DEFAULT_CONFIGS[state.mode]).map(key=>{
    const [label,help] = FIELDS[key];
    const count = key === 'rounds'||key === 'cycles';
    const subtitle = key === 'cycles'?`Un cycle = ${config.rounds} round${config.rounds>1?'s':''}`:help;
    return `<button class="interval-row" data-field="${key}"><span><span class="row-title"><span class="dot" style="background:${COLORS[colors[key]??DEFAULT_COLORS[key]]}"></span>${label}</span><span class="row-subtitle">${e(subtitle)}</span></span><span class="row-value">${count?config[key]:compactTime(config[key])}<span class="chevron">›</span></span></button>`;
  }).join('');
}
function intervalsMarkup() {
  const items = state.workouts.filter(w=>w.mode===state.mode);
  return `<main class="screen">${pageHeader(MODES[state.mode],'Annuler','Enregistrer','save-intervals')}<div class="page-content">
    <h2 class="section-heading">Intervalles</h2><div class="rows">${intervalRows(draft.config,draft.colors)}</div>
    <button class="wide-action" data-action="add-workout">${icon('tabata')}Ajouter un nouveau minuteur</button>
    ${items.length?`<h2 class="section-heading">Mes exercices <button data-action="edit-library" style="float:right;color:var(--green)">${editLibrary?'Fait':'Éditer'}</button></h2><div class="rows">${items.map((w,i)=>`<div class="workout-row"><button class="workout-select" data-load="${e(w.id)}"><span class="workout-title">${e(w.name)}</span><span class="workout-details">${description(w.mode,w.config)}</span></button>${editLibrary?`<div class="workout-actions"><button class="move-action" data-move="${e(w.id)}" data-direction="-1" aria-label="Monter ${e(w.name)}" ${i===0?'disabled':''}>↑</button><button class="move-action" data-move="${e(w.id)}" data-direction="1" aria-label="Descendre ${e(w.name)}" ${i===items.length-1?'disabled':''}>↓</button><button data-edit="${e(w.id)}">Modifier</button><button class="delete-action" data-delete="${e(w.id)}" aria-label="Supprimer ${e(w.name)}">−</button></div>`:'<span class="chevron">›</span>'}</div>`).join('')}</div>`:''}
    </div></main>`;
}
function description(mode,config) {
  if (mode==='stopwatch') return `Préparer ${compactTime(config.prepare)} · Un son chaque ${compactTime(config.lap)}`;
  const total = buildTimeline(mode,config).reduce((sum,p)=>sum+p.duration,0);
  return `${config.rounds} round${config.rounds>1?'s':''}${mode==='tabata'?` × ${config.cycles} cycle${config.cycles>1?'s':''}`:''} · ${formatTime(total)}`;
}
function workoutMarkup() {
  return `<main class="screen">${pageHeader(draft.id?'Modifier la minuterie':'Ajouter un nouveau minuteur','Annuler',draft.id?'Enregistrer':'Ajouter','save-workout')}<div class="page-content">
    <label class="sr-only" for="workout-name">Nom de l’exercice</label><input id="workout-name" class="name-input" maxlength="80" placeholder="Entrer le nom de l’exercice ${e(MODES[state.mode])}" value="${e(draft.name)}" autocomplete="off">
    <div class="rows">${intervalRows(draft.config,draft.colors)}</div></div></main>`;
}
function pickerMarkup() {
  const count = picker.field==='rounds'||picker.field==='cycles';
  const numeric = (key,label,max,value,min=0)=>`<label>${label}<input id="picker-${key}" type="number" min="${min}" max="${max}" value="${value}" inputmode="numeric" aria-label="${label}"></label>`;
  const wheel = (key,selected,max,min=0)=>`<div class="wheel" role="listbox" aria-label="${key==='min'?'Minutes':key==='sec'?'Secondes':'Nombre'}" data-wheel="${key}"><div class="wheel-spacer"></div>${Array.from({length:max-min+1},(_,i)=>i+min).map(v=>`<button class="wheel-option" role="option" aria-selected="${v===selected}" data-wheel-value="${v}">${String(v).padStart(2,'0')}</button>`).join('')}<div class="wheel-spacer"></div></div>`;
  return `<main class="screen">${pageHeader(FIELDS[picker.field][0],'Retour','Fait','save-picker')}<div class="page-content picker-content">
    <div class="picker-wheels">${count?wheel('count',picker.value,99,1):`${wheel('min',Math.floor(picker.value/60),59)}<span class="wheel-label">Min</span>${wheel('sec',picker.value%60,59)}<span class="wheel-label">Sec</span>`}</div>
    <div class="picker-numeric">${count?numeric('count','Nombre',99,picker.value,1):numeric('min','Minutes',59,Math.floor(picker.value/60))+numeric('sec','Secondes',59,picker.value%60)}</div>
    <div class="color-palette" role="group" aria-label="Couleur de l’intervalle">${COLORS.map((c,i)=>`<button style="background:${c}" data-color="${i}" aria-label="${COLOR_NAMES[i]}" aria-pressed="${picker.color===i}">${picker.color===i?'✓':''}</button>`).join('')}</div>
    </div></main>`;
}
function toggleRow(key,label,subtitle='',supported=true) {
  return `<label class="setting-row ${supported?'':'row-disabled'}"><span>${label}${subtitle?`<span class="row-subtitle">${e(subtitle)}</span>`:''}</span><input type="checkbox" class="switch" role="switch" aria-label="${e(label)}" data-setting="${key}" ${state.settings[key]?'checked':''} ${supported?'':'disabled'}></label>`;
}
function settingsMarkup() {
  const voiceName = getVoices().find(v=>v.voiceURI===state.settings.voiceURI)?.name || 'Voix française par défaut';
  return `<main class="screen">${pageHeader('Paramètres','','Fait')}<div class="page-content"><div class="rows">
    ${toggleRow('sound','Effet sonore')}
    <button class="setting-row" data-action="sounds"><span>Type de sonorité</span><span class="row-value settings-value">${SOUNDS[state.settings.soundName]} <span class="chevron">›</span></span></button>
    <label class="setting-row volume-row">${icon('volume')}<span class="sr-only">Volume</span><input type="range" min="0" max="1" step="0.05" value="${state.settings.volume}" aria-label="Volume" data-setting="volume">${icon('volume')}</label>
    ${toggleRow('voice','Voice assist','', 'speechSynthesis' in window)}
    <button class="setting-row" data-action="voices"><span>Voix</span><span class="row-value settings-value">${e(voiceName)} <span class="chevron">›</span></span></button>
    ${toggleRow('ducking','Effet ducking','Réduire le volume des sons pendant le guidage vocal')}
    ${toggleRow('ticking','Son de cliquetis')}
    ${toggleRow('vibration','Vibration',navigator.vibrate?'':'Non prise en charge par ce navigateur',typeof navigator.vibrate==='function')}
    ${toggleRow('torch','Éclairage flash','Caméra compatible requise · premier plan uniquement',!!navigator.mediaDevices?.getUserMedia)}
    ${toggleRow('screenFlash',"Flash à l’écran",'Le flash de l’écran ne fonctionne qu’en mode premier plan')}
    ${toggleRow('rotation','Rotation','Autoriser la disposition paysage pendant l’exercice')}
    ${toggleRow('pale','Couleurs pâles')}
    <button class="setting-row" data-action="formats"><span>Format minuteur</span><span class="row-value">${formatTime(0,state.settings.format)} <span class="chevron">›</span></span></button>
    </div><p class="version">Version web · Référence 1.8.5</p><p class="support-note">Le navigateur ne permet pas de réduire le volume de la musique des autres applications. Les alarmes nécessitent que la PWA reste ouverte ; une fois rouverte, le minuteur retrouve le temps exact.</p></div></main>`;
}
function getVoices() { return window.speechSynthesis?.getVoices().filter(v=>v.lang.toLowerCase().startsWith('fr')) || []; }
function soundsMarkup() {
  return `<main class="screen">${pageHeader('Type de sonorité','Retour','Fait','back')}<div class="page-content">${Object.entries(SOUNDS).map(([name,label])=>`<div class="choice-row"><button class="choice-label ${state.settings.soundName===name?'selected':''}" data-sound="${e(name)}">${label}<span>${state.settings.soundName===name?'✓':''}</span></button><button class="choice-preview" data-preview-sound="${e(name)}" aria-label="Écouter ${e(label)}">${icon('play')}</button></div>`).join('')}</div></main>`;
}
function voicesMarkup() {
  const voices = getVoices();
  const all = [{voiceURI:'',name:'Voix française par défaut'},...voices];
  return `<main class="screen">${pageHeader('Voix','Retour','Fait','back')}<div class="page-content">${all.map(v=>`<div class="choice-row"><button class="choice-label ${state.settings.voiceURI===v.voiceURI?'selected':''}" data-voice="${e(v.voiceURI)}">${e(v.name)}<span>${state.settings.voiceURI===v.voiceURI?'✓':''}</span></button><button class="choice-preview" data-preview-voice="${e(v.voiceURI)}" aria-label="Écouter ${e(v.name)}">${icon('play')}</button></div>`).join('')}${!voices.length?'<p class="support-note">Les voix sont fournies par ton navigateur. La disponibilité hors ligne dépend des voix installées sur l’appareil.</p>':''}</div></main>`;
}
function formatsMarkup() {
  return `<main class="screen">${pageHeader('Format minuteur','Retour','Fait','back')}<div class="page-content">${['seconds','tenths','hundredths'].map(f=>`<div class="choice-row"><button class="choice-label ${state.settings.format===f?'selected':''}" data-format="${f}">${formatTime(0,f)}<span>${state.settings.format===f?'✓':''}</span></button></div>`).join('')}</div></main>`;
}
function moreMarkup() {
  const link = (name,label,action,color)=>`<button class="link-row" data-action="${action}"><span style="color:${color}">${icon(name)}</span><span>${label}</span><span class="chevron">›</span></button>`;
  return `<main class="screen">${pageHeader('Plus','','')}<div class="page-content"><div class="rows">
    ${link('star','Nous donner une note','rate','var(--yellow)')}
    ${link('more','Envoyer un feedback','feedback','#42c9a9')}
    ${link('message','En parler à un ami','share','#e75c89')}
    ${link('share','Partagez cette app','share','var(--blue)')}
    ${link('download','Installer l’application','install','var(--green)')}
    ${link('gear','Paramètres','settings','var(--yellow)')}
    ${link('info','À propos et aide','about','var(--blue)')}
    </div><p class="version">Version web · Référence 1.8.5</p><p class="offline-label" id="offline-status">${offlineReady?'Disponible hors connexion':navigator.onLine?'Préparation du mode hors connexion…':'Hors connexion'}</p></div></main>`;
}
function aboutMarkup() {
  return `<main class="screen">${pageHeader('À propos et aide','Retour','','back')}<div class="page-content"><article class="plain-body">
    <h2>TimerPlus pour le web</h2><p>Cette reconstruction personnelle reprend les trois minuteurs, le design et les ressources de TimerPlus 1.8.5 installé sur cet ordinateur. Elle est indépendante de VGFIT.</p>
    <h2>Utiliser les minuteurs</h2><p>Choisis Tabata, Rounds ou Chronomètre. Le bouton horloge ouvre les intervalles. Chaque intervalle possède une durée et une couleur. Enregistre tes réglages, puis appuie sur Commencer. La touche Espace met en pause ou reprend, R propose de réinitialiser.</p><p>Un round comprend l’exercice et le repos. À la fin d’un cycle Tabata, le repos entre cycles remplace le repos habituel. Le dernier exercice est suivi directement de la récupération.</p>
    <h2>Mes exercices</h2><p>Dans Intervalles, ajoute un nouveau minuteur et donne-lui un nom. Appuie sur son nom pour le charger. Éditer permet de le modifier, de le déplacer ou de le supprimer. Les données sont conservées dans ce navigateur.</p>
    <h2>Installation et hors connexion</h2><p>Dans Chrome ou Edge, utilise Installer l’application dans le menu du navigateur. Sur iPhone ou iPad, ouvre cette page dans Safari, puis Partager → Sur l’écran d’accueil. Sur Mac avec Safari, utilise Fichier → Ajouter au Dock. Une première ouverture connectée charge les polices et les sons pour les utilisations hors connexion.</p>
    <h2>Alarmes et fonctions de l’appareil</h2><p>Garde la PWA ouverte pendant l’entraînement. Les navigateurs peuvent suspendre les sons et l’exécution en arrière-plan ou écran verrouillé. Le temps est recalculé à la reprise, y compris après un rechargement. Le maintien de l’écran allumé est activé pendant le minuteur lorsque le navigateur le permet.</p><p>La voix, la vibration et le flash de caméra dépendent des capacités et autorisations de l’appareil. Les voix distantes peuvent nécessiter Internet. Le réglage Effet ducking agit sur les sons de cette PWA ; le volume des autres applications n’est pas accessible. Le flash à l’écran fonctionne au premier plan.</p>
    <h2>Données</h2><p>Les minuteurs et réglages restent sur cet appareil. Effacer les données du site les supprime. Exporte une sauvegarde pour les déplacer vers un autre navigateur.</p>
    <button class="wide-action" data-action="export">Exporter mes minuteurs</button><button class="wide-action" data-action="import">Importer une sauvegarde</button><input type="file" id="import-file" accept="application/json,.json" hidden>
    </article></div></main>`;
}
function feedbackMarkup() {
  return `<main class="screen">${pageHeader('Envoyer un feedback','Retour','Partager','send-feedback')}<div class="page-content"><div class="plain-body"><p>Décris ce qui s’est passé et le résultat attendu. Tu pourras choisir à qui envoyer ton message depuis la feuille de partage, ou le copier.</p><label for="feedback-message">Ton message</label><textarea id="feedback-message" class="feedback-input" rows="8" maxlength="4000" placeholder="Entrez le message texte"></textarea><p>Le message précisera la version web et le mode utilisé. Il ne contient ni tes minuteurs enregistrés ni tes réglages personnels.</p></div></div></main>`;
}
function render() {
  document.documentElement.classList.toggle('pale',state.settings.pale);
  document.documentElement.classList.toggle('portrait-locked',!state.settings.rotation);
  const markup = {timer:timerMarkup,intervals:intervalsMarkup,workout:workoutMarkup,picker:pickerMarkup,settings:settingsMarkup,sounds:soundsMarkup,voices:voicesMarkup,formats:formatsMarkup,more:moreMarkup,about:aboutMarkup,feedback:feedbackMarkup};
  $('#app').innerHTML = (markup[route.name]||timerMarkup)() + (['settings','sounds','voices','formats','about','feedback'].includes(route.name)?'':nav());
  if (route.name==='timer') { lastPhase='';updateTimer(); }
  if (route.name==='picker') initializeWheels();
}
function go(next) { routeStack.push(route);route=next;render(); }
function back() {
  if (route.name==='picker') picker=null;
  if (route.name==='workout') draft=draft.parent;
  route = routeStack.pop() || {name:state.mode==='more'?'more':'timer'};
  render();
}
function close() { routeStack=[];route={name:state.mode==='more'?'more':'timer'};draft=null;picker=null;render();persist(); }
function pauseCurrent() {
  if (engines[state.mode]) engines[state.mode].pause();
  if (eventQueues[state.mode]) eventQueues[state.mode]=[];
  feedback.stop();releaseWakeLock();persist();
}
function updateTimer() {
  const engine = engines[state.mode];
  if (!engine || route.name!=='timer') return;
  const snap = engine.snapshot();
  for (const event of eventQueues[state.mode].splice(0)) {
    if (snap.elapsed-event.elapsed>1.1 || document.hidden || snap.status==='paused' || snap.status==='idle') continue;
    if (event.type==='phase') {
      const title=phaseTitle(event.phase.kind);
      $('#announcer').textContent=title;
      feedback.phase(title);
    } else if (event.type==='countdown') {
      if(state.settings.sound) feedback.sound('Beep');
      if(state.settings.voice) feedback.speak(String(event.seconds));
    } else if (event.type==='lap') feedback.phase(`Tour ${event.lap}`);
    else if (event.type==='complete') {
      feedback.stop();feedback.phase('Exercice terminé');$('#announcer').textContent='Exercice terminé';releaseWakeLock();persist();
    }
  }
  const running=snap.status==='running';
  const phase=snap.phase;
  const phaseKey=`${state.mode}:${phase?.key}:${snap.status==='complete'}:${state.settings.format}:${state.settings.pale}`;
  const isCountup=phase?.kind==='stopwatch';
  if(phaseKey!==lastPhase) {
    lastPhase=phaseKey;
    $('.timer-screen').classList.toggle('complete',snap.status==='complete');
    $('.phase').style.background=colorFor(phase?.kind||'work');
    $('#phase-name').textContent=phaseTitle(phase?.kind);
    $('#phase-time').classList.toggle('precise',state.settings.format!=='seconds');
  }
  $('#phase-time').textContent=formatTime(isCountup?snap.phaseElapsed:snap.phaseRemaining,state.settings.format,!isCountup);
  $('#total-time').textContent=state.mode==='stopwatch'?'':formatTime(snap.remaining,'seconds',true);
  const next=state.mode==='stopwatch'?{kind:'lap',duration:engine.config.lap}:snap.next;
  $('#next-name').textContent=next?phaseTitle(next.kind):snap.status==='complete'?'Exercice terminé':'Suivant';
  $('#next-time').textContent=next?formatTime(next.duration):'00:00';
  $('.next-phase').style.background=colorFor(next?.kind||'cooldown');
  if($('#rounds-left')) $('#rounds-left').textContent=snap.roundsLeft;
  if($('#cycles-left')) $('#cycles-left').textContent=snap.cyclesLeft;
  $('#phase-progress').style.transform=`scaleX(${isCountup?snap.lapProgress:snap.progress})`;
  const caption=running?'Pause':snap.status==='paused'?'Reprendre':snap.status==='complete'?'Recommencer':'Commencer';
  if($('#play-caption').textContent!==caption) { $('#play-caption').textContent=caption;$('#play-icon').innerHTML=icon(running?'pause':'play');$('.play-control').setAttribute('aria-label',caption); }
  document.title=running?`${$('#phase-time').textContent} · ${phaseTitle(phase?.kind)} — TimerPlus`:'TimerPlus';
  const tick=`${state.mode}:${phase?.key}:${Math.floor(snap.elapsed)}`;
  if(running && tick!==lastTick) { if(lastTick && state.settings.ticking && !document.hidden) feedback.tick();lastTick=tick; }
}
function initializeWheels() {
  document.querySelectorAll('.wheel').forEach(wheel=>{
    const selected=wheel.querySelector('[aria-selected=true]');
    if(selected) wheel.scrollTop=selected.offsetTop-wheel.offsetTop-(wheel.clientHeight-50)/2;
    let timer;
    wheel.addEventListener('scroll',()=>{
      clearTimeout(timer);timer=setTimeout(()=>{
        if(!wheel.isConnected) return;
        const center=wheel.scrollTop+wheel.clientHeight/2;
        const options=[...wheel.querySelectorAll('.wheel-option')];
        const option=options.reduce((a,b)=>Math.abs((a.offsetTop-wheel.offsetTop+25)-center)<Math.abs((b.offsetTop-wheel.offsetTop+25)-center)?a:b);
        setWheel(wheel,Number(option.dataset.wheelValue),false);
      },100);
    },{passive:true});
  });
}
function setWheel(wheel,value,scroll=true) {
  wheel.querySelectorAll('.wheel-option').forEach(el=>el.setAttribute('aria-selected',String(Number(el.dataset.wheelValue)===value)));
  const input=$(`#picker-${wheel.dataset.wheel}`);if(input)input.value=value;
  if(scroll) {
    const option=wheel.querySelector(`[data-wheel-value="${value}"]`);
    if(option)wheel.scrollTo({top:option.offsetTop-wheel.offsetTop-(wheel.clientHeight-50)/2,behavior:'smooth'});
  }
}
async function play() {
  const engine=engines[state.mode];if(!engine)return;
  if(engine.snapshot().status==='running') { engine.pause();feedback.stop();releaseWakeLock(); }
  else { await feedback.unlock();engine.start();requestWakeLock(); }
  persist();updateTimer();
}
const actions = {
  back,close,
  async play(){ await play(); },
  async reset(){if(await ask('Réinitialiser','Voulez-vous réinitialiser le minuteur ?','Réinitialiser')){feedback.stop();engines[state.mode].reset();eventQueues[state.mode]=[];releaseWakeLock();persist();lastTick='';updateTimer();}},
  settings(){pauseCurrent();go({name:'settings'});},
  intervals(){pauseCurrent();draft={config:copy(state.configs[state.mode]),colors:copy(state.colors[state.mode]),name:state.names[state.mode]};editLibrary=false;go({name:'intervals'});},
  'save-intervals'(){state.configs[state.mode]=validateConfig(state.mode,draft.config);state.colors[state.mode]=copy(draft.colors);state.names[state.mode]=draft.name;engines[state.mode]=new TimerEngine(state.mode,state.configs[state.mode],{onEvent:event=>eventQueues[state.mode].push(event)});eventQueues[state.mode]=[];close();},
  'add-workout'(){const parent=draft;draft={name:'',config:Object.fromEntries(Object.keys(DEFAULT_CONFIGS[state.mode]).map(k=>[k,1])),colors:copy(DEFAULT_COLORS),parent};go({name:'workout'});},
  'save-workout'(){
    draft.name=$('#workout-name').value.trim();
    if(!draft.name){toast('Donne un nom au minuteur.');$('#workout-name').focus();return;}
    const record={id:draft.id||crypto.randomUUID(),mode:state.mode,name:draft.name,config:validateConfig(state.mode,draft.config),colors:copy(draft.colors)};
    const index=state.workouts.findIndex(w=>w.id===record.id);if(index<0)state.workouts.push(record);else state.workouts[index]=record;
    persist();back();toast('Minuteur enregistré.');
  },
  'save-picker'(){
    const count=picker.field==='rounds'||picker.field==='cycles';
    const value=count?Number($('#picker-count').value):Number($('#picker-min').value)*60+Number($('#picker-sec').value);
    if(![...document.querySelectorAll('.picker-numeric input')].every(input=>input.value!==''&&input.checkValidity())){toast('Entre une valeur valide.');return;}
    try{validateConfig(state.mode,{...draft.config,[picker.field]:value});}catch(error){toast(error.message);return;}
    draft.config[picker.field]=value;draft.colors[picker.field]=picker.color;back();
  },
  'edit-library'(){editLibrary=!editLibrary;render();},
  sounds(){go({name:'sounds'});},voices(){go({name:'voices'});},formats(){go({name:'formats'});},about(){go({name:'about'});},
  async share(){
    const url=location.href.split('#')[0];
    try{if(navigator.share)await navigator.share({title:'TimerPlus',text:'Mes minuteurs Tabata, rounds et chronomètre.',url});else if(navigator.clipboard){await navigator.clipboard.writeText(url);toast('Lien copié.');}else toast(url);}catch(error){if(error.name!=='AbortError')toast('Le partage est indisponible sur ce navigateur.');}
  },
  rate(){window.open('https://apps.apple.com/app/id1279716547?action=write-review','_blank','noopener,noreferrer');},
  feedback(){go({name:'feedback'});},
  async 'send-feedback'(){
    const message=$('#feedback-message').value.trim();if(!message){toast('Écris ton message avant de le partager.');$('#feedback-message').focus();return;}
    const text=`TimerPlus web 1.0 · Référence native 1.8.5\n\n${message}`;
    try{if(navigator.share)await navigator.share({title:'Feedback TimerPlus web',text});else if(navigator.clipboard){await navigator.clipboard.writeText(text);toast('Message copié. Colle-le dans le message destiné à la personne de ton choix.');}else toast('Le partage est indisponible. Sélectionne et copie ton message.');}catch(error){if(error.name!=='AbortError')toast('Le partage est indisponible sur ce navigateur.');}
  },
  async install(){
    if(installPrompt){await installPrompt.prompt();await installPrompt.userChoice;installPrompt=null;}
    else if(matchMedia('(display-mode: standalone)').matches)toast('TimerPlus est déjà ouvert comme application.');
    else {go({name:'about'});toast('Utilise le menu de ton navigateur pour installer l’application.');}
  },
  export(){
    const blob=new Blob([JSON.stringify({version:1,configs:state.configs,colors:state.colors,names:state.names,workouts:state.workouts,settings:state.settings},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='timerplus-sauvegarde.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  },
  import(){ $('#import-file').click(); },
};
$('#app').addEventListener('click',async event=>{
  const button=event.target.closest('button');if(!button||button.disabled)return;
  try {
    if(button.dataset.mode){
      if(button.dataset.mode===state.mode&&['timer','more'].includes(route.name))return;
      pauseCurrent();state.mode=button.dataset.mode;route={name:state.mode==='more'?'more':'timer'};routeStack=[];draft=null;picker=null;lastTick='';persist();render();
    }else if(button.dataset.action){await actions[button.dataset.action]?.();}
    else if(button.dataset.field){
      if(route.name==='workout')draft.name=$('#workout-name').value;
      picker={field:button.dataset.field,value:draft.config[button.dataset.field],color:draft.colors[button.dataset.field]??0};go({name:'picker'});
    }else if(button.dataset.color){
      picker.color=Number(button.dataset.color);document.querySelectorAll('[data-color]').forEach(b=>{b.setAttribute('aria-pressed',String(b===button));b.textContent=b===button?'✓':'';});
    }else if(button.dataset.wheelValue){setWheel(button.closest('.wheel'),Number(button.dataset.wheelValue));}
    else if(button.dataset.load){const w=state.workouts.find(w=>w.id===button.dataset.load);draft.config=copy(w.config);draft.colors=copy(w.colors);draft.name=w.name;render();toast(`${w.name} sélectionné. Appuie sur Enregistrer pour l’appliquer.`);}
    else if(button.dataset.edit){const w=state.workouts.find(w=>w.id===button.dataset.edit);const parent=draft;draft={...copy(w),parent};go({name:'workout'});}
    else if(button.dataset.delete){if(await ask('Supprimer le minuteur','Ce minuteur sera retiré de Mes exercices.','Supprimer')){state.workouts=state.workouts.filter(w=>w.id!==button.dataset.delete);persist();render();}}
    else if(button.dataset.move){const items=state.workouts.filter(w=>w.mode===state.mode);const i=items.findIndex(w=>w.id===button.dataset.move);const target=items[i+Number(button.dataset.direction)];if(target){const a=state.workouts.indexOf(items[i]),b=state.workouts.indexOf(target);[state.workouts[a],state.workouts[b]]=[state.workouts[b],state.workouts[a]];persist();render();}}
    else if(button.dataset.sound){state.settings.soundName=button.dataset.sound;persist();render();await feedback.unlock();feedback.sound(state.settings.soundName);}
    else if(button.dataset.previewSound){await feedback.unlock();feedback.sound(button.dataset.previewSound);}
    else if(button.hasAttribute('data-voice')){state.settings.voiceURI=button.dataset.voice;persist();render();feedback.speak('Préparer. Exercice. Repos.');}
    else if(button.hasAttribute('data-preview-voice')){const previous=state.settings.voiceURI;state.settings.voiceURI=button.dataset.previewVoice;feedback.speak('Préparer. Exercice. Repos.');state.settings.voiceURI=previous;}
    else if(button.dataset.format){state.settings.format=button.dataset.format;persist();render();}
  }catch(error){toast(error.message||'Cette action est indisponible.');}
});
$('#app').addEventListener('input',event=>{
  if(event.target.dataset.setting==='volume'){state.settings.volume=Number(event.target.value);persist();}
  if(event.target.id.startsWith('picker-')){const input=event.target;if(input.value!==''&&input.checkValidity()){const wheel=$(`[data-wheel="${input.id.slice(7)}"]`);if(wheel)setWheel(wheel,Number(input.value));}}
});
$('#app').addEventListener('change',async event=>{
  const input=event.target,key=input.dataset.setting;
  if(key&&key!=='volume'){
    if(key==='torch'&&input.checked){const enabled=await feedback.enableTorch();if(!enabled){input.checked=false;toast('Le flash n’est pas disponible sur cette caméra.');return;}}
    if(key==='torch'&&!input.checked)feedback.disableTorch();
    state.settings[key]=input.checked;
    if(key==='voice'&&!input.checked)window.speechSynthesis?.cancel();
    if(key==='sound'&&!input.checked)feedback.stop();
    persist();document.documentElement.classList.toggle('pale',state.settings.pale);document.documentElement.classList.toggle('portrait-locked',!state.settings.rotation);
  }
  if(input.id==='import-file'&&input.files[0]){
    try{
      if(input.files[0].size>2_000_000)throw new Error('Le fichier est trop volumineux.');
      const imported=parseBackup(JSON.parse(await input.files[0].text()));
      if(state.workouts.length+imported.workouts.length>1000)throw new Error('La bibliothèque ne peut pas dépasser 1 000 minuteurs.');
      if(!await ask('Importer la sauvegarde','Les réglages seront restaurés et les minuteurs ajoutés à Mes exercices. Les entraînements en cours seront réinitialisés.','Importer')){input.value='';return;}
      feedback.stop();feedback.disableTorch();releaseWakeLock();
      Object.assign(state.configs,imported.configs);Object.assign(state.colors,imported.colors);Object.assign(state.names,imported.names);Object.assign(state.settings,imported.settings);state.settings.torch=false;
      for(const mode of Object.keys(MODES)){engines[mode]=new TimerEngine(mode,state.configs[mode],{onEvent:event=>eventQueues[mode].push(event)});eventQueues[mode]=[];}
      state.workouts.push(...imported.workouts.map(w=>({...w,id:crypto.randomUUID()})));persist();render();toast('Sauvegarde restaurée.');
    }catch(error){toast(error.message||'Impossible de lire la sauvegarde.');}
    input.value='';
  }
});
document.addEventListener('keydown',event=>{
  if(route.name!=='timer'||$('#confirm-dialog').open||event.altKey||event.ctrlKey||event.metaKey||/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName))return;
  if(event.code==='Space'){event.preventDefault();play();}else if(event.key.toLowerCase()==='r'){event.preventDefault();actions.reset();}
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){feedback.stop();feedback.disableTorch();state.settings.torch=false;persist();releaseWakeLock();}
  else {lastTick='';updateTimer();if(engines[state.mode]?.snapshot().status==='running')requestWakeLock();}
});
window.addEventListener('pagehide',persist);
window.addEventListener('timer-flash',()=>{if(!document.hidden){document.body.classList.remove('screen-flash');void document.body.offsetWidth;document.body.classList.add('screen-flash');}});
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;});
window.addEventListener('appinstalled',()=>{installPrompt=null;toast('TimerPlus est installé.');});
window.speechSynthesis?.addEventListener('voiceschanged',()=>{if(route.name==='voices')render();});
window.addEventListener('online',()=>{if(route.name==='more')render();});
window.addEventListener('offline',()=>{if(route.name==='more')render();});
if('serviceWorker' in navigator){
  navigator.serviceWorker.register('./sw.js').then(async registration=>{
    await navigator.serviceWorker.ready;offlineReady=true;if(route.name==='more')render();
    registration.addEventListener('updatefound',()=>{const worker=registration.installing;worker?.addEventListener('statechange',()=>{if(worker.state==='installed'&&navigator.serviceWorker.controller)toast('Une mise à jour sera disponible à la prochaine ouverture.');});});
  }).catch(()=>{offlineReady=false;if(route.name==='more')$('#offline-status').textContent='Mode hors connexion disponible dans la version installable.';});
}
function frame(time){if(time-lastFrame>60){lastFrame=time;updateTimer();if(time-lastSave>1000){lastSave=time;if(engines[state.mode]?.snapshot().status==='running')persist();}}requestAnimationFrame(frame);}
if(state.mode==='more')route={name:'more'};
render();requestAnimationFrame(frame);
