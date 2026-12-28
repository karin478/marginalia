# 维护页边

## 在隔离书库中开发

使用 Apple 芯片 Mac，在项目根目录安装锁文件中的依赖。构建原生文字识别工具需要 Swift。验收使用 Node.js 25.8.1。测试还使用 Node 内置的 mkdtempDisposableSync 创建临时目录，可用 `node -p 'typeof require("node:fs").mkdtempDisposableSync'` 确认输出为 `function`。日常测试可用以下命令启动独立书库，避免把试验记录混入自己的阅读数据。

```sh
npm ci
npm run build
profile="$(mktemp -d "${TMPDIR:-/tmp}/marginalia-dev.XXXXXXXX")"
MARGINALIA_TEST="$profile" ./node_modules/.bin/electron .
```

只有未打包的 Electron 进程识别该变量。直接运行 `npm start` 会使用正式书库。模型仍通过本机账号工作，调试时只用原创样本。普通桌面测试模拟模型，不设置 `READER_LIVE` 时不运行真实生成场景。测试夹具由 [临时目录工具](../tests/fixture-folders.ts) 记录，窗口关闭后清理。不要把私人书库用作测试夹具。截图、日志和失败时的跟踪文件仍保留在工程内的忽略目录。

## 从用户动作找到代码

| 改动                           | 主要入口                                                                                                                                                                                                      | 优先检查                                                                                                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent 学习模式                 | [学习空间](../src/ui/learning-room.tsx)、[导图](../src/ui/learning-map.tsx)、[节点和连线](../src/ui/learning-canvas.tsx)、[对谈](../src/ui/learning-thread.tsx)、[引用与导出](../src/ui/learning-dialogs.tsx) | 先跑 [真实窗口测试](../tests/learning.spec.ts)。覆盖导图、原文对照、输入法、未读、划词、旧回答分支、后台回复与从[一战试用材料](第一次世界大战.md)连续手动建题，使用隔离书架和测试目录                                                     |
| 画布栏                         | [文件夹规则](../src/core/learning-tree.ts)、[画布栏](../src/ui/learning-sidebar.tsx)                                                                                                                          | 文件夹单独存在设置 `learningTree`，不写进画布记录，所以归类不改画布的修改时间，也不和正在保存的回答冲突。坏数据退回最外层，画布不能因此消失。跑 [规则测试](../tests/learning-tree.test.ts) 和 [窗口测试](../tests/learning-shelf.spec.ts) |
| 知识地图                       | [理由和首问](../src/core/concepts.ts)、[调用 kmap](../src/main/concepts.ts)、[首页与清单](../src/ui/learning-next.tsx)                                                                                        | 排序和前置规则只在 `kmap` 里，页边不重写。读取失败就当没有地图。写回只有 `kmap learned` 一条路，由用户点「标为会了」触发，页边不提交笔记库的 git。测试用 `MARGINALIA_KMAP` 指向替身，不碰真实笔记库                                       |
| 分叉与发送范围                 | [路径和材料](../src/core/learning.ts)、[保存与流式请求](../src/core/learning-store.ts)、[进程适配测试](../tests/learning-integration.test.ts)                                                                 | 输入栏的两种模式使用同一份草稿和引用。指定节点、选文或回答时使用独立草稿。新增子节点需手动选择分支后发送或选「仅创建」。显示与发送共用分叉边界，排除以后补的回答、未发送草稿和虚线关联                                                    |
| 学习记录与兼容性               | [结构验证](../src/main/learning-record.ts)、[几何与导出](../src/core/learning-graph.ts)、[书库备份](../src/main/backup.ts)、[知识库](../src/main/vault.ts)                                                    | 每个空间可含多个起点，父节点必须排在子节点之前。旧备份缺省空集合。按整个空间合并，版本冲突保留本机。用临时目录验收写入、合法回链和拒绝目录链接                                                                                            |
| 学习缩放与图表                 | [排版设置](../src/ui/learning-state.ts)、[图表](../src/ui/diagrams.ts)、[渲染进程](../src/ui/diagram-worker.ts)                                                                                               | 测试学习首页、原生菜单、快速连续缩放、窄分屏和延迟渲染。先渲染原文，失败后仅对支持的流程图分组标题加引号重试，保留原始代码。相同图表共用渲染任务                                                                                          |
| 导入、目录扫描、查重和原书副本 | [library.ts](../src/main/library.ts)、[folders.ts](../src/main/folders.ts)                                                                                                                                    | 重复导入保留进度。只操作书库内的副本                                                                                                                                                                                                      |
| EPUB、MOBI 与 AZW3             | [volume.ts](../src/ui/volume.ts)、[book-file.ts](../src/ui/book-file.ts)、[text.ts](../src/ui/text.ts)                                                                                                        | 索引和读者看到的文本须使用相同的定位方法。对照带脚注、嵌套目录和图片的书                                                                                                                                                                  |
| PDF 和扫描页                   | [pdf.ts](../src/ui/pdf.ts)、[pdf-stream.tsx](../src/ui/pdf-stream.tsx)、[ocr.swift](../tools/ocr.swift)                                                                                                       | 跨页、旋转、缩放、保存后重开。无文字层的页面还要检查 OCR 和跳回原页                                                                                                                                                                       |
| 扫描 PDF 转 EPUB               | [转换界面](../src/ui/scan.tsx)、[调度与导出](../src/main/scan.ts)、[子进程](../src/main/scan-worker.ts)、[转换入口](../tools/scan/convert.py)                                                                 | 检查原书校验、临时文件清理、取消时的进程组、分组与去重、原页往返、备份恢复以及重新导出                                                                                                                                                    |
| 点击回答中的来源编号           | [provenance.ts](../src/core/provenance.ts)、[text.ts](../src/ui/text.ts)、[answer.tsx](../src/ui/answer.tsx)、[reader.tsx](../src/ui/reader.tsx)                                                              | 用同一编号搭配两段不同引文，测试逐次点击和标注回跳。只有图片时应能打开原裁图。要分清回答里编号的位置和书内的偏移                                                                                                                          |
| 提问时的阅读位置               | [stage.tsx](../src/ui/stage.tsx)、[pdf-stream.tsx](../src/ui/pdf-stream.tsx)、[view-context.test.ts](../tests/view-context.test.ts)                                                                           | 比较翻页、滚动、连续 PDF、放大和跨节的情况。关掉共享后只有材料本身能带出处                                                                                                                                                                |
| 侧栏宽度和笔记草稿             | [dock.ts](../src/core/dock.ts)、[side-dock.tsx](../src/ui/side-dock.tsx)、[panels.tsx](../src/ui/panels.tsx)                                                                                                  | 检查跨显示器、拖到边缘再还原、两栏比例、写到一半存模型回答、未保存保护及筛选条件                                                                                                                                                          |
| 浮窗与回答方式                 | [floating.tsx](../src/ui/floating.tsx)、[instant.tsx](../src/ui/instant.tsx)、[agents.ts](../src/main/agents.ts)                                                                                              | 八向缩放、收起、最大化还原、视口夹紧。普通请求无工具，联网限 Claude 单轮，核对 WebSearch 完成回包、设置与历史隔离                                                                                                                         |
| 回链与精读                     | [connected.ts](../src/core/connected.ts)、[desk.ts](../src/core/desk.ts)、[desk.tsx](../src/ui/desk.tsx)                                                                                                      | 原句出处只接受合法站内地址。精读草稿按版本存于 desks 表，记录和备份共用 deskRecord 校验。人物簿先按可见末尾截断，再分句。检查回翻、手改与异步回复冲突                                                                                     |
| 原页对照                       | [source-page.ts](../src/core/source-page.ts)、[original.tsx](../src/ui/original.tsx)                                                                                                                          | PDF.js 单独打开原文件。不要让参照页写回读书进度。用真实文字层或当前页 OCR 做唯一匹配，重复与缺失都仅标页                                                                                                                                  |
| 模型和推理强度                 | [models.ts](../src/core/models.ts)、[model-fields.tsx](../src/ui/model-fields.tsx)、[agents.ts](../src/main/agents.ts)                                                                                        | 检查本机能力列表、旧设置、自动档、自定义 ID、切换引擎、发给另一个模型和研读断点                                                                                                                                                           |
| 选文、检索和发送预览           | [reading.ts](../src/core/reading.ts)、[chat.tsx](../src/ui/chat.tsx)                                                                                                                                          | 逐字比较预览和出站请求。检查跨书、读到这里、移除材料、只追问一句和换引擎复核                                                                                                                                                              |
| 检索和语言提示                 | [discovery.ts](../src/core/discovery.ts)、[检索样本](../tests/retrieval.test.ts)                                                                                                                              | 限制在已选阅读范围内。核对词语命中、语言提示、弱匹配和原始位置映射。可以用自制双语故事实际检查两次调用                                                                                                                                    |
| 普通问答和后台任务             | [agents.ts](../src/main/agents.ts)、[requests.ts](../src/core/requests.ts)                                                                                                                                    | 一次只用一个指定服务。停止须结束进程。模型报错或保存失败时，保留可重试的问题                                                                                                                                                              |
| 逐批研读                       | [study.ts](../src/core/study.ts)、[study.tsx](../src/ui/study.tsx)                                                                                                                                            | 测试选文之间的空隙、暂停、批次摘要、重新打开和原句验证。查看服务实际收到的文字                                                                                                                                                            |
| 笔记、生词、常用问法           | [annotations.ts](../src/core/annotations.ts)、[vocabulary.ts](../src/core/vocabulary.ts)、[prompts.ts](../src/core/prompts.ts)                                                                                | 书中原句、用户理解和模型回答分别标明。测试导出和还原                                                                                                                                                                                      |
| 单次对谈导出                   | [conversation-md.ts](../src/core/conversation-md.ts)、[conversation-export.tsx](../src/ui/conversation-export.tsx)                                                                                            | 检查选中轮次、跨书回链、三种材料范围、取消保存和磁盘写入失败。文件须与预览相同                                                                                                                                                            |
| 本地数据与备份                 | [backup.ts](../src/main/backup.ts)、[records.ts](../src/main/records.ts)                                                                                                                                      | 为新字段提供兼容方案。旧备份合入空书库，再合入有新编辑的书库，请分别验证                                                                                                                                                                  |
| 听书                           | [播放器](../src/ui/listening.ts)、[分段](../src/core/speech.ts)、[语音缓存](../src/main/speech.ts)、[子进程](../src/main/speech-worker.ts)、[引擎](../tools/tts/speech.py)                                    | 检查逐段续听、跨节、扫描页和缓存清理。Edge 授权默认限本次，勾选后可按书保存并撤销                                                                                                                                                         |
| Mac 安装                       | [package.mjs](../tools/package.mjs)、[install.mjs](../tools/install.mjs)                                                                                                                                      | 打包、临时签名、测试副本、确认应用未运行，保留可回退的旧版本                                                                                                                                                                              |

