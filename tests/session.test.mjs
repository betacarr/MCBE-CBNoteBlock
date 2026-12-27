import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import { pulses, midi } from './fixtures.mjs';
const bufferOf = bytes => Uint8Array.from(bytes).buffer;

test('CBND 拒绝部分越界、全部越界和无法编码的循环起点，原数据不变', () => {
    for (const tick of [65534,65535,159999,-1,NaN,Infinity,0.5]) {
        for (const ticks of [[tick],[0,2,2,65533,tick]]) {
            const data = [{instrumentName:'harp',key:-12,ticks}];
            const copy = structuredClone(data);
            assert.throws(()=>core.exportToCBND(data,20),{code:'CBND_TICK_RANGE',tick});
            assert.deepEqual(data,copy);
        }
    }
    const commands=[{instrumentName:'harp',key:48,ticks:[0,65533]}];
    assert.throws(()=>core.exportToCBND([],20),{code:'SCORE_EMPTY'});
    assert.throws(()=>core.exportToCBND(commands,20,{enabled:true,startTick:65534,songLength:65536}),{code:'CBND_TICK_RANGE'});
    const data=core.exportToCBND(commands,20,{enabled:true,startTick:65533,songLength:65534,totalLoops:2});
    const score=core.parseCBND(bufferOf(data));
    assert.deepEqual(score.notes.map(n=>n.tick),[0,65533]);
    assert.equal(score.loop.startTick,65533);
});

function local(session,buffer,name='Same',more={}){
    return session.prepare({
        load:session.begin(),file:{origin:'local',id:'',name},type:'midi',buffer,options:{platform:'java'},...more
    });
}
test('共用导入事务隔离同名文件、旧读取、失败视图、原始字节和同文件重对齐',()=>{
    const session=core.createScoreSession();
    const stale=local(session,bufferOf(pulses(2)));
    const a=local(session,bufferOf(pulses(4)));
    assert.equal(session.commit(stale,()=>assert.fail('stale view')),false);
    assert.equal(session.current,null);
    session.commit(a,view=>{
        assert.equal(view,session.view);
        assert.equal(session.current,null);
        assert.equal(view.compiled.prepared.sourceNotes,view.score.notes);
    });
    const b=local(session,bufferOf(pulses(16)));
    let rollback=0;
    assert.throws(()=>session.commit(b,()=>{
        assert.equal(session.current,a);
        assert.equal(session.view,b);
        throw new Error('draw');
    },old=>{
        assert.equal(old,a);
        assert.equal(session.view,a);
        rollback++;
    }),/draw/);
    assert.equal(rollback,1);
    assert.equal(session.current.file,a.file);
    assert.equal(session.current.buffer,a.buffer);
    const aligned=local(session,a.buffer,'unused',{realign:true,snap:false});
    session.commit(aligned,()=>{});
    assert.equal(aligned.file,a.file);
    assert.equal(aligned.snap,false);
    const next=local(session,a.buffer);
    session.commit(next,()=>{});
    assert.notEqual(next.file,a.file);
    assert.equal(next.buffer,a.buffer);
});

test('坏 MIDI、非同步视图与过期提交不改写原曲谱',()=>{
    const session=core.createScoreSession();
    const old=local(session,bufferOf(pulses(4)));
    session.commit(old,()=>{});
    const notes=[0,144,60,90,1,128,60,0];
    for (const invalid of [midi(notes,0),midi([0,255,81,3,0,0,0,...notes]),pulses(5).subarray(0,-12)]) {
        assert.throws(()=>local(session,bufferOf(invalid)),{code:'MIDI_INVALID'});
        assert.equal(session.current,old);
    }
    const b=local(session,bufferOf(pulses(8)));
    assert.throws(()=>session.commit(b,async()=>{}),/synchronously/);
    assert.throws(()=>session.commit(b,()=>session.begin()),{code:'STALE_SCORE'});
    assert.equal(session.current,old);
});
