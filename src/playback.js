'use strict';
// 两个播放器共用解码、播放时钟、循环与音源。可视化和按钮状态由各界面更新。
function decodeSamples(){
    const plain=lz77Decode(base91Decode(SAMPLE_LZ91),SAMPLE_RAW_LEN);
    const out={};
    let off=SAMPLE_NAMES.length*2;
    for(let i=0;i<SAMPLE_NAMES.length;i++){
        const len=plain[i*2]|(plain[i*2+1]<<8);
        out[SAMPLE_NAMES[i]]=plain.slice(off,off+len);
        off+=len;
    }
    return out;
}
const sampleBuffers={};
let samplesPreloaded=false;
async function preloadAllSamples(){
    if(samplesPreloaded)return;
    ensureAudioChain();
    let samples;
    try{
        samples=decodeSamples();
    }catch(e){
        console.warn(t("071f"),e);
        samplesPreloaded=true;
        return;
    }
    const soundNames=Object.keys(samples);
    let loaded=0;
    for(const name of soundNames){
        try{
            const audioBuffer=await previewContext.decodeAudioData(samples[name].buffer);
            sampleBuffers[name]=audioBuffer;
            loaded++;
        }catch(e){console.warn(t("2763",{name:name}),e);}
    }
    samplesPreloaded=true;
    console.log(t("d2d8",{loaded:loaded,total:soundNames.length}));
}
async function loadSample(soundName){return sampleBuffers[soundName]||null;}
let previewContext=null,previewNotes=[],previewSongLength=0,previewCurrentTick=0,previewHarpOnly=false,previewVolume=1,previewSpeed=1.0,activeSources=[],isPlaying=false,cachedOctaveShift=0;
let masterGain=null,limiterNode=null,softClipper=null;
function ensureAudioChain(){
    if(!previewContext)previewContext=new(window.AudioContext||window.webkitAudioContext)();
    if(masterGain)return previewContext;
    masterGain=previewContext.createGain();
    masterGain.gain.value=1.0;
    limiterNode=previewContext.createDynamicsCompressor();
    limiterNode.threshold.value=-2;
    limiterNode.knee.value=3;
    limiterNode.ratio.value=20;
    limiterNode.attack.value=0.001;
    limiterNode.release.value=0.1;
    softClipper=previewContext.createWaveShaper();
    const n=8192;
    const curve=new Float32Array(n);
    const threshold=0.85;
    for(let i=0;i<n;i++){
        const x=(i/(n-1))*2-1;
        if(Math.abs(x)<=threshold)curve[i]=x;
        else{
            const sign=Math.sign(x);
            const over=(Math.abs(x)-threshold)/(1-threshold);
            curve[i]=sign*(threshold+(1-threshold)*Math.tanh(over));
        }
    }
    softClipper.curve=curve;
    softClipper.oversample='4x';
    masterGain.connect(limiterNode);
    limiterNode.connect(softClipper);
    softClipper.connect(previewContext.destination);
    return previewContext;
}
async function playNoteSynthesizer(note){
    const notes=currentNotes;
    const {soundName,playbackRate,gain:noteGain}=previewNoteParams(note,cachedOctaveShift,previewHarpOnly);
    const volume=previewVolume*noteGain;
    const buffer=await loadSample(soundName);
    if(!buffer||notes!==currentNotes)return;
    const ctx=ensureAudioChain();
    const now=ctx.currentTime;
    const source=ctx.createBufferSource();
    source.buffer=buffer;
    source.playbackRate.value=playbackRate;
    const gain=ctx.createGain();
    gain.gain.value=volume;
    source.connect(gain);
    gain.connect(masterGain);
    source.start(now);
    activeSources.push(source);
    source.onended=()=>{const idx=activeSources.indexOf(source);if(idx>-1)activeSources.splice(idx,1);};
}
function playNoteAtTick(tick){
    const arr=previewNotesByTick.get(tick);
    if(arr){for(let i=0;i<arr.length;i++)playNoteSynthesizer(arr[i]);}
    highlightPlayingCommand(tick);
}
function highlightPlayingCommand(tick){
    if(lowPerformanceMode){
        if(window._lastHighlighted){
            for(const idx of window._lastHighlighted){
                const el=document.getElementById(`cmd-block-${idx}`);
                if(el)el.classList.remove('playing');
            }
            window._lastHighlighted=null;
        }
        return;
    }
    if(window._lastHighlighted){
        for(const idx of window._lastHighlighted){
            const el=document.getElementById(`cmd-block-${idx}`);
            if(el)el.classList.remove('playing');
        }
    }
    const idxs=chainCmdByTick.get(tick);
    if(idxs&&idxs.length){
        for(const idx of idxs){
            const el=document.getElementById(`cmd-block-${idx}`);
            if(el)el.classList.add('playing');
        }
        window._lastHighlighted=idxs;
    }else window._lastHighlighted=null;
}
function performTick(){
    if(!isPlaying)return;
    if(previewCurrentTick>=previewSongLength){if(resumePreviewLoopAtEnd())return;stopPreview();document.getElementById('progressFill').style.width='0%';return;}
    const tickDuration=previewTimePerTick/previewSpeed;
    const realTickFloat=(performance.now()-playbackStartTime)/tickDuration;
    const realTickInt=Math.floor(realTickFloat);
    let nextTick=previewCurrentTick+1;
    if(realTickInt>nextTick){if(dropStatEnabled)dropStatAccum+=(realTickInt-nextTick);nextTick=realTickInt;}
    if(nextTick>previewSongLength)nextTick=previewSongLength;
    previewCurrentTick=nextTick;
    updateProgressVisual(previewCurrentTick);
    if(previewCurrentTick<previewSongLength)playNoteAtTick(previewCurrentTick);
    if(dropStatEnabled){
        const now=performance.now();
        if(dropStatLastCheck===0)dropStatLastCheck=now;
        else if(now-dropStatLastCheck>=LOW_PERF_CHECK_INTERVAL){
            const ratio=LOW_PERF_CHECK_INTERVAL/(now-dropStatLastCheck);
            const dropPerSec=dropStatAccum*ratio;
            if(dropPerSec>=LOW_PERF_DROP_THRESHOLD)enterLowPerformanceMode();
            dropStatAccum=0;
            dropStatLastCheck=now;
        }
    }
    scheduleNextTick();
}
function previewLoopActive(){
    return !!(currentLoop&&currentLoop.enabled&&currentLoop.startTick>=0&&currentLoop.startTick<previewSongLength);
}
function resumePreviewLoopAtEnd(){
    if(!previewLoopActive())return false;
    const start=currentLoop.startTick,tickDuration=previewTimePerTick/previewSpeed;
    previewCurrentTick=start;
    playbackStartTime=performance.now()-start*tickDuration;
    updateProgressVisual(start);
    playNoteAtTick(start);
    scheduleNextTick();
    return true;
}
function scheduleNextTick(){
    if(!isPlaying)return;
    if(previewCurrentTick>=previewSongLength){if(resumePreviewLoopAtEnd())return;stopPreview();document.getElementById('progressFill').style.width='0%';return;}
    const tickDuration=previewTimePerTick/previewSpeed;
    const nextTickTime=playbackStartTime+(previewCurrentTick+1)*tickDuration;
    const delay=Math.max(0,nextTickTime-performance.now());
    previewTimer=setTimeout(performTick,delay);
}
function stopPreviewClean(){
    isPlaying=false;
    if(previewTimer){clearTimeout(previewTimer);previewTimer=null;}
}
