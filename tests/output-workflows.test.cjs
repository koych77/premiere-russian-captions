'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path'),C=require('../core.js');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const source=read('panel.js');
assert.doesNotMatch(read('index.html')+source+read('host.jsx'),/mogrt|chooseTextStyle|addOverlay|font_catalog/i);
const code=source.slice(source.indexOf('function contextKey('),source.indexOf('function sessionIndex('))+source.slice(source.indexOf('async function apply(){'),source.indexOf("$('transcribe').onclick="));
async function run(changes={},text='Привет'){
 const current={sequenceID:'seq',projectPath:'C:/project.prproj',name:'Sequence',fingerprint:'new',audioFingerprint:'audio',playhead:42};
 const job={id:'job',dir:'C:/speech',context:{...current,fingerprint:'old',...changes}};
 const calls=[],errors=[],writes=[];
 const env={C,path,busy:false,job,dirty:false,flush:()=>true,record:()=>{},phase:()=>{},setBusy:v=>env.busy=v,status:(s,error)=>{if(error)errors.push(s);},displayed:()=>[{start:2,end:4,text}],
 fs:{existsSync:()=>false,writeFileSync:(...args)=>writes.push(args)},host:async(method,args)=>{calls.push(method);if(method==='inspect')return current;assert.equal(args.context,current);assert.equal(args.jobId,'job-1');}};
 vm.createContext(env);vm.runInContext(code,env);await env.apply();assert.equal(env.busy,false);return {job,calls,errors,writes};
}
(async()=>{
 const ok=await run();assert.deepEqual(ok.errors,[]);assert.deepEqual(ok.calls,['inspect','apply']);assert.match(ok.writes[0][1],/00:00:02,000 --> 00:00:04,000/);assert.equal(ok.job.lastOutput,'captions');
 for(const change of [{sequenceID:'other'},{projectPath:'D:/other.prproj'},{audioFingerprint:'stale'},{audioFingerprint:null}]){
   const result=await run(change);assert.equal(result.errors.length,1);assert.deepEqual(result.calls,['inspect']);assert.equal(result.writes.length,0);
 }
 assert.equal((await run({},' ')).writes.length,0);
 console.log('PASS native captions only, timing, changed sequence, changed project, changed audio and empty result');
})().catch(e=>{console.error(e);process.exitCode=1;});
