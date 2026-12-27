'use strict';
// Read-only compatibility bindings for the existing player, visualizations and export UI.
// New interactions use scores.current (never a partially rendered file).
const scores=CBNoteCore.createScoreSession();
const emptyNotes=Object.freeze([]);
function beginFileLoad(){return scores.begin();}
Object.defineProperties(window,{
    activeFileLoad:{get:()=>scores.active},
    currentFile:{get:()=>scores.view?.file??null},
    currentFileArrayBuffer:{get:()=>scores.view?.buffer??null},
    currentFileType:{get:()=>scores.view?.type??null},
    currentFileOrigin:{get:()=>scores.view?.file.origin??''},
    currentSongId:{get:()=>scores.view?.file.id??''},
    originalFileName:{get:()=>scores.view?.file.name??''},
    currentSongName:{get:()=>scores.view?displaySongName(scores.view.type,scores.view.score.songName):''},
    currentSongAuthor:{get:()=>scores.view?.score.songAuthor??''},
    currentLoop:{get:()=>scores.view?.score.loop??null},
    currentNotesMode:{get:()=>scores.view?.options.soundMode??''},
    currentNotes:{get:()=>scores.view?.score.notes??emptyNotes}
});
function stripFileExt(name){
    const s=String(name??'');
    const dot=s.lastIndexOf('.');
    return dot>0&&/^[A-Za-z][A-Za-z0-9]{0,7}$/.test(s.slice(dot+1))?s.slice(0,dot):s;
}
function musicFileType(name){
    const ext=name.toLowerCase().split('.').pop();
    return ext==='mid'||ext==='midi'?'midi':ext==='nbs'||ext==='cbnd'?ext:null;
}
function fileIdentity(path,origin,id,localFile){
    const base=String(path||'').split(/[\\/]/).pop();
    return {name:stripFileExt(base)||'song',origin,id:origin==='online'?String(id||''):'',localFile};
}
function cbndErrorText(err){
    if(err.code!=='CBND_TICK_RANGE')return err.message;
    const first=String(err.tick),limit=CBNoteCore.MAX_CBND_TICK;
    return ({
        'zh-CN':'CBND 仅支持第 0 至 '+limit+' 刻。第 '+first+' 刻超出范围，已停止导出和投稿。请缩短曲谱或选择其他格式。',
        'zh-TW':'CBND 僅支援第 0 至 '+limit+' 刻。第 '+first+' 刻超出範圍，已停止匯出及投稿。請縮短曲譜或選擇其他格式。',
        ja:'CBND で保存できる範囲は 0～'+limit+' ティックです。'+first+' は範囲外のため、出力と投稿を停止しました。曲を短くするか、別の形式を選んでください。'
    })[LANG]||'CBND supports ticks 0 to '+limit+'. Tick '+first+' is out of range. Export and upload stopped. Shorten the score or choose another format.';
}
// Both views supply UI options. The session owns the platform-specific compilation cache.
function matchesCompilation(snapshot,notes,options){
    return snapshot&&snapshot.notes===notes&&
        Object.keys(options).every(key=>snapshot.options[key]===options[key]);
}
function generateChainCmdsForPlatform(targetPlatform,options=readCommandOptions(targetPlatform)){
    return scores.commandsFor(targetPlatform,options);
}
function getScoreboardCommands(){
    return scoreboardCommands(getScoreboardName(),currentCommandPlatform());
}
function getExportData(targetPlatform){
    const options=readCommandOptions(targetPlatform);
    const chainCmds=matchesCompilation(visibleCompilation(),currentNotes,options)
        ?lastChainCmds:generateChainCmdsForPlatform(targetPlatform,options);
    return {...scoreboardCommands(options.scoreboardName,options.platform),chainCmds};
}
function scoreCBND(){
    if(!scores.current)throw new Error(t("915d"));
    try{
        return scores.encodeCBND();
    }catch(error){
        if(error.code==='CBND_TICK_RANGE')throw new Error(cbndErrorText(error),{cause:error});
        throw error;
    }
}
function apiBuildCBNDBytes(){return scoreCBND();}
async function doExportCBND(){
    try{downloadCBND(scoreCBND(),scores.current.file.name+'.cbnd');}
    catch(error){showToast(error.message,'error');}
}

function soundModeLabel(mode){
    if(mode==='harp')return 'Harp Only';
    if(mode==='custom')return t('99eb');
    return t(mode==='similar'?'4446':'3a2e');
}
// 参数调整沿用同一份文件和投稿草稿。失败时恢复已确认的映射和对齐设置。
function updateScoreOptions(options,render,saveView,{resetPlayer=false}={}){
    const previous=scores.current;
    if(!previous)return false;
    const snap=document.getElementById('enableSnap');
    const wasPlaying=isPlaying,position=previewCurrentTick;
    try{
        const candidate=scores.reconfigure(options,snap.checked);
        const reparsed=candidate.score!==previous.score;
        const restore=saveView();
        if(!scores.commit(candidate,()=>render(candidate,reparsed),restore))return false;
    }catch(error){
        const mode=previous.options.soundMode;
        const control=document.querySelector('input[name=soundMode][value="'+mode+'"]');
        if(control)control.checked=true;
        const custom=document.getElementById('customSoundInput');
        custom.disabled=mode!=='custom';
        custom.style.display=custom.disabled?'none':'inline-block';
        snap.checked=previous.snap;
        reportError(t('edaa')+scoreErrorText(error),{el:null});
        return false;
    }
    if(resetPlayer||scores.current.score!==previous.score){
        previewCurrentTick=Math.min(position,previewSongLength-1);
        updateProgressVisual(previewCurrentTick);
        if(wasPlaying)startPreview();
        else document.getElementById('stopBtn').disabled=previewCurrentTick===0;
    }
    return true;
}

function scoreErrorText(error){
    const message=error?.message||String(error);
    switch(error?.code){
        case 'CBND_EOF':return t("d5f6");
        case 'CBND_START':return t("4027");
        case 'FILE_TYPE':return t("119c");
        case 'SCORE_EMPTY':return t("08f4");
        case 'INVALID_SCORE':
        case 'MIDI_INVALID':return t("46d5");
        case 'NBS_PARSE':return t("ec58")+message;
        case 'NBS_EMPTY':return t("653a");
        case 'WAV_NO_SAMPLES':return t("4078");
        case 'WAV_EMPTY':return t("0b94");
        case 'WAV_TOO_LONG':return t("1348");
        default:return message;
    }
}

function escapeHtml(str){return String(str).replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
function getScoreboardName(){
    const el=document.getElementById('scoreboardName');
    return sanitizeScoreboardName(el?el.value:'t');
}
let previewNotesByTick=new Map();
let chainCmdByTick=new Map();
