import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import { loop } from './fixtures.mjs';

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
