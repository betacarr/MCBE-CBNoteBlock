"""Offline integration checks for both single-file builds. Requires Playwright and Chrome/Chromium."""
import gzip
import io
import json
import struct
import sys
import zlib
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def fixture(count=36, spacing=20):
    """A MIDI track of repeated test impulses at one pitch, no external assets."""
    track = bytearray()
    for i in range(count):
        track.extend((0, 0xc0, (i % 8) * 8, 0, 0x90, 60, 90, spacing, 0x80, 60, 0))
    track.extend((0, 0xff, 0x2f, 0))
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 100) + b'MTrk' + struct.pack('>I', len(track)) + track


def drop(page, name, data):
    page.evaluate("""([name,data])=>{
        const transfer=new DataTransfer();
        transfer.items.add(new File([new Uint8Array(data)],name));
        window.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,cancelable:true}));
    }""", [name, list(data)])


def download(page, ext, button='#exportBtn'):
    with page.expect_download() as result:
        page.click(button)
    assert result.value.suggested_filename.endswith(ext)
    data = result.value.path().read_bytes()
    assert data
    if ext == '.nbt':
        assert gzip.decompress(data)[0] == 10
    elif ext == '.mcstructure':
        assert data[0] == 10
    elif ext == '.mcworld':
        with ZipFile(io.BytesIO(data)) as z:
            assert z.testzip() is None and 'level.dat' in z.namelist()
            assert 'db/000005.ldb' in z.namelist()
    elif ext == '.wav':
        assert data[:4] == b'RIFF'
    elif ext == '.png':
        assert data[:8] == b'\x89PNG\r\n\x1a\n'
    return data


def check_model(page):
    # Every point must stay inside the exported bounding box, including layer transitions.
    page.evaluate("""() => {
        for(const width of [8,16])for(const layout of ['default','vertical','horizontal']){
            const grid=commandGrid(2*width*width+9,width,layout),cells=new Set();
            for(let i=0;i<grid.total;i++){
                const a=grid.posOf(i),p=[a.x,a.y,a.z];
                if(p.some((v,j)=>v<0||v>=grid.size[j])||cells.has(p.join()))throw Error('Bounds');
                cells.add(p.join());
                if(i+1===grid.total)continue;
                const b=grid.posOf(i+1),expected={up:[0,1,0],east:[1,0,0],west:[-1,0,0],
                    north:[0,0,-1],south:[0,0,1]}[grid.facingAt(i)];
                if(expected.join()!==[b.x-a.x,b.y-a.y,b.z-a.z].join())throw Error('Facing');
                const arrow=commandVectors[commandFacingId(grid.facingAt(i))];
                if(arrow.join()!==expected.join())throw Error('Preview direction');
            }
        }
        const bounds={min:[0,0,0],max:[8,3,5]};
        for(const perspective of [false,true]){
            const cam={perspective,zoom:1,panX:18,panY:-9,yaw:.91,pitch:.65};
            const f=cameraFrame(cam,bounds,900,640,{x:450,y:320,w:800,h:550});
            const [x,y]=f.project(2,1,1);
            if(pickBlock(f,[{cx:2,cy:1,cz:1,w:1,h:1,d:1,index:9}],x,y)!==9)throw Error('Picking');
        }
    }""")


def texture_png(rgb, strip=False):
    """Small color swatches. A striped tile lets us verify UV rotation and first-frame selection."""
    def part(tag, raw):
        return struct.pack('>I', len(raw)) + tag + raw + struct.pack('>I', zlib.crc32(tag + raw))

    height = 32 if strip else 16
    rows = [bytes(rgb) * 16] * 16
    if strip:
        rows[:5] = [bytes([250, 0, 250]) * 16] * 5
        rows += [bytes(48)] * 16
    header = struct.pack('>IIBBBBB', 16, height, 8, 2, 0, 0, 0)
    pixels = zlib.compress(b''.join(b'\0' + row for row in rows))
    return b'\x89PNG\r\n\x1a\n' + part(b'IHDR', header) + part(b'IDAT', pixels) + part(b'IEND', b'')


def check_textures(page):
    """Only synthetic textures. Read an actual pixel from each orientation and both renderers."""
    data = io.BytesIO()
    red = texture_png((255, 0, 0))
    with ZipFile(data, 'w') as archive:
        archive.writestr('bedrock/textures/blocks/chain_command_block_front_mipmap.png', red)
        archive.writestr('bedrock/textures/blocks/chain_command_block_back.png', texture_png((0, 0, 255)))
        archive.writestr('bedrock/textures/blocks/chain_command_block_side.png',
                         texture_png((0, 245, 0), strip=True), compress_type=ZIP_DEFLATED)
        archive.writestr('assets/minecraft/textures/block/note_block.png', red, compress_type=ZIP_DEFLATED)
        archive.writestr('textures/blocks/planks_oak.png', red)
        archive.writestr('textures/blocks/stone.png', b'broken')
        archive.writestr('textures/items/iron_block.png', red)
        archive.writestr('../textures/blocks/gold_block.png', red)
    page.evaluate("""async bytes=>{
        const pack=await readPreviewPack([new File([new Uint8Array(bytes)], 'test.zip')]);
        if(pack.tiles.length!==5 || !pack.ids.get('oak_planks'))throw Error('Bad texture mapping');
        for(const api of ['2d','webgl2']){
            const tile=document.createElement('canvas');
            tile.width=tile.height=128;
            const ctx=tile.getContext(api);
            if(!ctx)continue;
            const render=api==='2d'?makeCanvasRenderer(ctx):makeGLRenderer(ctx);
            for(const [facing,dx,dy] of [['east',35,0],['west',-35,0],['south',0,35],['north',0,-35],['up',0,0],['down',0,0]]){
                const block={t:'chain',x:0,y:0,z:0,facing,index:-1};
                const geo=sceneGeometry({blocks:[block],size:[1,1,1]},1,true);
                const cam={yaw:0,pitch:Math.PI/2,zoom:1,panX:0,panY:0};
                const f=cameraFrame(cam,geo,128,128,{x:64,y:64,w:100,h:100});
                render(f,geo,new Set(),true,false,false,pack);
                const pixel=(x,y)=>{
                    if(api==='2d')return ctx.getImageData(64+x,64+y,1,1).data;
                    const p=new Uint8Array(4);
                    ctx.readPixels(64+x,63-y,1,1,ctx.RGBA,ctx.UNSIGNED_BYTE,p);
                    return p;
                };
                const [r,g,b]=pixel(dx,dy);
                const correct=facing==='up'?r>220&&b<40:facing==='down'?b>220&&r<40:
                    r>220&&b>220&&pixel(-dx,-dy)[1]>220;
                if(!correct||g>40)throw Error(api+' '+facing+' '+[r,g,b]);
            }
            if(api==='webgl2'&&ctx.getError()!==ctx.NO_ERROR)throw Error('GL error');
        }
    }""", list(data.getvalue()))
    before = download(page, '.png', '#snapshot')
    page.click('#displayMenu summary')
    with page.expect_file_chooser() as chooser:
        page.click('#loadTextures')
    chooser.value.set_files(dict(name='probe.mcpack', mimeType='application/zip', buffer=data.getvalue()))
    page.wait_for_selector('#resetTextures')
    assert '5' in page.inner_text('#textureStatus')
    page.keyboard.press('Escape')
    after = download(page, '.png', '#snapshot')
    assert before != after
    drop(page, 'invalid.zip', b'invalid archive')
    page.wait_for_selector('#textureStatus.error', state='attached')
    assert after == download(page, '.png', '#snapshot')
    drop(page, 'noteblock.png', red)
    page.wait_for_function("document.querySelector('#textureStatus').textContent===t('textureReady',{n:1})")
    page.click('#displayMenu summary')
    page.click('#resetTextures')
    assert page.is_hidden('#resetTextures')
    page.keyboard.press('Escape')
    assert before == download(page, '.png', '#snapshot')


