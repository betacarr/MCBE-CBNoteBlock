// 固定测试信号，不使用外部曲谱。PPQ=10、120 BPM，每个 MIDI tick 正好 50 ms。
export function midi(track, division = 10) {
    return Buffer.from([
        77,84,104,100, 0,0,0,6, 0,0, 0,1, division >> 8,division,
        77,84,114,107, (track.length+4)>>>24,(track.length+4)>>>16,(track.length+4)>>>8,track.length+4,
        ...track, 0,255,47,0
    ]);
}

export function pulses(count, key = 66) {
    const track = [];
    for (let i = 0; i < count; i++) {
        track.push(i ? 1 : 0, 144,key,100, 1,128,key,0);
    }
    return midi(track);
}

// 四种力度，同音高。打开力度后可在手动输入中前进多条。
export const manual = midi([16,48,80,112].flatMap(v => [1,144,66,v, 1,128,66,0]));

// cdf6e77 的 buildNBSFile 和 exportToCBND 产生的同音高脉冲，保留原始文件字节。
export const noteSet = [
    {instrument:0, tick:0, key:54, velocity:20},
    {instrument:2, tick:7, key:54, velocity:64},
    {instrument:13,tick:7, key:54, velocity:100},
    {instrument:0, tick:20,key:54, velocity:100}
];
export const loop = { enabled:true, startTick:7, totalLoops:3, songLength:21 };
export const nbs = Buffer.from('AAAFEBUAAwAFAAAAUHVsc2UDAAAA5rWLAAAAAAAAAADiBAAKBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEDBwABAAEAAC0UZAAAAAAHAAIAAi1AZAAAAQANLWRkAAAAAA0AAQAALWRkAAAAAAAABAAAAGhhcnAAZGQCAAAAYmQAZGQDAAAAYml0AGRkAA==','base64');
export const cbnd = Buffer.from('FAAABsAAIAAA2ABUAANbAAQAABNgAI//8ACAMA==','base64');