## 中文听书组件

程序包带有听书入口脚本和四条固定的千问合成样音，位于 `Contents/Resources/tts/`。样音由对应型号的 CustomVoice 预置音色朗读原创灯塔短文生成，每条约 7 到 9 秒。Apple 芯片 Mac 使用两个独立的 Python 环境，模型由本机 Hugging Face 缓存提供。打开书或选择引擎都不会下载文件。切换引擎、退出书籍、取消正在处理的任务时会释放相应进程。空闲约三分钟后释放模型。

以下命令用于新机器。依赖和模型下载需要网络，已有可用环境时可直接验证。新装运行环境和权重约需 10 GiB，另留音频缓存空间。四条预置样音随应用分发，虚拟环境、模型和读者的听书缓存留在本机。旧版 CustomVoice 权重可保留给回退使用。

```sh
T="$HOME/.local/share/marginalia-tts"
mkdir -p "$T"
test -x "$T/qwen/bin/python" || uv venv --python 3.11 "$T/qwen"
test -x "$T/voices/bin/python" || uv venv --python 3.12 "$T/voices"
uv pip install --compile-bytecode --python "$T/qwen/bin/python" mlx-audio==0.6.1 mlx-lm==0.32.2 transformers==5.22.2 soundfile==0.14.0 numpy==2.4.6 scipy==1.17.1
uv pip install --compile-bytecode --python "$T/voices/bin/python" kokoro==0.9.4 'misaki[zh]==0.9.4' torch==2.14.1 transformers==5.20.2 soundfile==0.14.0 edge-tts==7.3.1
HF_HOME="$HOME/.cache/huggingface" "$T/qwen/bin/hf" download Qwen/Qwen3-TTS-12Hz-0.6B-Base
HF_HOME="$HOME/.cache/huggingface" "$T/qwen/bin/hf" download Qwen/Qwen3-TTS-12Hz-1.7B-Base
HF_HOME="$HOME/.cache/huggingface" "$T/qwen/bin/hf" download mlx-community/Qwen3-ForcedAligner-0.6B-8bit
HF_HOME="$HOME/.cache/huggingface" "$T/qwen/bin/hf" download hexgrad/Kokoro-82M config.json kokoro-v1_0.pth voices/zf_xiaoxiao.pt voices/zm_yunxi.pt
```

