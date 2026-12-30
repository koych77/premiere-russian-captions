(function(){
'use strict';
if(typeof window.__adobe_cep__==='undefined')return;
const path=require('path'),fs=require('fs');
const engine=path.join(process.env.LOCALAPPDATA||path.join(require('os').homedir(),'AppData','Local'),'Programs','RussianSubtitles');
const file=(...parts)=>path.join(engine,...parts);
function exists(...parts){try{return fs.statSync(file(...parts)).size>0;}catch(_){return false;}}
const bootstrap=file('bootstrap','python.exe');
const installed=['runtime','venv'].find(dir=>
    exists(dir,dir==='venv'?'Scripts':'','python.exe') &&
    ['faster_whisper','ctranslate2','av','numpy','onnxruntime'].every(name=>exists(dir,'Lib','site-packages',name,'__init__.py')));
const python=installed?file(installed,installed==='venv'?'Scripts':'','python.exe'):bootstrap;
const library=name=>installed&&exists(installed,'Lib','site-packages',name,'__init__.py');
const ready=name=>exists('packs',name,'.complete');
const models=JSON.parse(fs.readFileSync(file('model-files.json'),'utf8').replace(/^\uFEFF/,''));
function needs(settings){
    const args=[];
    if(!installed&&!ready('base'))args.push('--base');
    if(settings.speakers){
        if(!library('sherpa_onnx')&&!ready('speakers'))args.push('--speakers');
        if(!exists('models','speakers','segmentation.onnx')||!exists('models','speakers','embedding.onnx'))args.push('--voices');
    }
    if(settings.device==='cuda'&&!ready('cuda')&&!['runtime','venv'].some(d=>
        exists(d,'Lib/site-packages/nvidia/cublas/bin/cublas64_12.dll')&&exists(d,'Lib/site-packages/nvidia/cudnn/bin/cudnn64_9.dll')))args.push('--cuda');
    const model=models.some(item=>{
        try{return fs.statSync(file('models','large-v3-turbo',item.name)).size!==item.size;}catch(_){return true;}
    });
    return args.length||model?['-u',file('prepare.py'),...args]:null;
}
window.CaptionRuntime={engine,python,bootstrap,needs};
}());
