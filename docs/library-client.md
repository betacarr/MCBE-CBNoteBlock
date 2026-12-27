# 在线曲库客户端接入指南

直接使用时只需 `index.html`。双击打开，关闭公告即可导入本地 MIDI、NBS、CBND，试听并导出。开发时保留 `dev.html` 与 `src/library-client.js` 的相对路径即可使用曲库。两个页面都不需要本地 HTTP 服务器。

[HTTP 契约](library-api.md) 记录上游 `cdf6e77` 实际使用的接口、参数、响应和待确认项。本页说明新客户端的调用方式和行为变化。

## 职责与入口

| 位置 | 职责 |
| --- | --- |
| [src/library-client.js](../src/library-client.js) 中的 `CBNoteLibrary` | 配置、传输、取消、超时、协议校验、曲目映射、分页缓存、预检和投稿。无 DOM、Toast、语言及指令生成依赖 |
| [dev.html](../dev.html) 中的 `initApiPanel`、`apiRenderPage`、`apiPaintPage`、`apiRefreshPageLabels` | 注入可用的 sessionStorage，读取页面条件，协调请求，更新原版页面、翻译错误 |
| `beginFileLoad`、`parseMusicBuffer`、`applyMusicFile` | 协调文件选择次序，复用原解析器与渲染入口。解析、指令生成和预览准备全部成功后才切换文件身份 |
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

### 错误、取消与过期结果

- 捕获 `LibraryError` 后按 `kind` 处理。`http` 为 HTTP 非成功，`api` 为 JSON 声明失败，`invalid` 为无法解析或结构不符，`validation` 为本地输入校验，`network` 为传输失败，`timeout` 为超时，`cancelled` 为取消或过期。可选的 `status, code, serverMessage, detail, cause` 保留诊断信息。订阅方按错误类型和协议码选择文案。已过期的结果静默丢弃。当前稿件预检中止时提示用户并保留草稿。
- `fetch`、`response.json()` 或 `response.arrayBuffer()` 抛出名为 `AbortError` 的异常时，返回 `kind: 'cancelled'`。原始异常保存在 `cause`，收到响应头后还保留 `status`。判断依据是异常名称，普通网络错误消息中的文字不影响分类。超时先于底层中止生效，仍按 `timeout` 处理。
- 同一客户端中，URL 和校验头都相同的并发 GET 共用一次传输。订阅者独立取消，最后一个订阅者离开时立即移除这次传输并中止请求。关闭后立即重开可以重新请求。超时覆盖正文读取，取消不会触发离线回退。
- 每个视图持有自己的 `createLatest()`。在新输入开始防抖、关闭弹窗或卸载时调用 `latest.cancel()`。在 `await latest.run(...)` 成功后提交最终结果，忽略 `cancelled`。没有 AbortController 时仍有超时与视图层的过期结果保护。
- 同一实例或同一脚本中共用同一个 storage 对象的实例，会按发起顺序跟踪在途分页。较新的有效结果确认同页或改变页数时，冲突的迟到请求按 `cancelled` 处理。正常并行读取不同页不会互相取消。不同 API 地址和查询条件独立。

### 分页快照与重新验证

