(function(){
'use strict';
if(typeof window.__adobe_cep__==='undefined'||!window.RussianCaptionsPanel)return;
const fs=require('fs'),path=require('path');
const root=new CSInterface().getSystemPath(SystemPath.EXTENSION);
const config=JSON.parse(fs.readFileSync(path.join(root,'release.json'),'utf8'));
const api=require(path.join(root,'updater.js'));
const state=path.join(window.CaptionRuntime.engine,'premiere-panel');
const prefs=path.join(state,'updates.json');
const worker=fs.readFileSync(path.join(root,'install-update.ps1'),'utf8').replace(/^\uFEFF/,'');
const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
let busy=false,last=0;
function enabled(){
    if(!fs.existsSync(prefs))return true;
    return JSON.parse(fs.readFileSync(prefs,'utf8').replace(/^\uFEFF/,'')).automatic!==false;
}
function report(text){
    try{fs.appendFileSync(path.join(state,'updates.log'),new Date().toISOString()+' '+text+'\n');}catch(ignore){}
}
async function check(){
    if(busy||window.RussianCaptionsPanel.getState().busy||Date.now()-last<30*60*1000)return;
    busy=true;
    try{
        if(!enabled())return;
        last=Date.now();
        const next=await api.check(config);
        if(!next||!enabled())return;
        const env=Object.assign({},process.env,{
            RC_VERSION:next.version,RC_DIGEST:next.sha256,RC_SIZE:String(next.size),
            RC_CONFIG:path.join(root,'release.json'),RC_STATE:state
        });
        const child=require('child_process').spawn(shell,['-NoProfile','-NonInteractive','-Command',worker],
            {env,detached:true,stdio:'ignore',windowsHide:true,shell:false});
        child.on('error',e=>report(e.message));
        child.unref();
    }catch(e){report(e.message);}finally{busy=false;}
}
const first=setTimeout(check,6500),loop=setInterval(check,60000);
window.addEventListener('beforeunload',()=>{clearTimeout(first);clearInterval(loop);});
}());
