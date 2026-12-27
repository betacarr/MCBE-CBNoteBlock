'use strict';

// 计算层只读参数。开发页直接加载这个脚本，发布页由 npm run build 内联。
// N.1 CBND 乐器顺序
const CBND_INSTRUMENT_ORDER=['harp','bass','bd','snare','hat','guitar','flute','bell','chime','xylophone','iron_xylophone','cow_bell','didgeridoo','bit','banjo','pling'];
function getCBNDInstrumentId(instrumentName){const idx=CBND_INSTRUMENT_ORDER.indexOf(instrumentName);return idx===-1?0:idx;}
// N.2 位写入器
class BitWriter{
    constructor(){this.bits=[];}
    writeBits(value,bitLength){for(let i=bitLength-1;i>=0;i--)this.bits.push((value>>i)&1);}
    toUint8Array(){
        while(this.bits.length%8!==0)this.bits.push(0);
        const bytes=new Uint8Array(this.bits.length/8);
        for(let i=0;i<bytes.length;i++){
            let byte=0;
            for(let j=0;j<8;j++)byte=(byte<<1)|this.bits[i*8+j];
            bytes[i]=byte;
        }
        return bytes;
    }
}
// N.3 导出 CBND
function foldKeyIntoRange(key,lo,hi){
    let k=key|0;
    if(!(hi>lo))return k;
    let guard=200;
    while(k<lo&&guard-->0)k+=12;
    while(k>hi&&guard-->0)k-=12;
    return k;
}
function exportToCBND(chainCmds,tempo,loop=null){
    const writer=new BitWriter();
    writer.writeBits(Math.min(255,Math.max(0,tempo)),8);
    writer.writeBits(0,16);
    chainCmds=chainCmds.filter(c=>!c.isLoop);
    const seenTick=new Set();
    const groups=[];
    for(const cmd of chainCmds){
        const instrId=getCBNDInstrumentId(cmd.instrumentName);
        const keyNow=Math.min(127,Math.max(0,foldKeyIntoRange(cmd.key,0,127)));
        const ticks=[];
        for(const tick of cmd.ticks){
            const tVal=tick+1;
            if(!(tVal>=1&&tVal<=65534))continue;
            const tk=instrId+'_'+keyNow+'_'+tick;
            if(seenTick.has(tk))continue;
            seenTick.add(tk);
            ticks.push(tVal);
        }
        if(ticks.length)groups.push({instrId,key:keyNow,ticks});
    }
    for(let i=0;i<groups.length;i++){
        const g=groups[i];
        writer.writeBits(g.instrId,4);
        writer.writeBits(g.key,7);
        for(const tVal of g.ticks)writer.writeBits(tVal,16);
        if(i<groups.length-1)writer.writeBits(0,16);
    }
    writer.writeBits(0xFFFF,16);
    // N.3.1 循环标记
    if(loop&&loop.enabled){
        const startTick=loop.startTick|0;
        let songLen=loop.songLength|0;
        if(!(songLen>0)){
            let maxTick=-1;
            for(const c of chainCmds)for(const t of c.ticks)if(t>maxTick)maxTick=t;
            songLen=maxTick+1;
        }
        if(startTick>=0&&startTick<songLen&&(startTick+1)<=0xFFFE){
            writer.writeBits(startTick+1,16);
            writer.writeBits(Math.min(255,Math.max(0,loop.totalLoops|0)),8);
        }
    }
    return writer.toUint8Array();
}

var CBNoteCore=Object.freeze({exportToCBND});
if(typeof module!=='undefined'&&module.exports)module.exports=CBNoteCore;