def check_online_textures(browser, filename):
    """Exercise the online path without downloading any third-party assets."""
    page = browser.new_page(locale='zh-CN', viewport=dict(width=1200, height=760))
    page.set_default_timeout(8000)
    requests, errors = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    broken = {'chain_command_block_side.png', 'chain_command_block_front.png', 'chain_command_block_back.png'}
    headers = {'Access-Control-Allow-Origin': '*'}
    mode = 'offline'
    tile = texture_png((15, 220, 90))

    def serve(route):
        req = route.request
        url = urlsplit(req.url)
        if url.hostname != 'raw.githubusercontent.com':
            route.abort()
            return
        assert req.method == 'GET' and not url.query and not url.fragment
        assert 'referer' not in req.headers and 'cookie' not in req.headers
        assert url.path.startswith('/Mojang/bedrock-samples/') and '/resource_pack/textures/blocks/' in url.path
        name = url.path.split('/')[-1]
        requests.append(name)
        if mode == 'offline':
            route.abort()
        elif mode == 'partial' and name in broken:
            if name.endswith('back.png'):
                route.abort()
            else:
                route.fulfill(status=404 if name.endswith('side.png') else 200, body=b'bad',
                              content_type='image/png', headers=headers)
        else:
            route.fulfill(body=tile, content_type='image/png', headers=headers)

    def wait_status(key, n=0, total=0):
        page.wait_for_function("""([key,n,total])=>!document.querySelector('#vanillaProgress').hidden &&
            document.querySelector('#vanillaStatus').textContent===t(key,{n,total})""", arg=[key, n, total])

    page.route('https://**/*', serve)
    page.goto((ROOT / filename).resolve().as_uri() + '?notice=false')
    page.wait_for_selector('#loadingOverlay', state='hidden')
    assert not requests and page.is_checked('#onlineTextures')
    page.click('#generate')
    wait_status('vanillaFailed')
    assert len(set(requests)) == len(requests) == 10
    assert 'grass_top.png' in requests and 'noteblock.png' not in requests
    fallback = download(page, '.png', '#snapshot')
    page.click('#displayMenu summary')
    page.uncheck('#onlineTextures')
    assert page.is_hidden('#vanillaProgress')
    assert download(page, '.png', '#snapshot') == fallback
    mode = 'partial'
    page.click('#displayMenu summary')
    page.check('#onlineTextures')
    wait_status('vanillaPartial', 7, 10)
    assert len(requests) == 20 and page.is_visible('#retryTextures')
    partial = download(page, '.png', '#snapshot')
    assert partial != fallback
    mode = 'online'
    page.click('#displayMenu summary')
    page.click('#retryTextures')
    wait_status('vanillaReady', 10)
    assert page.is_hidden('#retryTextures')
    assert len(requests) == 23 and set(requests[-3:]) == broken
    vanilla = download(page, '.png', '#snapshot')
    assert vanilla != partial
    # A local override only replaces its matching face. Removing it reuses the online tile.
    drop(page, 'chain_command_block_side.png', texture_png((255, 50, 30)))
    wait_status('vanillaReady', 9)
    assert download(page, '.png', '#snapshot') != vanilla
    page.click('#displayMenu summary')
    page.click('#resetTextures')
    wait_status('vanillaReady', 10)
    assert download(page, '.png', '#snapshot') == vanilla
    assert len(requests) == 23
    page.click('#goalRs')
    wait_status('vanillaReady', 12)
    assert 'noteblock.png' in requests and requests.count('grass_top.png') == 2
    count = len(requests)
    page.click('#goalCmd')
    wait_status('vanillaReady', 10)
    assert len(requests) == count
    page.click('#displayMenu summary')
    page.uncheck('#onlineTextures')
    page.reload()
    page.wait_for_selector('#loadingOverlay', state='hidden')
    page.click('#generate')
    page.wait_for_selector('#scene')
    assert not page.is_checked('#onlineTextures')
    assert download(page, '.png', '#snapshot') == fallback
    assert len(requests) == count
    # Switching on while offline keeps the procedural preview. Reconnection should self-heal.
    page.context.set_offline(True)
    page.wait_for_function('!navigator.onLine')
    page.click('#displayMenu summary')
    page.check('#onlineTextures')
    wait_status('vanillaFailed')
    assert len(requests) == count
    page.context.set_offline(False)
    wait_status('vanillaReady', 10)
    assert download(page, '.png', '#snapshot') == vanilla
    assert not errors and len(requests) == count + 10
    page.close()
    print(filename, 'online textures passed (mocked)')


