# 页边 0.24 · 从选一本书到读完一章

## 最值得先看的四个项目

想看阅读界面的组织，先看 [Readest](https://github.com/readest/readest) 和 [Anx Reader](https://github.com/Anxcye/anx-reader)。想看原生 Mac 上侧栏、列表与阅读区的比例，直接看 [NetNewsWire](https://netnewswire.com/screenshots-mac-7.html) 的实机图。想讨论 AI 究竟该读到哪里，先看 [Paige](https://github.com/derekmpeterson/paige) 的读书进度控制。

这些项目提供了设计和技术上的参考。页边的插图、配色、提示词和实现独立完成，未将其他项目的源代码、图标、截屏或系统提示词放进应用。下表区分可核对的源文件和本次取舍。链接指向各项目维护分支，后续可能变更。

## 阅读界面和笔记

| 参考实现 | 可以借鉴的细节 | 页边的处理 |
| --- | --- | --- |
| [Readest](https://github.com/readest/readest/blob/main/apps/readest-app/src/app/reader/components/sidebar/AnnotationsToolbar.tsx#L230-L259) 的批注工具栏 | 在已有批注中检索与筛选 | 「阅读笔记」按标记、问答、章节筛选。同一问题的追问归到一起，保留首问和继续位置。 |
| [Anx Reader](https://github.com/Anxcye/anx-reader/blob/develop/lib/page/reading_page.dart#L995-L1045) 的阅读页 | 将提问面板放在阅读现场 | 宽屏并排，窄屏让目录、笔记或对谈从侧面打开。核对引文时暂时收起原书的空白对谈。 |
| [Foliate](https://github.com/johnfactotum/foliate/blob/gtk4/src/annotations.js#L256-L327) 的批注视图 | 搜索批注时仍能回到原位置 | 记住检索词、选中的追问、展开的答案和依据，回原文后可以原路返回。 |
| [NetNewsWire 的 Mac 窗口](https://github.com/Ranchero-Software/NetNewsWire/blob/main/Mac/MainWindow/MainWindowController.swift#L994-L1070) | 侧栏、条目和正文按任务分层 | 书架突出上次阅读，正文只在需要时展开辅助工具。将插画留给书架和选章，长篇正文尽量保持安静。 |
| [Zotero](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/elements/notesContext.js#L34-L75) 的笔记上下文 | 在阅读材料和笔记之间切换 | 讲解、私人笔记和原书分别存储。对谈内的「原文引用」和「其余检索材料」分开显示。 |
| [思源](https://github.com/siyuan-note/siyuan/blob/master/app/src/layout/dock/BacklinkContent.ts#L260-L292) 的反向链接 | 组织一处内容的多条关联 | 标记和问答保留原始小节、选文及来源，重写后尽可能重新定位。无法可靠复位时提示。 |

## 上下文、系统设计与提示词

| 参考实现 | 可借鉴的机制 | 页边的处理 |
| --- | --- | --- |
| [Paige](https://github.com/derekmpeterson/paige/blob/main/lib/book-context.ts#L7-L30) 和 [问题说明](https://github.com/derekmpeterson/paige/blob/main/lib/system-prompt.ts#L18-L34) | 通过阅读范围限制模型能看到的材料 | 先构造已选章节的原文范围，再取证据。明确问到范围外章时告知缺口。Agent 版按已选章节限定，已选章内可能涉及尚未读到的内容。 |
| [LlamaIndex](https://github.com/run-llama/llama_index/blob/main/llama-index-core/llama_index/core/query_engine/citation_query_engine.py#L322-L349) 的引用查询 | 将可查证的证据切成带编号的片段 | 保持第一个焦点引文原位置和原编号。对后续材料去重，短节在同一范围内补齐。固定编号能校验文字位置，判断是否忠实仍需读上下文。 |
| [Readest 的原文查找](https://github.com/readest/readest/blob/main/apps/readest-app/src/services/reedy/tools/lookupPassage.ts#L128-L149) | 避免重复返回同一处原文 | 二次检索只补未出现的区间。把上下文空间留给因果条件、日期与限定词。 |
| [Cove](https://github.com/moonlin1213/cove-book-forge-mcp/blob/main/src/cove_book_forge/analysis/service.py#L87-L118) 和 [缓存服务](https://github.com/moonlin1213/cove-book-forge-mcp/blob/main/src/cove_book_forge/forge/service.py#L64-L89) | 分段处理，保存可复用的中间产物 | 已审稿和待审稿分开保存。复用前校验章节、模型、选区、提示和引文。更换并发上限不影响命中。 |
| [Crossbill](https://github.com/Crossbill-App/crossbill-web/blob/main/backend/src/application/web_reader/locator_placement.py#L22-L27) 的原文定位 | 在资料变化时考虑锚点可靠性 | 原章节和字符偏移优先，只有可核验的文本才用于恢复。跨版本缺少可靠对应时引导回原版。 |
| [PageIndex](https://github.com/VectifyAI/PageIndex/blob/main/pageindex/page_index_classic.py#L929-L997) 的目录结构 | 用层级组织长文档的定位与检索 | 先解析卷、章、小节，再做本地检索。主题总结保留关键词，一般概览按全书分布取材。无需另建云端向量库。 |
| [rafjaf / summarize](https://github.com/rafjaf/summarize/blob/master/src/gemini-client.js#L45-L115) 的逐段生成 | 规划任务边界，再把要求说清楚 | 分析、讲解、审校分别给明确任务。写作按叙事、论证和说明差异调整，严格约束返回格式与出处，用留出样章检查。 |

## 有意保留的边界

- 没有把整库默认送去预处理。选书、搜索、勾选、选择模型均在本地，开始分析才进入模型流程。
- 没有把笔记自动并入讲解。问答沿用同一分支，明确要求回顾标记或既有问答时才查找相关记录。
- 限流与余额问题停下等待用户继续，避免不受控地消耗额度。结构或引用校验失败的回复有一次格式修正机会。
- 选章范围与阅读进度是两件事。读小说时想避免后文，建议每次只选择已经准备阅读的章节。
