import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import core from '../core.js';
import { startBrowser, upload, rename } from './browser.mjs';
import { nbs, cbnd, loop, pulses } from './fixtures.mjs';

// 只读测试文件中的未加密 ZIP 本地记录，不依赖系统解压程序。
function worldFiles(bytes) {
    const files = new Map();
    let pos = 0;
    while (bytes.readUInt32LE(pos) === 0x04034b50) {
        const compression = bytes.readUInt16LE(pos+8);
        const size = bytes.readUInt32LE(pos+18);
        const length = bytes.readUInt16LE(pos+26);
        const start = pos+30+length+bytes.readUInt16LE(pos+28);
        const name = bytes.toString('utf8',pos+30,pos+30+length);
        const entry = bytes.subarray(start,start+size);
        const data = compression === 8 ? inflateRawSync(entry) : entry;
        assert.equal(data.length,bytes.readUInt32LE(pos+22));
        files.set(name,data);
        pos = start+size;
    }
    assert.equal(bytes.readUInt32LE(pos),0x02014b50);
    assert.equal(files.get('db/CURRENT').toString(),'MANIFEST-000004\n');
    assert.ok(files.get('level.dat').includes('LevelName'));
    assert.ok(files.get('world_icon.jpeg').length>100);
    return files;
}

async function download(page,type,layout) {
    await page.evaluate(({type,layout}) => {
        const selector=document.getElementById('exportTypeSelect');
        selector.value=type;
        selector.dispatchEvent(new Event('change'));
        if (layout) document.querySelector('#wizL4 [data-wiz="'+layout+'"]').click();
    },{type,layout});
    // 在本机连续下载第 11 个文件时收不到事件，主动限制测试的点击频率。
    await delay(120);
    const download = page.waitForEvent('download',{timeout:10000});
    await page.click('#exportBtn');
    const handle = await download;
    const chunks=[];
    for await (const chunk of await handle.createReadStream()) chunks.push(chunk);
    const ext = type.endsWith('structure_java')?'nbt':type.endsWith('structure_be')?'mcstructure':
        type.endsWith('mcworld')?'mcworld':type==='text'?'txt':type;
    assert.ok(handle.suggestedFilename().endsWith('.'+ext),type);
    return Buffer.concat(chunks);
}

function verifyCommands(bytes,type,commands) {
    if (type==='structure_java') bytes=gunzipSync(bytes);
    if (type==='mcworld') bytes=worldFiles(bytes).get('db/000005.ldb');
    for (const command of commands) {
        assert.ok(bytes.includes(command),type+' 缺少 '+command.slice(0,80));
    }
}

