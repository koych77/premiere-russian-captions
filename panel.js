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
let settings=Object.assign({},C.defaults),context=null,job=null,busy=false,cancelled=false,child=null,mode='captions';
let refreshing=false;
const history=E.createHistory(80);
let library={presets:[],styles:[],projects:{}},pendingRepeat=null;
function snapshot(){return{captions,selected,textSettings:E.textSettings(settings),preset:projectPreferences().preset||''};}
function checkpoint(key){history.push(snapshot(),key);}
function edited(){saveJob();saveProject();syncApply();if(job&&job.lastOutput==='captions'){$('timeline-note').hidden=false;$('timeline-note').textContent='Правки сохранены в панели. Для переноса в Premiere создай новую дорожку; автоматическая синхронизация недоступна.';}}
function restoreHistory(value){if(!value)return;captions=value.captions;selected=Math.min(value.selected,Math.max(0,captions.length-1));Object.assign(settings,value.textSettings);library.projects[E.projectKey(context)]=Object.assign({},projectPreferences(),{preset:value.preset||''});setControls();renderEditor();edited();}
function saveLibrary(){if(native)fs.writeFileSync(path.join(stateDir,'library-v1.json'),JSON.stringify(library,null,2));else localStorage.setItem('caption-library',JSON.stringify(library));}
try{library=Object.assign(library,native?(fs.existsSync(path.join(stateDir,'library-v1.json'))?readJSON(path.join(stateDir,'library-v1.json')):{}):JSON.parse(localStorage.getItem('caption-library')||'{}'));}catch(e){record('library-error',e.message);}
function saveProject(){const key=E.projectKey(context);if(!key)return;library.projects[key]=Object.assign({},library.projects[key],{textSettings:E.textSettings(settings),language:settings.language,speakers:settings.speakers});saveLibrary();}
function projectPreferences(){return library.projects[E.projectKey(context)]||{};}
function restoreProject(){const saved=projectPreferences();Object.assign(settings,saved.textSettings||{});if(saved.language)settings.language=saved.language;if(saved.speakers!==undefined)settings.speakers=saved.speakers;renderLibrary();}
function contextKey(c){return c?String(c.projectPath).replace(/\\/g,'/').toLowerCase()+'|'+c.sequenceID:'';}
function sessionIndex(){try{return readJSON(path.join(stateDir,'sessions-v2.json'));}catch(e){return {};}}
function remembered(ctx){const index=sessionIndex();let file=index[contextKey(ctx)];if(!file){try{file=readJSON(path.join(stateDir,'last-session.json')).file;}catch(e){}}if(!file)return null;try{const saved=readJSON(file);return contextKey(saved.context)===contextKey(ctx)?saved:null;}catch(e){return null;}}
let captions=[],selected=0,favorites=[],custom=[],catalog=[],mogrt=null;
const numeric=['width','words','lines','pause'];
function record(event,data){if(native)fs.appendFileSync(path.join(stateDir,'panel.log'),JSON.stringify({time:new Date().toISOString(),event,data})+'\n','utf8');}
function status(text,error){$('status').textContent=text;$('status').className=error?'error':'';$('status').hidden=!error&&!busy&&!/^(Готово:|Текст готов|Созда|Добав|Подготов|Обработка|Отрисовка|Останавли)/.test(text);record('status',{text,error:!!error});}
function log(text){$('log').textContent+=text+'\n';}
function readJSON(file){return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
function saveSettings(){if(native)fs.writeFileSync(path.join(stateDir,'settings-v2.json'),JSON.stringify({settings,favorites,custom},null,2));else localStorage.setItem('caption-settings',JSON.stringify({settings,favorites,custom}));}
function saveJob(){if(!native||!job)return;job.captions=captions;job.settings=Object.assign({},settings);fs.writeFileSync(path.join(job.dir,'session.json'),JSON.stringify(job,null,2),'utf8');fs.writeFileSync(path.join(stateDir,'last-session.json'),JSON.stringify({file:path.join(job.dir,'session.json')}));const index=sessionIndex();index[contextKey(job.context)]=path.join(job.dir,'session.json');fs.writeFileSync(path.join(stateDir,'sessions-v2.json'),JSON.stringify(index));}
try{const stored=native?(fs.existsSync(path.join(stateDir,'settings-v2.json'))?readJSON(path.join(stateDir,'settings-v2.json')):{}):JSON.parse(localStorage.getItem('caption-settings')||'{}');Object.assign(settings,stored.settings||{});favorites=stored.favorites||[];custom=stored.custom||[];}catch(e){record('settings-error',e.message);}
function host(method,args){if(!native)return Promise.reject(new Error('Это предпросмотр. Применение доступно внутри Premiere.'));return new Promise((resolve,reject)=>cs.evalScript('RussianCaptions.dispatch('+JSON.stringify(method)+','+JSON.stringify(args||{}).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029')+')',raw=>{try{const r=JSON.parse(raw);if(r.ok)resolve(r.result);else reject(new Error(r.error));}catch(e){reject(e);}}));}
function setBusy(value){busy=value;document.querySelectorAll('input,select,textarea,button').forEach(el=>{el.disabled=value;});$('cancel').disabled=false;$('cancel').hidden=!value;$('progress').hidden=!value;if(!value){renderMogrts();renderEditor();syncApply();}}
function setControls(){renderLibrary();$('punctuation-switch').checked=settings.punctuation==='keep';document.querySelectorAll('[data-case]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.case===settings.letterCase)));Object.keys(settings).forEach(key=>{const el=$(key);if(el){if(el.type==='checkbox')el.checked=!!settings[key];else el.value=settings[key];}});document.body.classList.toggle('reduced',!!settings.reduced);syncOutput();}
function resizeEditor(){requestAnimationFrame(()=>document.querySelectorAll('#editor textarea').forEach(area=>{if(!area.getClientRects().length)return;area.style.height='auto';area.style.height=area.scrollHeight+'px';}));}
function normalizeOutput(){settings.layout='phrase';if(settings.output!=='mogrt')settings.output='captions';if(settings.output!=='mogrt')mode='captions';}
function syncWorkspace(){const template=settings.output==='mogrt',manual=template&&mode==='titles';document.body.dataset.workspace=template?'mogrt':'captions';document.body.dataset.mode=manual?'titles':'captions';document.querySelectorAll('button[data-workspace]').forEach(b=>{const active=b.dataset.workspace===settings.output;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});$('mogrt-controls').hidden=!template;$('caption-tools').hidden=template;$('mogrt-source').value=manual?'manual':'speech';$('title-controls').hidden=!manual;$('editor').hidden=manual;$('search-toggle').hidden=manual;$('regroup-controls').hidden=manual;$('transcribe-again').hidden=manual;$('output-name').textContent=template?(manual?'Один MOGRT в позиции курсора':'MOGRT на каждую фразу'):'Дорожка субтитров C1 / C2';$('caption-count').textContent=manual?'Свой текст':captionCount();$('mogrt-toggle').textContent=mogrt?'Шаблон: '+mogrt.name:'Выбрать шаблон';}
function captionCount(){return captions.length?captions.length+' '+(captions.length%10===1&&captions.length%100!==11?'фраза':captions.length%10>=2&&captions.length%10<=4&&(captions.length%100<12||captions.length%100>14)?'фразы':'фраз'):'Нет текста';}
function workspace(name){if(busy)return;closeDialog();mode='captions';settings.output=name==='mogrt'?'mogrt':'captions';setControls();renderEditor();saveSettings();}
function titleCaption(start){const duration=Math.max(.2,Math.min(120,Number($('title-duration').value)||3));const cap={start:start||0,end:(start||0)+duration,words:[]};C.editCaption(cap,$('title-text').value);return cap;}
function displayed(){return C.formatCaptions(mode==='titles'?[titleCaption(0)]:captions,settings);}
function syncOutput(){normalizeOutput();$('output-hint').textContent=settings.output==='captions'?'Субтитры появятся на новой дорожке C1 / C2 по таймкодам эпизода. Выдели блок и открой «Окно → Свойства» для шрифта, размера, цвета и положения. Текст редактируется в «Текст → Субтитры». Правки Premiere обратно в эту панель не синхронизируются.':'Текст подставляется в выбранное поле MOGRT. Выдели созданный шаблон на таймлайне и открой «Окно → Свойства»: доступные шрифты, цвета и анимация зависят от автора. Распознанные фразы используют таймкоды речи, свой текст — позицию курсора.';syncWorkspace();syncApply();}
function syncApply(){$('manual-summary').textContent=$('title-text').value.trim()?$('title-text').value.trim()+' · '+titleCaption(0).end+' сек.':'Текст пока не введён.';const available=displayed().some(c=>c.text.trim());$('apply').disabled=busy||!native||!context||!available||(settings.output==='mogrt'&&(!mogrt||!mogrt.fields.length));$('apply').textContent='Добавить на таймлайн';$('transcribe-again').disabled=busy||!native||!context;}
function renderEditor(){
 const container=$('editor');container.textContent='';syncWorkspace();
 captions.forEach((cap,i)=>{
  const row=document.createElement('div');row.className='caption-row'+(selected===i?' selected':'');
  const toolbar=document.createElement('div');toolbar.className='caption-toolbar';
  const jump=document.createElement('button');jump.textContent=C.stamp(cap.start).slice(3,11).replace(',','.');jump.title='Перейти к началу · до '+C.stamp(cap.end).slice(3,11);
  jump.onclick=()=>{selected=i;if(native&&job)host('seek',{context:job.context,time:cap.start}).catch(e=>status(e.message,true));};toolbar.appendChild(jump);
  const area=document.createElement('textarea');area.rows=1;area.value=C.rawText(cap);area.setAttribute('aria-label','Фраза '+(i+1));
  const actions=document.createElement('div');actions.className='caption-actions';
  const feedback=document.createElement('p');feedback.className='inline-feedback hint';feedback.textContent=cap.approximate?'Время новых слов приблизительное. Ctrl+Z — отмена.':'Выдели слова для переноса. Ctrl+Z — отмена.';
  function action(label,handler){const b=document.createElement('button');b.className='quiet';b.textContent=label;b.onmousedown=e=>e.preventDefault();b.onclick=()=>{try{handler();}catch(e){feedback.textContent=e.message;}};actions.appendChild(b);return b;}
  function moved(direction){const range=E.selectionWords(area.value,area.selectionStart,area.selectionEnd);if(!range)throw new Error('Выдели слова в тексте.');const copy=E.clone(captions);const next=C.moveWords(copy,i,range.first,range.last,direction);checkpoint();captions=copy;selected=next;renderEditor();edited();}
  const previous=action('← В предыдущий',()=>moved(-1));const next=action('В следующий →',()=>moved(1));
  const split=action('Разделить здесь',()=>{const at=E.splitIndex(area.value,area.selectionStart),copy=E.clone(captions);C.splitCaption(copy,i,at);checkpoint();captions=copy;renderEditor();edited();});
  const merge=action('Объединить со следующей',()=>{const right=captions[i+1];if(!right)return;const combined=cap.words.concat(right.words);if(combined.some(w=>C.speakerChange(combined.find(x=>x.speaker!=null),w)))throw new Error('Нельзя объединять речь разных говорящих.');checkpoint();delete cap.lineBreak;cap.words=combined;cap.end=right.end;cap.text=combined.map(w=>w.text).join(' ');captions.splice(i+1,1);renderEditor();edited();});merge.disabled=i===captions.length-1;
  function selection(){const range=E.selectionWords(area.value,area.selectionStart,area.selectionEnd);previous.disabled=i===0||!range||range.first!==0;next.disabled=i===captions.length-1||!range||range.last!==cap.words.length-1;const at=E.splitIndex(area.value,area.selectionStart);split.disabled=area.selectionStart!==area.selectionEnd||at<=0||at>=cap.words.length;}
  area.onfocus=()=>{selected=i;document.querySelectorAll('.caption-row').forEach((r,n)=>r.classList.toggle('selected',n===i));selection();};
  area.oninput=()=>{checkpoint('text-'+i);C.editCaption(cap,area.value);area.style.height='auto';area.style.height=area.scrollHeight+'px';feedback.textContent=cap.approximate?'Время новых слов приблизительное. Ctrl+Z — отмена.':'Выдели слова для переноса. Ctrl+Z — отмена.';selection();edited();};
  area.onselect=selection;area.onkeyup=selection;area.onclick=selection;selection();
  row.append(toolbar,area,actions,feedback);container.appendChild(row);
 });
 if(!captions.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='Нажми «Распознавание»: речь активного эпизода сразу появится на дорожке субтитров.';container.appendChild(empty);}
 resizeEditor();syncApply();
}
function focusPhrase(index){closeDialog();selected=index;renderEditor();const rows=$('editor').querySelectorAll('textarea');if(rows[index]){rows[index].focus();rows[index].scrollIntoView({block:'nearest'});}}
function showContext(){
 $('sequence').textContent=context?context.name:'Нет активного эпизода';
 $('sequence-info').textContent=context?'Проект: '+(native?path.basename(context.projectPath):'Пример монтажа.prproj'):'Открой и сохрани проект, затем выбери эпизод на таймлайне';
 $('sequence-info').title=context?context.projectPath:'';
}
function restoreSession(saved){if(saved&&context&&context.fingerprint&&saved.context.fingerprint===context.fingerprint&&context.audioFingerprint)saved.context.audioFingerprint=context.audioFingerprint;history.clear();Object.assign(settings,E.textSettings(C.defaults));settings.language='ru';settings.speakers=true;$('timeline-note').hidden=true;mode='captions';job=saved;captions=saved?saved.captions||[]:[];selected=0;if(saved&&saved.settings){Object.assign(settings,saved.settings);saveSettings();}restoreProject();setControls();renderEditor();syncOutput();}
async function refresh(quiet){if(busy||refreshing)return;refreshing=true;try{
 const current=await host(quiet===true?'target':'inspect');if(busy)return;
 const changed=contextKey(current)!==contextKey(context);if(changed){closeDialog();saveJob();context=current;restoreSession(remembered(current));showContext();status(job?'Открыт «'+current.name+'». Восстановлен текст этого эпизода.':'Открыт «'+current.name+'». Можно распознать речь.');}else{context=current;showContext();if(quiet!==true)status('Активный эпизод: «'+current.name+'».');}syncApply();
 }catch(e){if(busy)return;const hadContext=!!context;if(hadContext){saveJob();context=null;restoreSession(null);}showContext();syncApply();if(hadContext||quiet!==true)status(e.message,true);}finally{refreshing=false;}}
function runProcess(exe,args,onEvent){
 return new Promise((resolve,reject)=>{
  const proc=spawn(exe,args,{windowsHide:true,shell:false,env:Object.assign({},process.env,{
   PYTHONUTF8:'1',HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'
  })});
  // A background MOGRT scan must never replace the cancellable recognition process.
  if(onEvent)child=proc;
  let output='',errors='',buffer='',failure='';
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
   if(!onEvent){output+=chunk;return;}
   const lines=(buffer+chunk).split('\n');
   buffer=lines.pop();
   lines.forEach(handleLine);
  });
  proc.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-4000);});
  proc.on('error',reject);
  proc.on('close',code=>{
   if(child===proc)child=null;
   if(onEvent)handleLine(buffer);
   if(onEvent&&cancelled)return reject(new Error('Обработка остановлена.'));
   if(failure||code!==0)return reject(new Error(failure||errors.trim()||'Движок распознавания остановился. Код '+code));
   resolve(output);
  });
 });
}
function newJob(ctx){const id=Date.now()+'-'+require('crypto').randomBytes(3).toString('hex');const name=ctx.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,50).replace(/[. ]+$/,'')||'Эпизод';const dir=path.join(path.dirname(ctx.projectPath),'Русские субтитры',name+'-'+id);fs.mkdirSync(dir,{recursive:true});return{id,dir,context:ctx,mode,offset:0,revision:0};}
async function transcribe(){if(busy)return;cancelled=false;setBusy(true);let audio,ready=false;try{
 const inspected=await host('inspect');if(contextKey(inspected)!==contextKey(context)){saveJob();context=inspected;restoreSession(remembered(context));showContext();setBusy(true);}else context=inspected;const next=newJob(context);next.scope=settings.scope;if(settings.scope==='inout'){if(context.inPoint<0||context.outPoint<=context.inPoint||context.outPoint>context.duration+.1)throw new Error('Установите корректные точки In и Out внутри эпизода.');next.offset=context.inPoint;}
 audio=path.join(next.dir,'audio.wav');status('Подготовка звука… Premiere может быть занят.');$('progress').value=4;await host('export',{context,audio,preset:path.join(root,'presets','speech.wav.epr'),scope:settings.scope,offset:next.offset,rangeEnd:context.outPoint});if(cancelled)throw new Error('Остановлено.');let done;
 await runProcess(python,['-u',path.join(engine,'transcribe.py'),audio,'--output-dir',next.dir,'--width',String(settings.width),'--device',settings.device,'--language',settings.language||'ru',...(settings.speakers?['--speakers']:[])],event=>{if(event.type==='progress'){$('progress').value=10+event.percent*.85;log(event.message);}if(event.type==='status')status(event.message);if(event.type==='done')done=event;if(event.type==='warning'){log(event.message);record('recognition-warning',event.message);status(event.message);}});
 if(!done)throw new Error('Результат распознавания не получен.');const data=readJSON(done.srt.replace(/\.srt$/,'.json'));next.originalWords=C.fromSegments(data.segments,next.offset);history.clear();captions=C.groupWords(next.originalWords,settings);job=next;selected=0;saveJob();renderEditor();status('Текст готов. Добавляю субтитры…');$('progress').value=100;ready=true;
 }catch(e){status(e.message,true);}finally{
  try{if(audio&&fs.existsSync(audio))fs.unlinkSync(audio);}
  catch(e){record('cleanup-error',e.message);}
  finally{setBusy(false);}
 }if(ready&&settings.output==='captions')await apply();}
