import {commandColumns} from './world-files.mjs';
// 从磁盘独立打开两种 UI 的编辑页和单文件页，联网能力只由本地替身提供。
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {mkdtempSync,copyFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {midi,pulses,cbnd,nbs} from './fixtures.mjs';

let browser;
before(async()=>{browser=await chromium.launch(process.env.CHROME_PATH?
    {executablePath:process.env.CHROME_PATH}:{channel:'chrome',args:['--mute-audio']});});
after(async()=>browser?.close());
const pulse=midi([0,192,3,...Array.from({length:4},()=>[0,144,60,90,10,128,60,0]).flat()],100);
const hash=b=>createHash('sha256').update(b).digest('hex');
const input=(page,buffer,name='Impulse.mid')=>page.setInputFiles('#fileInput',{name,mimeType:'audio/midi',buffer});
const mode=(page,value)=>page.locator('[name=soundMode][value="'+value+'"]').evaluate(el=>el.click());
const draft=page=>page.evaluate(()=>Object.values(apiReadUploadDraft()));
async function start(t,file,extra=''){
    let path=resolve(file);
    if(file.endsWith('index.html')){
        const isolated=mkdtempSync(resolve(tmpdir(),'cbnote-single-'));
        path=resolve(isolated,'only.html');
        copyFileSync(file,path);
        t.after(()=>rmSync(isolated,{recursive:true,force:true}));
    }
    const page=await browser.newPage({offline:true,locale:'zh-CN',serviceWorkers:'block'});
    const errors=[],checks=[],posts=[];
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));
    t.after(async()=>{await page.context().close();assert.deepEqual(errors,[]);});
    await page.route(/^https?:/,route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.hostname!=='api.c.zero0.asia')return route.abort();
        const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'};
        if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
        function reply(payload){return route.fulfill({headers,json:{ok:true,...payload}});}
        switch(url.pathname){
            case '/api/health':return reply({count:0});
            case '/api/song/72':return reply({data:{id:72,name:'Shared',sec:73,group:23,loop:true,downloads:4}});
            case '/api/download/72':return route.fulfill({headers,body:cbnd,contentType:'application/octet-stream'});
            case '/api/random':return reply({data:[]});
            case '/api/upload/quota':return reply({data:{}});
            case '/api/upload/check':
                checks.push(url.searchParams.get('sha256'));
                return reply({exists:false});
            case '/api/upload':
                posts.push({query:Object.fromEntries(url.searchParams),bytes:req.postDataBuffer()});
                return reply({id:9876,status:'pending'});
            default:return route.abort();
        }
    });
    await page.goto(pathToFileURL(path).href+'?lang=zh-CN&notice=false'+extra);
    await page.waitForFunction(()=>apiOnline===true&&!document.body.classList.contains('loading'));
    return {page,checks,posts};
}
async function download(page,studio){
    if(studio){
        await page.click('#goalMedia');
        await page.click('#asCbnd');
    }else await page.selectOption('#exportTypeSelect','cbnd',{force:true});
    const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
    assert.equal(saved.suggestedFilename(),'Impulse.cbnd');
    return readFileSync(await saved.path());
}
for(const studio of [true,false])for(const leaf of ['dev.html','index.html']){
    const file=(studio?'':'classic/')+leaf;
    test(file+' Java 计分板初值、循环回跳和双平台导出来自同一份编译结果',async t=>{
        const {page}=await start(t,file);
        await input(page,nbs,'Clock.nbs');
        await page.waitForFunction(()=>currentFile?.name==='Clock');
        if(studio){
            await page.click('#goalCmd');
            await page.selectOption('#structureFormat','text');
        }else await page.click('#wizL1 [data-wiz="text"]');
        const name='qa.pulse-01';
        await page.fill('#scoreboardName',name);
        await page.locator('#scoreboardName').blur();
        const body=async platform=>{
            if(studio)await page.selectOption('#targetPlatform',platform);
            else await page.check('[name=targetPlatform][value='+platform+']');
            const reset='scoreboard players set @a '+name+(platform==='java'?' -1':' 0');
            const cycle='scoreboard players add @a '+name+' 1';
            const jump=platform==='java'?'scoreboard players set @a[scores={qa.pulse-01=20..}] qa.pulse-01 6':
                'scoreboard players set @a[scores={qa.pulse-01=22..}] qa.pulse-01 7';
            const setup=await page.evaluate(()=>['#chatSetZero','#pulseReset','#cycleCmd pre'].map(selector=>
                document.querySelector(selector).textContent.trim()));
            assert.deepEqual(setup,['/'+reset,reset,cycle]);
            const commands=await page.locator('#chainList pre').allTextContents();
            assert.equal(commands.at(-1),jump);
            const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
            assert.equal(saved.suggestedFilename(),'Clock.txt');
            const lines=readFileSync(await saved.path(),'utf8').split(/\r?\n/).filter(line=>/^\/?(?:execute |scoreboard )/.test(line));
            // Only the Java text template has a separate impulse-block section.
            const impulse=platform==='java'?[reset]:[];
            assert.deepEqual(lines,['/scoreboard objectives add '+name+' dummy','/'+reset,...impulse,cycle,...commands]);
            const [je,be]=await page.evaluate(()=>['java','bedrock'].map(platform=>getExportData(platform).resetCmd));
            assert.deepEqual([je,be],['scoreboard players set @a '+name+' -1','scoreboard players set @a '+name+' 0']);
        };
        for(const lang of ['zh-CN','zh-TW','ja','en']){
            await page.evaluate(l=>setLanguage(l),lang);
            await body('java');
            await body('bedrock');
        }
    });
    test(file+' NBS 经典墙上火把朝外且有附着方块，单层与多层均保持信号通路',async t=>{
        const {page}=await start(t,file);
        for(const count of [1,5,9]){
            const check=await page.evaluate(n=>{
                const notes=Array.from({length:n},()=>({instrument:0,tick:0,key:54,velocity:100}));
                const layout=buildRedstoneLayout(notes,{style:'nbs',msPerTick:50,notesPerRow:8});
                const blocks=new Map(layout.blocks.map(b=>[[b.x,b.y,b.z].join(','),b]));
                const normals={north:[0,-1],south:[0,1],east:[1,0],west:[-1,0]};
                return layout.blocks.filter(b=>b.t==='torch').map(b=>{
                    const block=rsJavaBlock(b),face=block.props.facing;
                    const [dx,dz]=normals[face];
                    const support=blocks.get([b.x-dx,b.y,b.z-dz].join(','));
                    return [block.name,face,support?.t];
                });
            },count);
            assert.equal(check.length,2*Math.ceil(count/4));
            for(const [id,face,support] of check){
                assert.equal(id,'minecraft:redstone_wall_torch');
                assert.equal(support,'solid','missing support behind '+face+' for '+count+' notes');
            }
        }
    });
    for(const initial of ['similar','multi']){
        test(file+' INT-01 首次 '+initial+'，切换、回退、下载和模拟投稿',async t=>{
            const {page,posts,checks}=await start(t,file);
            await mode(page,initial);
            await input(page,pulse);
            await page.waitForFunction(()=>currentFile?.name==='Impulse');
            await page.evaluate(()=>{
                window.identity=currentFile;
                seekToTick(2);
            });
            if(studio)await page.click('#publish');
            await page.fill('#apiUploadName','Draft.v2');
            await page.selectOption('#apiUploadSourceType','2');
            await page.selectOption('#apiUploadLicenseType','3');
            await page.fill('#apiUploadSource','Credit');
            if(studio)await page.keyboard.press('Escape');
            async function verify(expected){
                const count=expected==='similar'?8:4;
                const state=await page.evaluate(()=>[currentFile===window.identity,
                    currentNotesMode,document.querySelector('[name=soundMode]:checked').value,
                    currentNotes.length,previewNotes.length,previewCurrentTick,
                    parseCBND(apiBuildCBNDBytes().buffer).notes.length,
                    scores.current.score.notes===currentNotes,previewHarpOnly]);
                assert.deepEqual(state,[true,expected,expected,count,count,2,count,true,false]);
                assert.deepEqual(await draft(page),['Draft.v2','2','3','Credit']);
                const body=await download(page,studio);
                // f533251 独立页面对相同的四个脉冲产生的 CBND。
                assert.equal(hash(body).slice(0,12),expected==='similar'?'16565541002c':'731dd4705f66');
                return body;
            }
            await verify(initial);
            const other=initial==='similar'?'multi':'similar';
            await page.evaluate(()=>{
                const original=window.parseMIDI;
                window.parseMIDI=(...args)=>{
                    window.parseMIDI=original;
                    window.failedParse=true;
                    throw new Error('injected mapping');
                };
            });
            await mode(page,other);
            assert.equal(await page.evaluate(()=>window.failedParse),true);
            await verify(initial);
            await mode(page,other);
            await verify(other);
            await mode(page,'multi');
            const bytes=await verify('multi');
            if(studio)await page.click('#publish');
            await page.click('#apiUploadBtn');
            await page.waitForFunction(()=>document.getElementById('apiUploadStatus').textContent.includes('9876'));
            assert.deepEqual(checks,[hash(bytes)]);
            assert.deepEqual(posts,[{query:{name:'Draft.v2.cbnd',sourceType:'2',licenseType:'3',source:'Credit'},bytes}]);
            if(studio)await page.keyboard.press('Escape');
            await input(page,pulse,'Fresh.mid');
            await page.waitForFunction(()=>currentFile.name==='Fresh');
            assert.deepEqual(await draft(page),['Fresh','','','']);
            assert.equal(await page.evaluate(()=>currentNotes.length),4);
        });
    }
    if(studio)test(file+' R4-A1 重绘异常恢复复制的指令和按钮，换曲清空',async t=>{
        const {page}=await start(t,file);
        await input(page,pulses(4));
        await page.waitForFunction(()=>currentNotes.length===4);
        await page.click('#goalCmd');
        await page.selectOption('#structureFormat','text');
        await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.copied=s;}}})&&true);
        await page.click('#cmd-block-0 .copy-btn');
        await page.waitForSelector('#cmd-block-0.copied .copy-btn.copied');
        await page.evaluate(()=>{
            const prepare=studio.prepareView;
            studio.prepareView=(...args)=>{
                studio.prepareView=prepare;
                prepare(...args);
                window.injected=true;
                throw new Error('R4-A1');
            };
        });
        await input(page,pulses(9));
        await page.waitForFunction(()=>window.injected);
        assert.equal(await page.locator('#cmd-block-0.copied .copy-btn.copied').count(),1);
        // content-visibility:auto 会推迟还原行的布局。先验内容，再确认绘制后的可见文本。
        const copied=await page.evaluate(()=>window.copied);
        assert.ok(copied.length>0);
        assert.equal(await page.textContent('#cmd-block-0 pre'),copied);
        await page.locator('#cmd-block-0').scrollIntoViewIfNeeded();
        await page.waitForFunction(()=>document.querySelector('#cmd-block-0 pre')?.innerText===window.copied);
        assert.equal(await page.innerText('#cmd-block-0 pre'),copied);
        await input(page,pulses(9));
        await page.waitForFunction(()=>currentNotes.length===9);
        assert.equal(await page.locator('#cmd-block-0.copied').count(),0);
    });
}

