'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const library = require('../src/library-client.js');

const base = 'https://library.invalid';
const item = { id: 42, name: '脉冲', sec: 2, group: 1, tempo: 20, loop: true, downloads: 5,
    sourceType: 1, licenseType: 2, source: '测试', geo: '本地' };
const page = { ok: true, items: [item], total: 12, totalPages: 3 };
const json = (body, etag) => Response.json(body, etag ? { headers: { ETag: etag } } : {});
const offline = () => { throw new TypeError('offline'); };
const noChange = () => new Response(null, { status: 304 });
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

function fixture(respond, options = {}, lib = library) {
    const calls = [];
    const client = lib.createClient({ baseUrl: base + '///', ...options, fetch(url, init) {
        const call = { url, init, path: url.slice(base.length) };
        calls.push(call);
        return respond(call, calls.length);
    } });
    return { client, calls };
}
function memoryStorage() {
    const map = new Map();
    return { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) };
}

test('不依赖 DOM，健康检查允许空库，列表、搜索和排序按协议编码', async () => {
    const { client, calls } = fixture(({ path }) => {
        if (path === '/api/health') return json({ ok: true, count: 0 });
        if (path.startsWith('/api/search?')) return json({ ok: true, items: [], total: 0, totalPages: 0 });
        return json(page);
    });
    assert.deepEqual(await client.health(), { count: 0 });
    const result = await client.page({ page: 2, size: 5 });
    assert.deepEqual(result, { total: 12, totalPages: 3, items: [{
        id: 42, name: '脉冲', type: 'cbnd', durationSec: 2, instrumentGroups: 1, tempo: 20,
        supportsLoop: true, downloads: 5, sourceType: 1, licenseType: 2, source: '测试', geo: '本地'
    }] });
    assert.deepEqual(await client.page({ query: ' #42 +&测试 ', sort: 'downloads', order: 'asc' }),
        { total: 0, totalPages: 1, items: [] });
    await client.page({ query: '  ' });
    assert.deepEqual(calls.map(c => c.path), [
        '/api/health', '/api/songs?page=2&size=5&sort=time&order=desc',
        '/api/search?q=%2342%20%2B%26%E6%B5%8B%E8%AF%95&page=1&size=12&sort=downloads&order=asc',
        '/api/songs?page=1&size=12&sort=time&order=desc'
    ]);
    assert.ok(calls.every(c => c.url.startsWith(base + '/api/') && c.init.cache === 'no-store'));
    await assert.rejects(client.page({ sort: 'other' }), { code: 'BAD_SORT' });
    await assert.rejects(client.page({ page: 0 }), { code: 'BAD_PAGE' });
    assert.equal(calls.length, 4);
});

test('推荐兼容 data/items 两种响应，详情与下载编码路径，公告按条目数分页', async () => {
    const data = { subtitle: '说明', total: 8, items: [{ title: '信息', items: [{ html: '内容' }] }] };
    const { client, calls } = fixture((_, n) => [
        json({ ok: true, data: [item] }), json(page),
        json({ ok: true, data: { name: '详情' } }), new Response(Uint8Array.of(1, 2, 3)),
        json({ ok: true, data })
    ][n - 1]);
    assert.deepEqual(await client.random(), await client.random(3));
    assert.equal((await client.detail('a/b +')).id, 'a/b +');
    assert.deepEqual(new Uint8Array(await client.download('a/b +')), Uint8Array.of(1, 2, 3));
    assert.deepEqual(await client.announcements({ offset: 5 }), data);
    assert.deepEqual(calls.map(c => c.path), [
        '/api/random?count=5', '/api/random?count=3', '/api/song/a%2Fb%20%2B',
        '/api/download/a%2Fb%20%2B', '/api/announcements?limit=5&offset=5'
    ]);
});

test('404、500、业务错误保留状态和结构化明细，不写入分页缓存', async () => {
    const detail = { retryAfterMs: 550 };
    const { client, calls } = fixture((_, n) => {
        if (n === 1) return Response.json({ error: { code: 'SONG_NOT_FOUND', message: 'gone' } }, { status: 404 });
        if (n === 2) return new Response('not JSON', { status: 500 });
        if (n === 3) return json({ ok: false, error: { code: 'RATE_LIMITED', detail } }, '"bad"');
        return json(page);
    });
    await assert.rejects(client.download(1), { kind: 'http', status: 404, code: 'SONG_NOT_FOUND', serverMessage: 'gone' });
    await assert.rejects(client.page(), { kind: 'http', status: 500 });
    await assert.rejects(client.page(), { kind: 'api', status: 200, code: 'RATE_LIMITED', detail });
    await client.page({}, { onCached: assert.fail });
    assert.equal(calls[3].init.headers, undefined);
});