def check_seek(page):
    # Capture a real top-down frame to click the center of an exposed note.
    page.evaluate("""() => {
        const projectFrame = cameraFrame;
        cameraFrame = (camera,geo,...args) => {
            const frame = projectFrame(camera,geo,...args);
            if(camera.pitch === Math.PI/2){
                cameraFrame = projectFrame;
                const note = geo.blocks.find(b=>b.t==='noteblock' && b.tick>5);
                const [x,y] = frame.project(note.x+.5,note.y*(1+geo.separation)+.5,note.z+.5);
                const r = document.getElementById('scene').getBoundingClientRect();
                window.testPoint = {x:x+r.left,y:y+r.top,tick:note.tick};
            }
            return frame;
        };
    }""")
    page.select_option('#camera', 'top')
    point = page.wait_for_function("window.testPoint").json_value()
    page.mouse.move(point['x'], point['y'])
    page.wait_for_selector('#blockTip')
    assert page.is_visible('#hoverFrame')
    assert 'Tick ' + str(point['tick']) in page.inner_text('#blockTip')
    page.mouse.click(point['x'], point['y'])
    page.wait_for_function('previewCurrentTick===window.testPoint.tick && !isPlaying')
    page.select_option('#octaveShift', '1')
    assert page.evaluate('previewCurrentTick===window.testPoint.tick && !isPlaying')
    assert page.is_enabled('#stopBtn')
    page.click('#tabNotes')
    page.wait_for_function("waterfallRafId===null")
    bar = page.locator('#progressBar').bounding_box()
    page.mouse.click(bar['x'] + bar['width'] * .6, bar['y'] + bar['height'] / 2)
    page.wait_for_function("previewCurrentTick>previewSongLength*.5 && waterfallDisplayTick===previewCurrentTick-.5")
    page.click('#stopBtn')
    page.click('#tab3d')


def check_chunks(page):
    # Observe the actual world serializer just before compression.
    result = page.evaluate("""async()=>{
        const sub=mcwBuildSubChunk,table=mcwBuildSSTable,cmds=lastChainCmds;
        const layout=document.getElementById('cmdLayout'),previous=layout.value;
        const columns=[],counts=[];
        try{
            layout.value='horizontal';
            lastChainCmds=Array.from({length:37},()=>cmds[0]);
            mcwBuildSubChunk=(palette,blocks,y)=>{
                if(blocks.some(b=>[b.x,b.y,b.z].some(v=>v<0||v>15)))throw Error('Out of chunk');
                counts.push(blocks.length-1024);
                return sub(palette,blocks,y);
            };
            mcwBuildSSTable=entries=>{
                for(const {key} of entries)if(key.length===10&&key[8]===47){
                    const view=new DataView(key.buffer,key.byteOffset,key.length);
                    if(view.getInt32(0,true)===0)columns.push(view.getInt32(4,true));
                }
                throw Error('captured');
            };
            await exportMcWorld();
        }catch(e){if(e.message!=='captured')throw e;}
        finally{mcwBuildSubChunk=sub;mcwBuildSSTable=table;lastChainCmds=cmds;layout.value=previous;}
        return [columns,counts.sort((a,b)=>a-b)];
    }""")
    assert result == [[0, 1, 2], [2, 7, 16, 16]], result


def check_announcements(page, url):
    """Serve only local fixtures. Verify the home card and the archive use the same feed."""
    path = 'https://api.c.zero0.asia/api/announcements?*'
    offsets = []
    latest = dict(date='2026.12.26', title='发布记录', items=[
        dict(html='<b>保留格式</b> <a href="https://example.org/docs" onclick="alert()">说明</a>'),
        dict(html='<a href="javascript:alert(1)">无效地址</a><script>window.unexpected=1</script>'),
        dict(html='提示', highlight=True),
    ] + [dict(html='长文本' * 20) for _ in range(8)])
    archive = [latest] + [dict(title=f'记录 {n}', items=[]) for n in range(1, 7)]

    def serve(route):
        params = parse_qs(urlsplit(route.request.url).query)
        first, limit = (int(params[key][0]) for key in ('offset', 'limit'))
        assert route.request.method == 'GET' and limit == 5
        offsets.append(first)
        if first and offsets.count(first) == 1:
            route.abort()
            return
        data = dict(items=archive[first:first + limit], total=len(archive), subtitle='历史记录',
                    hasMore=first + limit < len(archive))
        route.fulfill(json=dict(ok=True, data=data), headers={'Access-Control-Allow-Origin': '*'})

    # The initial request was deliberately blocked. Retrying must not reload the page.
    page.wait_for_function("annError && !annLoading")
    assert page.is_visible('#homeNews') and page.is_hidden('#updateModal')
    assert page.is_enabled('#chooseFile') and page.is_enabled('#generate')
    page.route(path, serve)
    page.click('#homeNewsAction')
    page.wait_for_selector('#homeHeadline')
    assert page.inner_text('#homeDate') == latest['date']
    assert page.inner_text('#homeHeadline') == latest['title']
    assert page.inner_text('#homeBody b') == '保留格式'
    assert page.inner_text('#homeBody .ann-hl') == '提示'
    assert '记录 1' not in page.inner_text('#homeNews')
    assert page.locator('#homeBody a').count() == 1
    assert page.locator('#homeBody a').get_attribute('href') == 'https://example.org/docs'
    assert page.locator('#homeBody script, #homeBody [onclick], #annList script').count() == 0
    assert page.evaluate('!window.unexpected')
    page.set_viewport_size(dict(width=320, height=568))
    assert page.locator('#homeFeed').evaluate('e=>e.clientHeight>0 && e.scrollHeight>e.clientHeight')
    assert page.locator('#homeNewsAction').evaluate("""e=>{
        const r=e.getBoundingClientRect();
        return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e;
    }""")
    page.click('#homeNewsAction')
    assert page.is_visible('#updateModal') and page.locator('#annList article').count() == 5
    page.click('#annMoreBtn')
    page.wait_for_function('annError && !annLoading')
    assert page.locator('#annList article').count() == 5
    page.click('#annMoreBtn')
    page.wait_for_function('annOffset===7 && !annLoading')
    assert page.is_hidden('#annMoreBtn') and page.locator('#annList article').count() == 7
    page.keyboard.press('Escape')
    page.wait_for_selector('#updateModal', state='hidden')
    page.set_viewport_size(dict(width=1280, height=800))
    drop(page, 'home.mid', fixture(12))
    page.wait_for_selector('#homeNews', state='hidden')
    assert page.is_visible('#scene') and page.is_visible('#cameraTools')
    assert page.evaluate('window.sceneInitialized')
    assert page.is_hidden('#outputBox') and page.locator('#chainList article').count() == 0
    assert page.get_attribute('#tab3d', 'aria-selected') == 'true'
    page.click('#news')
    assert page.locator('#annList article').count() == 7
    page.click('#modalCloseBtn')
    assert page.evaluate("originalFileName==='home' && currentNotes.length===12")
    page.goto(url + '?notice=false')
    page.wait_for_selector('#loadingOverlay', state='hidden')
    assert page.is_hidden('#homeNews') and page.is_hidden('#news')
    assert offsets == [0, 5, 5], offsets
    page.goto(url)
    page.wait_for_selector('#homeHeadline')
    assert offsets == [0, 5, 5, 0] and page.is_hidden('#updateModal')
    page.unroute(path, serve)


