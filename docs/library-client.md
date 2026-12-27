# 在线曲库客户端接入指南

直接使用时只需 `index.html`。双击打开，关闭公告即可导入本地 MIDI、NBS、CBND，试听并导出。开发时保留 `dev.html` 与 `src/library-client.js` 的相对路径即可使用曲库。两个页面都不需要本地 HTTP 服务器。

[HTTP 契约](library-api.md) 记录上游 `cdf6e77` 实际使用的接口、参数、响应和待确认项。本页说明新客户端的调用方式和行为变化。

## 职责与入口

| 位置 | 职责 |
| --- | --- |
| [src/library-client.js](../src/library-client.js) 中的 `CBNoteLibrary` | 配置、传输、取消、超时、协议校验、曲目映射、分页缓存、预检和投稿。无 DOM、Toast、语言及指令生成依赖 |
| [dev.html](../dev.html) 中的 `initApiPanel`、`apiRenderPage`、`apiPaintPage` | 注入可用的 sessionStorage，读取页面条件，协调请求，更新原版页面、翻译错误 |
| `beginFileLoad`、`parseMusicBuffer`、`applyMusicFile` | 协调文件选择次序，复用原解析器与渲染入口。解析成功后才替换曲谱和文件身份 |
| `apiOnFileLoaded`、`apiBuildCBNDBytes`、`apiUploadCurrentSong` | 监听导入成功、同步投稿表单、向核心取 CBND、显示重复或审核结果 |
| [tools/inline-library.cjs](../tools/inline-library.cjs) | 把客户端和开发页主脚本一起压缩并写入 `index.html` 原有的脚本位置 |

## 独立调用

普通网页用 `<script src="./src/library-client.js"></script>` 加载，再在后续脚本中访问 `CBNoteLibrary`。Node 可用 CommonJS。下例可从仓库根目录用 Node 运行，所有请求都由本地函数处理。

```js
const { createClient, createLatest } = require('./src/library-client.js')
const client = createClient({
    baseUrl: 'https://library.invalid/',
    fetch: async url => {
        const path = new URL(url).pathname
        if (path === '/api/health') return Response.json({ ok: true, count: 1 })
        if (path === '/api/search') return Response.json({
            ok: true, items: [{ id: 42, name: '测试脉冲', sec: 2 }], total: 1, totalPages: 1
        })
        throw new Error('未配置的模拟请求')
    }
})
const latest = createLatest()
async function search(query) {
    const params = { query, page: 1, size: 5, sort: 'time', order: 'desc' }
    try {
        const result = await latest.run(signal => client.page(params, {
            signal,
            onCached: cached => console.log('缓存', cached.items)
        }))
        console.log(result.stale ? '离线缓存' : '查询结果', result.items)
    } catch (error) {
        if (error.kind !== 'cancelled') throw error
    }
}
search('#42').catch(console.error)
```

`createClient({baseUrl, fetch, storage, timeouts})` 的配置均可省略。默认使用原服务地址和当前环境的 fetch。测试应显式注入替身。`storage` 接收带 `getItem`、`setItem` 的对象，默认仅在内存缓存。时间单位为毫秒，默认 `{health:2500, request:8000, download:32000, quota:16000, upload:30000}`。普通选歌与分享下载均限时 32 秒，计时覆盖响应头及正文。

| 调用 | 返回值或行为 |
| --- | --- |
| `client.health({signal})` | `{count}`，0 表示在线空库，仍可使用投稿和搜索 |
| `client.page(params, {signal, onCached})` | `{items, total, totalPages, stale?}`。按 query 是否为空选择列表或搜索。默认第 1 页、12 条、time 降序 |
| `client.random(5, {signal})` | 曲目数组，兼容 data 和 items |
| `client.detail(id, {signal})` | 曲目对象。分享页面在详情失败时仍会下载 |
| `client.download(id, {signal})` | 非空 ArrayBuffer。文件内容由调用方交给 CBND 解析器 |
| `client.announcements({limit, offset, signal})` | `{subtitle, total, items}`，默认 5 条，从 0 开始 |
| `client.quota({signal})` | 原 data 加规范化后的 `rights`。原版页面在失败时使用 `CBNoteLibrary.DEFAULT_RIGHTS`，下次展示投稿区或提交时可重试 |
| `client.checkUpload(sha256, {signal})` | `{exists, where, message}`。传小写十六进制摘要，无文件正文 |
| `client.submit(fields, {signal, rights, onUploading})` | 返回 `{duplicate:true, exists, where, message}` 或 `{duplicate:false, pending, id, name, quota}`。回调在预检通过或按原版策略跳过预检后、实际 POST 前调用 |

