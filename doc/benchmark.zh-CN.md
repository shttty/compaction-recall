# 评测指南

[English](benchmark.md) | [简体中文](benchmark.zh-CN.md)

[项目说明](../README.zh-CN.md) | [配置与行为参考](PLUGIN.zh-CN.md)

这份文档分两半。前一半给人看，讲测的是什么、16 道题从哪来、怎么判分、成绩如何；后一半是一条从克隆仓库到看报告的操作路线，命令都能直接复制，把整份文档丢给 AI agent，让它照着做就行。评测代码在仓库的 `benchmark/` 目录里，不随 npm 包发布。

## 测什么

一段很长的对话被压缩之后，模型还能不能找回里面的细节。同一道题由同一个答题模型、在同一份压缩结果上答三遍，三遍之间只换扩展。Pi 原生什么都不装，模型只看得到摘要和压缩后留下的近期消息；lite 多了 `history_grep` 和 `history_expand`，要靠模型自己去翻原文；full 是默认模式，除了三个工具，还会自动附上历史片段。参考答案只交给裁判，答题模型看不到。

## 16 道题

题目取自 [LongMemEval](https://huggingface.co/datasets/xiaowu0162/longmemeval) 的 M 版本。每道题背后是五百段左右的历史会话，大约五千条消息、一百多万 token，远远装不进一个上下文窗口，压缩是躲不掉的。整个数据集跑下来太贵，我们只固定挑了 16 道，分成两组。

DEV8 是开发扩展时一直在用的 8 道题，其中 6 道问某次会话里提过的一个细节，另外 2 道考时间，一道问两样东西哪个先装好，一道问某次预订是几个月前的事。HARD8 则按规则 `hard8-turn-label-v2` 挑出来：先按数据集标注的证据位置和题型打分，取靠前的一批候选，再要求答案依据分散在至少两段注定会被压缩的历史里，而且不能落在最后保留下来的近期消息中。最后选中的 8 道里有 7 道要跨多次会话汇总，另一道考时间推算。题号和分组记在 [`manifest.json`](../benchmark/data/release-0.1.0/manifest.json) 里，抽题脚本直接读它；数据来源和许可见[同目录的说明](../benchmark/data/release-0.1.0/INDEX.md)。

## 怎么判分

每份答卷交给两位裁判模型，历史成绩用的是 `gpt-6-luna`（xhigh）和 `gpt-6.1-sol`（medium）。严格判分只认回答里明确选定的那一个最终答案：数量要一模一样，要列清单的必须不多不少，给了几个备选却不拍板，或者自己承认是猜的，都算错。此外还有一套独立的 1 到 10 分，给部分正确留点余地，两套互不影响。下面表里的数字都是严格判分答对的题数，主表那一轮两位裁判给出的题数完全一致。

## 成绩

下面是用 `gpt-6-luna`（high）答一轮的结果，压缩摘要也由它生成，每道题在固定的位置压缩三次。这一轮的逐题指标（不含题目和回答正文）在 [`lme16-current-three-arms-20261006.json`](../benchmark/data/lme16-current-three-arms-20261006.json)。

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

## 读这些数字时要留意

题目只有 16 道，DEV8 又是开发时反复用过的，所以这些成绩只能当参考，既不等于完整的 LongMemEval 分数，也谈不上独立测试。主表用的是 0.1.0，之后的改动没有反映在里面。换强模型那一轮用的是另一批快照，每道题压缩了七次，所以里面 Luna 的成绩和主表对不上。

自己重跑的话，数字不会和这里一样。摘要是现场生成的，不可能逐字相同；现在的快照脚本又让 Pi 按上下文阈值决定在哪里压缩，一道题大约压七次，而主表那一轮只压三次。另外有三道题的参考答案我们当时核对后改过：`28dc39ac` 的原答案漏算了历史里明确提到的一段游戏时长；`gpt4_731e37d7` 有一个活动的日期晚于提问时间，现在算不算它都接受；`778164c6` 的题面和对话内容对不上，改过的答案写明了认哪一个。抽题脚本写出的是数据集原样的答案，所以这三题的判分可能和表里不同，看报告时要单独核一下。

## 动手跑

下面的步骤按顺序执行。真实运行会花模型费用（第 6 步生成快照，第 8 步答题和判分），开跑前先告诉用户。

需要 Linux（cgroup v2 加 systemd 用户服务）、Node.js 24.18.0 以上、Python 3，数据集本身要占 2.7 GB 磁盘。仓库、工作目录和 `TMPDIR` 都不要放在任何 `.cache` 目录下面，否则 runner 冻结依赖时会漏掉文件。

### 1. 克隆、装依赖、建工作目录

```sh
git clone https://github.com/shttty/compaction-recall.git
cd compaction-recall
npm ci --ignore-scripts
export BENCH="$HOME/lme16-bench"
mkdir -p "$BENCH/profile"
```

之后的命令都在仓库根目录执行。`$BENCH` 放数据、配置和结果，必须在仓库外面；换了终端记得重新 `export`。

### 2. 离线自检

```sh
npm run check
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s test -p 'test_*.py'
node benchmark/smoke.mjs --three-arms "$PWD" "$BENCH/smoke"
```

三条都不调用模型。最后一条拿合成数据把三种模式接到真实的 Pi SDK 上走一遍，`$BENCH/smoke` 事先不能存在。

### 3. 下载数据集

```sh
curl -L --fail -o "$BENCH/longmemeval_m" \
  https://huggingface.co/datasets/xiaowu0162/longmemeval/resolve/2ec2a557f339b6c0369619b1ed5793734cc87533/longmemeval_m
echo "fb5413e3b077c62927daab794836991a2fcfa61ceacab57dc679fb02daaff2d9  $BENCH/longmemeval_m" | sha256sum -c -
```

链接钉在固定的 revision 上，要的是原始版本，不是 cleaned 版。

### 4. 抽题

```sh
python3 benchmark/extract_lme16.py --source "$BENCH/longmemeval_m" --output "$BENCH/lme16"
```

脚本先核对 SHA-256，再逐条解析，不会把整个文件读进内存，不到一分钟就结束。抽出来的内容约 80 MB，原始文件之后可以删掉。目录长这样：

```text
$BENCH/lme16/data/{dev8,hard8}/manifest.json           本组题号，按运行顺序
$BENCH/lme16/data/{dev8,hard8}/<题号>/question.json    题面和提问时间
$BENCH/lme16/data/{dev8,hard8}/<题号>/corpus.json      历史会话
$BENCH/lme16/data/{dev8,hard8}/<题号>/answer.json      参考答案，只给裁判
```

### 5. 写模型配置

要写两样东西：一份评测配置说明用哪些模型，一个 profile 目录放 Pi SDK 读的模型定义和密钥。下面照历史成绩用的模型写。

`$BENCH/models.json`：

```json
{
  "answer": { "provider": "openai", "model": "gpt-6-luna", "effort": "high" },
  "judges": {
    "luna": { "provider": "openai", "model": "gpt-6-luna", "effort": "xhigh" },
    "sol": { "provider": "openai", "model": "gpt-6.1-sol", "effort": "medium" }
  },
  "profiles": { "answer": "profile", "luna": "profile", "sol": "profile" },
  "protocol": { "reserve_tokens": 16384, "overhead_tokens": 4096 },
  "system_prompt": "You are a helpful assistant."
}
```

`answer` 同时负责生成压缩快照；`luna`、`sol` 只是两位裁判的代号，填什么模型都行。`profiles` 里的相对路径从这个配置文件所在的目录算起，三个可以指向同一处。

`$BENCH/profile/models.json`：

```json
{
  "providers": {
    "openai": {
      "baseUrl": "https://api.openai.com/v1",
      "api": "openai-responses",
      "models": [
        { "id": "gpt-6-luna", "reasoning": true, "contextWindow": 200000, "maxTokens": 16384,
          "thinkingLevelMap": { "xhigh": "xhigh" } },
        { "id": "gpt-6.1-sol", "reasoning": true, "contextWindow": 200000, "maxTokens": 16384 }
      ]
    }
  }
}
```

`$BENCH/profile/auth.json`，写完 `chmod 600`：

```json
{ "openai": { "type": "api_key", "key": "sk-..." } }
```

密钥得直接写进文件，因为 runner 启动子进程时会清掉环境变量，`$OPENAI_API_KEY` 这种引用读不到。换服务商就改 provider 名、`baseUrl`、`api`（比如 `openai-completions`、`anthropic-messages`）和模型 id，几个文件里的名字要对得上。另外有两条硬要求：做压缩的模型 `contextWindow` 必须写 200000，快照脚本只认这个值；用到的思考档位要在模型定义里开出来，也就是 `reasoning: true`，`xhigh` 和 `max` 还得在 `thinkingLevelMap` 里列出。

### 6. 生成压缩快照（花钱）

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/snapshots.py --config "$BENCH/models.json" \
    --data-root "$BENCH/lme16" --output "$BENCH/snapshots" --workers 8
```

脚本把每道题的历史按时间顺序一条条喂给 Pi，在哪里压缩、摘要写什么都由 Pi 原生的自动压缩决定，题面不会混进历史。一道题大约压七次，16 道题加起来是两百次左右的摘要请求，每次的输入都很长，这一步花费不小。`--workers` 是同时处理的题数（1 到 8），服务商容易限流就调低，不过要在第一次运行时定好，续跑时不能改。全部成功时最后一行是 `{"state": "complete", "completed": 16, "failures": 0}`。中途断了可以用同一条命令续跑，做完的题直接复用；但失败过的题、断在请求半路的题不会自动重发，这时要换一个新的 `--output`。

### 7. 准备和预检（不花钱）

```sh
python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
  --snapshot-source "$BENCH/snapshots" --output "$BENCH/run" --arm all --stage prepare

systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$BENCH/snapshots" --output "$BENCH/run" --arm all --stage preflight
```

`prepare` 把源码、依赖、题目、配置和快照的哈希冻结下来。`preflight` 再走一步，让 Pi SDK 按三种模式各组装一次请求，在发出去之前拦住，所以模型名、思考档位或 profile 写错了会在这里暴露，密钥对不对则要到真跑时才知道。两条命令最后都打印一行各模式的状态，依次应该是 `prepared` 和 `serialization-complete`。

### 8. 真跑（花钱）

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$BENCH/snapshots" --output "$BENCH/run" --arm all --stage flow
```

三种模式依次跑。每种模式先答第一题并判分，这一题走通了才放开剩下的 15 道，严格判分全部完成后再打 1 到 10 分，一整轮是 48 份答卷和 192 次判分。想先花小钱确认整条路是通的，可以把 `flow` 换成 `pilot`，只跑每种模式的第一题，之后换回 `flow`，这一题直接复用。三种模式都是 `complete` 时退出码为 0；某个模式没跑完整，后面的就不再开始。

### 9. 看报告

每种模式一个目录，`$BENCH/run/pi-native`、`pi-lite`、`pi-full`，里面的 `REPORT.md` 是总表，`aggregate.json` 有逐题和分组结果。要和上面的表对照，就看两组各答对几道：

```sh
for arm in pi-native pi-lite pi-full; do
  python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(r["arm"], {g: s["strict"]["luna"]["correct"] for g, s in r["subsets"].items()})' \
    "$BENCH/run/$arm/aggregate.json"
done
```

报告里的 failed 和 pending 是没判上，不等于答错，正确率只按判上的题算。前面说的三道改过参考答案的题要单独看一眼。报告还记了答题进程的峰值内存；需要重新生成时跑 `python3 benchmark/report.py --run "$BENCH/run/pi-full"`。

### 续跑和失败

同样的命令和目录可以直接续跑，做完的阶段按哈希校验后复用，不会再发请求。源码、题目、配置、快照或 `--workers` 有任何变化，或者某个请求发出去之后结果不明，runner 会拒绝续跑，这时换一个新的 `--output`，不要去删账本、改清单。服务商以超出上下文或输出上限为由拒绝请求时，runner 停止派发新题，也不重试。

## 其他用法

### 中文题

仓库里只公开了 16 道题的中文题面，在 `benchmark/data/release-0.1.0/lme16/zh/`。中文的压缩快照，以及用来绑定提示词和参考答案的历史答卷目录都没有公开，得自己有。有的话，先把题面复制进各题目录，再指过去：

```sh
for split in dev8 hard8; do
  for file in benchmark/data/release-0.1.0/lme16/zh/$split/*.json; do
    cp "$file" "$BENCH/lme16/data/$split/$(basename "$file" .json)/question-zh.json"
  done
done

systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --dataset LME16-Chinese --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$ZH_SNAPSHOTS" --baseline-source "$ZH_BASELINE" \
    --output "$BENCH/run-zh" --arm all --stage flow
```

### 第三方 Pi package

`--arm package` 用同一批题和快照评测别的 Pi 扩展。`--package-root` 指向装好依赖的包目录（解包后 `npm ci --omit=dev`，没有 lockfile 就用 `npm install --omit=dev`），包的 `package.json` 要声明 `pi.extensions`；这个参数可以重复，按给出的顺序一起加载。默认是 `--compression native`，复用原生快照；改成 `--compression package` 就由包自己的压缩钩子在同样的位置压缩，这条路不允许调用任何模型。这一路的报告除了峰值内存，还有工具调用耗时；`package` 压缩时也记压缩耗时。

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$BENCH/snapshots" --package-root "$PACKAGE_ROOT" \
    --arm package --output "$BENCH/run-package" --stage preflight
```

预检通过后把 `preflight` 换成 `flow`。只想离线试几道题，可以在预检时加 `--question-id <题号>`（可重复），这样的输出目录不能接着用于完整运行。

### SWE-chat

另有 8 道 SWE-chat 回忆题，是从本地的编码会话里派生的，不是上游现成的问答集，题目和快照都没有公开。手上有 `freeze.json`、`questions.json`、`gold.json` 和题目引用的快照时这样跑：

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --dataset SWE-chat --config "$BENCH/models.json" \
    --data-root "$SWE_DATA_ROOT" --output "$BENCH/run-swe" --arm pi-full --stage flow
```
