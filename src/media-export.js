'use strict';
function doExportNBS(){
    if(!currentNotes||currentNotes.length===0){showToast(t("3ce0"),'warn');return;}
    const notes=previewNotes.length?previewNotes:currentNotes;
    const tempoValue=previewTimePerTick>0?1000/previewTimePerTick:20;
    const built=buildNBSFile(notes,Math.max(1,previewSongLength),tempoValue,currentLoop,
        currentSongName,currentSongAuthor,previewHarpOnly,cachedOctaveShift);
    downloadBinary(built.bytes,`${originalFileName||'song'}.nbs`,'application/octet-stream');
}
// T.3.2 导出为 WAV（离线渲染，用内置音源）
function getWavSampleRate(){
    const el=document.getElementById('wavSampleRate');
    const rate=normalizeWavSampleRate(el?.value);
    if(el&&el.value!==String(rate))el.value=String(rate);
    return rate;
}
async function renderWAVBytes(){
    // 在第一次异步等待前固定曲谱和参数。更换文件不改变正在导出的声音。
    const notes=previewNotes.length?previewNotes:currentNotes;
    const options={
        sampleRate:getWavSampleRate(),songLength:previewSongLength,timePerTick:previewTimePerTick,
        octaveShift:cachedOctaveShift,harpOnly:previewHarpOnly,
        onProgress:wavProgress,yieldControl:()=>new Promise(resolve=>setTimeout(resolve,0))
    };
    await preloadAllSamples();
    const samples={};
    for(const name of SAMPLE_NAMES){
        const buf=sampleBuffers[name];
        if(buf)samples[name]={data:buf.getChannelData(0),sampleRate:buf.sampleRate};
    }
    return buildWAVFile(notes,samples,options);
}