async function loadLast(){if(!native||busy)return;await refresh(true);if(!context)return;const saved=remembered(context);if(!saved){status('Для активного эпизода пока нет сохранённого текста.',true);return;}restoreSession(saved);status('Восстановлен текст активного эпизода «'+context.name+'».');}
async function apply(){if(busy)return;cancelled=false;setBusy(true);const previousJob=job;try{
 const current=await host('inspect');if(mode==='titles'){context=current;job=newJob(current);}else{if(!job)throw new Error('Сначала распознай речь.');context=job.context;if(current.sequenceID!==context.sequenceID||current.projectPath!==context.projectPath)throw new Error('Открой эпизод «'+context.name+'» перед применением.');if(settings.output==='captions'&&context.audioFingerprint){if(current.audioFingerprint!==context.audioFingerprint)throw new Error('Звуковой монтаж изменился. Распознай обновлённую речь. Курсор можно оставлять в любом месте.');job.context=current;context=current;}else if(current.fingerprint!==context.fingerprint)throw new Error('Монтаж изменился после распознавания. Распознай обновлённую речь; позиция курсора не имеет значения.');}
 let items=mode==='titles'?C.formatCaptions([titleCaption(current.playhead)],settings):displayed();items=items.filter(c=>c.text.trim());if(!items.length)throw new Error('Выбери хотя бы одну непустую фразу.');job.revision=(job.revision||0)+1;const revision=job.id+'-'+job.revision;
 if(settings.output==='captions'){const srt=path.join(job.dir,'captions-'+job.revision+'.srt');fs.writeFileSync(srt,'\uFEFF'+C.srt(items),'utf8');status('Добавляю дорожку субтитров…');await host('apply',{context:job.context,srt,jobId:revision});status('Готово: '+items.length+' фраз на дорожке субтитров. Выдели блок → «Окно → Свойства».');}

 else{if(!mogrt)throw new Error('Выбери MOGRT в библиотеке.');const field=mogrt.fields[Number($('mogrt-field').value)];if(!field)throw new Error('Выбери текстовое поле шаблона.');status('Создаю MOGRT на таймлайне…');const result=await host('mogrts',{context:job.context,path:mogrt.path,field,letterCase:settings.letterCase,captions:items.map(c=>({start:c.start,end:c.end,text:c.text}))});if(mode==='titles'&&previousJob&&contextKey(previousJob.context)===contextKey(current)&&previousJob.context.fingerprint===current.fingerprint)previousJob.context.fingerprint=result.fingerprint;job.context.fingerprint=result.fingerprint;status('Готово: '+result.count+' MOGRT на V'+result.track+'.');}
 context=job.context;job.lastOutput=settings.output;if(settings.output==='captions'){job.timelineSnapshot=JSON.stringify(displayed());$('timeline-note').hidden=false;$('timeline-note').textContent='Дорожка создана. Правки Premiere и панели независимы: API Premiere пока не поддерживает синхронизацию.';}if(mode!=='titles')saveJob();else fs.writeFileSync(path.join(job.dir,'title.json'),JSON.stringify({context:job.context,settings,captions:items},null,2));$('progress').value=100;
 }catch(e){status(e.message,true);record('apply-error',e.stack);}finally{if(mode==='titles'){job=previousJob;saveJob();}setBusy(false);}}
