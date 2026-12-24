# compaction-recall

[English](https://github.com/shttty/compaction-recall/blob/main/README.md) | [简体中文](https://github.com/shttty/compaction-recall/blob/main/README.zh-CN.md)

[![npm downloads per month](https://img.shields.io/npm/dm/pi-compaction-recall)](https://www.npmjs.com/package/pi-compaction-recall)
[![total npm downloads](https://img.shields.io/npm/d18m/pi-compaction-recall?label=total)](https://www.npmjs.com/package/pi-compaction-recall)

An extension that lets AI agents recover details from compacted conversations.

Summaries can lose names, numbers and exact wording. compaction-recall lets the model search the original messages on the current branch and open the relevant ones. It does not replace the agent's own compaction, and you can also combine it with any other compaction method you prefer.

- Local in-memory search: SQLite FTS5 runs in a Node worker, with no index on disk, no embedding service and no extra model calls.
- Keeps the prompt cache intact: in `full` mode, each user message is looked up once and the result becomes part of the context. Earlier context is never edited.
- Multilingual keyword search: English stemming, two-character indexing for Chinese and Japanese, and whole-word indexing for other scripts. Dotted strings such as IP addresses and version numbers can be matched exactly, and full-width and half-width forms are treated as the same through NFKC normalization. Automatic hints use jieba to find Chinese word boundaries.
- Two modes: `full` provides automatic history hints and three tools, while `lite` keeps only grep and opening original messages, without starting an index or worker.

## Install

```sh
# Pi
pi install npm:pi-compaction-recall

# OMP
omp plugin install pi-compaction-recall
```

On Pi you need Node.js 24.18.0 or later. It works as soon as it is installed, and since the search runs locally, there is no API key to set up and no embedding service to host.

## How it works

The idea is to treat past context as a database you can query. After compaction the summary stays in context as usual, while the original messages are kept as searchable data, so the model can look up the part it needs instead of relying on the summary to remember every detail.

Suppose you said a few hours ago that staging should use 8443 because 8080 was taken, and that part of the conversation has since been compacted. When you ask "which port did we pick for staging?", the extension first searches the compacted messages with your question and attaches the most relevant excerpts to it, up to five, each with an entry ID. That tells the model where to look, so it can open the original message and check before answering. If none of the excerpts are right, it can rephrase and keep searching on its own.

Recent research points in a similar direction. [Raw-RAG](https://arxiv.org/abs/2610.30755) found that retrieving directly from the raw conversation gave more accurate answers than more complex memory systems in most of its tests. [ReFind](https://arxiv.org/abs/2608.12888) also leaves the chat history as it is, builds only a keyword index and lets the model search repeatedly, with results comparable to structured memory systems. Both papers study long-term conversational memory and their retrieval methods differ from this one, but they do suggest that the original text is well worth keeping.

The model has three tools for this:

| Tool | Purpose |
|---|---|
| `history_recall` | Search by keyword, with alternative wordings and words to exclude |
| `history_expand` | Open an original entry by ID, along with its neighbors if needed |
| `history_grep` | Search with a regular expression |

## Good to know

The search matches words rather than meaning. However, the model can try several related keywords on its own, which gives results similar to semantic search.

It covers the compacted part of the current branch, but not other sessions or abandoned branches, and anything you removed or rewrote in the current branch stays hidden. Tool calls and tool output aren't indexed, although `history_grep` still searches tool names and arguments, and the model can open either one if it has the entry ID. Thinking and images are left out entirely.

While the search itself is local, whatever it finds ends up in the model's context and is therefore sent to your model provider. The attached excerpts are also saved in the session file, which is worth remembering before you share one.

## Results

We picked 16 questions from [LongMemEval](https://huggingface.co/datasets/xiaowu0162/longmemeval) and split them into two sets, DEV8 and the harder HARD8. This is one run answered by `gpt-6-luna` (high). In `lite` mode the model gets search tools, but no excerpts are attached for it:

| Mode | DEV8 | HARD8 | Total |
|---|---:|---:|---:|
| Pi native | 0/8 | 0/8 | 0/16 |
| lite | 2/8 | 0/8 | 2/16 |
| full (default) | 7/8 | 3/8 | 10/16 |

### Best results

We ran the same model more than once. This table takes the best score for each set, so the totals don't come from any single run:

| Mode | DEV8 | HARD8 | Total (best per set) |
|---|---:|---:|---:|
| Pi native | 2/8 | 0/8 | 2/16 |
| lite | 2/8 | 0/8 | 2/16 |
| full | 8/8 | 3/8 | 11/16 |

### With a stronger model

How well this works also depends on the model. We later ran HARD8 again with two models, giving both the same compacted sessions and the same excerpts, and the gap was large:

| Answer model | Strict | After manual review |
|---|---:|---:|
| `gpt-6-luna` (high) | 1/8 | – |
| `gpt-6.3-astra` (max) | 5/8 | 8/8 |

Strict scoring only checks whether the final number matches the reference answer, and Astra missed three questions that way. When we read those answers, however, it had found everything the reference counts, and the extra items it added really were mentioned in the conversation, so we accepted all three:

- Asked how many properties were viewed before making an offer, it said 5 instead of 4. The extra one was a condo seen at an open house in late January.
- Asked for the total hours spent playing games, it worked out the expected 145 first, then added some sessions mentioned elsewhere and ended up at 155 to 160, while noting that the two might overlap.
- Asked how many art events were attended in the past month, it said 6 instead of 4. The other two were mentioned in the conversation, just without exact dates.

With so few questions, treat these numbers as a rough indication rather than a full LongMemEval score. The 16-question run also used version 0.1.0, so later changes aren't reflected in it. If you want to run it yourself, see the [benchmark guide](https://github.com/shttty/compaction-recall/blob/main/doc/benchmark.md).

## Settings

The defaults are fine for most people, so the extension doesn't create a configuration file. If you want to change something, create `extensions/compaction-recall.json` in the agent directory with the fields you need, then reload. For Pi that directory is `$PI_CODING_AGENT_DIR`, which defaults to `~/.pi/agent`; for OMP it is the active profile's agent directory, `~/.omp/agent` by default.

These are all the fields with their default values:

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

| Setting | Default | Description | Environment variable |
|---|---|---|---|
| `mode` | `"full"` | With `lite`, no excerpts are attached and no index is built, leaving only `history_grep` and `history_expand`. | `COMPACTION_RECALL_MODE` (`full`/`lite`) |
| `jieba` | `true` | Uses jieba to split Chinese words in automatic searches. When off, the built-in `Intl.Segmenter` is used instead. | `COMPACTION_RECALL_JIEBA` (`on`/`off`) |
| `autoGate` | `280` | Messages longer than this get no excerpts, because long messages are usually task instructions and tend to pull in unrelated history. The model can still search on its own. Chinese characters count as 2, everything else as 1. | `COMPACTION_RECALL_AUTO_GATE` |
| `snippetBudget` | `240` | Maximum length of each excerpt, counted the same way. Applies to attached excerpts and `history_recall` results. | `COMPACTION_RECALL_SNIPPET_BUDGET` |
| `repeatInterval` | `7` | An entry attached as an excerpt isn't attached again for this many of your following messages, so the same lines don't keep showing up. `0` removes the limit. Compaction starts the count over, and `history_recall` isn't affected. | `COMPACTION_RECALL_REPEAT_INTERVAL` |
| `recallTimeoutMs` | `5000` | Timeout in milliseconds for searches the model makes itself. A SQLite query that has already started can't be interrupted, so the response may arrive a little later. | `COMPACTION_RECALL_QUERY_TIMEOUT_MS` |
| `preindex.userCycles` | `1` | Updates the index ahead of time after this many exchanges, from `1` to `100`. Reaching either this or the next limit triggers an update. | `COMPACTION_RECALL_PREINDEX_TURNS` |
| `preindex.toolRounds` | `1` | Updates the index ahead of time after this many batches of tool calls, from `1` to `100`. Parallel calls in one batch count once. | `COMPACTION_RECALL_PREINDEX_TOOL_ROUNDS` |
| `trace` | `false` | Records search diagnostics, and needs the log path below to be set. The log contains conversation text, so keep it private. | Configuration file only |
| `COMPACTION_RECALL_TIMING_FILE` | Unset | Where to write the timing log, in JSONL format. Nothing is logged if it is unset. | Environment only |

If something is set in both places, the environment variable wins. Apart from `mode` and the timing log, these settings only matter in `full` mode. The finer rules are in the [reference](https://github.com/shttty/compaction-recall/blob/main/doc/PLUGIN.md).

## Development

```sh
npm ci --ignore-scripts
npm run check
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s test -p 'test_*.py'
```

The tests use synthetic data and isolated agent directories, so they won't touch your own configuration. Live benchmarks need their own data and a model provider, and may cost money.

## License

This project is licensed under [MIT + NO CLAUDE (MITNC-1.0)](https://github.com/shttty/compaction-recall/blob/main/LICENSE). Third-party software and datasets are listed in [THIRD_PARTY_NOTICES.md](https://github.com/shttty/compaction-recall/blob/main/THIRD_PARTY_NOTICES.md).

## Downloads

Cumulative npm downloads, redrawn once a day.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/shttty/compaction-recall/npm-downloads/dark.svg">
  <img alt="Downloads" src="https://raw.githubusercontent.com/shttty/compaction-recall/npm-downloads/light.svg">
</picture>
