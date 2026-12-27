// 投稿只发到离线页中的 fetch 替身，核对请求次数、查询参数、请求头和原始字节。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, upload } from './browser.mjs';
import { pulses, nbs } from './fixtures.mjs';

let browser;
before(async()=>{browser=await startBrowser();});
after(async()=>{await browser?.close();});

async function setup(page){
    await upload(page,pulses(6),'A.mix.mid');
    await page.evaluate(()=>{
        window.el=id=>document.getElementById(id);
        window.fields=()=>['apiUploadName','apiUploadSourceType','apiUploadLicenseType','apiUploadSource']
            .map(id=>el(id).value);
        window.draft=()=>{
            el('apiUploadSourceType').value='2';
            el('apiUploadSourceType').dispatchEvent(new Event('change'));
            el('apiUploadLicenseType').value='3';
            el('apiUploadSource').value='credit + 原作';
        };
        window.statusText=()=>el('apiUploadStatus').textContent;
        window.busy=()=>el('apiUploadBtn').disabled;
        window.requests=[];
        window.okCheck=()=>Response.json({ok:true,exists:false});
        window.okPost=()=>Response.json({ok:true,status:'pending',name:'A.mix',id:7});
        window.checkResponse=okCheck;
        window.postResponse=okPost;
        window.fetch=async(url,options)=>{
            const u=new URL(url);
            const request={path:u.pathname,params:Object.fromEntries(u.searchParams),
                method:options.method||'GET',headers:options.headers,bytes:options.body?[...options.body]:null};
            requests.push(request);
            if(request.path==='/api/upload/check')return checkResponse(options.signal);
            if(request.path==='/api/upload'&&request.method==='POST')return postResponse(options.signal);
            throw Error('Unexpected request '+u.pathname);
        };
        draft();
    });
}