def check_commands(page):
    """The command mode keeps setup, placement and playback tied to the active score."""
    assert page.is_visible('#scene') and page.locator('#views button').first.get_attribute('id') == 'tab3d'
    assert page.is_hidden('#outputBox') and page.is_enabled('#exportBtn')
    download(page, '.mcstructure')
    page.focus('#tab3d')
    page.keyboard.press('ArrowRight')
    assert page.get_attribute('#tabCode', 'aria-selected') == 'true'
    assert page.is_visible('#outputBox') and page.is_visible('#scoreboardName')
    assert page.is_hidden('#cameraTools') and page.is_hidden('#rsControl')
    assert page.is_hidden('#wavRateRow') and page.is_visible('#enableVelocity')
    assert page.is_visible('#customMode') and page.is_visible('#enableSnap')
    assert page.evaluate('lastChainCmds.length===document.querySelectorAll("#chainList article").length')
    page.evaluate("""() => {
        Object.defineProperty(navigator,'clipboard',{configurable:true,
            value:{writeText:async text=>{window.testCopy=text;}}});
    }""")
    page.click('[data-copy=chatAddObj]')
    assert page.evaluate("testCopy===document.getElementById('chatAddObj').textContent")
    page.click('#copyCycle')
    assert page.evaluate("testCopy===getScoreboardCommands().cycleCmd")
    page.fill('#findCommand', '#2')
    page.wait_for_function('document.querySelectorAll("#chainList article").length===1')
    page.click('#cmd-block-1 .copy-btn')
    assert page.evaluate('testCopy===lastChainCmds[1].cmd')
    for i in (0, 1):
        page.locator('#cmd-block-1 [data-seek]').nth(i).click()
        assert page.evaluate('i=>previewCurrentTick===lastChainCmds[1].ticks[i]', arg=i)
    page.click('#copyAll')
    assert page.evaluate(r"testCopy===lastChainCmds.map(c=>c.cmd).join('\n\n')")
    page.fill('#findCommand', 'no such command')
    page.wait_for_selector('#noCommands')
    page.fill('#findCommand', '')
    page.wait_for_function('document.querySelectorAll("#chainList article").length===lastChainCmds.length')
    page.click('#importToGameBtn')
    assert page.is_visible('#importCloseBtn')
    page.click('#importNextBtn')
    assert page.evaluate('importSeq===1')
    page.keyboard.press('Escape')
    page.check('#customMode input')
    page.fill('#customSoundInput', 'note.pling')
    page.locator('#customSoundInput').blur()
    assert 'note.pling' in page.text_content('#chainList')
    page.click('#goalMedia')
    assert page.is_hidden('#customMode') and page.is_hidden('#enableVelocity')
    assert page.is_visible('#mediaFormat') and page.is_hidden('#targetPlatform')
    assert page.locator('#chainList article').count() == 0
    page.click('#goalCmd')
    assert page.is_checked('#customMode input')
    page.check('[name=soundMode][value=multi]')
    if page.is_enabled('#stopBtn'):
        page.click('#stopBtn')


def check_controls(page):
    """Exercise the timeline, manual preview, JSON round trip and tab-local history."""
    page.click('#playMenu summary')
    page.fill('#seekTick', '5')
    page.press('#seekTick', 'Enter')
    assert page.evaluate('previewCurrentTick===5')
    page.click('#step')
    assert page.evaluate('previewCurrentTick===6 && !isPlaying')
    page.select_option('#jumpTo', 'next')
    assert page.evaluate('previewCurrentTick===currentNotes.find(n=>n.tick>6).tick')
    page.select_option('#jumpTo', 'prev')
    assert page.evaluate('previewCurrentTick===currentNotes.filter(n=>n.tick<=6).at(-1).tick')
    page.select_option('#speedPreset', '1.5')
    assert float(page.input_value('#previewSpeed')) == 1.5
    page.select_option('#speedPreset', '1')
    page.click('#stopBtn')
    page.click('#displayMenu summary')
    page.uncheck('#autoRefresh')
    page.keyboard.press('Escape')
    page.select_option('#rsRowLen', '64')
    assert page.get_attribute('#previewStatus', 'data-tone') == 'warn'
    assert page.is_disabled('#snapshot')
    page.keyboard.press('Control+Enter')
    assert page.get_attribute('#previewStatus', 'data-tone') == 'ok'
    assert page.is_enabled('#snapshot')
    page.click('#displayMenu summary')
    page.check('#autoRefresh')
    page.keyboard.press('Escape')
    page.select_option('#rsRowLen', 'auto')
    page.click('#prefs')
    page.click('#advancedPane summary')
    raw = download(page, '.json', '#saveConfig')
    saved = json.loads(raw)
    assert saved['schema'] == 'cb-noteblock/1' and b'probe' not in raw
    assert json.loads(page.input_value('#configEditor')) == saved
    for invalid in ('{', json.dumps(dict(saved, explode=-10, rsRowLen='32')),
                    json.dumps(dict(saved, targetPlatform='java', soundMode='custom'))):
        page.fill('#configEditor', invalid)
        page.click('#applyConfig')
        assert page.is_visible('#configMessage.error')
        assert page.input_value('#rsRowLen') == 'auto'
    page.click('#resetConfig')
    assert json.loads(page.input_value('#configEditor')) == saved
    legacy = {k: v for k, v in saved.items() if k not in ('mediaFormat', 'wavSampleRate')}
    page.fill('#configEditor', json.dumps(legacy))
    page.click('#applyConfig')
    assert json.loads(page.input_value('#configEditor')) == dict(legacy, mediaFormat='wav', wavSampleRate=48000)
    changed = dict(saved, buildMode='cmd', targetPlatform='java', scoreboardName='time2',
                   softLight=False, gridToggle=True, explode=2, previewSpeed=1.35)
    page.fill('#configEditor', json.dumps(changed))
    page.click('#applyConfig')
    assert json.loads(page.input_value('#configEditor')) == changed
    assert page.input_value('#speedPreset') == '1.35' and page.is_checked('#gridToggle')
    assert page.is_disabled('input[name=soundMode][value=custom]')
    assert page.locator('#structureFormat [value=world]').is_disabled()
    page.keyboard.press('Escape')
    assert 'time2' in page.text_content('#cycleCmd')
    page.fill('#scoreboardName', saved['scoreboardName'])
    page.locator('#scoreboardName').blur()
    assert 'time2' not in page.text_content('#cycleCmd')
    page.click('#prefs')
    page.click('#advancedPane summary')
    page.set_input_files('#configInput', dict(name='settings.json', mimeType='application/json', buffer=raw))
    page.wait_for_function("document.getElementById('goalRs').checked")
    assert page.is_enabled('#structureFormat') and page.is_hidden('#customMode')
    assert json.loads(page.input_value('#configEditor')) == saved
    page.keyboard.press('Escape')
    drop(page, 'second.mid', fixture(5))
    page.wait_for_function('currentNotes.length===5')
    page.select_option('#recentSongs', label='probe.mid')
    page.wait_for_function("currentNotes.length===36 && originalFileName==='probe'")