千问用 MLX，Kokoro 用 CPU。两条本地路径在离线模式读取 `~/.cache/huggingface/hub`。千问每个型号的男女声分别使用固定样音和对应文本，女声温度 0.35，男声 0.55。样音独立于书籍和用户录音。每个进程只加载一个引擎，文字和音频经标准输入输出的私有管道传输。合成端不接收书名、书籍路径、对谈或笔记。Edge TTS 使用微软在线接口，可能限流或变更，没有可用性承诺。页边不会在本机合成失败后自行改用在线服务。

翻页阅读时，四个引擎共用本地 [Qwen3 ForcedAligner](https://github.com/QwenLM/Qwen3-ASR)。独立进程在生成首段时并行启动，按最终 MP3 的实际发音给出汉字或单词的起点。时间使用媒体毫秒，位置为原段内 UTF-16 偏移。播放器用当前播放时间查找正在读的字，用排版后该字的实际位置判断是否翻页。缺少对齐组件时，按字和标点估算，关闭播放器后可以重试。滚动阅读不会为此加载对齐模型。

单本偏好位于设置表中的 `listen.<书籍 ID>`，仅保存引擎、音色、倍速、章节号、字符偏移和段内秒数。音频在书库根目录的 `Speech/clips.sqlite`，缓存键区分版本、书籍、引擎、音色和原文。只保存 MP3 和可选的数字时间表。时间表随关联音频一起清理。0.14.0 只提升千问的缓存版本，确保旧语音不会混入固定样音的朗读。Edge 缓存缺少时间表时仍在本机补算。0.15.0 在播放时分析 MP3 两端的静音，媒体时间戳和文件不变。播放中换声按当前字附近接续，暂停时换声保持暂停。Edge 中文目录与离线固定样句定义在源代码中，目录变更时需复核实际发音与线上可用性。音频总量上限为 2 GiB，SQLite 文件另有索引和页面开销。更换权重或合成参数时应检查是否需要更新缓存键的版本。

普通测试不访问 Edge。下列第一组在本机合成固定原创短文，解码验证需要 ffmpeg。最后两条命令包含 Edge 在线实测。桌面测试使用临时书库并静音。

```sh
npm run build
"$T/qwen/bin/python" -IB tests/voice_presets.py
READER_SPEECH_LIVE=local node --import tsx --test tests/speech-worker.test.ts
READER_SPEECH_LIVE=local ./node_modules/.bin/playwright test tests/listen.spec.ts
READER_SPEECH_LIVE=edge node --import tsx --test tests/speech-worker.test.ts
READER_SPEECH_LIVE=edge ./node_modules/.bin/playwright test tests/listen.spec.ts
```

## 在 PDF 上选字和提问

- `src/main/pdf-pages-worker.ts` 在独立线程读取与 PDF 有明确来源关系的原文 EPUB。检查原件散列、文件大小、页数和顺序完整的 `doc-pagebreak` 标记。标题后只剩图片的页交给本机 OCR。翻译版、回收站和其他同名书不参与。
- `pdf_pages` 存逐页的关联正文，`pdf_layers` 存原始识别行和单位矩形。两张表都是可重建的缓存。原生索引和手动保存的识别稿仍在 `content`。临时视图 `reading_content` 为对谈和桌面讨论选择正文，优先级与 `PageText` 保持一致。不要把衍生文字当成 PDF 原生文字写回或打进导出备份。
- `src/ui/pdf-map.ts` 仅为停留在可见区的扫描页请求坐标，先绘制原图，再定位文字。每页的坐标系是未施加阅读器旋转的直立页，原点在左上角。视图换角时复用坐标。原文匹配依靠片段和两端上下文，找不到唯一匹配时按图上选文锚定。不要按正文总长度估算引文位置。
- `tools/ocr.swift --pipe` 的输入为四字节大端长度和图像，输出每行一个 JSON 数组。识别失败返回 null，空白页返回空数组。只有低密度页面上疑似漏字的短标题会尝试用本机已安装的校读组件复核。普通选字无需另装 Python、转换整书或联网。
- 快速回归可运行 `npm run test:e2e -- -g 'live scan:|native folio|previously linked EPUB|a question submitted during|PDF original canvas|large PDF uses bounded|local scan to EPUB'`。请用测试书库并拦截模型请求。检查原图选区、跨行复制、旋转缩放、取消等待、引用回跳、关书重开和转换后的校对结果。

## 中文扫描转换组件

转换器随应用安装，程序内不需要 Codex 会话或 CLI。Python 3.12 的两个独立虚拟环境及 ONNX 模型沿用 `~/.local/share/scan-book-zh/`。该目录缺失时「开始转换」不可用，其余阅读功能仍可使用。程序不会自动下载依赖，也不会把扫描书发给在线服务。

- `.venv/bin/python` 运行 `convert.py`，依赖 PyMuPDF。`mineru/.venv/bin/mineru-kit` 使用 `mineru/home/models/MinerU-4_models_onnx` 的 Layout、OCR、Table、MFR 模型。换机请先检查环境，已有可用安装就直接复用。可参考下列命令在空目录补装。安装包仓库和模型下载需要联网。

```sh
D="$HOME/.local/share/scan-book-zh"
M="$D/mineru"
uv venv --python 3.12 "$D/.venv"
uv pip install --python "$D/.venv/bin/python" 'pymupdf==2.3'
uv venv --python 3.12 "$M/.venv"
uv pip install --python "$M/.venv/bin/python" 'mineru==4.4.6'
MINERU_HOME="$M/home" MINERU_MODEL_BASE_DIR="$M/home/models" "$M/.venv/bin/mineru-kit" models download --tier basic --small-backend onnx
```

- `tools/scan/` 源自本机 `scan-book-zh` 的离线模块。保留渲染、版面、比对、图文排版和 EPUB 自检。入口由 `convert.py` 固定。中英文原书的发送清单都必须为空。Swift 在构建时编译。启动时仅传入受限的环境变量和书目，书名经标准输入送入，进度只接受阶段和数字。
- 「快速重排」优先提取 PDF 的文字和书签，扫描页用 Vision。按需分析图像、栏间距和边注，保留页面锚点供跨版本跳转。「双重校读」再用本机 PP-OCRv6 比对中文行，按有限规则处理相似字和标点。详情页仍会标出疑点。「复杂版面」运行完整的 MinerU 流程。不同档位可能保留不同数量的图表和标题，双栏、注释和数学符号需对照原页。
- 主进程按书籍编号校验书库副本，工作目录在书库的 ConversionResume 下。按原书与选项的摘要隔离，拒绝链接替换。三种模式支持暂停和续做。正常退出保留可恢复进度，重新开始转换时清理超过七天的记录，成功或明确取消则清理该任务。可能因中断而需要重做尚未保存的工作。工作目录可能包含原页、识别稿和临时译文，预留足够磁盘空间，不要将其发给别人。书库备份含独立 EPUB、原书引用和疑点页码，不含工作目录或本机模型。
- 每本转换稿记录原书标识、语言、档位、翻译方式和对照版等属性。页边可从新版导出的 EPUB 校验来源后关联原 PDF。关联前检查是否会与既有笔记或白板冲突。关联不会把原书的划线移到识别稿中。
- 验证命令为 `"$D/.venv/bin/python" -I -B tests/scan_flow.py`、 `"$D/.venv/bin/python" -I -B tests/scan_adapter.py`、`npm test` 及 `npm run test:e2e -- -g 'local scan to EPUB|paired Chinese EPUB|opt-in English EPUB'`。封装前执行 `npm run build`，打包后检查资源子目录 `Contents/Resources/scan`。禁止将用户的原书、OCR 中间结果或模型环境打进安装包。

## DeepSeek 中文与双语

使用本机 book-translate 技能的可执行入口 `~/bin/book-translate` 和其已有的 OpenRouter 配置。页边不收集密钥，不记录正文和翻译器日志到界面。换机需另装该脚本、依赖和凭据。先在终端验证脚本可用，再在页边检查是否显示「用 DeepSeek 开始翻译」。请用可公开的短文作联调。不要在维护过程里发送读者的私人书籍。

选择 EPUB 时直接交给脚本。PDF 先转为原文 EPUB 或复用同选项的识别稿。只在主动启动或继续付费任务后将词表和正文发往服务商。脚本的覆盖率门槛设为 90%，验证新 EPUB 的路径和结构后单独入库。覆盖率只能提示漏译。断网或退出后未保存的请求可能要重发，已提交的请求无法撤回。脚本版本升级后应用中文与双语两种模式各测一遍。

## 本机英译中

英文原版只需要上面的识别环境。英文 PDF 选择「本机中译」并开始转换后调用离线翻译器。书架用原 PDF 编号、原语言、目标语言和是否附带原页区分版本。旧识别稿没有目标语言，含义为保留原文。从原 PDF 重新打开时不会沿用上次的翻译选项。

模型取自 [Argos 官方目录](https://github.com/argosopentech/argospm-index) 的 `translate-en_zh-1_9`，本机用 [CTranslate2](https://opennmt.net/CTranslate2/python/ctranslate2.Translator.html) 和 SentencePiece 推理。权重在用户目录中单独安装，不随应用、源码或书库备份分发。模型附带的 README 署名 Jörg Tiedemann 和 Santhosh Thottingal，_OPUS-MT — Building open translation services for the World_，EAMT 2020，原始模型许可为 CC BY 4.0。

迁移到新的 Apple 芯片 Mac 时先安装识别环境，再按需给翻译器建立独立虚拟环境。以下命令供首次安装使用，联网下载依赖与约 80 MB 的模型。下载校验失败时应停止安装。

```sh
set -e
T="$HOME/.local/share/scan-book-zh/en-zh"
mkdir -p "$T"
uv venv --python 3.11 "$T/.venv"
uv pip install --python "$T/.venv/bin/python" ctranslate2==4.7.1 sentencepiece==0.2.3
cd "$T"
curl --fail --location --proto '=https' --proto-redir '=https' https://argos-net.com/v1/translate-en_zh-1_9.argosmodel --output en-zh.zip
echo "433e7c4f034d87fbe2353161e05f18646d7999452f801a4e1f0378522b9850ab  en-zh.zip" | shasum -a 256 -c -
unzip -n en-zh.zip 'translate-en_zh-1_9/model/*' 'translate-en_zh-1_9/sentencepiece.model' 'translate-en_zh-1_9/README.md' 'translate-en_zh-1_9/metadata.json'
```

翻译器仅接收可处理的文字块。原图、表格和复杂公式保留在书内。数字不符、输出疑似含有排版指令、长句超出模型输入范围或未得到中文时，原段会保留并标记页码。所有段落都未能翻译时不导入中译稿。翻译组件不可用时仍可生成英文原版。机译不提供术语准确性保证。

## 修改问答时的核对顺序

1. 先用一个能稳定复现问题的失败测试描述预期，运行并确认失败原因。实现后运行这个测试和相关桌面测试，再整理实现。
2. 遇到模型回答异常，先确认书籍文字层、识别结果和预览。预览没有覆盖的问题可以换范围、扩展关键词或分批研读。
3. 预览正确但 CLI 调用失败时，查看「阅读设置」里的登录状态，确认模型名属于当前引擎。留空可恢复引擎默认选择。账号额度不足时可暂存问题，或主动选择另一引擎。
4. CLI 升级后，核对本机参数帮助、授权方式和事件结构。用原创样书分别跑普通问答、逐批提取和裁图测试，再核对来源跳转和持久化。
5. 发布前执行 验收记录 中的完整命令。只把已核对的安装包和源码归档用于交付。不得把书库、账号、代理设置、测试跟踪文件或私人书籍放进安装包。

## 对谈、长笔记与白板

Claude 在未冻结材料的普通全书、附近和自由对话中可复用进程。最多缓存两个空闲会话，各保留八分钟。线程、版本、范围、模式、模型配置和前轮记录必须匹配。全书对话由 `src/main/dialog.ts` 从当前书的索引构建目录摘要，最多两批、每批三段。检查追问去重时，比较实际发出的片段编号、原文和来源链接。指定材料、图片和手动预览使用明确范围。Codex 仍按请求准备独立材料。

阅读进度、划线、对谈和总笔记由版本组共享。以来源标识或手动关联建立关系，禁止只凭书名合并。原有划线保留归属和锚点，在当前版本按原页、引文及前后文投影。投影失败时在列表中保留回原版本的入口。对谈保留发起版本，每轮另记来源。书签按版本保留。备份与恢复需要一并测试纯文字、多附件、查询模板和旧版书库。Mermaid 在独立渲染环境中绘制并过滤输出。Excalidraw 及字体随应用分发。构建脚本同时生成 `dist/ThirdParty.txt`，更新依赖后检查声明、字体、图表与离线白板，运行安装包测试。

### 读书笔记与导图

`src/main/vault.ts` 读取本机读书面板的配置。测试档只认隔离书库内的 `Obsidian/`，不访问个人目录。未配置时继续本地使用。主进程串行读写，先提交 SQLite，再延迟合并同步请求。外部改动、离线重启、同名异著、私密属性、目录跳转、附件冲突与过期的合并请求均由 `tests/vault.test.ts` 覆盖。首次编辑时才创建新文档。同步关系属于本机，不在备份中携带个人路径。

`src/core/mindmap.ts` 校验单根嵌套的 Markmind rich 数据、父子关系和循环。白板使用 Excalidraw JSON，文件名含固定标识，标题只改链接别名。外部导入的文件保留原件。读书笔记里的普通链接不会触发任意文件读取。切换版本、导图、选文和冲突处理可参照 0.16.0 验收。

## 在本机升级

先在书架「阅读设置」中备份。退出页边后，在已构建并校验的工程中运行 `npm run install:local`。安装程序会检查原应用的标识与签名，并将旧应用放在工程的 `out/rollback/` 下。安装程序不搬动用户书库。旧应用未必能识别新字段，恢复旧版程序前务必保留最新数据备份。不要用旧数据库文件直接覆盖当前书库。

安装程序、源代码和书库是三份不同的内容。保留安装包与源码可复现当前版本。要迁移阅读进度、笔记和对谈，请另存书库备份。

## 让两个助手读取同一位置

[阅读连接](../src/main/reading-link.ts) 只接受阅读器提交的坐标或讲解摘要。分节和引用按书库索引取文。顶层文件按临时文件改名发布，书架状态为空。阅读停在同一页时每 45 秒续期。读取端检查应用进程、两分钟时限、私有目录、版本和当前正文文件标识。手动交接和 Agent 版导出复用 [资料管理](../src/main/desktop.ts) 的写入队列，滚动不改动整本正文。

本机使用 Node.js 和一份 [共享 Skill](../skills/connect-to-book-app/SKILL.md)。新机器在项目目录下执行以下命令，需要保留同名旧技能时先核对原目录。

```sh
mkdir -p "$HOME/.agents/skills" "$HOME/.claude/skills"
test ! -e "$HOME/.agents/skills/connect-to-book-app" && cp -R skills/connect-to-book-app "$HOME/.agents/skills/"
test ! -e "$HOME/.claude/skills/connect-to-book-app" && ln -s "$HOME/.agents/skills/connect-to-book-app" "$HOME/.claude/skills/connect-to-book-app"
node "$HOME/.agents/skills/connect-to-book-app/scripts/current.mjs"
```

可用 `node --import tsx --test tests/reading-link.test.ts tests/reading-ranges.test.ts tests/desktop.test.ts tests/guide-connection.test.ts` 检查读取与导出。桌面验证运行 `npm run test:e2e -- -g 'live reading|desktop discussion|原书和讲解独立记住位置|选文、问答回链|two answer choices'`。