for(const file of ['dev.html','index.html','classic/dev.html','classic/index.html']){
    test(file+' 水平世界存档的 39 个方块在 Z 轴连续跨越 3 个区块',async t=>{
        const {page}=await start(t,file);
        const events=Array.from({length:37},(_,i)=>[0,144,44+i,90,0,128,44+i,0]).flat();
        await input(page,midi(events,100));
        await page.waitForFunction(()=>currentNotes.length===37);
        if(file.startsWith('classic/')){
            await page.selectOption('#exportTypeSelect','mcworld',{force:true});
            await page.locator('#wizL4 [data-wiz="horizontal"]').evaluate(el=>el.click());
        }else{
            await page.click('#goalCmd');
            await page.selectOption('#targetPlatform','bedrock');
            await page.selectOption('#structureFormat','world');
            await page.selectOption('#cmdLayout','horizontal');
        }
        const [download]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
        assert.equal(download.suggestedFilename(),'Impulse.mcworld');
        const columns=commandColumns(readFileSync(await download.path()));
        assert.deepEqual(columns.map(c=>c.length),[16,16,7]);
        assert.deepEqual(columns.flat(),Array.from({length:39},(_,i)=>i));
    });
}

for(const file of ['dev.html','index.html','classic/dev.html','classic/index.html']){
    test(file+' 同步呈现期间的 CBND 读取只可见上一首已确认的曲谱',async t=>{
        const {page,checks,posts}=await start(t,file);
        const studioPage=!file.startsWith('classic/');
        await input(page,pulses(4),'Before.mid');
        await page.waitForFunction(()=>currentFile?.name==='Before');
        if(studioPage)await page.click('#publish');
        await page.fill('#apiUploadName','Before');
        await page.selectOption('#apiUploadSourceType','2');
        await page.selectOption('#apiUploadLicenseType','3');
        await page.fill('#apiUploadSource','Before Credit');
        if(studioPage)await page.keyboard.press('Escape');
        await page.evaluate(studioPage=>{
            window.beforeBytes=[...apiBuildCBNDBytes()];
            const target=studioPage?studio:window;
            const key=studioPage?'prepareView':'wizRender';
            const render=target[key];
            target[key]=function(...args){
                if(scores.view===scores.current)return render.apply(this,args);
                target[key]=render;
                render.apply(this,args);
                window.reentrant={view:scores.view.file.name,confirmed:scores.current.file.name,bytes:[...apiBuildCBNDBytes()]};
                window.triedSend=apiUploadCurrentSong();
                throw new Error('draw after preparing candidate');
            };
        },studioPage);
        await input(page,pulses(12),'After.mid');
        await page.waitForFunction(()=>window.reentrant&&currentFile?.name==='Before');
        const state=await page.evaluate(async()=>{
            await window.triedSend;
            return {read:window.reentrant,before:window.beforeBytes,after:[...apiBuildCBNDBytes()]};
        });
        t.diagnostic(JSON.stringify({confirmed:state.read.confirmed,view:state.read.view,expected:state.before.length,
            observed:state.read.bytes.length,checks:checks.length,posts:posts.map(p=>[p.query.name,p.bytes.length])}));
        assert.deepEqual(state.read,{view:'After',confirmed:'Before',bytes:state.before});
        assert.deepEqual(state.after,state.before);
        assert.deepEqual([checks,posts],[[],[]]);
        assert.deepEqual(await draft(page),['Before','2','3','Before Credit']);
    });
}