def check_library(page):
    """Open one catalog, test navigation, then select only locally generated scores."""
    sample = bytes(page.evaluate("Array.from(apiBuildCBNDBytes())"))
    song = dict(id=7, name='Local probe', sec=59.5, group=4, downloads=10, hasCover=True,
                sourceType=2, licenseType=3, geo='测试地区', source='<b>source</b>')
    other = dict(id=9, name='Long title ' * 10 + 'end', sec=14, group=1, tempo=20, loop=True,
                 hasCover=True, source='x' * 200)
    # A one-pixel image tests decoding without fetching third-party covers.
    pixel = bytes.fromhex('47494638396101000100800000000000ffffff2c00000000010001000002024401003b')
    picks = [dict(id=7, name=song['name'], hasCover=True), dict(id=8, name='Old server'),
             dict(id=10, name='Not found', hasCover=True), dict(id=11, name='Unavailable', hasCover=False)]
    requests, held, pending_details = [], [], []
    headers = {'Access-Control-Allow-Origin': '*'}
    retry = {'health': True, 'random': True, 'catalog': True}

    def serve(route):
        url = urlsplit(route.request.url)
        path, params = url.path, parse_qs(url.query)
        requests.append((route.request.method, path, params))
        if path == '/api/song/7/cover':
            route.fulfill(body=pixel, headers=headers, content_type='image/gif')
        elif path == '/api/song/9/cover':
            route.fulfill(body=b'corrupt', headers=headers, content_type='image/webp')
        elif path == '/api/song/10/cover':
            route.fulfill(status=404, body=b'', headers=headers)
        elif path == '/api/song/7':
            route.fulfill(json=dict(ok=True, data=song), headers=headers)
        elif path == '/api/song/8':
            pending_details.append(route)
        elif path == '/api/song/10':
            route.fulfill(status=503, json=dict(ok=False), headers=headers)
        elif path == '/api/download/7':
            route.fulfill(body=sample, headers=headers, content_type='application/octet-stream')
        elif path == '/api/download/9':
            route.fulfill(status=503, json={'ok': False}, headers=headers)
        elif path == '/api/health':
            if retry.pop('health', False):
                route.abort()
            else:
                route.fulfill(json=dict(ok=True, count=13), headers=headers)
        elif path == '/api/random':
            if retry.pop('random', False):
                route.abort()
            else:
                route.fulfill(json=dict(ok=True, data=picks), headers=headers)
        elif path in ('/api/songs', '/api/search'):
            if retry.pop('catalog', False):
                route.abort()
                return
            q = params.get('q', [''])[0]
            if q == 'slow':
                held.append(route)
                return
            second = params['page'] == ['2']
            items = [other] if second else [song, other]
            if q:
                items = [song] if q == '#7' else []
            data = dict(ok=True, items=items, total=len(items) if q else 13, totalPages=1 if q else 2)
            route.fulfill(json=data, headers=headers)
        elif path == '/api/upload/quota':
            route.fulfill(json=dict(ok=True, data={}), headers=headers)
        elif path == '/api/announcements':
            route.fulfill(json=dict(ok=True, data=dict(total=0, items=[])), headers=headers)
        else:
            route.abort()

    page.route('https://**/*', serve)
    page.reload()
    page.wait_for_function('annLoaded && !annLoading && apiOnline===false')
    assert page.is_visible('#homeNotice') and page.is_hidden('#homeHeadline')
    assert page.is_visible('#scoreEntry #openLibrary') and page.is_visible('#chooseFile')
    assert page.locator('#library canvas, #library img, #openPlaylistBtn, #playlistModal').count() == 0
    assert not any(path in ('/api/songs', '/api/random') for _, path, _ in requests)
    page.click('#openLibrary')
    page.wait_for_selector('#catalogRetry')
    page.wait_for_selector('#picksStatus')
    assert page.locator('dialog[open]').count() == 1
    page.click('#catalogRetry')
    page.wait_for_selector('#playlistList .playlist-item')
    page.click('#shuffleSongs')
    page.wait_for_selector('#latestSongs .playlist-item')
    page.mouse.move(1, 1)
    for section in ('#latestSongs', '#playlistList'):
        page.wait_for_selector(section + ' [data-song="7"] .has-cover img')
        assert page.is_hidden(section + ' [data-song="7"] .cover-missing')
    for sid in (8, 9, 10, 11):
        selector = f'#library [data-song="{sid}"]'
        page.wait_for_selector(selector + ' img', state='detached')
        assert page.is_visible(selector + ' .cover-missing')
    cover_paths = {path for _, path, _ in requests if path.endswith('/cover')}
    assert cover_paths == {f'/api/song/{n}/cover' for n in (7, 9, 10)}
    assert page.locator('#library canvas').count() == 0
    assert page.is_visible('#playlistSearch') and page.is_visible('#apiSortField')
    assert page.locator('#playlistList .playlist-item').count() == 2
    assert page.locator('#playlistList .song-duration').first.inner_text() == '1:00'
    assert page.is_hidden('#songDetails') and '测试地区' not in page.inner_text('#playlistList')
    # The two cards differ in title length and attribution. The first title lines
    # and the bottom facts must still line up, even when the row expands.
    def card_layout():
        return page.locator('#playlistList .playlist-item').evaluate_all("""cards=>cards.map(c=>{
            const r=c.getBoundingClientRect(),top=s=>c.querySelector(s).getBoundingClientRect().top-r.top;
            return [r.width,r.height,top('.song-name'),top('.song-facts')].map(Math.round);
        })""")

    initial = card_layout()
    assert initial[0] == initial[1]
    first = '#playlistList [data-song="7"] + .song-expand'
    second = '#playlistList [data-song="9"] + .song-expand'
    page.press(first, 'Enter')
    assert page.get_attribute(first, 'aria-expanded') == 'true' and card_layout() == initial
    assert '<b>source</b>' in page.inner_text('#songDetails')
    assert page.locator('.song-source b').count() == 0
    assert '测试地区' in page.inner_text('#songDetails')
    page.click(second)
    assert page.get_attribute(first, 'aria-expanded') == 'false'
    assert page.locator('#songDetails').count() == 1 and card_layout() == initial
    assert other['name'] in page.inner_text('#songDetails') and '20 t/s' in page.inner_text('#songDetails')
    for width in (768, 390, 320, 1366):
        page.set_viewport_size({'width': width, 'height': 768})
        sizes = card_layout()
        assert sizes[0] == sizes[1] and page.evaluate("""()=>{
            const details=document.querySelector('#songDetails'),r=details.getBoundingClientRect();
            const card=document.querySelector('[aria-controls="songDetails"]').getBoundingClientRect();
            return r.top>=card.bottom && details.scrollWidth<=details.clientWidth+1 &&
                Math.abs(r.width-document.querySelector('#playlistList').getBoundingClientRect().width)<1;
        }""")
    page.keyboard.press('Escape')
    assert page.is_visible('#library') and page.is_hidden('#songDetails')
    assert page.locator(second).evaluate('el=>el===document.activeElement')
    assert not any(path.startswith('/api/song/') and not path.endswith('/cover') for _, path, _ in requests)
    # Expanding a recommendation fetches just metadata. A slow response from
    # an earlier selection must never replace the active details.
    pick = '#latestSongs [data-song="7"] + .song-expand'
    with page.expect_request('**/api/song/8'):
        page.click('#latestSongs [data-song="8"] + .song-expand')
    page.click(pick)
    page.wait_for_selector('#playlistQuick .song-source')
    with page.expect_response('**/api/song/8'):
        pending_details[0].fulfill(json=dict(ok=True, data=dict(id=8, name='Late', sec=7)), headers=headers)
    assert '测试地区' in page.inner_text('#songDetails')
    page.click(pick)
    assert page.is_hidden('#songDetails')
    page.click(pick)
    assert '测试地区' in page.inner_text('#songDetails')
    assert sum(path == '/api/song/7' for _, path, _ in requests) == 1
    page.click('#latestSongs [data-song="10"] + .song-expand')
    page.wait_for_function("document.querySelector('#songDetails p')?.textContent===t('detailsFailed')")
    assert page.is_enabled('#latestSongs [data-song="10"]')
    assert not any('/download/' in path for _, path, _ in requests)
    page.click('#playlistNext')
    page.wait_for_selector('#playlistList [data-song="9"]')
    assert page.is_hidden('#songDetails')
    assert page.locator('#playlistList .playlist-item').count() == 1
    assert page.is_disabled('#playlistNext')
    page.fill('#playlistJump', '1')
    page.press('#playlistJump', 'Enter')
    page.wait_for_selector('#playlistList [data-song="7"]')
    page.select_option('#apiSortField', 'downloads')
    page.wait_for_function("apiSort==='downloads' && !document.querySelector('#playlistList').hasAttribute('aria-busy')")
    page.click('#apiSortDir')
    page.wait_for_function("apiOrder==='asc' && !document.querySelector('#playlistList').hasAttribute('aria-busy')")
    assert any(p.get('sort') == ['downloads'] and p.get('order') == ['asc'] for _, _, p in requests)
    page.select_option('#apiSortField', 'name')
    page.wait_for_function("apiSort==='name' && apiOrder==='asc'")
    page.select_option('#apiSortField', 'time')
    page.wait_for_function("apiSort==='time' && !document.querySelector('#playlistList').hasAttribute('aria-busy')")
    page.click('#closePlaylistBtn')
    assert page.is_visible('#homeNotice') and '13' in page.inner_text('#entryCount')
    drop(page, 'upload-test.mid', fixture())
    page.wait_for_selector('#scene')
    assert page.is_visible('.top-actions #openLibrary')
    page.click('#publish')
    assert page.is_visible('#uploadDialog #apiUploadBox')
    page.keyboard.press('Escape')
    page.click('#tabCode')
    page.click('#openLibrary')
    page.click('#playlistList [data-song="9"]')
    page.wait_for_selector('#songAction.error')
    assert page.evaluate("originalFileName==='upload-test' && currentFileOrigin==='local'")
    page.focus('#closePlaylistBtn')
    page.keyboard.press('/')
    assert page.evaluate("document.activeElement.id==='playlistSearch'")
    page.fill('#playlistSearch', 'absent')
    page.keyboard.press('Enter')
    page.wait_for_selector('#catalogMessage')
    assert page.is_hidden('#catalogRetry') and page.is_visible('#latestSongs .playlist-item')
    page.click('#clearSearch')
    page.wait_for_selector('#playlistList [data-song="7"]')
    page.fill('#playlistSearch', 'slow')
    with page.expect_request('**/api/search?q=slow*'):
        page.press('#playlistSearch', 'Enter')
    page.fill('#playlistSearch', '#7')
    page.press('#playlistSearch', 'Enter')
    page.wait_for_selector('#playlistList [data-song="7"]')
    assert held and page.evaluate("apiQuery==='#7'")
    page.wait_for_selector('#playlistList [data-song="7"] .has-cover img')
    with page.expect_response('**/api/search?q=slow*'):
        held[0].fulfill(json=dict(ok=True, items=[other], total=1, totalPages=1), headers=headers)
    assert page.is_hidden('#playlistList [data-song="9"]')
    page.click(first)
    assert '测试地区' in page.inner_text('#songDetails')
    page.click('#playlistList [data-song="7"]')
    page.wait_for_function("currentFileOrigin==='online' && String(currentSongId)==='7' && isPlaying")
    assert page.is_hidden('#library') and page.is_visible('#scene')
    assert page.is_visible('#shareBtn') and page.is_hidden('#publish')
    page.click('#stopBtn')
    page.click('#openLibrary')
    assert page.input_value('#playlistSearch') == '#7'
    page.click('#latestSongs .playlist-item')
    page.wait_for_function('isPlaying')
    assert page.is_hidden('#library') and page.inner_text('#sourceName') == song['name']
    page.click('#stopBtn')
    assert all(method == 'GET' for method, _, _ in requests), requests
    assert sum(path == '/api/download/7' for _, path, _ in requests) == 2



