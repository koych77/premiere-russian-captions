'use strict';
(function(){
const C=window.CaptionCore,E=window.CaptionEditorState,$=id=>document.getElementById(id);
const native=typeof window.__adobe_cep__!=='undefined';
const fs=native?require('fs'):null,path=native?require('path'):null,spawn=native?require('child_process').spawn:null;
const cs=native?new CSInterface():null,root=native?cs.getSystemPath(SystemPath.EXTENSION):'';
const engine=native?window.CaptionRuntime.engine:'';
const python=native?window.CaptionRuntime.python:'';
const stateDir=native?path.join(engine,'premiere-panel'):'';
if(native)fs.mkdirSync(stateDir,{recursive:true});
let settings={...C.defaults},context=null,job=null,captions=[],child=null;
let busy=false,cancelled=false,refreshing=false,view='options',pending=null,dirty=false;
let preparing=null,paused=false;
const history=E.createHistory(40);
const keys=Object.keys(C.defaults);
function readJSON(file){return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
function read(name,fallback={}){
    try{return native?readJSON(path.join(stateDir,name)):JSON.parse(localStorage.getItem(name))||fallback;}
    catch(e){return fallback;}
}
function write(file,data){
    const temp=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,JSON.stringify(data),'utf8');
    fs.renameSync(temp,file);
}
function record(event,data){
    try{if(native)fs.appendFileSync(path.join(stateDir,'panel.log'),JSON.stringify({time:new Date(),event,data})+'\n','utf8');}catch(e){}
}
const legacy=read('settings-v2.json').settings||{},projects=read('library-v1.json').projects||{};
const prefs=read('transcriber-v4.json')||{};
if(!prefs.projects||typeof prefs.projects!=='object')prefs.projects={};
function restoreSettings(){
    const key=E.projectKey(context),old=projects[key]||{};
    const values=Object.assign({},legacy,{scope:'all'},old.textSettings,old,prefs.projects[key]||{});
    settings={...C.defaults};
    for(const k of keys)if(typeof values[k]===typeof settings[k])settings[k]=values[k];
    for(const k of ['language','letterCase','device']){
        if(!Array.from($(k).options).some(o=>o.value===settings[k]))settings[k]=C.defaults[k];
    }
    if(!['all','inout'].includes(settings.scope))settings.scope='all';
    if(![1,2].includes(settings.lines))settings.lines=2;
    settings.words=Math.max(1,Math.min(30,Math.round(settings.words)));
    settings.pause=Math.max(.1,Math.min(5,settings.pause));
}
function persist(){
    if(!context)return;
    prefs.projects[E.projectKey(context)]={...settings};
    try{
        if(native)write(path.join(stateDir,'transcriber-v4.json'),prefs);
        else localStorage.setItem('transcriber-v4.json',JSON.stringify(prefs));
    }catch(e){status('Настройки не сохранены. '+e.message,true);}
}
function contextKey(c){return c?String(c.projectPath).replace(/\\/g,'/').toLowerCase()+'|'+c.sequenceID:'';}
function sessionIndex(){try{return readJSON(path.join(stateDir,'sessions-v2.json'));}catch(e){return {};}}
function remembered(ctx){const index=sessionIndex();let file=index[contextKey(ctx)];if(!file){try{file=readJSON(path.join(stateDir,'last-session.json')).file;}catch(e){}}if(!file)return null;try{const saved=readJSON(file);return contextKey(saved.context)===contextKey(ctx)?saved:null;}catch(e){return null;}}
function saveJob(){
    if(!job)return;
    job.captions=captions;
    job.settings={...settings};
    if(!native)return;
    const file=path.join(job.dir,'session.json');
    write(file,job);
    const index=sessionIndex();
    index[contextKey(job.context)]=file;
    write(path.join(stateDir,'sessions-v2.json'),index);
    dirty=false;
}
function flush(){
    if(!dirty)return true;
    try{saveJob();return true;}catch(e){status('Не удалось сохранить правки. '+e.message,true);return false;}
}
let saveTimer;
function edited(){
    dirty=true;clearTimeout(saveTimer);saveTimer=setTimeout(flush,450);sync();
}
function status(text='',error=false){
    $('status').textContent=text;
    $('notice').hidden=!text;
    $('notice').classList.toggle('error',error);
    if(error)record('error',text);
}
function host(method,args){if(!native)return Promise.reject(new Error('Это предпросмотр. Применение доступно внутри Premiere.'));return new Promise((resolve,reject)=>cs.evalScript('RussianCaptions.dispatch('+JSON.stringify(method)+','+JSON.stringify(args||{}).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029')+')',raw=>{try{const r=JSON.parse(raw);if(r.ok)resolve(r.result);else reject(new Error(r.error));}catch(e){reject(e);}}));}
function clock(seconds){
    const str=C.stamp(seconds).split(',')[0];
    return str.startsWith('00:')?str.slice(3):str;
}
function validRange(ctx){
    return ctx&&ctx.inPoint>=0&&ctx.outPoint>ctx.inPoint&&ctx.outPoint<=ctx.duration+.1;
}
function showContext(){
    $('sequence').textContent=context?context.name:'Откройте эпизод в Premiere';
    $('sequence').title=context?context.name+' • '+context.projectPath:'';
    $('duration').textContent=context?clock(context.duration):'';
    const ok=validRange(context);
    $('range').hidden=!context||settings.scope!=='inout'||view!=='options';
    $('range').classList.toggle('invalid',!ok);
    $('range').textContent=ok?clock(context.inPoint)+' — '+clock(context.outPoint)+'  ·  '+clock(context.outPoint-context.inPoint):'Задайте точки In и Out на таймлинии';
    $('transcribe').disabled=busy||!context||!(context.duration>0)||settings.scope==='inout'&&!ok;
}
function displayed(){return C.formatCaptions(captions,settings);}
function grouping(s){return JSON.stringify([s.words,s.splitPauses,s.splitPauses?s.pause:0]);}
function sync(){
    const result=view==='result',has=captions.length>0;
    $('heading').textContent=result?'Расшифровка':'Транскрибация';
    $('change-view').hidden=busy||!has;
    $('change-view').textContent=result?'Настройки':'Текст · '+captions.length;
    $('reset').hidden=busy||result;
    $('result').hidden=busy||!result;
    $('options').hidden=busy||result;
    $('scope').hidden=busy||result;
    document.querySelector('.source').hidden=busy||result;
    $('processing').hidden=!busy;
    $('start-actions').hidden=busy||result||!!pending;
    $('result-actions').hidden=busy||!result||!!pending;
    $('start-label').textContent=has?'Распознать заново':'Распознать речь';
    $('cancel').hidden=!busy||!child;
    $('confirm').hidden=!pending;
    $('reflow').hidden=!has||!job||job.grouping===grouping(settings);
    $('undo').disabled=!history.canUndo;
    $('redo').disabled=!history.canRedo;
    $('stats').textContent='Фраз · '+captions.length;
    $('add-label').textContent=job?.lastOutput==='captions'?'Создать новую дорожку':'Добавить субтитры';
    $('apply').disabled=!has||busy;
    showContext();
}
function setControls(){
    for(const key of ['language','device','words','pause','letterCase'])$(key).value=settings[key];
    $('speakers').value=String(settings.speakers?settings.speakerCount:0);
    for(const key of ['autoAdd','splitPauses'])$(key).checked=settings[key];
    $('punctuation').checked=settings.punctuation==='keep';
    $('pause').disabled=!settings.splitPauses;
    $('pause').parentNode.classList.toggle('off',!settings.splitPauses);
    $('minus').disabled=settings.words<=1;
    $('plus').disabled=settings.words>=30;
    for(const key of ['scope','lines'])for(const b of $(key).children)b.setAttribute('aria-pressed',String(b.dataset.value===String(settings[key])));
    const samples=['','Привет!','Слышите голос?','Как звучит голос?','Слышите, как звучит голос?',
        'Слышите, как звучит ваш голос?','Слышите, как звучит голос за кадром?'];
    const demo=C.fromSegments([{start:0,end:3,text:samples[Math.min(settings.words,6)]}]);
    const group=C.groupWords(demo,settings);
    $('sample').textContent=C.formatCaptions(group,settings)[0]?.text||'';
    sync();
}
function change(key,value){
    settings[key]=value;
    persist();setControls();
}
$('speakers').onchange=()=>{
    const n=Number($('speakers').value);
    settings.speakerCount=n||-1;
    change('speakers',n!==0);
};
for(const key of ['language','device','letterCase','autoAdd','splitPauses','punctuation','words','pause']){
    const el=$(key);
    el.onchange=()=>{
        let value=el.type==='checkbox'?el.checked:el.value;
        if(key==='punctuation')value=value?'keep':'remove';
        if(el.type==='number'){
            value=el.valueAsNumber;
            if(!Number.isFinite(value))value=settings[key];
            value=Math.max(+el.min,Math.min(+el.max,value));
            value=key==='words'?Math.round(value):Math.round(value*100)/100;
        }
        change(key,value);
    };
}
for(const key of ['scope','lines'])for(const b of $(key).children)b.onclick=()=>change(key,key==='lines'?+b.dataset.value:b.dataset.value);
$('minus').onclick=()=>change('words',Math.max(1,settings.words-1));
$('plus').onclick=()=>change('words',Math.min(30,settings.words+1));
function ask(question,action){
    pending=action;$('question').textContent=question;status();sync();
    $('main').inert=true;document.querySelector('header').inert=true;$('no').focus();
}
function answer(ok){
    const fn=pending;pending=null;$('main').inert=false;document.querySelector('header').inert=false;sync();
    if(fn&&ok)fn();
}
$('yes').onclick=()=>answer(true);
$('no').onclick=()=>answer(false);
$('dismiss').onclick=()=>status();
$('reset').onclick=()=>ask('Вернуть стандартные настройки этого проекта? Текст сохранится.',()=>{settings={...C.defaults};persist();setControls();});
function openView(next){
    if(busy)return;
    view=next;status();$('main').scrollTop=0;
    setControls();
    if(view==='result')renderEditor();
}
$('change-view').onclick=()=>openView(view==='options'?'result':'options');
function restoreSession(saved){
    history.clear();job=saved;captions=saved?.captions||[];dirty=false;
    if(job&&!job.grouping)job.grouping=grouping(job.settings||settings);
    $('search').value='';
    openView('options');
}
async function refresh(light=true){
    if(busy||refreshing||!native)return;
    refreshing=true;
    try{
        const current=await host(light?'target':'inspect');
        if(busy)return;
        if(contextKey(current)!==contextKey(context)){
            if(!flush())return;
            if(pending)answer(false);
            context=current;restoreSettings();restoreSession(remembered(context));
        }else{context=current;showContext();}
    }catch(e){
        if(busy)return;
        if(context&&flush()){
            if(pending)answer(false);
            context=null;restoreSession(null);
        }
        if(!light||!context&&$('status').textContent!==e.message)status(e.message,true);
        showContext();
    }finally{refreshing=false;}
}

function phase(text,pct){
    $('stage').textContent=text;
    if(pct!=null){$('progress').value=pct;$('percent').textContent=Math.round(pct)+'%';}
}
function setBusy(value){
    busy=value;
    if(value){cancelled=false;status();$('partial').textContent='';$('cancel').disabled=false;}
    sync();
}
function runProcess(exe,args,onEvent){
 return new Promise((resolve,reject)=>{
  const proc=spawn(exe,args,{windowsHide:true,shell:false,env:Object.assign({},process.env,{
   PYTHONUTF8:'1',HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'
  })});
  child=proc;sync();
  let errors='',buffer='',failure='';
  function handleLine(line){
   if(!line.trim())return;
   let event;
   try{event=JSON.parse(line);}catch(e){record('parse',line);return;}
   if(event.type==='error')failure=event.message;
   onEvent(event);
  }
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data',chunk=>{

   const lines=(buffer+chunk).split('\n');
   buffer=lines.pop();
   lines.forEach(handleLine);
  });
  proc.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-4000);});
  proc.on('error',reject);
  proc.on('close',code=>{
   if(child===proc)child=null;
   handleLine(buffer);
   if(cancelled)return reject(new Error('Обработка остановлена.'));
   if(failure||code!==0)return reject(new Error(failure||errors.trim()||'Движок распознавания остановился. Код '+code));
   resolve();
  });
 });
}
function newJob(ctx){const id=Date.now()+'-'+require('crypto').randomBytes(3).toString('hex');const name=ctx.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,50).replace(/[. ]+$/,'')||'Эпизод';const dir=path.join(path.dirname(ctx.projectPath),'Русские субтитры',name+'-'+id);fs.mkdirSync(dir,{recursive:true});return{id,dir,context:ctx,mode:"captions",offset:0,revision:0};}
async function ensureSpeech(){
    if(!native)return;
    if(preparing)await preparing;
    if(cancelled)throw Error('Подготовка остановлена.');
    const runtime=window.CaptionRuntime;
    const args=runtime.needs(settings);
    if(!args){$('setup').hidden=true;return;}
    paused=false;
    $('setup').hidden=false;
    $('setup-title').textContent='Подготовка распознавания';
    $('setup-info').textContent='Проверяю сохранённые файлы…';
    $('setup-action').textContent='Пауза';
    $('setup-action').disabled=false;
    $('setup-progress').removeAttribute('value');
    let last=Date.now(),bytes=null,speed=0;
    preparing=runProcess(runtime.bootstrap,args,event=>{
        if(event.type==='download'){
            const now=Date.now();
            if(bytes===null)bytes=event.received;
            if(now-last>1200){
                speed=Math.max(0,(event.received-bytes)/(now-last)/1000);
                last=now;bytes=event.received;
            }
            $('setup-title').textContent=event.message;
            $('setup-progress').value=event.percent;
            $('setup-info').textContent=Math.floor(event.received/1e6)+' из '+Math.ceil(event.total/1e6)+' МБ · '+event.percent+'%'+(speed?' · '+speed.toFixed(1)+' МБ/с':'');
            if(busy)phase('Подготовка распознавания',event.percent);
        }else if(event.type==='status')$('setup-title').textContent=event.message;
    });
    try{
        await preparing;
        $('setup').hidden=true;
    }catch(error){
        $('setup-title').textContent=paused||cancelled?'Загрузка приостановлена':'Подготовка прервана';
        if(!paused&&!cancelled)$('setup-info').textContent=error.message;
        $('setup-action').textContent='Продолжить';
        $('setup-action').disabled=false;
        throw Error(paused||cancelled?'Загрузка приостановлена.':error.message);
    }finally{preparing=null;}
}
function prepareInBackground(){
    if(busy||preparing)return;
    cancelled=false;
    ensureSpeech().catch(e=>record('prepare',e.message));
}
$('setup-action').onclick=()=>{
    if(preparing){
        paused=true;$('setup-action').disabled=true;
        if(child)child.kill();
    }else prepareInBackground();
};
async function transcribe(){
    if(busy||!context||!flush())return;
    let audio,ready=false,warnings=[];
    setBusy(true);
    try{
        phase('Подготовка распознавания',0);
        await ensureSpeech();
        phase('Проверяю эпизод',1);
        const inspected=await host('inspect');
        if(contextKey(inspected)!==contextKey(context))throw Error('Активный эпизод сменился. Проверьте его и повторите.');
        if(settings.scope==='inout'&&!validRange(inspected))throw Error('Задайте точки In и Out в пределах эпизода.');
        if(!fs.existsSync(python)||!fs.existsSync(path.join(engine,'transcribe.py')))throw Error('Движок распознавания не найден. Восстановите установку плагина.');
        context=inspected;
        const next=newJob(context);
        next.scope=settings.scope;next.grouping=grouping(settings);
        next.offset=settings.scope==='inout'?context.inPoint:0;
        audio=path.join(next.dir,'audio.wav');
        phase('Подготовка звука',4);
        await host('export',{context,audio,preset:path.join(root,'presets','speech.wav.epr'),scope:next.scope,offset:next.offset,rangeEnd:context.outPoint});
        if(cancelled)throw Error('Распознавание остановлено.');
        let done;
        phase('Запуск распознавания',7);
        await runProcess(python,['-u',path.join(engine,'transcribe.py'),audio,'--output-dir',next.dir,
            '--width','32','--device',settings.device,'--language',settings.language,...(settings.speakers?['--speakers']:[]),
            ...(settings.speakers&&settings.speakerCount>1?['--speaker-count',String(settings.speakerCount)]:[])],event=>{
            if(event.type==='progress'){
                phase(event.percent<=15&&settings.speakers?'Разделяю голоса':'Распознаю речь',8+event.percent*.89);
                if(event.percent>15)$('partial').textContent=event.message;
            }
            if(event.type==='status')phase(event.message);
            if(event.type==='warning'){warnings.push(event.message);record('warning',event.message);}
            if(event.type==='done')done=event;
        });
        if(!done||cancelled)throw Error('Результат распознавания не получен.');
        const data=readJSON(done.srt.replace(/\.srt$/,'.json'));
        next.originalWords=C.fromSegments(data.segments,next.offset);
        const grouped=C.groupWords(next.originalWords,settings);
        if(!grouped.length)throw Error('В этом участке нет распознанной речи.');
        job=next;captions=grouped;history.clear();dirty=true;
        $('search').value='';view='result';saveJob();ready=true;
    }catch(e){status(cancelled?'Распознавание остановлено.':e.message,!cancelled);}
    finally{
        try{if(audio&&fs.existsSync(audio))fs.unlinkSync(audio);}catch(e){record('cleanup',e.message);}
        setBusy(false);
        if(view==='result'){renderEditor();$('main').scrollTop=0;}
    }
    if(ready&&settings.autoAdd)await apply();
    if(warnings.length)status([$('status').textContent,...warnings].filter(Boolean).join(' '),true);
}
async function apply(){
    if(busy||!job||!flush())return;
    setBusy(true);
    try{
        phase('Проверяю звуковой монтаж',20);
        const current=await host('inspect'),original=job.context;
        if(contextKey(current)!==contextKey(original))throw Error('Откройте исходный эпизод «'+original.name+'».');
        const key=original.audioFingerprint?'audioFingerprint':'fingerprint';
        if(current[key]!==original[key])throw Error('Монтаж изменился. Распознайте речь заново.');
        const items=displayed().filter(c=>c.text.trim());
        if(!items.length)throw Error('В тексте нет непустых фраз.');
        job.revision=(job.revision||0)+1;
        let srt=path.join(job.dir,'captions-'+job.revision+'.srt');
        while(fs.existsSync(srt))srt=path.join(job.dir,'captions-'+(++job.revision)+'.srt');
        fs.writeFileSync(srt,'\uFEFF'+C.srt(items),{encoding:'utf8',flag:'wx'});
        phase('Добавляю субтитры',75);
        await host('apply',{context:current,srt,jobId:job.id+'-'+job.revision});
        job.context=current;job.lastOutput='captions';
        job.timelineSnapshot=JSON.stringify(items);dirty=true;
        status('Дорожка субтитров создана.');
        flush();
    }catch(e){status(e.message,true);record('apply-error',e.message);}
    finally{setBusy(false);}
}
$('transcribe').onclick=()=>{
    if(!native)return status('Распознавание доступно в Premiere.');
    if(job)ask('Распознать заново?'+(settings.autoAdd?' В Premiere появится новая дорожка.':'')+' Предыдущая расшифровка останется в папке проекта.',transcribe);
    else transcribe();
};
$('cancel').onclick=()=>{
    cancelled=true;$('cancel').disabled=true;phase('Остановка…');
    if(child)child.kill();
};
$('apply').onclick=()=>{
    if(!native)return status('Добавление доступно в Premiere.');
    if(job?.lastOutput==='captions')ask('Создать новую дорожку? Предыдущая останется без изменений.',apply);
    else apply();
};