所有 signal 和回调均可省略。`Song` 统一包含 `id, name, type, durationSec, instrumentGroups, tempo, supportsLoop, downloads, geo, sourceType, licenseType, source`。其中 `type` 固定为 `cbnd`。地址由客户端根据 ID 构造，页面无需拼接或反解下载 URL。

### 错误、取消与缓存

- 捕获 `LibraryError` 后按 `kind` 处理。`http` 为 HTTP 非成功，`api` 为 JSON 声明失败，`invalid` 为无法解析或结构不符，`validation` 为本地输入校验，`network` 为传输失败，`timeout` 为超时，`cancelled` 为取消或过期。可选的 `status, code, serverMessage, detail, cause` 保留诊断信息。订阅方按错误类型和协议码选择文案，取消不弹错误。
- 一个客户端内相同 URL 和校验头的并发 GET 共用传输。各调用方可单独取消，最后一个订阅者退出时中止请求。无 AbortController 时仍限制等待时间，`createLatest()` 会丢弃旧操作的结果。每个独立视图使用单独的 latest，关闭视图时调用 `latest.cancel()`。渲染最终结果应放在 `await latest.run(...)` 完成之后。
- 列表键包含服务地址、路径、查询、页码、大小、排序字段和方向。最多保留 30 页内存数据。可用时另存至多 60 个带 ETag 的已验证响应，键为 `cbnd_api_pages_v2:<baseUrl>`。旧版两个 v1 缓存不参与读取。禁用存储或写满时仍可使用内存。
- 命中后先调用 `onCached`，再校验。内存页有指纹时追加 `sha256`，其他情况使用同一 URL 的 ETag。两种 URL 不混用校验头。`unchanged` 或 304 复用数据，缺正文时最多无条件重取一次。网络错误或超时可返回同键的 `stale:true`。HTTP 或协议错误向调用方报告，页面保留上次有效列表。下载、配额、公告、预检和投稿结果不持久化。

### 投稿示例

下面的函数只向模拟服务预检，固定返回审核队列重复。传入的 bytes 为现有编码器产生的 Uint8Array，name 为去扩展名后的名称。

```js
async function simulateDuplicate(bytes) {
    const { createClient, DEFAULT_RIGHTS } = require('./src/library-client.js')
    const local = createClient({
        baseUrl: 'https://library.invalid',
        fetch: async (url, init) => {
            if (init.method === 'POST') throw new Error('该示例不允许上传')
            return Response.json({ ok: true, exists: true, where: 'review' })
        }
    })
    return local.submit({
        name: '测试脉冲', bytes, sourceType: 2, licenseType: 6, source: '本地测试数据'
    }, { rights: DEFAULT_RIGHTS })
}
```

`CBNoteLibrary.validateRights(fields, rules)` 也可用于表单即时校验。客户端为一次提交固定字节副本，限制 512 KiB。同一实例不并行投稿。明确的重复结果、重复错误码和取消均阻止 POST。沿用上游策略，摘要或预检服务不可用时仍可能提交一次，服务端必须检查文件、查重和执行配额。POST 不自动重试，超时后服务端可能已经收件。

## 与本地计算及 Studio UI 对接

