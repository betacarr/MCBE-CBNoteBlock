// 同机同浏览器逐个测量同步事件处理，计时完成后另装探针，避免探针干扰耗时。
import assert from 'node:assert/strict';
import { startBrowser, probe, upload } from './browser.mjs';
import { pulses } from './fixtures.mjs';

async function measure(session,file,size) {
    const page=await session.page(file);
    try {
        await page.check('[name=targetPlatform][value=java]');
        await upload(page,pulses(size));
        await page.click('[data-wiz=rs]');
        await page.click('#wizL2 [data-wiz=java]');
        await page.click('#wizL3Java [data-wiz=structure]');
        const results=await page.evaluate(async measureLayouts => {
            const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
            window.changeControl=(id,value)=>{
                const input=document.getElementById(id);
                input.value=value;
                const event=new Event('change',{bubbles:true});
                const start=performance.now();
                input.dispatchEvent(event);
                return performance.now()-start;
            };
            async function sample(measure) {
                const samples=[];
                for(let i=0;i<36;i++){
                    await frame();
                    const elapsed=measure(i);
                    if(i>=6)samples.push(elapsed);
                }
                samples.sort((x,y)=>x-y);
                return {median:+((samples[14]+samples[15])/2).toFixed(2),p95:+samples[28].toFixed(2)};
            }
            const lang=await sample(i=>changeControl('langSelect',i%2?'en':'zh-CN'));
            const name=await sample(i=>changeControl('scoreboardName',i%2?'abcdefghijklmnop':'abcdefghijklmno'));
            changeControl('scoreboardName','t');
            const result={lang,name};
            if(measureLayouts)for(const style of ['default','nbs']){
                // 直接测未命中缓存的纯计算。旧发布页已内联该函数，只测两份开发页。
                const options={style,msPerTick:50,rowSpan:64,notesPerRow:20,signText:'Fixed sign'};
                let blocks=0;
                const timing=await sample(()=>{
                    const start=performance.now();
                    const layout=buildRedstoneLayout(currentNotes,options);
                    const elapsed=performance.now()-start;
                    blocks=layout.blocks.length;
                    return elapsed;
                });
                result['layout-'+style]={...timing,blocks};
            }
            return result;
        },file==='dev.html'&&size===800);
        await probe(page,file);
        const counts=await page.evaluate(()=>{
            resetCalls();
            changeControl('langSelect','zh-CN');
            const lang={...calls};
            changeControl('scoreboardName','abcdefghijklmnop');
            resetCalls();
            changeControl('scoreboardName','abcdefghijklmno');
            return {lang,name:calls};
        });
        assert.deepEqual(page.errors,[]);
        return Object.keys(results).map(action=>({
            file,size,action,...results[action],...counts[action]
        }));
    } finally { await page.close(); }
}

console.log('同步 change 事件或单次布局计算耗时（ms），预热 6 次，采样 30 次。计数为单次操作。');
for (const old of [true,false]) {
    const session=await startBrowser(old);
    try {
        for(const file of ['dev.html','index.html']) {
            for (const size of [400,800]) {
                for (const row of await measure(session,file,size)) {
                    // cdf6e77 发布页已将两个函数内联，不把缺失的测量报成 0。
                    if (old&&file==='index.html') { delete row.indexes;delete row.waterfall; }
                    console.log(JSON.stringify(row));
                }
            }
        }
    } finally { await session.close(); }
}