for(const file of ['dev.html','index.html','classic/dev.html','classic/index.html']){
    test(file+' 分享参数在曲谱确认后生效，同名本地文件清除旧分享状态',async t=>{
        const settings={plat:'java',sb:'probe',mode:'similar',vel:1,snap:0,oct:1,custom:''};
        const pmt=Buffer.from(JSON.stringify(settings)).toString('base64url');
        const {page,checks,posts}=await start(t,file,'&shareid=72&pmt='+pmt);
        await page.waitForSelector('#shareModal:not(.hidden)');
        const fields=await page.locator('#shareCard .pl-card-meta span').allTextContents();
        assert.ok(fields[0].endsWith('1:13'),JSON.stringify(fields));
        assert.deepEqual(fields.slice(1),['23 CB','20 t/s','↓4']);
        assert.equal(await page.locator('#shareCard .pl-card-head .pl-badge').count(),1);
        const snapshot=()=>page.evaluate(()=>({
            params:currentShareParams(),id:currentSongId,imported:shareParamsImported,
            snap:scores.current.snap,octave:cachedOctaveShift,playing:isPlaying
        }));
        const before=await snapshot();
        assert.deepEqual(before,{params:settings,id:'72',imported:true,snap:false,octave:0,playing:false});
        const link=new URL(await page.evaluate(()=>buildShareLink(currentSongId)));
        assert.equal(link.searchParams.get('shareid'),'72');
        assert.deepEqual(JSON.parse(Buffer.from(link.searchParams.get('pmt'),'base64url')),settings);
        await page.click('#shareCloseBtn');
        await page.evaluate(()=>{
            Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});
            window.sharedSongId=()=>'72';
            window.decodeShareParams=()=>({plat:'bedrock',mode:'harp',oct:-2,sb:'changed',snap:1});
            const generate=window.generateCommands;
            window.generateCommands=(...args)=>{
                window.generateCommands=generate;
                window.duringCompile=currentShareParams();
                throw Error('reject shared file');
            };
        });
        await page.evaluate(()=>initSharedSong());
        const during=await page.evaluate(()=>window.duringCompile);
        const restored=await snapshot();
        await page.click('#shareBtn');
        await page.waitForSelector('#shareBtn.copied');
        await input(page,pulses(7),'Shared.mid');
        await page.waitForFunction(()=>currentFileOrigin==='local'&&currentNotes.length===7);
        const moved=await page.evaluate(()=>[currentSongId,shareParamsImported,
            document.querySelector('#shareBtn').classList.contains('copied'),document.querySelector('#shareCard').textContent]);
        t.diagnostic(JSON.stringify({during,restored,moved:moved.slice(0,3)}));
        assert.deepEqual(during,settings);
        assert.deepEqual(restored,before);
        assert.deepEqual(moved,['',false,false,'']);
        assert.deepEqual([checks,posts],[[],[]]);
    });
}

for(const file of ['dev.html','index.html']){
    test(file+' 下一帧前的连续镜头缩放可叠加，复位时清空待处理输入',async t=>{
        const {page}=await start(t,file);
        await input(page,pulses(8));
        await page.waitForSelector('#scene:visible');
        const observed=await page.evaluate(async()=>{
            const project=cameraFrame,canvas=document.querySelector('#scene');
            let current;
            window.cameraFrame=(cam,...args)=>{current=cam;return project(cam,...args);};
            const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve));
            const press=key=>canvas.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
            const reset=()=>document.querySelector('#fit').click();
            reset();press('=');press('=');
            await tick();await tick();
            const twice=current.zoom;
            reset();press('=');press('f');
            await tick();await tick();
            const fit=current.zoom;
            reset();document.querySelector('#zoomOut').click();
            await tick();await tick();
            const button=current.zoom;
            window.cameraFrame=project;
            return {twice,fit,button};
        });
        assert.deepEqual(observed,{twice:1.5625,fit:1,button:1/1.28});
    });
}
