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
        const results=await page.evaluate(async () => {
            const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
            window.changeControl=(id,value)=>{
                const input=document.getElementById(id);
                input.value=value;
                const event=new Event('change',{bubbles:true});
                const start=performance.now();
                input.dispatchEvent(event);
                return performance.now()-start;
            };
            async function sample(id,a,b) {
                const samples=[];
                for(let i=0;i<36;i++){
                    await frame();
                    const elapsed=changeControl(id,i%2?b:a);
                    if(i>=6)samples.push(elapsed);
                }
                samples.sort((x,y)=>x-y);
                return {median:+((samples[14]+samples[15])/2).toFixed(2),p95:+samples[28].toFixed(2)};
            }
            const lang=await sample('langSelect','zh-CN','en');
            const name=await sample('scoreboardName','abcdefghijklmno','abcdefghijklmnop');
            changeControl('scoreboardName','t');
            return {lang,name};
        });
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

console.log('同步 change 事件耗时（ms），预热 6 次，采样 30 次。计数为单次操作。');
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
