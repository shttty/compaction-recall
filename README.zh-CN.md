# compaction-recall

[English](https://github.com/shttty/compaction-recall/blob/main/README.md) | [简体中文](https://github.com/shttty/compaction-recall/blob/main/README.zh-CN.md)

一个让 AI agent 从已压缩对话中找回细节的扩展。

摘要可能丢掉名字、数字和原话。compaction-recall 让模型搜索当前分支的原始消息，再展开相关证据，不替换 agent 自身的压缩机制。

- **本地检索**：默认使用内存 SQLite。可在 `compaction-recall.json` 指定 `databasePath` 复用磁盘词项，不需要额外模型。
- **不破坏提示缓存**：每条用户消息只查一次，提示记录在会话里，之后的请求、工具循环和恢复会话都原样重发同一份字节。
- **多语言词面检索**：英文词干、中日文双字索引，其他文字按整词索引，IP、版本号这类点号串也能整串精确匹配；全角、半角写法经 NFKC 归一后互通。自动提示用 jieba 划定中文词边界。
- **两种模式**：`full` 提供自动历史提示和三个工具；`lite` 只保留 grep 与原文展开，不启动索引或 worker。

## 安装

支持 Pi 和 OMP（oh-my-pi）。

### Pi

需要 [Pi](https://github.com/badlogic/pi-mono) 和 **Node.js >=24.18.0**，已在 **Pi SDK 1.4.0** 上测试。

从 npm 安装：

```sh
pi install npm:pi-compaction-recall
```

### OMP

已在 OMP **18.22.2** 中加载打包后的扩展测试。

```sh
omp plugin install pi-compaction-recall
```

### 配置文件

配置文件位于宿主 agent 目录下的插件目录：`<agent 目录>/extensions/compaction-recall.json`。Pi 的 agent 目录是 `$PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）；OMP 是当前 profile 的 agent 目录（默认 `~/.omp/agent`）。**配置文件不会自动生成**，需要调整时手动创建；不创建则使用默认值或环境变量。

## 工具

`full` 模式下，每条用户消息最多配一次简短的历史定位提示：提示追加在发给模型的那条消息末尾，并记录在会话里，之后的请求原样重发；会话里存的消息本身不变。来自其他会话或插件的消息（输入来源为 `extension`）不配提示。由模型决定是否继续搜索或展开。

宿主提供摘要图时，`history_expand` 还可展开 `roots` 或 `dag:` ID。full 模式的提示和 `history_recall` 分别给原文、摘要排名。首屏默认 `scope: "both"`，翻页时指定 `scope: "messages"` 或 `"summaries"`，用该路的 `nextOffset` 续查。摘要只当线索，精确事实回到原文核对。

摘要图重建失败时，自动提示仍检索原文。`history_recall` 会单独标明摘要不可用，不影响原文命中。

| 工具               | 作用                         |
| ---------------- | -------------------------- |
| `history_recall` | 用概念组、替代词和排除词检索已压缩历史。       |
| `history_expand` | 按 ID 读取原始条目，可包含相邻条目并翻页。    |
| `history_grep`   | 独立使用 JavaScript 正则表达式搜索历史。 |

## 配置

未填项用默认值，环境变量优先于配置文件，修改后重载。

| 配置项                             | 默认值      | 说明                                                                 | 环境变量覆盖                                   |
| ------------------------------- | -------- | ------------------------------------------------------------------ | ---------------------------------------- |
| `mode`                          | `"full"` | `full` 提供自动提示和三个工具；`lite` 只保留 grep/expand。                         | `COMPACTION_RECALL_MODE`（`full`/`lite`）  |
| `jieba`                         | `true`   | 用 jieba 为自动查询划定汉字词边界；关闭时改用 `Intl.Segmenter`。                                         | `COMPACTION_RECALL_JIEBA`（`on`/`off`）    |
| `autoGate`                      | `280`    | 用户消息超过此长度时，按长任务指示处理，跳过自动召回以避免带入无关历史；模型仍可主动调用工具查询（汉字计 2，其余码点计 1）。   | `COMPACTION_RECALL_AUTO_GATE`            |
| `snippetBudget`                 | `240`    | 控制自动提示和 `history_recall` 每条结果展示的原文片段长度，越大允许展示的片段越长（汉字计 2，其余码点计 1）。 | `COMPACTION_RECALL_SNIPPET_BUDGET`       |
| `recallTimeoutMs`               | `5000`   | 主动 recall 超时门槛，单位毫秒，不能抢占 native MATCH。                             | `COMPACTION_RECALL_QUERY_TIMEOUT_MS`     |
| `preindex.userCycles`           | `10`     | 完成多少轮用户交互后预热，范围 `1`–`100`，两个预热门槛满足任一即触发。                           | `COMPACTION_RECALL_PREINDEX_TURNS`       |
| `preindex.toolRounds`           | `10`     | 完成多少批工具调用后预热，范围 `1`–`100`，同批并行调用只计一次。                              | `COMPACTION_RECALL_PREINDEX_TOOL_ROUNDS` |
| `trace`                         | `false`  | 记录带内容的 recall 诊断，需同时指定计时文件，日志应私密保存。                                | 仅文件配置                                    |
| `COMPACTION_RECALL_TIMING_FILE` | 未设置      | JSONL 计时日志路径，不设则不记录计时。                                             | 仅环境变量                                    |

检索、预热和 trace 配置只对 `full` 模式生效。细节见 [配置与行为参考](https://github.com/shttty/compaction-recall/blob/main/doc/PLUGIN.zh-CN.md)。

## 范围与隐私

- 只搜索**当前分支**的已压缩历史，不跨会话或被放弃的分支。
- 独立版索引用户/助手正文及助手工具名和参数，仅在宿主提供摘要图时额外索引摘要节点。不索引思考、图片或工具结果正文；可读工具结果仍可按 ID 展开。
- 遵循分支内的上下文编辑：省略的条目不可见，替换内容会遮住原文。
- 提示和工具结果会进入模型上下文，可能发送给模型服务商；`lite` 只关闭自动提示，不阻止主动检索的历史被发送。
- 提示记录（`compaction-recall:hint:v1` custom entry）写在会话文件里，内容就是提示文本，会引用更早的消息。宿主组上下文和生成压缩摘要时都不读它；只重放最近一次压缩之后的记录。

查不到不代表从未提到，重要信息应展开原文核实。诊断 trace 可能包含对话内容，不应公开上传。

## 评测

评测使用 [LongMemEval](https://huggingface.co/datasets/xiaowu0162/longmemeval) 的部分题目。仓库包含 16 道中文题面译文、来源标识、处理说明、结果指标和复现脚本；原始语料及其他完整评测输入需另行获取。

答题模型：`gpt-6-luna`（high）。表中为答对题数 / 总题数，DEV8 和 HARD8 各 8 题。

### 历史最佳

| 模式    | DEV8 | HARD8 | 峰值合计  |
| ----- | ----:| -----:| -----:|
| Pi 原生 | 2/8  | 0/8   | 2/16  |
| lite  | 2/8  | 0/8   | 2/16  |
| full  | 8/8  | 3/8   | 11/16 |

### 随机测试

固定英文 LongMemEval_M 题集上的单轮实测。原生基线仅使用压缩后保留的上下文，不提供历史检索工具。

| 模式    | DEV8 | HARD8 | 合计    |
| ----- | ----:| -----:| -----:|
| Pi 原生 | 0/8  | 0/8   | 0/16  |
| lite  | 2/8  | 0/8   | 2/16  |
| full  | 7/8  | 3/8   | 10/16 |

这是小规模开发集成绩，不代表完整 LongMemEval 跑分或稳定召回准确率。随机测试用的是 0.1.0 候选版本（2026-10-06，Pi SDK 1.0.0）；两张表都没有反映之后的行为改动。

运行命令和输入要求见 [benchmark 指南](https://github.com/shttty/compaction-recall/blob/main/doc/benchmark.zh-CN.md)。

## 开发

```sh
npm ci --ignore-scripts
npm run check
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s test -p 'test_*.py'
```

测试使用合成数据与隔离的 agent 目录。真实评测需要外部数据和模型服务配置，可能产生模型 API 费用。

## 许可

[MIT](https://github.com/shttty/compaction-recall/blob/main/LICENSE)。第三方软件与数据集的归属说明见 [第三方声明](https://github.com/shttty/compaction-recall/blob/main/THIRD_PARTY_NOTICES.zh-CN.md)。