function snapshot(){return {captions,grouping:job?.grouping};}
function checkpoint(key){history.push(snapshot(),key);}
function restoreEdit(item){
    if(!item)return;
    captions=item.captions;job.grouping=item.grouping;
    edited();renderEditor();
}
$('undo').onclick=()=>restoreEdit(history.undo(snapshot()));
$('redo').onclick=()=>restoreEdit(history.redo(snapshot()));
$('reflow').onclick=()=>{
    const groups=C.groupWords(captions.flatMap(c=>c.words),settings);
    if(!groups.length)return status('Нет текста для разбивки.',true);
    checkpoint();captions=groups;job.grouping=grouping(settings);edited();
    $('search').value='';openView('result');
};
$('copy').onclick=async()=>{
    const text=displayed().map(c=>c.text.replace(/\n/g,' ')).join(' ');
    try{
        await navigator.clipboard.writeText(text);
    }catch(e){
        const area=document.createElement('textarea');
        area.value=text;area.style.cssText='position:fixed;opacity:0;top:0';
        document.body.appendChild(area);area.select();
        try{if(!document.execCommand('copy'))return status('Не удалось скопировать текст.',true);}
        finally{area.remove();}
    }
    status('Текст скопирован.');
};
function fit(area){
    area.style.height='auto';
    area.style.height=(area.scrollHeight+3)+'px';
}
function resizeEditor(){
    if(view!=='result'||busy)return;
    const areas=Array.from(document.querySelectorAll('.phrase:not([hidden]) textarea'));
    for(const area of areas)area.style.height='auto';
    const sizes=areas.map(area=>area.scrollHeight+3);
    areas.forEach((area,i)=>area.style.height=sizes[i]+'px');
}
function filterEditor(){
    const q=$('search').value.toLocaleLowerCase().trim();
    let count=0;
    for(const row of $('editor').children){
        row.hidden=!row.querySelector('textarea').value.toLocaleLowerCase().includes(q);
        if(!row.hidden)count++;
    }
    $('empty').hidden=!!count;
    requestAnimationFrame(resizeEditor);
}
$('search').oninput=filterEditor;
window.addEventListener('resize',resizeEditor);
function renderEditor(){
    const container=$('editor');container.textContent='';
    const output=displayed();
    captions.forEach((cap,i)=>{
        const row=document.createElement('div');row.className='phrase';
        const jump=document.createElement('button');jump.className='jump';
        const speaker=cap.words.find(w=>w.speaker!=null)?.speaker;
        jump.textContent=C.stamp(cap.start).replace(',','.').slice(cap.start<3600?3:0,-1)+(speaker==null?'':'  ·  Голос '+(Number(speaker)+1));
        jump.title='Перейти к началу фразы';
        jump.onclick=()=>{if(native&&job)host('seek',{context:job.context,time:cap.start}).catch(e=>status(e.message,true));};
        const area=document.createElement('textarea');area.rows=1;
        area.setAttribute('aria-label','Фраза '+(i+1));
        area.value=output[i].text;
        const actions=document.createElement('div');actions.className='actions';
        const move=(direction)=>{
            const range=E.selectionWords(area.value,area.selectionStart,area.selectionEnd);
            if(!range)throw Error('Выделите слово у края фразы.');
            return C.moveWords(captions,i,range.first,range.last,direction);
        };
        function action(label,fn){
            const b=document.createElement('button');b.textContent=label;
            b.onmousedown=e=>e.preventDefault();
            b.onclick=()=>{
                try{
                    const before=E.clone(snapshot());
                    const next=fn();history.push(before);
                    edited();$('search').value='';renderEditor();
                    container.children[next]?.querySelector('textarea').focus();
                }catch(e){status(e.message,true);}
            };
            actions.appendChild(b);return b;
        }
        if(i)action('← Слово',()=>move(-1)).title='Перенести первые слова в предыдущую фразу';
        action('Разделить',()=>{C.splitCaption(captions,i,E.splitIndex(area.value,area.selectionStart));return i+1;});
        if(i+1<captions.length){
            action('Слово →',()=>move(1)).title='Перенести последние слова в следующую фразу';
            action('Объединить',()=>{C.moveWords(captions,i+1,0,captions[i+1].words.length-1,-1);return i;});
        }
        area.onfocus=()=>{if(area.value!==C.rawText(cap))area.value=C.rawText(cap);fit(area);};
        area.oninput=()=>{
            checkpoint('text-'+i);C.editCaption(cap,area.value);fit(area);
            if(job?.lastOutput==='captions')status('Правки в панели не меняют созданную дорожку.');
            edited();
        };
        area.onblur=()=>{
            if(captions[i]===cap){area.value=displayed()[i].text;fit(area);}
            flush();
        };
        row.append(jump,area,actions);container.appendChild(row);
    });
    filterEditor();sync();
}
window.addEventListener('keydown',e=>{
    if(pending&&e.key==='Escape'){answer(false);return;}
    if(pending||busy||view!=='result'||e.target===$('search')||!(e.ctrlKey||e.metaKey))return;
    if(e.code==='KeyZ'||e.code==='KeyY'){
        e.preventDefault();e.stopPropagation();
        $(e.shiftKey||e.code==='KeyY'?'redo':'undo').click();
    }
},true);
window.addEventListener('beforeunload',()=>{cancelled=true;if(child)child.kill();flush();});
window.RussianCaptionsPanel={start:transcribe,refresh,apply,getState:()=>({settings,context,job,captions,busy})};
restoreSettings();setControls();
if(native){
    refresh(false);setInterval(()=>refresh(true),1800);window.addEventListener('focus',()=>refresh(true));
    if(window.CaptionRuntime.needs({device:'auto',speakers:false}))prepareInBackground();
}else{
    context={projectPath:'demo.prproj',name:'Интервью • Камера 1',duration:128,inPoint:12,outPoint:36,sequenceID:'demo'};
    restoreSettings();setControls();
}
}());