for(const fileName of ['dev.html','index.html']){
    function check(label,body){
        test(fileName+' · '+label,{timeout:30000},async t=>{
            const page=await browser.page(fileName);
            t.after(()=>page.close());
            await setup(page);
            await body(page);
            assert.deepEqual(page.errors,[]);
        });
    }

    check('HTTP 409 或正文已明确重复、待审时阻止投稿并保留草稿',async page=>{
        const results=await page.evaluate(async()=>{
            const rows=[];
            const cases=[
                [409,{ok:false,error:{code:'DUPLICATE_IN_REVIEW'}},'0288'],
                [409,{ok:false,error:{code:'DUPLICATE_IN_LIBRARY'}},'0fd0'],
                [409,{ok:false,error:{code:409,message:'DUPLICATE_IN_REVIEW'}},'0288'],
                [409,{error:'DUPLICATE'},'af82'],
                [409,{code:'DUPLICATE_IN_LIBRARY'},'0fd0'],
                [200,{ok:true,exists:1,where:'review'},'0288'],
                [200,{ok:true,exists:true,where:'library'},'0fd0'],
                [200,{ok:false,error:{message:'DUPLICATE'}},'af82'],
                [200,{ok:true,exists:false,message:'DUPLICATE_IN_REVIEW'},'0288']
            ];
            for(const [status,data,message] of cases){
                draft();
                requests.length=0;
                window.checkResponse=()=>Response.json(data,{status});
                await apiUploadCurrentSong();
                rows.push([requests.map(r=>r.method),statusText()===t(message),fields(),busy()]);
            }
            return rows;
        });
        for(const row of results)assert.deepEqual(row,[['GET'],true,['A.mix','2','3','credit + 原作'],false]);
    });

    check('通过、暂不可用和超时均最多提交一次，保留原 POST 格式和下载字节',async page=>{
        const results=await page.evaluate(async()=>{
            const rows=[];
            const bytes=[...apiBuildCBNDBytes()];
            const hash=await apiSha256Hex(Uint8Array.from(bytes));
            const nativeTimeout=window.setTimeout;
            window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===8000?20:ms,...args);
            const cases=[
                [okCheck,true],
                [()=>Response.json({ok:true,exists:0,message:'NOT_DUPLICATE'}),true],
                [()=>Response.json({ok:false,error:{code:'UNAVAILABLE'}},{status:503}),true],
                [()=>new Response('<html>unavailable</html>',{status:503}),true],
                [()=>{throw new TypeError('Failed to fetch');},false],
                [()=>{throw new DOMException('timeout','TimeoutError');},false],
                [()=>({ok:true,json:()=>new Promise(()=>{})}),false],
                [signal=>new Promise((_,reject)=>signal.addEventListener('abort',
                    ()=>reject(new DOMException('timer','AbortError')))),false]
            ];
            for(const [respond,hasDigest] of cases){
                draft();
                requests.length=0;
                window.checkResponse=respond;
                await apiUploadCurrentSong();
                const [pre,post]=requests;
                rows.push([requests.map(r=>r.method),pre?.params.sha256===hash,
                    post?.headers?.['X-Content-Sha256']===(hasDigest?hash:undefined),
                    post?.headers?.['Content-Type'],post?.params,JSON.stringify(post?.bytes)===JSON.stringify(bytes),
                    fields(),busy()]);
            }
            return rows;
        });
        for(const row of results)assert.deepEqual(row,[['GET','POST'],true,true,'application/octet-stream',
            {name:'A.mix.cbnd',sourceType:'2',licenseType:'3',source:'credit + 原作'},true,['A.mix','','',''],false]);
    });

    check('用户取消、服务端 CLIENT_ABORTED 和中止异常均不降级为 POST',async page=>{
        const rows=await page.evaluate(async()=>{
            const rows=[];
            const controller=new AbortController();
            controller.abort();
            await apiUploadCurrentSong({signal:controller.signal});
            rows.push(requests.length);
            for(const respond of [
                ()=>{throw new DOMException('cancelled','AbortError');},
                ()=>Response.json({ok:false,error:{code:'CLIENT_ABORTED'}},{status:400}),
                ()=>({ok:true,json:async()=>{throw new DOMException('cancelled','AbortError');}})
            ]){
                draft();
                requests.length=0;
                window.checkResponse=respond;
                await apiUploadCurrentSong();
                rows.push([requests.map(r=>r.method),statusText()===t('9494'),busy(),fields()]);
            }
            return rows;
        });
        assert.equal(rows[0],0);
        for(const row of rows.slice(1))assert.deepEqual(row,[['GET'],true,false,['A.mix','2','3','credit + 原作']]);
        await page.evaluate(()=>{
            window.control=new AbortController();
            window.checkResponse=()=>new Promise(resolve=>{window.respond=resolve;});
            window.pending=apiUploadCurrentSong({signal:control.signal});
        });
        await page.waitForFunction(()=>window.respond);
        assert.deepEqual(await page.evaluate(async()=>{
            control.abort();
            respond(okCheck());
            await pending;
            return [requests.filter(r=>r.method==='POST').length,statusText()===t('9494'),busy()];
        }),[0,true,false]);
    });

    check('摘要、预检或响应读取期间切换文件，迟到的结果不会上传或覆盖新草稿',async page=>{
        for(const delay of ['hash','check','json','post','post-json']){
            await page.evaluate(delay=>{
                window.phase=delay;
                window.respond=null;
                requests.length=0;
                draft();
                const wait=value=>new Promise(resolve=>{window.respond=()=>resolve(value);});
                window.apiSha256Hex=async()=>phase==='hash'?wait('0'.repeat(64)):'0'.repeat(64);
                window.checkResponse=()=>{
                    if(phase==='check')return wait(okCheck());
                    if(phase==='json')return {ok:true,json:()=>wait({ok:true,exists:false})};
                    return okCheck();
                };
                window.postResponse=()=>phase==='post-json'?
                    {ok:true,json:()=>wait({ok:true,status:'pending',id:45})}:wait(okPost());
                window.pending=apiUploadCurrentSong();
            },delay);
            await page.waitForFunction(()=>window.respond);
            assert.equal(await page.evaluate(()=>busy()),true);
            const result=await page.evaluate(async()=>{
                // 同一 ArrayBuffer 也可能代表用户的另一次选择。
                handleFile(currentFileArrayBuffer,'midi','B.mid');
                draft();
                el('apiUploadStatus').textContent='B status';
                respond();
                await pending;
                return [requests.map(r=>r.method),statusText(),busy(),fields()];
            });
            const methods=delay==='hash'?[]:delay.startsWith('post')?['GET','POST']:['GET'];
            assert.deepEqual(result,[methods,'B status',false,['B','2','3','credit + 原作']],delay);
        }
    });

    check('换曲后可立即投稿，旧预检的完成回调不能释放新请求的按钮',async page=>{
        await page.evaluate(()=>{
            window.waiting=[];
            window.checkResponse=()=>new Promise(resolve=>waiting.push(resolve));
            window.first=apiUploadCurrentSong();
        });
        await page.waitForFunction(()=>waiting.length===1);
        await page.evaluate(data=>{
            handleFile(Uint8Array.from(data).buffer,'nbs','B.nbs');
            draft();
            window.second=apiUploadCurrentSong();
        },[...nbs]);
        await page.waitForFunction(()=>waiting.length===2);
        const row=await page.evaluate(async()=>{
            waiting[0](okCheck());
            await first;
            const stillBusy=busy();
            const bytes=[...apiBuildCBNDBytes()];
            waiting[1](okCheck());
            await second;
            const posts=requests.filter(r=>r.method==='POST');
            return [stillBusy,busy(),posts.map(p=>p.params.name),JSON.stringify(posts[0]?.bytes)===JSON.stringify(bytes)];
        });
        assert.deepEqual(row,[true,false,['B.cbnd'],true]);
    });

    check('POST 已发出但响应正文超时，不重试、不清除草稿',async page=>{
        const row=await page.evaluate(async()=>{
            const nativeTimeout=window.setTimeout;
            window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===30000?20:ms,...args);
            window.postResponse=()=>({ok:true,json:()=>new Promise(()=>{})});
            await apiUploadCurrentSong();
            return [requests.map(r=>r.method),busy(),statusText().includes(t('d40b')),fields()];
        });
        assert.deepEqual(row,[['GET','POST'],false,true,['A.mix','2','3','credit + 原作']]);
    });

    check('失败的换曲不取消原投稿，连点不会并发上传，POST 失败不重试',async page=>{
        await page.evaluate(()=>{
            window.checkResponse=()=>new Promise(resolve=>{window.respond=resolve;});
            window.postResponse=()=>{throw TypeError('Failed to fetch');};
            window.pending=apiUploadCurrentSong();
        });
        await page.waitForFunction(()=>window.respond);
        const result=await page.evaluate(async()=>{
            const bytes=[...apiBuildCBNDBytes()];
            const success=handleFile(new ArrayBuffer(0),'midi','Bad.mid');
            const again=apiUploadCurrentSong();
            respond(okCheck());
            await Promise.all([pending,again]);
            return [success,requests.map(r=>r.method),requests[1]?.params.name,
                JSON.stringify(requests[1]?.bytes)===JSON.stringify(bytes),busy(),fields()];
        });
        assert.deepEqual(result,[false,['GET','POST'],'A.mix.cbnd',true,false,['A.mix','2','3','credit + 原作']]);
        await page.evaluate(data=>loadAndParseBuffer(Uint8Array.from(data).buffer,'nbs','Library','online',false,
            {songId:'9'}),[...nbs]);
        assert.deepEqual(await page.evaluate(async()=>{
            draft();
            requests.length=0;
            await apiUploadCurrentSong();
            return requests.map(r=>r.method);
        }),[]);
    });
}
