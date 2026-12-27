# 在线曲库 HTTP 契约

本文按 [Issue #1](https://github.com/betacarr/MCBE-CBNoteBlock/issues/1) 的曲库范围整理。依据为上游 `cdf6e77` 的 [dev.html](https://github.com/Zero-Raltal/MCBE-CBNoteBlock/blob/cdf6e77/dev.html) 和单文件 `index.html`。仓库没有服务端源码。下文的「确认」指客户端实际发送或读取的内容。示例是本地构造的最小数据，未经线上探测。

开发接入、行为变化、模拟示例和测试命令见[客户端指南](library-client.md)。

## 请求与响应

默认 API 根地址为 `https://api.c.zero0.asia`。请求使用路径和查询参数，文本按 `encodeURIComponent` 编码。除投稿外均为 GET。基线的 `apiFetch` 设置 `cache: 'no-store'`，没有主动附加登录凭据。分享站点的地址独立于 API。

| 路径及参数示例 | 客户端读取的成功响应 | 基线超时 | 基线缓存与失败行为 |
| --- | --- | --- | --- |
| `/api/health` | `{"ok":true,"count":15}`，count 为数值 | 2.5 秒 | 不缓存。失败显示离线，count 为 0 时原页面不启用分页 |
| `/api/songs?page=1&size=12&sort=time&order=desc` | 顶层 `ok, items, total, totalPages, sha256?` | 8 秒 | 分页缓存，失败显示列表错误 |
| `/api/search?q=%2342&page=1&size=5&sort=id&order=asc` | 同列表，q 为去首尾空白的名称或 `#ID` 文本 | 8 秒 | 与普通列表分键。输入防抖 250 ms，空查询回到 songs |
| `/api/random?count=5` | `{"ok":true,"data":[…]}`，兼容顶层 `items` 数组 | 8 秒 | 无请求缓存。页面保留推荐用于切换语言，失败仅记警告 |
| `/api/song/42` | `{"ok":true,"data":{…}}`，分享卡片使用曲目元数据 | 8 秒 | 不缓存。详情失败仍尝试下载，回退名为 `song-42` |
| `/api/download/42` | 非空二进制，交给现有 CBND 解析器 | 分享 32 秒，普通选歌无显式上限 | 共享链接走 apiFetch，普通选歌直接 fetch，沿用浏览器默认缓存 |
| `/api/upload/check?sha256=<64 位小写十六进制>` | 顶层 `ok, exists, where?, message?` | 8 秒 | 不缓存。明确重复时停止，原版预检失败仍尝试提交 |
| `POST /api/upload?name=demo.cbnd&sourceType=1&licenseType=2` | 顶层 `ok, status?, id?, name?, quota?` | 30 秒 | 不缓存，不自动重试。待审核和立即发布分开显示 |
| `/api/upload/quota` | `{"ok":true,"data":{"rights":{"sourceMaxLen":200,"sourceRequiredFor":[2,4]}}}` | 16 秒 | 基线首次显示本地投稿区时请求一次，失败沿用默认规则 |
| `/api/announcements?limit=5&offset=0` | `{"ok":true,"data":{"subtitle":"","total":1,"items":[{"date":"2026-01-01","title":"说明","items":[{"html":"内容","highlight":true}]}]}}` | 8 秒 | 追加显示，offset 按实际条目数递增。加载中忽略重复点击，失败显示状态 |

### 分页与曲目

页码从 1 开始。横屏每页 12 条，竖屏 5 条。排序字段支持 `id`、`time`、`name`、`duration`、`group`、`downloads`，方向为 `asc` 或 `desc`，默认 `time/desc`。页面把偏好保存在 localStorage 的 `cbnd_api_sort` 和 `cbnd_api_order`。客户端把空结果当成至少 1 页展示。

```json
{
  "ok": true,
  "items": [{
    "id": 42, "name": "测试脉冲", "sec": 2, "group": 1, "tempo": 20,
    "loop": false, "downloads": 0, "geo": "", "sourceType": 1,
    "licenseType": 2, "source": ""
  }],
  "total": 1, "totalPages": 1, "sha256": "page-fingerprint"
}
```

`id` 用于构造下载路径。列表把 `sec` 映射为秒数，`group` 映射为乐器组数，`tempo` 映射为每秒 tick 数，`loop === true` 表示循环。缺少组数、速度、下载量时分别显示 0、20、0。详情卡片可缺部分字段。地域和来源说明按文本显示。

基线有两种不同的校验机制。分页内存缓存最多 30 项，键含页码、大小、关键词、排序和方向。命中时先展示，再追加 `&sha256=<上次指纹或空串>` 校验。服务端可返回 `{"ok":true,"unchanged":true}`，也可返回完整页。sessionStorage 的 `cbnd_api_fp_v1` 保存至多 80 个 URL 指纹。另有 `cbnd_api_etag_v1` 保存至多 60 组 URL、ETag 与 JSON。命中时带 `If-None-Match`，收到 304 复用原响应，缺失正文则无条件重试一次。基线请求抛出网络异常时也会复用对应 ETag 正文。普通 HTTP 错误不走该回退。分页指纹与投稿文件摘要用途不同。

### 投稿与许可

1. 仅本地加载成功且服务在线时显示投稿区。页面使用 `apiBuildCBNDBytes()` 生成基岩版 CBND，大小上限为 512 KiB。歌名输入框 maxlength 为 120，去扩展名后补 `.cbnd`。未填时依次取文件名、曲谱名、`upload`。
2. `sourceType` 必选，1 原创，2 二次创作，3 基于公共领域作品的创作，4 转载。`licenseType` 必选，1 CC0，2 署名，3 署名-同种方式共享，4 署名-禁止演绎，5 署名-非商业使用，6 署名-非商业使用-同种方式共享，7 署名-非商业使用-禁止演绎，8 仅限个人学习使用。
3. `source` 去首尾空白，非空时追加到查询参数。默认 2 和 4 必填，1 和 3 选填。校验按 Unicode 码点数计，默认最多 200。配额接口的 `data.rights` 可调整长度和必填类型。
4. 在本地对实际 CBND 字节算 SHA-256。预检 `exists:true` 时不传文件，`where:"review"` 区分审核中重复，其余按 `message` 或已入库重复显示。原版预检发生异常时可不带摘要继续提交，预检 HTTP 失败时可能仍保留摘要。服务端仍须独立查重。
5. POST 正文为 CBND 原始字节，`Content-Type: application/octet-stream`，有摘要时附 `X-Content-Sha256`。成功示例为 `{"ok":true,"status":"pending","id":12,"name":"测试脉冲","quota":{"remaining":2,"maxPerHour":3}}`。`pending` 显示审核编号，其他成功状态按已发布处理。原页面用本机时间估算距下一整点的倒计时。实际读取的余量来自上传响应。README 提及按 IP 每小时限额，具体执行细节需服务端确认。

### 分享与公告

生成分享链接只拼接 `https://c.zero0.asia/?shareid=42`。参数非默认时另带 `pmt`，其内容为 UTF-8 JSON 经无填充 Base64URL 编码。默认参数为 `{"oct":0,"mode":"multi","custom":"","vel":0,"plat":"bedrock","snap":1,"sb":"t"}`，依次表示移调、音色模式、自定义音色、力度、平台、吸附和计分板。打开链接时读取详情再下载，参数由页面本地应用，不随 API 请求发送。分享不自动播放，普通选歌自动试听。若公告尚未关闭，则延后弹出分享卡片。

`notice=false`、`0`、`off`、`no` 及页面识别的爬虫跳过公告请求。基线把公告副标题、日期、标题和正文作为 HTML 插入。公告是独立的内容信任边界，替换服务端时须约束可用标记并过滤不可信内容。

### 错误与基线限制

HTTP 非成功或 JSON 的 `ok` 不为 true 时，常见错误形状为 `{"ok":false,"error":{"code":"RATE_LIMITED","message":"RATE_LIMITED","detail":{"retryAfterMs":2000}}}`。页面先匹配 message，再匹配 code，未命中时回退到 HTTP 状态。可选的 `detail.remainingAttempts`、`retryAfterMs` 和 `maxBytes` 用于追加提示。错误码表还包含管理接口的文案，不能据此推断管理协议。

基线超时只覆盖等待响应头，未覆盖读取正文。分页请求只比较部分当前条件，慢响应可能覆盖新排序。普通下载在成功前清空本地文件框并写入分享 ID，解析失败还会改写曲谱状态。投稿初始化会替换 `handleFile` 并监听 DOM 变动。以上记录用于说明此次解耦的起点。

## 仍需服务端确认

- ID 的合法形式、字段可空性、搜索匹配和排序规则、越界页响应、分页上限及空库语义。
- ETag 的作用域、跨域请求头许可和暴露、分页指纹算法及 `unchanged` 的精确条件。
- 最终查重与审核的原子性、摘要头是否强制、配额窗口与时区、限额数值、计数规则、许可枚举的长期稳定性。
- 下载文件的 MIME、最大尺寸和下载计数时机，公告 HTML 的允许范围，错误明细的稳定性。以上均未通过线上请求推定。