1. 本地 `handleFile` 不调用在线客户端。选择本地文件、在线曲目或分享链接时创建新的加载标识。下载或解析失败不会提前停止当前试听、替换分享 ID、清空文件框或写入分享参数。成功时 `applyMusicFile` 发出 `cbnote:file-loaded`，事件的 `detail` 是 `{origin, name, id}`。来源为 `local` 或 `online`，本地 id 为空字符串。投稿区只监听成功事件，换曲后重置来源、许可、名称和旧的投稿结果。
2. 保留 `apiBuildCBNDBytes()` 的同步无参入口和 Uint8Array 返回值。基岩版读取 `lastChainCmds`，Java 版调用 `generateChainCmdsForPlatform('bedrock')`。速度由 `previewTimePerTick` 换算，循环来自 `currentLoop`。给 `exportToCBND(cmds, tempo, currentLoop)` 的指令逐项浅拷贝，以隔离基线编码器对 key 的写入。该适配器没有修改核心编码器或普通下载路径。将来核心分支提供只读编码入口时只需调整此处。
3. Studio 可以直接复用 `createClient`、`createLatest` 和 `validateRights`。每个视图保存自己的查询快照与可取消操作，列表组件只接收数据和事件。文件导入由宿主负责，解析通过后再发布成功通知。分享 ID、参数回填、自动试听、公告 HTML 展示及错误翻译属于界面层。投稿时传入编码结果，客户端无需读取当前平台和编辑状态。
4. 如果合入其他页面改动，以合并后的开发脚本为准重新生成发布页脚本。原版页面与 Studio 可分别使用自己的展示层，无需引入新后端。对同一份压缩的 `index.html` 应先核对 HTML、CSS 和主脚本的版本，避免手工拼接压缩变量名。

## 构建和验证

在仓库根目录运行。Node 单元测试只使用内置模块。本次环境为 Node 23.11、Chrome 159，测试使用单音脉冲。浏览器测试需要已安装的 Chrome 和 Playwright Core，发布脚本需要 Terser。这些仅为开发工具，发布页没有包管理器或网络依赖。

```sh
node --test tests/library-client.test.cjs
```

以下命令把开发工具安装到独立目录，不改项目依赖清单。命令使用 macOS 或 Linux shell。

```sh
npm install --prefix .library-tools --no-save --no-package-lock --ignore-scripts terser@5.51.4 playwright-core@1.64.1
export NODE_PATH="$PWD/.library-tools/node_modules"
node tools/inline-library.cjs --check
node --test tests/library-client.test.cjs tests/library-browser.test.cjs
```

编辑客户端或开发页主脚本后运行 `node tools/inline-library.cjs`，然后重跑上述检查。脚本只更新原有 `index.html` 末尾的内联脚本，保留上游已压缩的页面结构、样式、元数据和署名。若同时修改 HTML 或 CSS，需另行同步相应的发布页内容。

[单元测试](../tests/library-client.test.cjs) 通过注入 fetch 覆盖路径、字段、并发、取消、响应体超时、离线缓存、错误和投稿。[浏览器测试](../tests/library-browser.test.cjs) 通过离线上下文拦截全部 HTTP(S)，模拟服务响应、延迟和故障。仅在工作区临时目录复制发布页和保存下载，完成后清理。可用环境变量 `CHROME_CHANNEL` 选择其他已安装的 Chromium 通道。

本次验证中 Chrome 159 通过全部页面测试。另行用无头 Edge 159 验证时，独立客户端可运行，整页在初始化 Canvas 时超时。上游基线和仅调用 `setTransform()` 的空白 Canvas 也能复现。此结果只描述本机测试环境，尚不能确认 Edge 整页兼容性。

## 替换服务端时的验收顺序

- **先读接口。** 依照 [HTTP 契约](library-api.md) 实现 health、songs、search、random、song、download 和 announcements。可用 Go 标准库的 HTTP 路由和测试服务器加载本地夹具。排序用稳定的次级键，覆盖空页、末页、越界、非 ASCII 搜索、精确 ID、详情缺失和二进制下载。先核对真实服务可选字段，再确定严格程度。
- **再校验缓存。** 明确完整 URL 的 ETag、304 和分页指纹规则。核实生产站点和本地文件来源的跨域策略，验证 `If-None-Match`、`Content-Type`、`X-Content-Sha256` 的预检与 `ETag` 的可见性。公告原样支持富文本，服务端应限制可提交的 HTML，界面端也需按信任来源决定允许的标记。
- **最后启用写接口。** 先验证 quota 和 upload/check，再用本地夹具验证 upload。服务端重新计算摘要并原子检查已发布库和审核队列，约束字节长度、文件格式、来源、许可与配额，明确重复、剩余额度、重置时区和审核编号的返回方式。禁止把客户端预检作为唯一校验。
- **上线前另行确认。** 以上为接口建议。本分支没有 Go 运行时依赖，未启动或部署替代服务，也未切换现有线上地址。模拟测试无法确认线上 CORS 设置、服务端配额执行和审核行为。
