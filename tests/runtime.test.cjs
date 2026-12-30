'use strict';
const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path').posix;
const code=fs.readFileSync(require('path').join(__dirname,'../runtime.js'),'utf8');
function run(legacy,complete,packed=false){
 const window={__adobe_cep__:{}};
 const fake={readFileSync(){return '[{"name":"model.bin","size":80}]';},
  statSync(p){
    if(p.endsWith('model.bin'))return {size:complete?80:10};
    if(legacy&&p.includes('/'+legacy+'/')&&!p.endsWith('.dll'))return {size:40};
    if(packed&&p.includes('/packs/')&&!p.includes('/cuda/'))return {size:1};
    if((legacy||packed)&&p.endsWith('.onnx'))return {size:10};
    throw Error('absent');
  }};
 vm.runInNewContext(code,{window,process:{env:{LOCALAPPDATA:'C:/User'}},require:n=>n==='path'?path:fake});
 return window.CaptionRuntime;
}
const normal={device:'auto',speakers:true};
for(const dir of ['runtime','venv']){
 const rt=run(dir,true);
 assert(rt.python.includes('/'+dir+'/'));
 assert.equal(rt.needs(normal),null);
 assert(!run(dir,false).needs(normal).includes('--base'));
}
const clean=run('',false);
assert.deepEqual([...clean.needs(normal)].slice(2),['--base','--speakers','--voices']);
assert.equal(run('',true,true).needs(normal),null);
assert.deepEqual([...run('',true,true).needs({device:'cuda'})].slice(2),['--cuda']);
console.log('PASS existing portable and venv, clean, incomplete model, cached components, optional GPU');