test('非法 JSON、异常响应结构、损坏的条目和空文件不会冒充成功', async () => {
    for (const [method, args, response] of [
        ['page', [], new Response('<html>')],
        ['page', [], json({ ok: true, items: 'bad' })],
        ['page', [], json({ ...page, totalPages: -2 })],
        ['page', [], json({ ...page, items: [null] })],
        ['page', [], json({ ...page, items: [{ name: 'no id' }] })],
        ['detail', [42], json({ ok: true })],
        ['health', [], json({ ok: true, count: '3' })],
        ['random', [], json({ ok: true, data: {} })],
        ['announcements', [], json({ ok: true, data: { items: [{}] } })],
        ['quota', [], json({ ok: true, data: [] })],
        ['download', [42], new Response(null)]
    ]) {
        const { client } = fixture(() => response);
        await assert.rejects(client[method](...args), { kind: 'invalid' });
    }
});

test('超时覆盖请求、JSON 和二进制正文，超时后可重新请求', async () => {
    for (const [method, args, response] of [
        ['health', [], new Promise(() => {})],
        ['page', [], { ok: true, json: () => new Promise(() => {}) }],
        ['download', [1], { ok: true, arrayBuffer: () => new Promise(() => {}) }]
    ]) {
        const { client, calls } = fixture((_, n) => n === 1 ? response : json(page),
            { timeouts: { health: 10, request: 10, download: 10 } });
        await assert.rejects(client[method](...args), { kind: 'timeout' });
        assert.equal(calls[0].init.signal.aborted, true);
        assert.equal((await client.page()).items.length, 1);
    }
});

test('同一 GET 共享请求，独立取消，最后一个订阅者离开后中止传输', async () => {
    const slow = deferred();
    const { client, calls } = fixture(() => slow.promise);
    const a = new AbortController(), b = new AbortController();
    const first = client.page({}, { signal: a.signal });
    const second = client.page({}, { signal: b.signal });
    assert.equal(calls.length, 1);
    a.abort();
    await assert.rejects(first, { kind: 'cancelled' });
    assert.equal(calls[0].init.signal.aborted, false);
    slow.resolve(json(page));
    assert.equal((await second).total, 12);
    const c = new AbortController();
    const next = client.health({ signal: c.signal });
    c.abort();
    await assert.rejects(next, { kind: 'cancelled' });
    assert.equal(calls[1].init.signal.aborted, true);
    await assert.rejects(client.health({ signal: c.signal }), { kind: 'cancelled' });
    assert.equal(calls.length, 2);
});

test('连续相同查询共用传输，慢请求无法覆盖新排序或新搜索词', async () => {
    const latest = library.createLatest();
    const slow = deferred();
    const { client, calls } = fixture((_, n) => n === 1 ? slow.promise : json(page));
    const run = params => latest.run(signal => client.page(params, { signal }));
    const first = assert.rejects(run({ query: 'old' }), { kind: 'cancelled' });
    const second = assert.rejects(run({ query: 'old' }), { kind: 'cancelled' });
    assert.equal(calls.length, 1);
    const third = assert.rejects(run({ query: 'old', sort: 'id' }), { kind: 'cancelled' });
    const last = await run({ query: 'new', sort: 'id' });
    slow.resolve(json({ ...page, total: 500 }));
    await Promise.all([first, second, third]);
    assert.equal(last.total, 12);
    assert.equal(calls.length, 3);
    assert.ok(calls[0].init.signal.aborted);
    await client.page({ query: 'old' }, { onCached: assert.fail });
});

test('无 AbortController 时仍有超时和过期响应保护', async () => {
    const source = readFileSync(require.resolve('../src/library-client.js'), 'utf8');
    const lib = runInNewContext(source + '\nCBNoteLibrary', { setTimeout, clearTimeout });
    const latest = lib.createLatest();
    const slow = deferred();
    const old = latest.run(() => slow.promise);
    assert.equal(await latest.run(() => Promise.resolve(2)), 2);
    slow.resolve(1);
    await assert.rejects(old, { kind: 'cancelled' });
    const { client } = fixture(() => new Promise(() => {}), { timeouts: { health: 10 } }, lib);
    await assert.rejects(client.health(), { kind: 'timeout' });
});

