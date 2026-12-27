# 曲谱计算与原版页面的接口

针对 [Issue #1](https://github.com/betacarr/MCBE-CBNoteBlock/issues/1)，以 `cdf6e77` 为兼容基线。复现步骤、对照范围与实测耗时见[离线回归测试](../tests/README.md)。

| 文件 | 职责 |
| --- | --- |
| [core.js](../core.js) | 从字节解析曲谱，准备试听音符和分组，编译双平台指令，生成索引、命令方块和红石几何，编码 CBND、NBS 与 WAV。只读调用方传入的数据。 |
| [dev.html](../dev.html) | 原版页面。读取控件，保管当前曲谱、编译结果和进度，翻译提示，播放采样，绘制瀑布图，打包结构和存档并下载。曲库请求留在这一层。 |
| [scripts/build.mjs](../scripts/build.mjs) | 使用锁定版本的 Terser 压缩并内联两个脚本，保留 HTML、CSS、内置资源和顶层函数名。 |
| [index.html](../index.html) | 生成的发布页。单独复制这一个文件即可双击、离线使用本地功能。 |

## 最小调用

浏览器用普通 `<script src="core.js"></script>` 加载，通过 `CBNoteCore` 调用。Node.js 用 `require('./core.js')`，也可像下例一样在 ES 模块中导入。核心无需浏览器、翻译表或 npm 运行时依赖。

下面的代码可在仓库根目录用 `node --input-type=module` 运行。实际文件可直接用 `await file.arrayBuffer()`。Node.js 的 Buffer 可能与其他数据共享底层内存，注意只传本文件的字节范围。

```js
import core from './core.js';
import { nbs } from './tests/fixtures.mjs';

const score = core.parseScore(Uint8Array.from(nbs).buffer, 'nbs');
const options = {
    platform: 'java', octaveShift: 1, soundMode: 'multi',
    enableVelocity: true, scoreboardName: 'pulse', loop: score.loop
};
const view = core.compileScore(score.notes, options);
const byTick = core.indexCommandsByTick(view.chainCmds);
const renamed = core.compileScore(score.notes, { ...options, scoreboardName: 'song' }, view.prepared);

// CBND 一律取基岩版分组，与当前预览平台无关。
const be = core.compileScore(score.notes, { ...options, platform: 'bedrock' });
const tempo = Math.min(255, Math.round(1000 / score.timePerTick));
const bytes = core.exportToCBND(be.chainCmds, tempo, score.loop);
console.log(view.name, byTick.get(7), renamed.cycleCmd, bytes.length);
```

### 输入与返回值

- `parseScore(arrayBuffer, fileType, { enableSnap = true } = {})` 接受 `midi`、`nbs`、`cbnd`。返回 `notes`、`songLength`、`tempo`、`timePerTick`、`songName`、`songAuthor`、`loop`，保留解析器的其他元数据。音符至少有 `tick`、`key`、`instrument`、`velocity`。MIDI 的 `tempo` 用来对齐触发点，播放仍为每 tick 50 ms。NBS 和 CBND 按正数速度计算 `1000 / tempo`，否则用 50 ms。
- `validateScore(score)` 在提交前检查非空曲谱、可用时长和每个音符的 tick、音高、乐器及力度，成功返回原对象。`parseScore` 保留对空谱的解析能力。MIDI 读取严格限制在各轨道范围内，截断的事件、超过四字节的变长数、零分辨率等会被拒绝。
- `loop` 为 `null` 或 `{enabled: true, startTick, totalLoops, songLength}`。命令编译和文件编码均需要显式传入。循环指令有 `isLoop`、`loopStart`、`loopEnd`、`loopThreshold`、`totalLoops`，其 `ticks` 为空。页面根据这些字段翻译标题。
- `compileScore(notes, options = {}, previousPrepared)` 返回 `{prepared, name, resetCmd, cycleCmd, chainCmds}`。每条指令含 `cmd`、从 1 开始的 `seq`、`ticks`、`tickCount`、音高和乐器信息。索引和播放游标使用从 0 开始的原始 tick。指令正文的目标分数保留各平台原有偏移规则。
- `prepareNotes(notes, options, previousPrepared)` 返回 `sourceNotes`、`platform`、`octaveShift`、`previewNotes`、`effectiveOctaveShift`、`groups`。基岩版直接借用源音符，在播放和写指令时移调。Java 先移调，再把音高按八度折入 42–66，试听时的有效移调为 0。
- `compilePrepared(prepared, options)` 用已准备好的分组生成 `{name, resetCmd, cycleCmd, chainCmds}`。传入的平台或移调与准备结果矛盾时抛出 `TypeError`。需要切换二者时用上例的 `compileScore`。
- `indexNotesByTick(notes)` 与 `indexCommandsByTick(chainCmds)` 分别返回 `Map<tick, 音符[]>` 和 `Map<tick, 从 0 开始的指令下标[]>`。同一 tick 可以点亮多条指令。
- 文件错误可按 `error.code` 展示文案。现有代码有 `FILE_TYPE`、`SCORE_EMPTY`、`INVALID_SCORE`、`MIDI_INVALID`、`NBS_PARSE`、`NBS_EMPTY`、`CBND_START`、`CBND_EOF`、`WAV_NO_SAMPLES`、`WAV_EMPTY`、`WAV_TOO_LONG`。MIDI 的底层错误仍可读取 `error.message`。

| 编译选项 | 默认值 | 约定 |
| --- | --- | --- |
| `platform` | `bedrock` | `bedrock` 或 `java`。 |
| `octaveShift` | `0` | 整数八度，原版页面允许 −4 到 +4。 |
| `soundMode` | `multi` | `multi`、`harp`、`custom`。后两者保留打击乐器。基岩版自定义音色跨平台编译成 Java 指令时沿用竖琴映射。 |
| `customSoundKey` | 空 | 基岩版自定义音效 ID，调用 `validateCustomSound` 校验，空值回落到 `note.harp`。 |
| `enableVelocity` | `false` | 控制指令的 8 档力度分组。试听、WAV、NBS 仍使用音符自身的力度。 |
| `scoreboardName` | `t` | `sanitizeScoreboardName` 保留字母、数字、下划线、点、加减号，最长 16，空值回落到 `t`。 |
| `loop` | 无 | 使用解析结果中的 `score.loop`。 |

### 自定义音效的兼容范围

- 原版页面输入框和分享参数继续显式调用 `sanitizeCustomSound(value)`，保留英文字母、数字与点，截取前 64 个字符。希望使用同样输入规则的界面可在读取控件时调用它。
- 五参数 `generateCommands` 在 `harpOnly === true` 时，以及基岩版 `compileScore`、`compilePrepared` 在 `soundMode === 'custom'` 时，统一通过 `validateCustomSound(value)` 校验完整标识符。去掉首尾 ASCII 空格后最长 64 个字符，允许英文字母、数字、点、下划线和连字符，可用一个冒号分隔非空命名空间和名称。保留大小写。`null`、`undefined`、空串或全空格使用竖琴。打击乐器保持原映射。
- 除上述空值以外的非字符串、超长 ID、控制字符、内部空白、多个冒号或其他不支持的字符会触发 `error.code === 'INVALID_SOUND_ID'`。调用方可在提交前单独调用 `validateCustomSound`，它返回去掉首尾空格的 ID 或空串。不要先过滤完整 ID，否则会改变它指向的音效。
- 例如 `generateCommands(groups, 0, true, 'my_pack:instrument.note', false)` 和 `compileScore(notes, {soundMode: 'custom', customSoundKey: 'my_pack:instrument.note'})` 都在基岩版指令中保留 `my_pack:instrument.note`。Java 仍按竖琴映射。校验限定命令中的单个参数，不检查资源包内是否存在该音效。

### 布局和音频

- `buildCommandLayout(compiled, {layout, format})` 返回 `{size, total, blockAt}`。传入编译结果或 `getExportData` 的返回值。布局为 `default`、`vertical`、`horizontal`。默认 `format: 'structure'` 每层 8×8，`mcworld` 每层 16×16。通过 `blockAt(i)` 获取相对位置、`blockName`、`cmd`、`auto`、Java 的 `facing` 和基岩的 `facingDirection`。前两块是重置与循环方块。无需遍历即可检查高度。
- `buildRedstoneLayout(score.notes, options)` 直接使用源音符。传入 `msPerTick: score.timePerTick`、`octaveShift`、`soundMode`、`supportBlock`、`signText`。默认样式用 `rowSpan`，`style: 'nbs'` 用 `notesPerRow`。红石保持原版规则，仅 `harp` 替换非打击乐器。返回 `{blocks, size, stats, ...}`，无音符时返回 `null`。
- `previewNoteParams(note, effectiveOctaveShift, harpOnly)` 返回 `{soundName, playbackRate, gain}`。使用 `prepared.previewNotes` 和 `prepared.effectiveOctaveShift`，避免 Java 重复移调。
- `await buildWAVFile(notes, samples, options)` 返回单声道 16 位 PCM 的 `ArrayBuffer`。音源按音色名索引，每项为 `{data: Float32Array, sampleRate}`。传入试听音符及 `songLength`、`timePerTick`、`sampleRate`、`octaveShift`、`harpOnly`，可选 `onProgress(fraction)` 和异步 `yieldControl()`。页面负责解码音源、设置计时器和显示进度。

## 从 cdf6e77 迁移

以下保留的同名函数可继续在原版普通脚本中调用。新界面通过 `CBNoteCore` 使用计算接口，页面入口仍由各自的界面实现。

| 旧入口 | 现在的调用与迁移 |
| --- | --- |
| `generateCommands(groups, octaveShift, harpOnly, customSoundKey, enableVelocity)` | 保留五个参数，自定义 ID 按上文校验。末尾可增传 `{scoreboardName, loop}`。省略时使用 `t` 和无循环。 |
| `generateJavaCommands(groups, octaveShift, harpOnly, enableVelocity)` | 保留四个参数，末尾同样增传 `{scoreboardName, loop}`。两种生成器都在 `cycleCmd, chainCmds` 之外返回 `name, resetCmd`。 |
| `renderResults(notes, songLength, songName, octaveShift, harpOnly, timePerTick, customSoundKey)` | 原签名作为页面兼容入口。导入新曲时重置播放和进度。新代码通过 `loadScore` 统一导入，再调用 `renderScore(notes, songLength, songName, timePerTick, options, compiled?)`，传入预编译结果只渲染一次。 |
| `updateRenderAndRestoreState()` | 原签名。只处理影响编译的参数。语言切换改走 `refreshLanguageUI()`。 |
| `generateChainCmdsForPlatform(targetPlatform)` | 单参数调用不变。可额外传完整 `options` 快照，平台始终服从第一个参数，返回指令数组。 |
| `getExportData(targetPlatform)` | 签名及返回的 `{name, resetCmd, cycleCmd, chainCmds}` 不变。可能借用预览或上次跨平台结果，禁止原地编辑。 |
| `exportToCBND(chainCmds, tempo, loopOverride)` | 原先第三参为 `undefined` 时隐式读页面循环。现在 `exportToCBND(chainCmds, tempo, loop = null)`，省略表示无循环。传基岩版指令和明确的循环对象，返回 `Uint8Array`。 |
| `apiBuildCBNDBytes()` | 签名不变。与下载共用 `buildCurrentCBNDBytes()`。成功返回新 `Uint8Array`，无可用数据时保持原有 `TypeError`。 |
| `buildRedstoneLayout(notes, options)` | 保留签名，选项增加 `octaveShift` 和 `soundMode`。如果传入的音符已经转换过，省略这两项即可。 |
| `buildNBSFile(notes, songLength, tempoValue, loopInfo, songName, songAuthor)` | 末尾增加 `harpOnly = false, octaveShift = 0`，返回 `{bytes, dropped}`。传试听音符和有效移调时，无需手工复制移调。 |
| `refreshScoreboardExamples()` | 仍可无参调用。也可传入含 `name, resetCmd, cycleCmd` 的编译结果，避免重新读取控件。 |
| `renderChainListChunked(chainCmds)` | 新增可选第二参 `reuse = false`。同曲修改时传 `true`，保留按钮节点并更新分段信息。 |
| `apiPaintPage(page, data)` | 旧调用不变。可传第三参 `{labelsOnly: true}`，语言刷新时保留当前页和未提交的跳转输入。 |

`parseMIDI`、`parseNBS`、`parseCBND` 仍可单独调用。MIDI 的默认标题改为空字符串，界面按文件类型翻译。内部的 `buildLoopEntry(name)` 改为 `buildLoopEntry(name, loop)`，循环标识用 `isLoop` 判断。

以下旧内部函数不再保留。

- `foldKeysInPlace(items, lo, hi)`、`normalizeCmdKeyRange(cmds, lo, hi)` 和 `normalizeNbsKeyRange(notes, loByte, hiByte)` 的调用方直接使用编码器，写出时用局部变量按八度折叠。
- `cmdLayoutTotal(chainCmds)` 改用 `buildCommandLayout(compiled, options).total`。`cmdLayoutHeightWarn(layout, chainCmds)` 改用 `updateBlockLayoutHint()` 读取实际目标平台的高度，切换语言只调用 `renderBlockLayoutHint()`。

## 文件选择与提交

`beginFileLoad()` 在用户选择文件、点曲库歌曲或开始解析分享链接时创建请求标识。所有异步入口都需要在读取之前取得它。发起下一次请求会尝试取消前一次读取。即使底层不支持取消，旧请求的结果、错误和延迟播放也会失效。最新请求失败时仍保留上次成功导入的曲谱。

`handleFile(buffer, type, fileName = 'song', load?, localFile?)` 保留原来两个必选参数。原版文件选择器还传原文件名、请求标识与 `File`。在线入口 `loadAndParseBuffer(buffer, type, fileName, origin, autoPlay, options?)` 保留原五参数调用，第六参可提供 `{load, songId, shareParams}`。`origin` 为 `online` 时请显式传 ID，缺省时仅从下载地址推断，无法推断则清空。`autoPlay === false` 关闭延时播放。两个入口都返回是否成功提交。

```js
const load = beginFileLoad();
try {
    const response = await fetch(url, { signal: load.signal });
    if (!response.ok) throw Error(String(response.status));
    const buffer = await response.arrayBuffer();
    loadAndParseBuffer(buffer, 'cbnd', name, 'online', false, { load, songId });
} catch (error) {
    failFileLoad(load, error.message);
}
```

`loadScore` 在局部准备参数，调用 `parseMusicBuffer` 解析和验证，使用候选曲谱的循环信息编译指令。`applyMusicFile` 复核请求标识后同步替换身份、字节、音符、元数据和循环，清理上首曲谱的分享与布局状态，使用已编译的结果更新播放和指令视图。分享参数也在此时写入控件。失败仅显示错误并恢复原文件选择。浏览器无法回填 `FileList` 时，清空文件选择框，导出和投稿仍使用已提交文件。

成功换曲在 `window` 触发一次 `cbnote:file-loaded`，`event.detail` 为 `{origin, name, id}`，其中 `name` 已去掉文件后缀。监听者据此更新投稿名称、来源和授权草稿。`processMidi(buffer, enableSnap)` 对同一缓冲区重新对齐时保留文件身份、分享信息和草稿，不发换曲事件。

## 投稿预检与取消

原版按钮继续调用 `apiUploadCurrentSong()`。集成方也可调用 `apiUploadCurrentSong({signal: controller.signal})` 后用 `controller.abort()` 中止，或调用 `apiCancelUpload()` 取消当前操作。一次只接受一个本地文件投稿。开始时固定文件身份、名称、授权、来源和 CBND 字节。成功换曲会取消旧操作，同一缓冲区重新作为新文件导入也会换身份。导入失败不影响当前操作。

同一曲谱可以在预检和上传期间继续编辑。页面在首次异步等待前通过 `apiReadUploadDraft()` 保存标题、来源类型、许可类型和来源说明的原始值，使用这份快照生成请求参数。`apiReadRights()` 仍支持无参调用，也可以传入该快照。对名称和说明做的格式处理只影响请求。

待审核与立即发布的成功回执先核对请求和文件身份，再比较表单四项原始值。全部相同时保留标题，重置来源、许可和说明。任一项不同时保留整份新草稿，包括暂时为空的必填说明。比较的是回执到达时的值，改动后又完全恢复原值会视为未变。两条路径照常显示本次提交的结果与额度，立即发布仍请求刷新歌单第一页。编辑草稿不会自动发起下一次投稿。

| 预检结果 | 页面处理 |
| --- | --- |
| `exists: true` 或 `1`，或 `DUPLICATE`、`DUPLICATE_IN_LIBRARY`、`DUPLICATE_IN_REVIEW` | 成功响应和 HTTP 409 等错误响应均读取正文。显示重复或待审提示，保留草稿，不发 POST。 |
| `CLIENT_ABORTED`、`AbortError`、主动取消或成功换曲 | 停止等待，禁止后续上传和旧状态回写。 |
| 明确未重复、预检服务不可用、网络错误或超时 | 保留原版尽力预检策略，可发送一次 POST。HTTP 错误未报告重复时沿用本地摘要，网络异常或超时则省略摘要头。 |
| POST 已发出后超时、取消或切换文件 | 不重试。已发出的请求可能已到达服务端，客户端只能停止等待并阻止结果覆盖新草稿。 |

内部 `apiFetch(path, opts, timeoutMs, read?)` 接受 `opts.signal`。可选 `read(response)` 让预检和上传的正文读取也受同一超时约束。原来的三个参数调用仍返回 `Response`。预检和上传的 URL、文件格式、查询参数及请求头名称不变。整合曲库客户端时只保留一套查重与上传流程，继续校验当前文件和操作身份。

## 刷新和缓存的边界

调用者持有缓存。核心可以连续处理多首曲谱，不读取上一首的参数。**已经用于计算的音符、循环、分组和指令按只读数据使用。** 编辑时创建新数组和新的已变更对象。只改数组元素而沿用同一数组引用会导致缓存失效判断不准确。

| 变化 | 原版页面处理 |
| --- | --- |
| 新文件、MIDI 重新对齐 | 重新解析和编译，重置播放、手动输入和复制进度。只在已选红石导出时生成布局。 |
| 切语言 | 更新文案及可见画布的文字。保留计时器、当前 tick、指令正文节点、复制标记、手动输入序号、导出向导和进度条。 |
| 计分板改名 | 重新判断 Java 的 31,520 字符边界。按新分段更新标题、时间提示、正文、复制值、触发点索引、当前高亮和目标平台高度提示。复用试听索引、瀑布图和红石几何。 |
| 改力度、音色或基岩移调 | 复用试听索引和瀑布图。声音参数与指令根据新配置更新。力度和自定义音色名不影响红石几何。 |
| 切平台、Java 移调 | 从源音符生成新的试听序列及分组，重建试听索引与瀑布图。播放不中断。 |
| 跨平台导出 | 预览和最近一次目标平台的指令各保留一份，按源数组和完整选项校验。垂直高度提示、下载和投稿前编码复用目标结果。 |
| 红石配置 | 只缓存最近一次布局，按源数组、每 tick 时长、移调、是否仅用竖琴、支撑方块、样式及该样式有效的行宽参数判断。导出时单独填入当前语言和时间的告示牌。 |

指令正文实际变化时，原版页面清除旧手动输入进度，取消变更行的已复制标记，避免把旧内容标成已复制。晚到的剪贴板成功回调也会检查对应节点和当前正文。

## 对接其他界面和曲库

1. Studio 可直接加载 `core.js`，保留自己的 DOM、文案、播放时钟和用户进度。把源曲谱、编译选项、上次 `prepared` 分开保存。视图按 `previewNotes` 引用决定是否重建试听索引，按新 `chainCmds` 更新高亮。跨平台导出始终从 `score.notes` 开始。
2. 曲库分支继续管理网络、缓存、分页、重试、投稿表单和查重。复用前述请求标识和成功通知，避免再包装 `handleFile` 或监听文件选择、统计区 DOM 变化来推断新曲谱。对接时只保留一套导入入口和一个 `apiOnFileLoaded` 监听者。
3. 投稿前调用 `apiBuildCBNDBytes()`，该函数本身不发送请求。保留 `refreshLibraryLabels()` 的无请求行为。当前 `apiPaintPage(page, data, {labelsOnly: true})` 只重画缓存内容，不改翻页控件。
4. 集成时先合并源文件和测试，再运行 `npm run build` 生成发布页。无需手工合并压缩脚本。不要把原页面的同名计算函数复制回第二个脚本。

## 兼容范围

- CBND 沿用原有的 8 位整数速度、16 种乐器、7 位音高和 `tick + 1` 编码，可写触发 tick 为 0–65,533。格式不保存逐音力度或自定义音色字符串。基岩版移调作用在播放速率和指令 pitch 上，CBND 仍取分组的原始音高。
- NBS 和 CBND 保留循环元数据。原版试听与计分板指令按循环起点回跳，未新增有限循环计数器。原有 NBS 解析器在导入时只接收 9–96 的音高，写出上限仍为 97。
- 本地验证覆盖浏览器和实际文件字节。未在游戏中逐个放置结构或加载存档，未向线上服务投稿。