def check_touch(browser, filename, fallback):
    errors = []
    page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                            is_mobile=True, device_scale_factor=2, locale='zh-CN')
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('https://**/*', lambda r: r.abort())
    if fallback:
        page.add_init_script("""const get = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(name,...args){
                return name==='webgl2' ? null : get.call(this,name,...args);
            };""")
    page.goto((ROOT / filename).resolve().as_uri())
    page.wait_for_selector('#loadingOverlay', state='hidden')
    drop(page, 'touch.mid', fixture())
    page.wait_for_function('currentNotes.length===36')
    assert page.is_visible('#scene') and page.is_hidden('#outputBox')
    page.tap('#tabCode')
    assert page.is_visible('#outputBox') and page.is_hidden('#cameraTools')
    page.tap('#goalMedia')
    assert page.is_visible('#waterfallWrapper') and page.is_hidden('#views')
    page.tap('#asNbs')
    assert '.nbs' in page.inner_text('#exportBtn')
    page.tap('#goalRs')
    assert page.is_visible('#cameraTools') and page.is_visible('#scene')
    if fallback:
        assert page.evaluate("!!document.getElementById('scene').getContext('2d')")
    page.tap('#panelToggle')
    assert page.is_visible('#rsStyle') and page.is_hidden('#scoreboardName')
    assert page.is_visible('#panelToggle [data-icon=close]')
    page.tap('#panelToggle')
    assert page.is_hidden('#paramBox') and page.is_visible('#goalCmd')
    page.evaluate("""() => {
        const makeFrame=cameraFrame;
        cameraFrame=(cam,...rest)=>{window.testCam=cam;return makeFrame(cam,...rest);};
    }""")
    session = page.context.new_cdp_session(page)

    def gesture(start, end):
        def touch(action, points):
            fingers = [dict(id=i+1, x=x, y=y) for i, (x, y) in enumerate(points)]
            session.send('Input.dispatchTouchEvent', dict(type=action, touchPoints=fingers))
        touch('touchStart', start)
        for k in range(1, 8):
            touch('touchMove', [(x+(u-x)*k/7, y+(v-y)*k/7)
                                for (x, y), (u, v) in zip(start, end)])
        touch('touchEnd', [])

    page.tap('#fit')
    yaw = page.wait_for_function('window.testCam?.yaw').json_value()
    gesture([(140, 366)], [(212, 420)])
    page.wait_for_function('initial=>testCam.yaw<initial-.2', arg=yaw)
    gesture([(135, 366), (225, 366)], [(87, 355), (258, 355)])
    page.wait_for_function('testCam.zoom>1.5')
    page.tap('#fit')
    page.wait_for_function('testCam.zoom===1')
    bar = page.locator('#progressBar').bounding_box()
    x, y = bar['x'], bar['y'] + bar['height'] / 2
    gesture([(x+10, y)], [(x+bar['width']*.44, y)])
    page.wait_for_function('previewCurrentTick>0 && !isDraggingProgress')
    assert page.is_visible('#exportBtn') and page.is_enabled('#exportBtn')
    page.tap('#prefs')
    page.select_option('#themeSelect', 'light')
    page.tap('#preferences [data-close]')
    assert page.locator('html').get_attribute('data-theme') == 'light'
    with page.expect_download() as capture:
        page.tap('#snapshot')
    snapshot = capture.value.path().read_bytes()
    assert snapshot.startswith(b'\x89PNG') and len(snapshot) > 20000
    # A closed settings drawer must never hide a lossy circuit layout.
    drop(page, 'dense.mid', fixture(45, spacing=0))
    page.wait_for_selector('#layoutWarning')
    assert '23' in page.inner_text('#layoutWarning') and page.is_hidden('#paramBox')
    assert page.evaluate('buildCurrentRedstoneLayout().stats.dropped===23')
    page.tap('#layoutWarning')
    assert page.is_visible('#exportCaution') and page.is_visible('#fixLayout')
    page.tap('#fixLayout')
    assert page.input_value('#rsStyle') == 'nbs' and page.is_hidden('#layoutWarning')
    assert page.is_hidden('#paramBox') and page.is_visible('#scene')
    assert page.evaluate('buildCurrentRedstoneLayout().stats.dropped===0')
    assert not errors, errors
    page.close()
    print(filename, 'touch passed', '(Canvas 2D)' if fallback else '(automatic renderer)')


