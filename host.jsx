/* Local CEP host bridge. No network, no change to original audio/video clips. */
var RussianCaptions = (function () {
    var applied = {};
    function stringify(value) {
        if (value === null || value === undefined) return 'null';
        if (typeof value === 'string') return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/[\u0000-\u001f\u2028\u2029]/g, function(c) { var h=c.charCodeAt(0).toString(16); return '\\u' + ('0000'+h).slice(-4); }) + '"';
        if (typeof value === 'number') return isFinite(value) ? String(value) : 'null';
        if (typeof value === 'boolean') return String(value);
        var parts=[], i;
        if (value instanceof Array) { for(i=0;i<value.length;i++) parts.push(stringify(value[i])); return '['+parts.join(',')+']'; }
        for(i in value) if(value.hasOwnProperty(i)) parts.push(stringify(i)+':'+stringify(value[i]));
        return '{'+parts.join(',')+'}';
    }
    function project() {
        if (!app.project) throw new Error('Откройте проект Premiere.');
        var active=app.project.activeSequence;
        if(!active)return app.project;
        var owners=[],exact=[],sameObject=[],sameTree=[];
        var item=active.projectItem,activeNode=item?String(item.nodeId):'';
        for(var i=0;i<app.projects.numProjects;i++){
            var p=app.projects[i];
            for(var j=0;j<p.sequences.numSequences;j++){
                var s=p.sequences[j];
                if(s.sequenceID!==active.sequenceID)continue;
                owners.push(p);
                var candidate=s.projectItem;
                if(s===active || (item && candidate===item))sameObject.push(p);
                if(activeNode && candidate && String(candidate.nodeId)===activeNode)exact.push(p);
                if(item && item.treePath && candidate && candidate.treePath===item.treePath)sameTree.push(p);
            }
        }
        if(owners.length===1)return owners[0];
        if(sameObject.length===1)return sameObject[0];
        if(exact.length===1)return exact[0];
        if(sameTree.length===1)return sameTree[0];
        if(!owners.length)throw new Error('Выберите эпизод на таймлайне и дождитесь загрузки проекта.');
        // Copies may retain both Premiere IDs. Match the timeline before using the focused project.
        var matches=[],activeEdit=fingerprint(active);
        for(var k=0;k<owners.length;k++){
            var owner=owners[k];
            for(var n=0;n<owner.sequences.numSequences;n++){
                var seq=owner.sequences[n];
                if(seq.sequenceID===active.sequenceID && seq.name===active.name && fingerprint(seq)===activeEdit){
                    matches.push(owner);
                    break;
                }
            }
        }
        if(matches.length===1)return matches[0];
        for(var m=0;m<matches.length;m++){
            if(matches[m].path && matches[m].path===app.project.path)return matches[m];
        }
        throw new Error('Выберите вкладку нужного проекта и его эпизод на таймлайне.');
    }
    function fingerprint(s,audioOnly) {
        var data=audioOnly?[String(s.timebase),String(s.zeroPoint)]:[String(s.end),String(s.timebase),String(s.zeroPoint)];
        var groups=audioOnly?[s.audioTracks]:[s.audioTracks,s.videoTracks];
        for(var g=0;g<groups.length;g++) {
            var tracks=groups[g];
            data.push(tracks.numTracks);
            for(var t=0;t<tracks.numTracks;t++) {
                var track=tracks[t];
                try{data.push(track.isMuted());}catch(e){data.push('unknown');}
                data.push(track.clips.numItems);
                for(var c=0;c<track.clips.numItems;c++) {
                    var clip=track.clips[c];
                    data.push([clip.nodeId,clip.projectItem ? clip.projectItem.nodeId : '',clip.start.ticks,clip.end.ticks,clip.inPoint.ticks,clip.outPoint.ticks,clip.disabled].join(':'));
                    try{data.push(clip.getSpeed(),clip.isSpeedReversed());}catch(ignore){}
                }
            }
        }
        return data.join('|');
    }
    function inspect(light) {
        var s=app.project ? app.project.activeSequence : null, p=project();
        if(!p.path) throw new Error('Сначала сохраните активный проект Premiere.');
        if(!s) throw new Error('Откройте нужный эпизод на таймлайне.');
        var settings=s.getSettings();
        return {projectPath:p.path, sequenceID:s.sequenceID, name:s.name, end:String(s.end), zeroPoint:String(s.zeroPoint), fingerprint:light ? null : fingerprint(s), audioFingerprint:light ? null : fingerprint(s,true), width:settings.videoFrameWidth, height:settings.videoFrameHeight, fps:254016000000/Number(s.timebase), duration:Number(s.end)/254016000000, playhead:s.getPlayerPosition().seconds, inPoint:s.getInPointAsTime().seconds, outPoint:s.getOutPointAsTime().seconds};
    }
    function resolve(context,audioOnly) {
        var p=project();
        if(!app.project.activeSequence || app.project.activeSequence.sequenceID!==context.sequenceID) throw new Error('Активный эпизод изменился. Результат сохранён; вернитесь к исходному эпизоду и повторите.');
        if(p.path!==context.projectPath) throw new Error('Откройте исходный проект для эпизода «'+context.name+'» и повторите добавление.');
        for(var i=0;i<p.sequences.numSequences;i++) {
            var s=p.sequences[i];
            if(s.sequenceID===context.sequenceID) {
                if(audioOnly&&context.audioFingerprint){if(fingerprint(s,true)!==context.audioFingerprint)throw new Error('Звуковой монтаж изменился. Распознайте обновлённую речь. Позиция курсора на проверку не влияет.');}else if(fingerprint(s)!==context.fingerprint) throw new Error('Монтаж эпизода изменился после распознавания. Распознайте обновлённую речь. Позиция курсора на проверку не влияет.');
                return s;
            }
        }
        throw new Error('Исходный эпизод больше не найден в проекте.');
    }
    function exportAudio(args) {
        var s=resolve(args.context,true), preset=new File(args.preset), target=new File(args.audio);
        if(!preset.exists) throw new Error('Не найден пресет экспорта звука.');
        if(target.exists) throw new Error('Служебный аудиофайл уже существует.');
        if(args.scope==='inout' && (Math.abs(s.getInPointAsTime().seconds-args.offset)>.001 || Math.abs(s.getOutPointAsTime().seconds-args.rangeEnd)>.001)) throw new Error('Точки In / Out изменились. Повторите распознавание.');
        s.exportAsMediaDirect(target.fsName,preset.fsName,args.scope==='inout'?1:0);
        target=new File(args.audio);
        if(!target.exists || target.length<44) throw new Error('Premiere не создал звук эпизода. Возможно, экспорт был отменён.');
        return {audio:target.fsName,bytes:target.length};
    }
    function findMedia(bin,path) {
        for(var i=0;i<bin.children.numItems;i++) {
            var item=bin.children[i];
            if(item.type===2) {var found=findMedia(item,path); if(found)return found;}
            else {try{if(new File(item.getMediaPath()).fsName.toLowerCase()===path.toLowerCase())return item;}catch(e){}}
        }
        return null;
    }
    function addCaptions(args) {
        if(applied[args.jobId]) return {name:args.context.name,alreadyApplied:true};
        var s=resolve(args.context,true), p=project(), file=new File(args.srt);
        if(!file.exists) throw new Error('Не найден файл распознанных субтитров.');
        var bin=null;
        for(var i=0;i<p.rootItem.children.numItems;i++) {
            var item=p.rootItem.children[i];
            if(item.type===2 && item.name==='Русские субтитры') {bin=item;break;}
        }
        if(!bin) bin=p.rootItem.createBin('Русские субтитры');
        if(!bin) throw new Error('Не удалось создать папку субтитров в проекте.');
        var imported=findMedia(bin,file.fsName);
        if(!imported) {
            if(!p.importFiles([file.fsName],true,bin,false)) throw new Error('Premiere не смог импортировать субтитры.');
            imported=findMedia(bin,file.fsName);
        }
        if(!imported) throw new Error('Импортированный файл не найден в проекте.');
        if(!s.createCaptionTrack(imported,0)) throw new Error('Premiere не смог создать дорожку подписей.');
        applied[args.jobId]=true;
        return {name:s.name,sequenceID:s.sequenceID,importedNodeId:imported.nodeId};
    }
    function seconds(value){var t=new Time();t.seconds=value;return t;}
    return {dispatch:function(method,args) {
        try {
            var result;
            if(method==='inspect') result=inspect(false);
            else if(method==='target') result=inspect(true);
            else if(method==='export') result=exportAudio(args);
            else if(method==='apply') result=addCaptions(args);
            else if(method==='seek'){var seq=resolve(args.context,true);seq.setPlayerPosition(seconds(args.time).ticks);result=true;}
            else throw new Error('Неизвестная операция.');
            return stringify({ok:true,result:result});
        } catch(e) {return stringify({ok:false,error:String(e.message||e),line:e.line||0});}
    }};
}());