async function scanMogrts(extra){if(!native)return;try{const dir=path.join(require('os').homedir(),'AppData','Roaming','Adobe','Common','Motion Graphics Templates');const result=await runProcess(python,[path.join(root,'mogrt_catalog.py'),...(extra?[extra]:[dir])]);const added=JSON.parse(result);catalog=catalog.filter(x=>!added.some(a=>a.path===x.path)).concat(added);renderMogrts();}catch(e){$('mogrt-list').textContent='Не удалось прочитать библиотеку: '+e.message;}}
function renderMogrts(){const list=$('mogrt-list');list.textContent='';catalog.forEach(item=>{const b=document.createElement('button');b.className='mogrt-item'+(mogrt&&mogrt.path===item.path?' active':'');const name=document.createElement('span');name.textContent=item.name;const info=document.createElement('small');info.textContent=item.fields.length?item.fields.length+' текстовых полей · целая фраза':'Нет доступных текстовых полей';b.append(name,info);b.disabled=!item.fields.length;b.onclick=()=>{mogrt=item;settings.output='mogrt';$('mogrt-fields').hidden=false;$('mogrt-field').textContent='';item.fields.forEach((field,i)=>{const option=document.createElement('option');option.value=i;option.textContent=(field.name||'Текст '+(i+1))+' — '+field.sample.replace(/\s+/g,' ').slice(0,35);$('mogrt-field').appendChild(option);});setControls();renderMogrts();saveSettings();openDetail($('mogrt-fields'),item.name);};list.appendChild(b);});if(!catalog.length)list.textContent='Добавь свой .mogrt, чтобы увидеть его здесь.';}
Object.keys(C.defaults).forEach(key=>{const el=$(key);if(!el)return;el.addEventListener('change',()=>{if(Object.prototype.hasOwnProperty.call(E.textSettings(settings),key))checkpoint();settings[key]=el.type==='checkbox'?el.checked:numeric.includes(key)?Math.min(Number(el.max)||1000,Math.max(Number(el.min)||0,Number(el.value)||C.defaults[key])):el.value;document.body.classList.toggle('reduced',!!settings.reduced);saveSettings();saveJob();saveProject();renderLibrary();syncApply();syncOutput();});});
// Dialogs use the full panel and keep keyboard focus away from covered controls.
let activeDialog=null,dialogTrigger=null,detailHome=null;
const dialogTriggers={'app-settings':'settings-toggle','search-controls':'search-toggle','grouping':'grouping-toggle','output-help':'output-info','style-detail':null,'recognition':'transcribe-again','mogrt-library':'mogrt-toggle','manual-editor':'manual-edit','caption-library':'library-toggle','repeat-output':null};
Object.keys(dialogTriggers).forEach(id=>document.body.appendChild($(id)));
function closeDialog(){if(!activeDialog)return;const id=activeDialog.id;activeDialog.hidden=true;if(id==='style-detail'&&detailHome){const node=$('style-detail-body').firstElementChild;if(node){detailHome.parent.insertBefore(node,detailHome.next);node.hidden=true;}detailHome=null;}if(dialogTriggers[id])$(dialogTriggers[id]).setAttribute('aria-expanded','false');activeDialog=null;document.body.classList.remove('dialog-open');document.querySelectorAll('body>[data-dialog-background]').forEach(el=>{el.removeAttribute('aria-hidden');el.removeAttribute('data-dialog-background');});if(id==='search-controls'){$('find-text').value='';filterEditor();}if(dialogTrigger&&dialogTrigger.getClientRects().length)dialogTrigger.focus();else $('grouping-toggle').focus();dialogTrigger=null;resizeEditor();}
function openDialog(id){closeDialog();dialogTrigger=document.activeElement;activeDialog=$(id);activeDialog.hidden=false;activeDialog.scrollTop=0;if(dialogTriggers[id])$(dialogTriggers[id]).setAttribute('aria-expanded','true');document.body.classList.add('dialog-open');const target=id==='search-controls'?$('find-text'):activeDialog.querySelector('button');if(target)target.focus();Array.from(document.body.children).filter(el=>el!==activeDialog&&el.tagName!=='SCRIPT'&&!el.hidden).forEach(el=>{el.setAttribute('aria-hidden','true');el.setAttribute('data-dialog-background','');});}
function openDetail(node,title){closeDialog();detailHome={parent:node.parentElement,next:node.nextSibling};openDialog('style-detail');$('style-detail-heading').textContent=title;node.hidden=false;$('style-detail-body').appendChild(node);}
$('style-detail-close').onclick=closeDialog;
function toggleSettings(open){if(open)openDialog('app-settings');else if(activeDialog&&activeDialog.id==='app-settings')closeDialog();}
$('settings-toggle').onclick=()=>toggleSettings($('app-settings').hidden);$('settings-close').onclick=()=>toggleSettings(false);
$('grouping-toggle').onclick=()=>openDialog('grouping');$('grouping-close').onclick=closeDialog;$('search-close').onclick=closeDialog;$('output-info').onclick=()=>openDialog('output-help');$('output-help-close').onclick=closeDialog;
document.querySelectorAll('button[data-workspace]').forEach(b=>b.onclick=()=>workspace(b.dataset.workspace));
window.addEventListener('resize',resizeEditor);
$('punctuation-switch').onchange=()=>{$('punctuation').value=$('punctuation-switch').checked?'keep':'remove';$('punctuation').dispatchEvent(new Event('change'));};
$('search-toggle').onclick=()=>{openDialog('search-controls');filterEditor();};
function filterEditor(message){const query=$('find-text').value.toLocaleLowerCase(),list=$('search-results');list.textContent='';let count=0;captions.forEach((cap,i)=>{const text=cap.words.map(w=>w.text).join(' ');if(!query||!text.toLocaleLowerCase().includes(query))return;count++;const button=document.createElement('button');button.className='search-result';button.textContent=(i+1)+'. '+C.stamp(cap.start)+' · '+text;button.onclick=()=>focusPhrase(i);list.appendChild(button);});$('replace-all').disabled=!query||!count;$('search-feedback').textContent=typeof message==='string'?message:query?(count?'Найдено фраз: '+count+'. Выбери фразу для редактирования.':'Совпадений нет.'):'Введи слово или часть фразы. Поиск без учёта регистра.';}
$('find-text').addEventListener('input',filterEditor);
$('transcribe-again').onclick=()=>{$('recognition-note').textContent=captions.length?'Повторное распознавание заменит текст в панели. Созданные дорожки сохранятся.':'';openDialog('recognition');};
$('recognition-close').onclick=closeDialog;$('mogrt-close').onclick=closeDialog;$('mogrt-toggle').onclick=()=>openDialog('mogrt-library');
$('mogrt-source').onchange=()=>{mode=$('mogrt-source').value==='manual'?'titles':'captions';syncOutput();resizeEditor();if(mode==='titles')openDialog('manual-editor');};
$('manual-edit').onclick=()=>openDialog('manual-editor');$('manual-close').onclick=closeDialog;$('manual-done').onclick=closeDialog;
window.addEventListener('keydown',e=>{if(!activeDialog)return;if(e.key==='Escape'){e.preventDefault();closeDialog();}else if(e.key==='Tab'){const items=Array.from(activeDialog.querySelectorAll('button,input,select,textarea,summary,[tabindex]')).filter(el=>!el.disabled&&el.tabIndex>=0&&el.getClientRects().length);if(!items.length){e.preventDefault();return;}const first=items[0],last=items[items.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}});
$('refresh').onclick=()=>refresh(false);$('transcribe').onclick=()=>{closeDialog();mode='captions';syncOutput();requestOutput('transcribe');};$('apply').onclick=()=>requestOutput('apply');$('load-last').onclick=loadLast;$('cancel').onclick=()=>{cancelled=true;if(child)child.kill();status('Останавливаю обработку…');};
$('regroup').onclick=()=>{checkpoint();captions=C.groupWords(captions.reduce((a,c)=>a.concat(c.words),[]),settings);renderEditor();edited();closeDialog();status('Разбиение обновлено без повторного распознавания.');};
$('replace-all').onclick=()=>{const find=$('find-text').value;if(!find)return;const pattern=new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'gi');let count=0;checkpoint();captions.forEach(c=>{const original=C.rawText(c),text=original.replace(pattern,()=>{count++;return $('replace-text').value;});if(text!==original)C.editCaption(c,text);});renderEditor();edited();filterEditor('Заменено совпадений: '+count+'.');};
$('add-mogrt').onclick=async()=>{try{const file=await host('chooseMogrt');if(file)await scanMogrts(file);}catch(e){status(e.message,true);}};
$('title-text').oninput=syncApply;$('title-duration').oninput=syncApply;
window.addEventListener('keydown',e=>{
 if(busy||activeDialog||mode==='titles'||!(e.ctrlKey||e.metaKey)||(e.code!=='KeyZ'&&e.key.toLowerCase()!=='z'))return;
 if(!history.canUndo&&!history.canRedo)return;
 e.preventDefault();e.stopPropagation();restoreHistory(e.shiftKey?history.redo(snapshot()):history.undo(snapshot()));
});
document.querySelectorAll('[data-case]').forEach(button=>button.onclick=()=>{$('letterCase').value=button.dataset.case;$('letterCase').dispatchEvent(new Event('change'));setControls();});
function requestOutput(kind){if(busy)return;if(settings.output==='captions'&&job&&job.lastOutput==='captions'){pendingRepeat=kind;openDialog('repeat-output');return;}if(kind==='transcribe')transcribe();else apply();}
$('repeat-cancel').onclick=()=>{pendingRepeat=null;closeDialog();};$('repeat-new').onclick=()=>{const kind=pendingRepeat;pendingRepeat=null;closeDialog();if(kind==='transcribe')transcribe();else if(kind==='apply')apply();};
function renderLibrary(){
 const preference=projectPreferences(),select=$('text-preset');select.textContent='';const custom=document.createElement('option');custom.value='';custom.textContent='Свои настройки';select.appendChild(custom);
 library.presets.forEach(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.name+(p.id===preference.preset&&JSON.stringify(p.settings)!==JSON.stringify(E.textSettings(settings))?' · изменён':'');select.appendChild(o);});select.value=preference.preset||'';const chosenPreset=library.presets.find(p=>p.id===preference.preset),chosenStyle=library.styles.find(s=>s.id===preference.style);$('preset-name').value=chosenPreset?chosenPreset.name:'';$('style-name').value=chosenStyle?chosenStyle.name:'';
 const orientation=E.orientation(context);$('style-orientation').value=orientation;
 renderStyleList();
}
function renderStyleList(){
 const list=$('saved-styles'),orientation=$('style-orientation').value,pref=projectPreferences();list.textContent='';
 library.styles.filter(s=>s.variants[orientation]).forEach(style=>{const b=document.createElement('button');b.className='mogrt-item'+(pref.style===style.id?' active':'');b.textContent=style.name+' · '+(orientation==='vertical'?'Вертикальный':'Горизонтальный');b.onclick=()=>{const key=E.projectKey(context);if(!key)return;library.projects[key]=Object.assign({},pref,{style:style.id});$('style-name').value=style.name;saveLibrary();renderStyleList();syncLibrarySummary();};list.appendChild(b);});
 if(!list.children.length)list.textContent='Для этого формата ещё нет сохранённых стилей.';
 $('style-save-new').disabled=!native||!context;$('style-save-update').disabled=!native||!context||!library.styles.some(s=>s.id===pref.style);$('style-import').disabled=!native||!context||!library.styles.some(s=>s.id===pref.style&&s.variants[orientation]);
 syncLibrarySummary();
}
function syncLibrarySummary(){const pref=projectPreferences(),style=library.styles.find(s=>s.id===pref.style);$('library-toggle').textContent=style?'Стиль: '+style.name:'Стили дорожки';$('preset-save-update').disabled=!library.presets.some(p=>p.id===pref.preset);}
function savePreset(update){const name=$('preset-name').value.trim();if(!name){$('library-feedback').textContent='Введи название пресета.';return;}const pref=projectPreferences();let entry=update?library.presets.find(p=>p.id===pref.preset):null;if(!entry){entry={id:'preset-'+Date.now()};library.presets.push(entry);}Object.assign(entry,{name,settings:E.textSettings(settings)});library.projects[E.projectKey(context)]=Object.assign({},pref,{preset:entry.id});saveProject();renderLibrary();$('library-feedback').textContent='Пресет «'+name+'» сохранён.';}
$('text-preset').onchange=()=>{const entry=library.presets.find(p=>p.id===$('text-preset').value);const key=E.projectKey(context);library.projects[key]=Object.assign({},projectPreferences(),{preset:entry?entry.id:''});if(entry){checkpoint();Object.assign(settings,entry.settings);captions=C.groupWords(captions.reduce((a,c)=>a.concat(c.words),[]),settings);$('preset-name').value=entry.name;}setControls();renderEditor();saveSettings();edited();syncLibrarySummary();};
$('preset-save-new').onclick=()=>savePreset(false);$('preset-save-update').onclick=()=>savePreset(true);
$('library-toggle').onclick=()=>{renderLibrary();openDialog('caption-library');};$('library-close').onclick=closeDialog;$('style-orientation').onchange=renderStyleList;
async function storeStyle(update){try{if(!native)return;const name=$('style-name').value.trim();if(!name)throw new Error('Введи название стиля.');const file=await host('chooseTextStyle');if(!file)return;const orientation=$('style-orientation').value;let entry=update?library.styles.find(s=>s.id===projectPreferences().style):null;if(update&&!entry)throw new Error('Сначала выбери стиль для обновления.');if(!entry){entry={id:'style-'+Date.now(),name,variants:{}};library.styles.push(entry);}const folder=path.join(stateDir,'styles');fs.mkdirSync(folder,{recursive:true});const target=path.join(folder,entry.id+'-'+orientation+'-'+Date.now()+'.prtextstyle');fs.copyFileSync(file,target);entry.name=name;entry.variants[orientation]={file:target};library.projects[E.projectKey(context)]=Object.assign({},projectPreferences(),{style:entry.id});saveLibrary();renderStyleList();$('library-feedback').textContent='Файл стиля сохранён в общей библиотеке.';}catch(e){$('library-feedback').textContent=e.message;}}
$('style-save-new').onclick=()=>storeStyle(false);$('style-save-update').onclick=()=>storeStyle(true);
$('style-import').onclick=async()=>{try{const style=library.styles.find(s=>s.id===projectPreferences().style),variant=style.variants[$('style-orientation').value];await host('importTextStyle',{file:variant.file,projectPath:context.projectPath});$('library-feedback').textContent='Стиль импортирован. Выбери его в Premiere: Свойства → Стиль дорожки. Он применяется ко всей дорожке.';}catch(e){$('library-feedback').textContent=e.message;}};
window.addEventListener('beforeunload',()=>{cancelled=true;if(child)child.kill();saveJob();});
window.RussianCaptionsPanel={start:transcribe,refresh,apply,loadLast,getState:()=>({settings,context,job,captions,busy,catalog:catalog.map(x=>({name:x.name,fields:x.fields}))})};
renderLibrary();setControls();renderEditor();
if(native){refresh(false).then(()=>scanMogrts());setInterval(()=>refresh(true),1500);window.addEventListener('focus',()=>refresh(true));}else{context={projectPath:'demo.prproj',name:'Предпросмотр интерфейса',width:1920,height:1080,fps:25,duration:96};$('sequence').textContent='Пример монтажа';$('sequence-info').textContent='Проект: Пример монтажа.prproj';captions=[{start:12.04,end:14,text:'Каждое слово имеет значение.'},{start:14.1,end:16,text:'Выбери свой стиль.'},{start:16.32,end:18,text:'И добавь субтитры в видео.'}].map(c=>C.groupWords(C.fromSegments([c]),Object.assign({},settings,{words:15,width:60}))[0]);restoreProject();setControls();renderEditor();status('Демонстрация интерфейса. Работа с таймлайном доступна внутри Premiere.');}
}());