def run(browser, filename):
    errors = []
    page = browser.new_page(locale='zh-CN', viewport={'width': 1280, 'height': 800})
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('dialog', lambda d: d.accept())
    page.route('https://**/*', lambda r: r.abort())
    page.add_init_script('''const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(name,...args){
            if(this.id==='scene')window.sceneInitialized=true;
            return get.call(this,name,...args);
        };''')
    url = (ROOT / filename).resolve().as_uri()
    page.goto(url)
    page.wait_for_selector('#loadingOverlay', state='hidden')
    assert page.is_visible('#viewEmpty') and page.is_hidden('#cameraTools')
    assert page.is_hidden('#paramBox') and page.is_hidden('.transport')
    assert page.is_hidden('#exportBtn') and page.is_hidden('#resultBar')
    assert page.is_checked('#goalCmd') and not page.evaluate('window.sceneInitialized')
    check_announcements(page, url)
    assert page.is_visible('#homeNews') and not page.is_checked('#gridToggle')
    page.click('#goalRs')
    page.click('#generate')
    page.wait_for_function("!!document.getElementById('blockCount').textContent")
    assert page.is_disabled('#exportBtn') and page.is_disabled('#playBtn')
    assert page.evaluate("document.elementFromPoint(820,400).id") == 'scene'
    assert page.evaluate("new Set([...document.querySelectorAll('[id]')].map(e=>e.id)).size===document.querySelectorAll('[id]').length")
    check_model(page)
    check_textures(page)
    assert page.is_hidden('#viewEmpty') and page.is_enabled('#snapshot')
    page.click('#exitSample')
    assert page.is_visible('#homeNews') and page.is_hidden('#resultBar')
    page.click('#goalCmd')
    drop(page, 'probe.mid', fixture())
    page.wait_for_function("currentNotes.length===36")
    drop(page, 'broken.mid', b'not midi')
    page.wait_for_selector('.toast.t-error')
    assert page.evaluate("originalFileName==='probe' && currentNotes.length===36")
    page.evaluate("document.getElementById('toastStack').replaceChildren()")
    check_commands(page)
    check_chunks(page)
    page.click('#goalRs')
    check_controls(page)
    page.click('#displayMenu summary')
    page.fill('#explode', '2')
    page.keyboard.press('Escape')
    check_seek(page)
    page.select_option('#rsRowLen', '32')
    page.wait_for_function("document.getElementById('dimensions').textContent===buildCurrentRedstoneLayout().size.join(' × ')")
    full = page.locator('#blockCount').text_content()
    page.click('#displayMenu summary')
    page.fill('#explode', '0')
    page.uncheck('#showSupports')
    assert full != page.locator('#blockCount').text_content()
    page.check('#showSupports')
    page.select_option('#sliceLayer', '1')
    assert full != page.locator('#blockCount').text_content()
    page.select_option('#sliceLayer', 'all')
    page.keyboard.press('Escape')
    page.select_option('#camera', 'perspective')
    page.mouse.move(710, 380)
    page.mouse.down()
    page.mouse.move(830, 410, steps=6)
    page.mouse.up()
    page.click('#displayMenu summary')
    page.click('#zoomIn')
    page.keyboard.press('Escape')
    page.click('#fit')
    page.select_option('#camera', 'top')
    page.click('#displayMenu summary')
    page.check('#follow')
    page.keyboard.press('Escape')
    page.click('#playBtn')
    page.wait_for_function("isPlaying && previewCurrentTick>0")
    page.click('#tabNotes')
    assert page.locator('#waterfallCanvas').is_visible()
    page.click('#stopBtn')
    page.click('#tab3d')
    page.click('#fit')
    assert not page.is_checked('#follow')
    assert page.evaluate("previewCurrentTick===0 && !isPlaying")
    page.select_option('#rsStyle', 'nbs')
    assert page.locator('#rsNotesPerRowWrap').is_visible() and page.is_hidden('#rsRowLenWrap')
    page.select_option('#rsNotesPerRow', '8')
    download(page, '.mcstructure')
    page.click('#goalCmd')
    page.fill('#scoreboardName', 'probeTick')
    page.locator('#scoreboardName').blur()
    assert page.is_visible('#scene') and page.is_hidden('#outputBox')
    page.click('#tabCode')
    assert 'probeTick' in page.inner_text('#cycleCmd')
    assert page.is_hidden('#scene') and page.is_visible('#outputBox')
    page.select_option('#structureFormat', 'world')
    assert page.inner_text('#dimensions').startswith('16 ×')
    download(page, '.mcworld')
    page.select_option('#targetPlatform', 'java')
    assert page.locator('#structureFormat [value=world]').is_disabled()
    assert page.input_value('#structureFormat') == 'structure'
    assert page.inner_text('#dimensions').startswith('8 ×')
    download(page, '.nbt')
    download(page, '.png', '#snapshot')
    # Simulate a chain taller than the world limit without needing a large score.
    page.evaluate('window.testChain=lastChainCmds;lastChainCmds=Array(420).fill(testChain[0])')
    page.select_option('#cmdLayout', 'vertical')
    assert page.is_visible('#blockLayoutHint') and page.is_visible('#fixLayout')
    page.click('#panelToggle')
    assert page.is_visible('#layoutWarning')
    page.click('#layoutWarning')
    page.click('#fixLayout')
    assert page.input_value('#cmdLayout') == 'default' and page.is_hidden('#blockLayoutHint')
    page.evaluate('lastChainCmds=testChain;updateRenderAndRestoreState()')
    page.select_option('#structureFormat', 'text')
    assert page.is_visible('#outputBox') and page.is_hidden('#tab3d') and page.is_hidden('#cmdLayout')
    text = download(page, '.txt').decode('utf-8')
    assert 'probeTick' in text and 'playsound' in text
    page.select_option('#octaveShift', '3')
    assert page.evaluate('previewNotes.every(n=>n.key<=JAVA_KEY_MAX)')
    page.click('#goalMedia')
    assert page.is_hidden('#gameOptions') and page.is_hidden('#views')
    assert page.is_visible('#waterfallWrapper') and page.is_visible('#asWav')
    assert page.evaluate('previewNotes===currentNotes && cachedOctaveShift===3 && !lastChainCmds.length')
    page.select_option('#octaveShift', '0')
    page.click('input[name=soundMode][value=harp]')
    assert page.inner_text('#wfLegend').strip() == 'harp'
    assert '1 种乐器' in page.inner_text('#rollStats')
    assert page.evaluate("getInstrumentColor(1)===getInstrumentColor(0) && getSoundFileName(2,true)==='bd'")
    page.click('input[name=soundMode][value=multi]')
    assert page.locator('#wfLegend .legend-item').count() > 1
    for ext in ['wav', 'cbnd', 'nbs']:
        page.click('#as'+ext.capitalize())
        assert '.'+ext in page.inner_text('#exportBtn')
        assert page.is_visible('#wavSampleRate') == (ext == 'wav')
        assert page.is_visible('#octaveShift') == (ext != 'cbnd')
        if ext == 'wav':
            page.fill('#wavSampleRate', '12000')
        data = download(page, '.' + ext)
        if ext == 'wav':
            # Delay loading the samples and change settings while the export is in progress.
            page.evaluate("""() => {
                const preload = preloadAllSamples;
                preloadAllSamples = () => new Promise(resolve => {
                    window.resumeExport = () => {preloadAllSamples = preload; resolve(preload());};
                });
            }""")
            with page.expect_download() as capture:
                page.click('#exportBtn')
                page.fill('#wavSampleRate', '24000')
                page.click('#asNbs')
                page.click('input[name=soundMode][value=harp]')
                page.evaluate('resumeExport()')
            assert capture.value.path().read_bytes() == data
            assert '.nbs' in page.inner_text('#exportBtn') and page.is_enabled('#exportBtn')
            page.click('input[name=soundMode][value=multi]')
        if ext in ('cbnd', 'nbs'):
            drop(page, 'reimport.'+ext, data)
            page.wait_for_function("ext=>currentFileType===ext && currentNotes.length===36", arg=ext)
            assert page.is_hidden('#enableSnap')
    page.click('#goalCmd')
    assert page.input_value('#structureFormat') == 'text'
    assert page.is_visible('#exportBtn svg')
    for language in ('en', 'zh-TW', 'ja', 'zh-CN'):
        page.click('#prefs')
        page.select_option('#langSelect', language)
        page.keyboard.press('Escape')
        assert page.locator('html').get_attribute('lang') == language
        assert page.evaluate("""() => [...document.querySelectorAll('*')].every(e=>
            [...e.attributes].every(a=>!a.name.startsWith('data-i18n') || a.value in i18nDict()[LANG]))""")
    for width, height in [(320, 568), (390, 844), (768, 1024), (900, 600), (1366, 768)]:
        page.set_viewport_size({'width': width, 'height': height})
        assert page.evaluate("""() => [...document.querySelectorAll('.studio,.workspace,#resultBar,.transport,.inspector,.topbar')].every(e=>e.scrollWidth<=e.clientWidth+1)"""), width
    check_library(page)
    assert not errors, errors
    page.close()
    print(filename, 'passed')


if __name__ == '__main__':
    with sync_playwright() as driver:
        installed = Path(driver.chromium.executable_path).is_file()
        browser = driver.chromium.launch(channel=None if installed else 'chrome')
        try:
            for file in sys.argv[1:] or ('dev.html', 'index.html'):
                run(browser, file)
                check_online_textures(browser, file)
                check_touch(browser, file, fallback=False)
                check_touch(browser, file, fallback=True)
        finally:
            browser.close()
