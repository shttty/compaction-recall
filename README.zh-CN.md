# compaction-recall

[English](https://github.com/shttty/compaction-recall/blob/main/README.md) | [简体中文](https://github.com/shttty/compaction-recall/blob/main/README.zh-CN.md)

[![npm 月下载量](https://img.shields.io/npm/dm/pi-compaction-recall)](https://www.npmjs.com/package/pi-compaction-recall)
[![npm 总下载量](https://img.shields.io/npm/d18m/pi-compaction-recall?label=total)](https://www.npmjs.com/package/pi-compaction-recall)

一个让 AI agent 从已压缩对话中找回细节的扩展。

摘要可能丢掉名字、数字和原话。compaction-recall 让模型搜索当前分支的原始消息，再展开相关证据，不替换 agent 自身的压缩机制，你也可以搭配自己喜欢的其他压缩方式。

- 本地内存检索：SQLite FTS5 在 Node worker 中运行，不持久化索引，不需要 embedding 服务，也不额外调用模型。
- 不破坏提示缓存：full 模式下，每轮用户消息查询一次，进入历史上下文中，不会对历史上下文进行编辑。
- 多语言词面检索：英文词干、中日文双字索引，其他文字按整词索引，IP、版本号这类点号串也能整串精确匹配；全角、半角写法经 NFKC 归一后互通。自动提示用 jieba 划定中文词边界。
- 两种模式：full 提供自动历史提示和三个工具；lite 只保留 grep 与原文展开，不启动索引或 worker。

## 安装

```sh
# Pi
pi install npm:pi-compaction-recall

# OMP
omp plugin install pi-compaction-recall
```

在 Pi 上需要 Node.js 24.18.0 或更高版本。装好就可以直接用，搜索在本地完成，所以不用准备 API key，也不用另外部署 embedding 服务。

## 它怎么工作

思路是把历史上下文当成一个数据库来检索。压缩之后，摘要照常留在上下文里，原始消息则作为可以查询的数据保留下来，模型需要哪一段就去查哪一段，而不是指望摘要把所有细节都记住。

假设你几小时前说过测试环境用 8443，因为 8080 被占了，后来这段对话被压缩掉了。等你再问“测试环境定的是哪个端口来着”，扩展会先拿这句话去查被压缩的消息，把最相关的几条原文片段附在你的问题后面，最多五条，每条都带着 ID。模型看到片段就知道该翻哪一条，打开原文确认之后再回答你。如果这几条都不对，它也可以换个说法自己接着搜。

近期也有研究得出了相近的结论。[Raw-RAG](https://arxiv.org/abs/2610.30755) 发现，直接检索原始对话，在多数测试里比更复杂的记忆系统答得更准；[ReFind](https://arxiv.org/abs/2608.12888) 同样保留原始聊天记录，只建关键词索引，再让模型自己反复搜索，效果可以和结构化的记忆系统相比。这两篇研究的是长期对话记忆，检索方式也和这里不完全相同，不过都说明原文本身就很值得保留。

模型手上有三个工具：

| 工具 | 用途 |
|---|---|
| `history_recall` | 按关键词搜索，可以同时给出几种说法，也可以排除某些词 |
| `history_expand` | 按 ID 打开原文，需要时连同前后几条一起看 |
| `history_grep` | 用正则表达式搜索 |

## 使用前要知道的

它是按字面匹配的，并不理解意思。不过模型可以自己换多个相近的关键词去检索，达到和语义检索类似的效果。

搜索范围是当前分支里已经被压缩的那部分，其他会话和放弃掉的分支不在内，你在当前分支里删掉或改写过的内容也不会再被翻出来。工具调用和工具输出都没有放进索引，不过 `history_grep` 仍能搜到工具名和参数，模型知道 ID 的话两者都能打开看，思考内容和图片则完全不包含。

虽然搜索在本地进行，但搜到的内容最后会进入模型的上下文，也就会发给你用的模型服务商。自动附上的片段还会保存在会话文件里，分享会话之前最好留意一下。

## 效果

我们从 [LongMemEval](https://huggingface.co/datasets/xiaowu0162/longmemeval) 里选了 16 道题，分成 DEV8 和 HARD8 两组，后一组更难。下面是用 `gpt-6-luna`（high）答一轮的结果，其中 `lite` 是只提供搜索工具、不自动附片段的模式：

| 模式 | DEV8 | HARD8 | 合计 |
|---|---:|---:|---:|
| Pi 原生 | 0/8 | 0/8 | 0/16 |
| lite | 2/8 | 0/8 | 2/16 |
| full（默认） | 7/8 | 3/8 | 10/16 |

### 历史最佳

同一个模型我们跑过不止一轮，这张表取的是每组题各自的最高分，所以合计并不是某一轮的实际成绩：

| 模式 | DEV8 | HARD8 | 两组各自最佳成绩之和 |
|---|---:|---:|---:|
| Pi 原生 | 2/8 | 0/8 | 2/16 |
| lite | 2/8 | 0/8 | 2/16 |
| full | 8/8 | 3/8 | 11/16 |

### 换个更强的模型

答得好不好，也要看模型自己的能力。后来我们又单独跑了一次 HARD8，让两个模型面对同样的压缩结果和同样的片段，差距相当明显：

| 答题模型 | 严格判分 | 人工复核后 |
|---|---:|---:|
| `gpt-6-luna`（high） | 1/8 | – |
| `gpt-6.3-astra`（max） | 5/8 | 8/8 |

严格判分只看最后的数字和标准答案是否一致，Astra 有三道题因此没有通过。不过我们逐条看下来，标准答案里的内容它都找到了，多算的那几项在对话里也确实提到过，所以复核时都算作答对：

- 问出价前看过几套房，标准答案是 4 套，它答了 5 套，多出来的是一月底开放日去看的一套公寓。
- 问玩游戏一共花了多少小时，标准答案是 145 小时。它先算出了 145，又把另外提到的几次游戏时间加进去，最后给的是 155 到 160 小时，同时说明了两部分可能有重复。
- 问过去一个月参加了几次艺术活动，标准答案是 4 次，它答了 6 次，多出来的两次在对话里提到过，只是没说具体日期。

题目毕竟不多，这些成绩只能当参考，不能等同于完整的 LongMemEval 分数。另外，前面那轮 16 道题用的是 0.1.0，之后的改动没有反映在里面。想自己跑一遍的话，可以看[评测指南](https://github.com/shttty/compaction-recall/blob/main/doc/benchmark.zh-CN.md)。

## 设置

大多数情况下用默认值就够了，所以扩展不会自动生成配置文件。如果想调整，可以在 agent 目录下新建 `extensions/compaction-recall.json`，写上要改的字段，然后重载。Pi 的 agent 目录是 `$PI_CODING_AGENT_DIR`，默认为 `~/.pi/agent`；OMP 用的是当前 profile 的 agent 目录，默认为 `~/.omp/agent`。

下面列出了全部字段和默认值：

```json
{
  "mode": "full",
  "jieba": true,
  "autoGate": 280,
  "snippetBudget": 240,
  "repeatInterval": 7,
  "recallTimeoutMs": 5000,
  "preindex": { "userCycles": 1, "toolRounds": 1 },
  "trace": false
}
```

| 配置项 | 默认值 | 说明 | 环境变量 |
|---|---|---|---|
| `mode` | `"full"` | 设为 `lite` 后不再自动附片段，也不建索引，只保留 `history_grep` 和 `history_expand`。 | `COMPACTION_RECALL_MODE`（`full`/`lite`） |
| `jieba` | `true` | 自动搜索时用 jieba 给中文分词，关掉后改用系统自带的 `Intl.Segmenter`。 | `COMPACTION_RECALL_JIEBA`（`on`/`off`） |
| `autoGate` | `280` | 消息超过这个长度就不自动附片段，因为长消息多半是在交代任务，容易带进不相关的历史。模型仍然可以自己搜。汉字按 2 计，其他字符按 1 计。 | `COMPACTION_RECALL_AUTO_GATE` |
| `snippetBudget` | `240` | 每条片段的长度上限，计算方式同上，自动附上的片段和 `history_recall` 的结果都受它控制。 | `COMPACTION_RECALL_SNIPPET_BUDGET` |
| `repeatInterval` | `7` | 一条原文附过之后，你接下来的这么多条消息里不再附它，免得同样的内容反复出现；`0` 表示不限制。压缩之后重新计数，`history_recall` 不受影响。 | `COMPACTION_RECALL_REPEAT_INTERVAL` |
| `recallTimeoutMs` | `5000` | 模型主动搜索时的超时时间，单位毫秒。已经开始的 SQLite 查询没法中途打断，所以实际返回可能会晚一些。 | `COMPACTION_RECALL_QUERY_TIMEOUT_MS` |
| `preindex.userCycles` | `1` | 每完成多少轮对话就提前更新一次索引，范围 `1`–`100`。它和下一项只要满足一个就会触发。 | `COMPACTION_RECALL_PREINDEX_TURNS` |
| `preindex.toolRounds` | `1` | 每完成多少批工具调用就提前更新一次索引，范围 `1`–`100`，同一批里的并行调用只算一次。 | `COMPACTION_RECALL_PREINDEX_TOOL_ROUNDS` |
| `trace` | `false` | 记录搜索诊断信息，需要同时设置下面的日志路径。日志里会有对话内容，请不要公开。 | 只能写在配置文件里 |
| `COMPACTION_RECALL_TIMING_FILE` | 未设置 | 耗时日志的保存路径，格式为 JSONL，不设置就不记录。 | 只能用环境变量 |

如果同一项在两边都设置了，以环境变量为准。除了 `mode` 和耗时日志，其余设置只在 `full` 模式下有效。更细的规则写在[参考文档](https://github.com/shttty/compaction-recall/blob/main/doc/PLUGIN.zh-CN.md)里。

## 开发

```sh
npm ci --ignore-scripts
npm run check
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s test -p 'test_*.py'
```

测试用的是合成数据和隔离的 agent 目录，不会碰到你自己的配置。真实评测则需要另外准备数据和模型服务，可能会产生费用。

## 许可

本项目采用 [MIT + NO CLAUDE（MITNC-1.0）](https://github.com/shttty/compaction-recall/blob/main/LICENSE)，用到的第三方软件和数据集见[第三方声明](https://github.com/shttty/compaction-recall/blob/main/THIRD_PARTY_NOTICES.zh-CN.md)。

## 下载量

npm 上的累计下载次数，每天更新一次。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/shttty/compaction-recall/npm-downloads/dark.svg">
  <img alt="下载量" src="https://raw.githubusercontent.com/shttty/compaction-recall/npm-downloads/light.svg">
</picture>
