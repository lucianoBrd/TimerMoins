import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseBackup} from '../public/backup.js';
import {DEFAULT_CONFIGS} from '../public/engine.js';

test('a backup without saved workouts restores active timers and preferences',()=>{
  const result=parseBackup({version:1,workouts:[],configs:DEFAULT_CONFIGS,names:{tabata:'Maison'},settings:{format:'hundredths',volume:.25,pale:true}});
  assert.deepEqual(result.configs,DEFAULT_CONFIGS);assert.equal(result.names.tabata,'Maison');
  assert.deepEqual(result.settings,{pale:true,volume:.25,format:'hundredths'});
});
test('malformed workouts reject the complete import without mutating the source',()=>{
  const raw={version:1,workouts:[{mode:'rounds',name:'Boxe',config:{work:0}}]};
  const before=JSON.stringify(raw);assert.throws(()=>parseBackup(raw));assert.equal(JSON.stringify(raw),before);
});
test('import validates types, clamps volume and never restores camera permission state',()=>{
  const result=parseBackup({version:1,workouts:[{mode:'stopwatch',name:'Course',config:{prepare:0,lap:10}}],settings:{volume:8,torch:true,sound:'false',format:'invalid'}});
  assert.deepEqual(result.settings,{volume:1});assert.equal(result.workouts[0].config.lap,10);
  assert.throws(()=>parseBackup({version:2,workouts:[]}));
});
