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
// Preview, download and submission share the same clock and the same Bedrock compilation.
function scoreCBND(){
    const score=scores.current?.score;
    if(!score)throw new Error(t("915d"));
    const cmds=getExportData('bedrock').chainCmds;
    if(!cmds.length)throw new Error(t("915d"));
    try{
        return CBNoteCore.exportToCBND(cmds,Math.min(255,Math.round(1000/score.timePerTick)),score.loop);
    }catch(error){
        if(error.code==='CBND_TICK_RANGE')throw new Error(cbndErrorText(error),{cause:error});
        throw error;
    }
}
function apiBuildCBNDBytes(){return scoreCBND();}
async function doExportCBND(){
    try{downloadCBND(scoreCBND(),originalFileName+'.cbnd');}
    catch(error){showToast(error.message,'error');}
}