async function collect(session,file) {
    const page = await session.page(file);
    page.on('dialog', dialog => dialog.accept());
    await page.clock.setFixedTime(new Date('2026-12-20T08:00:00Z'));
    const files = new Map();
    const add = async (type,variant,layout) => {
        const bytes = await download(page,type,layout).catch(async error => {
            console.error(file,variant,type,layout,page.errors,await page.textContent('#toastStack'));
            throw error;
        });
        files.set([variant,type,layout].filter(Boolean).join('/'),bytes);
        return bytes;
    };
    try {
        await page.check('#enableVelocity');
        await page.selectOption('#octaveShift','1');
        await upload(page,nbs,'pulse.nbs');
        await rename(page,'pulse.x');
        const expected = platform => page.evaluate(platform => {
            const {resetCmd,cycleCmd,chainCmds}=getExportData(platform);
            return [resetCmd,cycleCmd,...chainCmds.map(c=>c.cmd)];
        },platform);
        const bedrock=await expected('bedrock'),java=await expected('java');
        assert.ok(bedrock.every(c => c.includes('pulse.x')) && java.every(c => c.includes('pulse.x')));
        for (const platform of ['bedrock','java']) {
            await page.check('[name=targetPlatform][value='+platform+']');
            const target = platform==='bedrock'?bedrock:java;
            assert.deepEqual(await page.locator('#chainList pre').allTextContents(),target.slice(2));
            verifyCommands(await add('text',platform),'text',target);
            verifyCommands(await add('structure_java',platform),'structure_java',java);
            verifyCommands(await add('structure_be',platform),'structure_be',bedrock);
            verifyCommands(await add('mcworld',platform),'mcworld',bedrock);
            assert.deepEqual(await add('cbnd',platform),Buffer.from([13,...cbnd.subarray(1)]));
            const score = core.parseScore(Uint8Array.from(await add('nbs',platform)).buffer,'nbs');
            assert.deepEqual(score.loop,loop);
            assert.equal(score.tempo,12.5);
            assert.ok(score.notes.every(n => n.key===66));
            const wav = await add('wav',platform);
            assert.equal(wav.toString('ascii',0,4),'RIFF');
            assert.equal(wav.toString('ascii',8,12),'WAVE');
            assert.equal(wav.readUInt32LE(24),48000);
            assert.equal(wav.readUInt32LE(40),wav.length-44);
            assert.ok(wav.subarray(44).some(x=>x!==0));
        }
        for (const layout of ['vertical','horizontal']) {
            verifyCommands(await add('structure_java','cmd',layout),'structure_java',java);
            verifyCommands(await add('structure_be','cmd',layout),'structure_be',bedrock);
            verifyCommands(await add('mcworld','cmd',layout),'mcworld',bedrock);
        }
        for (const style of ['default','nbs']) {
            await page.evaluate(style => {
                const el=document.getElementById('rsStyle');
                el.value=style;
                el.dispatchEvent(new Event('change'));
            },style);
            const je=gunzipSync(await add('rs_structure_java',style));
            const be=await add('rs_structure_be',style);
            const db=worldFiles(await add('rs_mcworld',style)).get('db/000005.ldb');
            assert.ok(je.includes('minecraft:note_block')&&be.includes('Music')&&db.includes('Music'));
            for (const body of [je,be,db]) assert.ok(body.includes('Export time'));
        }
        // 加上重置与循环方块后，恰好填满一层或刚跨到下一层。
        await page.selectOption('#octaveShift','0');
        for (const count of [62,63,254,255]) {
            const grid=Array.from({length:count},(_,i)=>({
                tick:i,key:42+i%25,instrument:Math.floor(i/25),velocity:100
            }));
            const buffer=Buffer.from(core.buildNBSFile(grid,count,20,null,'Grid','').bytes);
            await page.setInputFiles('#fileInput',{name:'grid.nbs',mimeType:'application/octet-stream',buffer});
            await page.waitForFunction(n=>currentFileType==='nbs'&&lastChainCmds.length===n,count);
            const types=count<64?['structure_java','structure_be']:['mcworld'];
            for (const type of types) {
                const target=await expected(type==='structure_java'?'java':'bedrock');
                assert.equal(target.length,count+2);
                verifyCommands(await add(type,'grid-'+count),type,target);
            }
        }
        await page.selectOption('#octaveShift','1');
        // 重命名确实改变了 Java 分段，检查文件内而非仅检查页面缓存。
        await rename(page,'abcdefghijklmnop');
        await page.setInputFiles('#fileInput',{name:'long.mid',mimeType:'audio/midi',buffer:pulses(800)});
        await page.waitForFunction(() => currentFileType==='midi'&&lastChainCmds.length===2);
        await rename(page,'abcdefghijklmno');
        const updated = await expected('java');
        assert.deepEqual(updated.slice(2),await page.locator('#chainList pre').allTextContents());
        for (const type of ['text','structure_java']) verifyCommands(await add(type,'long'),type,updated);
        verifyCommands(await add('structure_be','long'),'structure_be',await expected('bedrock'));
        assert.deepEqual(page.errors,[]);
        return files;
    } finally {
        await page.close();
    }
}

test('离线双页导出文件内容与跨平台指令', async t => {
    const session = await startBrowser();
    const isolated = mkdtempSync(resolve('.test-output','single-file-'));
    try {
        copyFileSync('classic/index.html',resolve(isolated,'index.html'));
        await t.test('不带参数打开独立发布页，关闭公告后离线载入并播放内置采样',async()=>{
            const page=await session.page(resolve(isolated,'index.html'),'');
            try {
                assert.equal(new URL(page.url()).search,'');
                assert.equal(await page.locator('script[src]').count(),0);
                await page.click('#modalCloseBtn');
                await upload(page,pulses(80));
                await page.click('#playBtn');
                await page.waitForFunction(()=>isPlaying&&previewCurrentTick>0&&
                    previewContext.state==='running'&&activeSources.some(s=>s.buffer?.length>0));
                await page.click('#stopBtn');
                assert.equal(await page.evaluate(()=>isPlaying),false);
                assert.deepEqual(page.errors,[]);
            } finally { await page.close(); }
        });
        const dev=await collect(session,'dev.html');
        const compare = (actual,source) => {
            assert.equal(actual.size,dev.size);
            const relabeled=[];
            for (const [key,bytes] of dev) {
                let expected=actual.get(key);
                if(source==='cdf6e77'&&['bedrock/text','java/text','long/text'].includes(key)){
                    // f28fa5e adds a second instrument mapping. Only this exact English
                    // header is expected to change. The remaining bytes must still match.
                    const from='【Mode: Instrument mapping】',to='【Mode: Default mapping】';
                    const text=expected.toString();
                    assert.equal(text.split(from).length,2,key);
                    expected=Buffer.from(text.replace(from,to));
                    relabeled.push(key);
                }
                assert.ok(bytes.equals(expected),source+' 字节不同 '+key);
            }
            if(source==='cdf6e77')assert.deepEqual(relabeled,['bedrock/text','java/text','long/text']);
            t.diagnostic(source+' 与开发页逐字节相同 '+(dev.size-relabeled.length)+' 份'+
                (relabeled.length?'，另有 3 份文本仅映射名称按 f28fa5e 更新，其他字节一致':''));
        };
        compare(await collect(session,resolve(isolated,'index.html')),'独立 index.html');
        if (process.argv.includes('--compare')) {
            const old = await startBrowser(true);
            try { compare(await collect(old,'dev.html'),'cdf6e77'); }
            finally { await old.close(); }
        }
    } finally {
        await session.close();
        rmSync(isolated,{recursive:true,force:true});
    }
});
