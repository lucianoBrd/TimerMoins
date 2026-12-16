import {DEFAULT_CONFIGS,validateConfig} from './engine.js';

const defaults={prepare:0,work:1,rest:2,rounds:3,cycles:0,restBetween:0,cooldown:3,lap:1,stopwatch:1};
const colors = raw => {
  const result={...defaults};
  for(const key of Object.keys(defaults))if(Number.isInteger(raw?.[key])&&raw[key]>=0&&raw[key]<=3)result[key]=raw[key];
  return result;
};
/** Validate the entire backup before the caller mutates live application state. */
export function parseBackup(raw) {
  if(!raw||raw.version!==1||!Array.isArray(raw.workouts))throw new Error('Format de sauvegarde inconnu.');
  if(raw.workouts.length>1000)throw new Error('La sauvegarde contient trop de minuteurs.');
  const result={configs:{},colors:{},names:{},settings:{},workouts:[]};
  for(const mode of Object.keys(DEFAULT_CONFIGS)){
    if(raw.configs?.[mode])result.configs[mode]=validateConfig(mode,raw.configs[mode]);
    if(raw.colors?.[mode])result.colors[mode]=colors(raw.colors[mode]);
    if(typeof raw.names?.[mode]==='string')result.names[mode]=raw.names[mode].slice(0,80);
  }
  for(const key of ['sound','voice','ducking','ticking','vibration','screenFlash','rotation','pale'])if(typeof raw.settings?.[key]==='boolean')result.settings[key]=raw.settings[key];
  if(typeof raw.settings?.volume==='number'&&Number.isFinite(raw.settings.volume))result.settings.volume=Math.min(1,Math.max(0,raw.settings.volume));
  if(['seconds','tenths','hundredths'].includes(raw.settings?.format))result.settings.format=raw.settings.format;
  const soundNames=['Air Horn','Beep','Bell Gong','Boxing Gong','Censor','Chinese Gong','Electromechanical Buzzer','Electronic Buzzer','Gym Whistle','Hockey Buzzer','Referee Whistle Long','Referee Whistle','Sports Horn','Sports Whistle'];
  if(soundNames.includes(raw.settings?.soundName))result.settings.soundName=raw.settings.soundName;
  if(typeof raw.settings?.voiceURI==='string')result.settings.voiceURI=raw.settings.voiceURI.slice(0,500);
  result.workouts=raw.workouts.map(w=>{
    if(!w||!Object.hasOwn(DEFAULT_CONFIGS,w.mode)||typeof w.name!=='string'||!w.name.trim())throw new Error('Un minuteur de la sauvegarde est invalide.');
    return{mode:w.mode,name:w.name.trim().slice(0,80),config:validateConfig(w.mode,w.config),colors:colors(w.colors)};
  });
  return result;
}