test('内存首屏立即回显，指纹未变复用，更新后覆盖，断网仅回退相同查询', async () => {
    const { client, calls } = fixture((_, n) => {
        if (n === 1) return json({ ...page, sha256: 'v+1' });
        if (n === 2) return json({ ok: true, unchanged: true });
        if (n === 3) return json({ ...page, total: 10, sha256: 'v2' });
        if (n < 10) return offline();
        return json({ ...page, total: 9 });
    });
    const first = await client.page();
    let painted;
    const work = client.page({}, { onCached: value => { painted = value; } });
    assert.equal(painted, first);
    assert.equal(await work, first);
    assert.match(calls[1].path, /&sha256=v%2B1$/);
    assert.equal((await client.page()).total, 10);
    const stale = await client.page();
    assert.equal(stale.stale, true);
    assert.equal(stale.total, 10);
    assert.match(calls[3].path, /&sha256=v2$/);
    for (const params of [{ page: 2 }, { size: 5 }, { query: 'a' }, { order: 'asc' }, { sort: 'id' }]) {
        await assert.rejects(client.page(params, { onCached: assert.fail }), { kind: 'network' });
    }
    assert.equal((await client.page()).total, 9);
});

test('ETag 跨实例命中、304 无正文时只重取一次，缓存按服务地址隔离', async () => {
    const storage = memoryStorage();
    await fixture(() => json(page, '"v1"'), { storage }).client.page();
    const { client, calls } = fixture(() => noChange(), { storage });
    assert.equal((await client.page()).total, 12);
    assert.equal(calls[0].init.headers['If-None-Match'], '"v1"');
    const other = fixture((_, n) => n === 1 ? noChange() : json(page),
        { storage, baseUrl: 'https://another.invalid' });
    await other.client.page({}, { onCached: assert.fail });
    assert.equal(other.calls.length, 2);
    assert.ok(other.calls.every(c => !c.init.headers));
    const broken = fixture(noChange);
    await assert.rejects(broken.client.page(), { kind: 'invalid' });
    assert.equal(broken.calls.length, 2);
});

test('缓存禁用或损坏仍可请求。只保存校验过的成功响应，限制内存容量', async () => {
    for (const getItem of [offline, () => '{', () => 'null', () => '[]']) {
        const { client } = fixture(() => json(page, '"v"'), { storage: { getItem, setItem: offline } });
        assert.equal((await client.page()).total, 12);
    }
    const storage = memoryStorage();
    const { client } = fixture((_, n) => n === 1 ? json({ ok: true, items: [{}] }, '"bad"') : json(page), { storage });
    await assert.rejects(client.page(), { kind: 'invalid' });
    await client.page({}, { onCached: assert.fail });
    for (let i = 0; i < 30; i++) await client.page({ query: String(i) });
    await client.page({}, { onCached: assert.fail });
});

const upload = { bytes: Uint8Array.of(20, 0, 0, 1), name: '测试 +&', sourceType: 1, licenseType: 2 };
const digest = createHash('sha256').update(upload.bytes).digest('hex');

test('投稿来源和许可必选，默认 2 和 4 必填，1 和 3 选填，支持服务端下发规则', async () => {
    const rights = { sourceMaxLen: 2, sourceRequiredFor: [1] };
    const { client, calls } = fixture(() => json({ ok: true, data: { rights } }));
    const quota = await client.quota();
    assert.deepEqual(quota.rights, rights);
    assert.equal(calls[0].path, '/api/upload/quota');
    for (const [fields, code] of [
        [{ sourceType: '' }, 'MISSING_SOURCE_TYPE'], [{ sourceType: 5 }, 'INVALID_SOURCE_TYPE'],
        [{ licenseType: '' }, 'MISSING_LICENSE_TYPE'], [{ licenseType: '01' }, 'INVALID_LICENSE_TYPE'],
        [{ sourceType: 2, source: '  ' }, 'MISSING_SOURCE'], [{ sourceType: 4 }, 'MISSING_SOURCE'],
        [{ source: '中'.repeat(201) }, 'SOURCE_TOO_LONG'],
        [{ bytes: new Uint8Array(512 * 1024 + 1) }, 'PAYLOAD_TOO_LARGE']
    ]) {
        await assert.rejects(client.submit({ ...upload, ...fields }), { kind: 'validation', code });
    }
    assert.equal(calls.length, 1);
    for (const st of [1, 3]) {
        assert.equal(library.validateRights({ sourceType: st, licenseType: 8 }).source, '');
    }
    assert.throws(() => library.validateRights(upload, rights), { code: 'MISSING_SOURCE' });
    assert.equal(library.validateRights({ ...upload, source: ' 甲🌱 ' }, rights).source, '甲🌱');
    assert.throws(() => library.validateRights({ ...upload, source: '甲🌱乙' }, rights), { code: 'SOURCE_TOO_LONG' });
});