1. 列表与搜索以服务地址、路径、关键词、页码、大小、排序字段和方向分键。内存最多 30 页，注入可用的 `sessionStorage` 后另存最多 60 页，键为 `cbnd_api_pages_v2:<baseUrl>`。沿用 `[普通路径, {body, etag}]` 的数组，兼容旧的有效 v2 记录，`etag` 允许为空或缺省。v1 的两个独立缓存不参与读取。下载、公告、配额、预检和投稿结果不持久化。
2. 一次 `page()` 如命中，会同步调用一次 `onCached`，随后进行网络校验。内存页有指纹时追加 `sha256`，不发普通 URL 的校验头。仅从会话恢复时先请求普通 URL，只在快照有该 URL 自己的 ETag 时发送 `If-None-Match`。具体报文见[分页校验边界](library-api.md#当前客户端的分页校验边界)。
3. 协议校验成功后保存最新正文，包括没有 ETag 的完整页。指纹请求返回新版时替换快照并清掉旧的普通 URL 校验器，舍弃指纹 URL 的 ETag。304 或 `unchanged:true` 复用原对象，缺快照时无条件重取一次。重复的相同正文和校验器、共享 GET、未修改响应及离线回退都不会重复写入。
4. 网络中断或超时且命中时返回同页数据和 `stale:true`，无快照时抛出对应错误。HTTP、业务或协议错误直接上报，保留最近有效页。恢复后再次调用 `page()` 重新验证，正常结果不带 stale。存储受限或写满时退回内存，损坏的记录跳过。会话结束或存储被清理后不能保证离线回显。
5. 服务端明确给出总页数时，同一查询、分页大小和排序下超出新范围的页同时从内存和会话中淘汰。缺省页数时沿用页面显示的默认值，不据此清理其他页。迟到的越界页不会再次写入。UI 收到存在有效末页的越界空响应时再请求末页。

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

`submit()` 接收标题，自行追加一次 `.cbnd`。原版页面的 `apiUploadTitle()` 直接复用导入时的默认标题，空标题优先回退到同一名称。比如 `A.mix.mid` 的默认标题为 `A.mix`，下载名和 POST 参数均为 `A.mix.cbnd`。手动改名时仅去掉末尾一个 `.mid`、`.midi`、`.nbs` 或 `.cbnd`，忽略大小写，保留 `.mix`、`.live` 等标题内容。

预检沿用 `exists:true` 和嵌套错误码，额外兼容顶层 `code` 与字符串 `error`。这些额外格式仅通过[本地模拟验证](library-api.md#当前客户端的预检分支)。Studio 接入可按以下结果处理。

| 情况 | 客户端结果与界面处理 |
| --- | --- |
| 确认重复 | `checkUpload()` 返回 `exists:true`，`submit()` 返回 `duplicate:true`，按 `where` 区分审核中和已入库 |
| 服务端明确取消预检 | 两个方法都抛出 `LibraryError`，`kind === 'cancelled'` 且 `code === 'CLIENT_ABORTED'`。保留 HTTP 状态及原始 `cause`，显示文件尚未发送，允许手动重试 |
| 原生中止 | 摘要操作、预检请求或预检正文读取抛出 `AbortError` 时，`submit()` 抛出 `kind === 'cancelled'`，保留 `cause`，不设置服务端业务码。即使调用方未传信号或信号仍有效也停止投稿 |
| 调用方中止 | `kind === 'cancelled'` 且没有上述业务码。预检中止后不进入上传，过期回调不修改当前表单 |
| 预检不可用 | 单独调用 `checkUpload()` 会报告相应的 `http`、`network`、`timeout` 等错误。`submit()` 沿用尽力预检策略，不凭 HTTP 409 猜测重复 |

预检取消与重复都不会调用 `onUploading`。页面保留草稿，在 `finally` 中恢复按钮，下一次手动点击重新预检。Studio 可在每次提交开始时将上传标记设为 `false`，在 `onUploading` 通过文件校验后设为 `true`。标记仍为 `false` 的取消表示文件尚未发送。进入上传阶段后若请求或回执中止，收件状态未知，先核对投稿状态，避免自动重传。

成功导入本地文件时，页面先清除旧来源和许可，再将稿件绑定到本次导入的原始 `ArrayBuffer`。同名文件也按缓冲区对象区分。提交时先校验稿件所属文件，再取当前文件标识、表单原值和 `apiBuildCBNDBytes()` 的结果。预检与 POST 之间通过 `onUploading` 再核对文件，换曲后停止旧提交。POST 已发出时无法保证服务端撤销，页面忽略换曲前的旧回执。同一文件成功后仅当名称、来源类型、许可和来源文本都未改变时才清理许可与来源，避免覆盖新草稿。

## 与本地计算及 Studio UI 对接

1. 本地 `handleFile` 不调用在线客户端。选择本地文件、在线曲目或分享链接时创建新的加载标识。下载、解析或指令生成失败会保留当前试听和分享 ID，并恢复打开分享链接前的设置。成功时 `applyMusicFile` 发出 `cbnote:file-loaded`，事件的 `detail` 是 `{origin, name, id}`。来源为 `local` 或 `online`，本地 id 为空字符串。投稿区只监听成功事件，换曲后重置来源、许可、名称和旧的投稿结果。
2. 保留 `apiBuildCBNDBytes()` 的同步无参入口和 Uint8Array 返回值。基岩版读取 `lastChainCmds`，Java 版调用 `generateChainCmdsForPlatform('bedrock')`。速度由 `previewTimePerTick` 换算，循环来自 `currentLoop`。给 `exportToCBND(cmds, tempo, currentLoop)` 的指令逐项浅拷贝，以隔离基线编码器对 key 的写入。该适配器没有修改核心编码器或普通下载路径。将来核心分支提供只读编码入口时只需调整此处。
3. Studio 可以直接复用 `createClient`、`createLatest` 和 `validateRights`。每个视图保存自己的查询快照与可取消操作，列表组件只接收数据和事件。文件导入由宿主负责。先生成候选曲谱的指令和试听索引，再切换有效曲谱并发布成功通知。分享 ID、参数回填、自动试听、公告 HTML 展示及错误翻译属于界面层。投稿时传入编码结果，客户端无需读取当前平台和编辑状态。
4. 分别保存已展示页的参数和输入框中的草稿。语言切换只翻译现有卡片、页码说明、空状态和排序文案，保留跳页输入、查询原文、选区和在途请求。翻页、搜索和排序提交后再同步页码，校验期间新编辑的跳页值继续保留。重开弹窗时，只有查询、排序和每页大小仍匹配才沿用已展示的页码，否则从第 1 页开始。
5. 如果合入其他页面改动，以合并后的开发脚本为准重新生成发布页脚本。原版页面与 Studio 可分别使用自己的展示层，无需引入新后端。对同一份压缩的 `index.html` 应先核对 HTML、CSS 和主脚本的版本，避免手工拼接压缩变量名。

### 文件选择与有效曲谱

原生选择框在 `change` 时已显示候选文件，曲谱身份在解析、生成指令和初始化预览成功后确认。页面保留最后一次成功的本地 `FileList`。格式不支持、读取失败、解析异常、空谱或指令生成异常时，只有当前加载操作能恢复该选择。首次失败或当前曲谱来自在线时清空选择框。浏览器拒绝回填时，清空失败文件并在旁边以纯文本显示有效文件名。成功换曲后移除提示。

在本地读取期间改选在线曲目时，先恢复上一次有效选择。在线曲谱完成导入后才清除本地选择。旧回调不能覆盖新选择，失败也不会发出 `cbnote:file-loaded` 或重置投稿草稿。选择器恢复不依赖客户端脚本。

`renderResults` 用候选循环参数生成指令，在局部变量内建立试听索引。试听和瀑布图共用按刻分组的只读索引。同步绘制期间保留旧曲谱、指令和播放位置的引用，首批指令节点构建成功才替换旧列表。若初始化失败，恢复原视图，保留旧的文件字节、播放计时器和投稿授权。`generateCommands`、`generateJavaCommands` 的末尾可选参数为循环设置，省略时仍使用当前曲谱的循环。

Java 版合并同组音符时逐刻去重，按新增间隙与区间长度决定分段，沿用每条指令 31,520 个字符的上限。浏览器测试用 16 万个同音合成脉冲验证长谱导入、换曲后的授权重填和模拟投稿。原有 CBND 编码仅写入 `tick + 1` 在 1 到 65,534 之间的音符。长谱的 Java 文本可以覆盖更多刻。测试核对同一文件的下载与投稿字节，未扩大 CBND 的编码范围。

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

[单元测试](../tests/library-client.test.cjs) 通过注入 fetch 覆盖路径、字段、并发、取消、响应体超时、离线缓存、错误和投稿。[浏览器测试](../tests/library-browser.test.cjs) 通过离线上下文拦截全部 HTTP(S)，模拟服务响应、延迟和故障。两份页面都验证指纹更新后刷新文件的离线回显、恢复验证、切换语言时的输入与焦点、关闭重开、投稿草稿和换曲保护。仅在工作区临时目录复制发布页和保存下载，完成后清理。可用环境变量 `CHROME_CHANNEL` 选择其他已安装的 Chromium 通道。

本次验证中 Chrome 159 通过全部页面测试。另行用无头 Edge 159 验证时，独立客户端可运行，整页在初始化 Canvas 时超时。上游基线和仅调用 `setTransform()` 的空白 Canvas 也能复现。此结果只描述本机测试环境，尚不能确认 Edge 整页兼容性。

## 替换服务端时的验收顺序

- **先读接口。** 依照 [HTTP 契约](library-api.md) 实现 health、songs、search、random、song、download 和 announcements。可用 Go 标准库的 HTTP 路由和测试服务器加载本地夹具。排序用稳定的次级键，覆盖空页、末页、越界、非 ASCII 搜索、精确 ID、详情缺失和二进制下载。先核对真实服务可选字段，再确定严格程度。
- **再校验缓存。** 明确完整 URL 的 ETag、304 和分页指纹规则。核实生产站点和本地文件来源的跨域策略，验证 `If-None-Match`、`Content-Type`、`X-Content-Sha256` 的预检与 `ETag` 的可见性。公告原样支持富文本，服务端应限制可提交的 HTML，界面端也需按信任来源决定允许的标记。
- **最后启用写接口。** 先验证 quota 和 upload/check，再用本地夹具验证 upload。服务端重新计算摘要并原子检查已发布库和审核队列，约束字节长度、文件格式、来源、许可与配额，明确重复、剩余额度、重置时区和审核编号的返回方式。禁止把客户端预检作为唯一校验。
- **上线前另行确认。** 以上为接口建议。本分支没有 Go 运行时依赖，未启动或部署替代服务，也未切换现有线上地址。模拟测试无法确认线上 CORS 设置、服务端配额执行和审核行为。
