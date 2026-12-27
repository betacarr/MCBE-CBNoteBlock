import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import { loop, cbnd, midi, nbs, noteSet, pulses } from './fixtures.mjs';

function frozen(value) {
    if (value && typeof value === 'object') {
        for (const item of Object.values(value)) frozen(item);
        Object.freeze(value);
    }
    return value;
}

test('CBND 只读冻结的指令、tick 列表和循环，重复编码与 cdf6e77 字节一致', () => {
    const commands = frozen([
        {instrumentName:'harp',key:-12,ticks:[0,2,2,65533,65534,-1]},
        {instrumentName:'harp',key:0,ticks:[2,3]},
        {instrumentName:'pling',key:128,ticks:[3,20]},
        {isLoop:true,key:-1,ticks:[]}
    ]);
    const snapshot = structuredClone(commands);
    const oldBytes = [20,0,0,0,0,0,32,0,127,255,192,0,0,0,0,16,0,3,250,0,2,0,10,255,255,128];
    for (let i = 0; i < 2; i++) {
        assert.deepEqual([...core.exportToCBND(commands,20,frozen(loop))],[...oldBytes,4,1,128]);
        assert.deepEqual([...core.exportToCBND(commands,20)],oldBytes);
        assert.deepEqual([...core.exportToCBND(commands,20,null)],oldBytes);
        assert.deepEqual([...core.exportToCBND(commands,20,{...loop,startTick:21})],oldBytes);
    }
    assert.deepEqual(commands,snapshot);
});

const bufferOf = bytes => Uint8Array.from(bytes).buffer;

test('MIDI 对齐、变速、通道和鼓映射均可脱离浏览器', () => {
    const simple = core.parseScore(bufferOf(pulses(4)),'midi');
    assert.deepEqual(simple.notes.map(n => n.tick),[0,2,4,6]);
    assert.deepEqual([simple.songLength,simple.timePerTick,simple.songName,simple.loop],[26,50,'',null]);
    const track = midi([
        0,192,8,                            // GM 8，使用 bell 与对应八度偏移
        0,144,66,80, 1,66,0,               // running status
        9,255,81,3,15,66,64,                // 1 秒/四分音符
        10,153,36,64, 1,137,36,0           // 打击乐通道
    ]);
    const parsed = core.parseScore(bufferOf(track),'midi',{enableSnap:false});
    assert.deepEqual(parsed.notes.map(n => [n.tick,n.key,n.velocity,n.instrument,n.channel]),
        [[0,30,80,7,0],[30,42,64,2,9]]);
    assert.equal(parsed.tempo,20);
    const offGrid = bufferOf(midi([5,144,66,100, 1,128,66,0],12));
    assert.equal(core.parseMIDI(offGrid,false).notes[0].tick,4);
    assert.notEqual(core.parseMIDI(offGrid,true).tempo,20);
});

test('读取旧 NBS v5，保留作者、速度、力度、循环，冻结后可按原字节导出', () => {
    const score = core.parseScore(bufferOf(nbs),'nbs');
    assert.deepEqual([score.version,score.songName,score.songAuthor,score.timePerTick,score.tempo,score.loop],
        [5,'Pulse','测',80,12.5,loop]);
    assert.deepEqual(score.notes.map(({tick,key,velocity,instrument}) => ({tick,key,velocity,instrument})),
        [noteSet[0],noteSet[3],noteSet[1],noteSet[2]]);
    const encode = harp => core.buildNBSFile(frozen(score.notes),score.songLength,score.tempo,
        frozen(score.loop),score.songName,score.songAuthor,harp);
    assert.deepEqual(Buffer.from(encode(false).bytes),nbs);
    assert.deepEqual(core.parseNBS(encode(true).bytes.buffer).notes.map(n => n.instrument),[0,0,0,2]);
    const low = frozen([{...noteSet[0],key:-12}]);
    assert.equal(core.parseNBS(core.buildNBSFile(low,1,20,null).bytes.buffer).notes[0].key,12);
    assert.equal(low[0].key,-12);
});

test('读取旧 CBND 并保留循环、计时与基岩版乐器编号', () => {
    const score = core.parseScore(bufferOf(cbnd),'cbnd');
    assert.deepEqual([score.songLength,score.timePerTick,score.tempo,score.loop],[21,50,20,loop]);
    assert.deepEqual(score.notes.map(n => [n.instrument,n.tick,n.key]),[[0,0,54],[0,20,54],[13,7,54],[2,7,54]]);
    assert.equal(core.parseCBND(bufferOf(cbnd.subarray(0,-3))).loop,null);
});

test('文件错误由核心报告，翻译留给调用者', () => {
    const empty = new ArrayBuffer(0);
    assert.throws(() => core.parseScore(empty,'unknown'),{code:'FILE_TYPE'});
    assert.throws(() => core.parseMIDI(empty,false),/MThd/);
    assert.throws(() => core.parseNBS(empty),{code:'NBS_PARSE'});
    assert.throws(() => core.parseCBND(empty),{code:'CBND_EOF'});
    assert.throws(() => core.parseCBND(bufferOf([20,1,0])),{code:'CBND_START'});
    assert.throws(() => core.buildNBSFile([],1,20,null),{code:'NBS_EMPTY'});
});