test('预检在库和待审重复都阻止 POST，摘要对应实际字节', async () => {
    for (const where of ['library', 'review']) {
        const { client, calls } = fixture(() => json({ ok: true, exists: true, where }));
        const result = await client.submit(upload, { onUploading: assert.fail });
        assert.equal(result.duplicate, true);
        assert.equal(result.where, where);
        assert.deepEqual(calls.map(c => c.path), ['/api/upload/check?sha256=' + digest]);
        assert.equal(calls[0].init.body, undefined);
    }
});

test('POST 使用原始二进制和编码后的参数，保留审核编号、配额和立即发布状态', async () => {
    const quota = { remaining: 1, maxPerHour: 3 };
    for (const source of ['', ' 原作 &+ ']) {
        const { client, calls } = fixture((_, n) => n === 1 ? json({ ok: true, exists: false })
            : json({ ok: true, id: 8, status: source ? 'pending' : 'published', quota }));
        const result = await client.submit({ ...upload, source });
        assert.equal(result.pending, !!source);
        assert.equal(result.id, 8);
        assert.deepEqual(result.quota, quota);
        assert.equal(calls.length, 2);
        const { path, init } = calls[1];
        assert.equal(path, '/api/upload?name=' + encodeURIComponent(upload.name + '.cbnd')
            + '&sourceType=1&licenseType=2' + (source ? '&source=' + encodeURIComponent(source.trim()) : ''));
        assert.equal(init.method, 'POST');
        assert.deepEqual(init.body, upload.bytes);
        assert.equal(init.headers['Content-Type'], 'application/octet-stream');
        assert.equal(init.headers['X-Content-Sha256'], digest);
    }
});

test('预检不可用时沿用原版尽力提交策略，第三方错误和超时均不重试 POST', async () => {
    for (const [kind, response] of [['http', new Response(null, { status: 500 })], ['timeout', new Promise(() => {})]]) {
        const { client, calls } = fixture((_, n) => n === 1 ? offline() : response, { timeouts: { upload: 10 } });
        await assert.rejects(client.submit(upload), { kind });
        assert.equal(calls.length, 2);
        assert.equal(calls[1].init.method, 'POST');
        assert.equal(calls[1].init.headers['X-Content-Sha256'], undefined);
    }
});

test('重复点击不产生重复投稿，取消预检不能降级成 POST', async () => {
    const checking = deferred();
    const { client, calls } = fixture(() => {
        checking.resolve();
        return new Promise(() => {});
    });
    const ctrl = new AbortController();
    const first = client.submit(upload, { signal: ctrl.signal });
    await checking.promise;
    await assert.rejects(client.submit(upload), { code: 'UPLOAD_IN_PROGRESS' });
    ctrl.abort();
    await assert.rejects(first, { kind: 'cancelled' });
    assert.equal(calls.length, 1);
});

test('预检即使通过 HTTP 错误报告重复，也不会继续 POST', async () => {
    for (const error of [{ code: 'DUPLICATE_IN_REVIEW' }, { message: 'DUPLICATE_IN_LIBRARY' }]) {
        const { client, calls } = fixture(() => Response.json({ ok: false, error }, { status: 409 }));
        const result = await client.submit(upload);
        assert.equal(result.duplicate, true);
        assert.equal(calls.length, 1);
    }
});

test('列表缩短导致页码失效后，不能再回退到那一页的旧数据', async () => {
    const storage = memoryStorage();
    const { client } = fixture((_, n) => {
        if (n === 1) return json(page, '"old"');
        if (n === 2) return json({ ok: true, total: 1, totalPages: 1, items: [] });
        return offline();
    }, { storage });
    const params = { page: 2 };
    await client.page(params);
    assert.equal((await client.page(params)).totalPages, 1);
    for (const c of [client, fixture(offline, { storage }).client]) {
        await assert.rejects(c.page(params, { onCached: assert.fail }), { kind: 'network' });
    }
});
