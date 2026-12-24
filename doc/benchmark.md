# Benchmark guide

[English](benchmark.md) | [简体中文](benchmark.zh-CN.md)

[Project overview](../README.md) | [Configuration and behavior reference](PLUGIN.md)

The first half of this guide is for readers: what the benchmark measures, where the 16 questions come from, how answers are judged and how we did. The second half is a single path from cloning the repository to reading the report, with commands you can paste as they are, so you can hand the whole document to an AI agent and let it follow along. The code lives in `benchmark/` in the repository and is not part of the npm package.

## What it measures

The question is whether a model can still recover details once a long conversation has been compacted. The same answer model gets each question three times over the same compacted session, and the only thing that changes is the extension. With Pi native there is none, so the model sees only the summary and the recent messages that survived compaction. `lite` adds `history_grep` and `history_expand`, which the model has to use on its own to dig into the original text. `full` is the default mode: besides all three tools, history excerpts are attached automatically. Reference answers go to the judges only, never to the answer model.

## The 16 questions

They come from the M version of [LongMemEval](https://huggingface.co/datasets/xiaowu0162/longmemeval). Behind each question are about five hundred past sessions, roughly five thousand messages or well over a million tokens, far more than fits in one context window, so compaction is unavoidable. Running the whole dataset would cost too much, so we fixed 16 questions and split them into two sets.

DEV8 is the set we kept using while building the extension. Six of its questions ask for a detail mentioned in one session; the other two are about time, one asking which of two devices was set up first and the other how many months ago a booking was made. HARD8 was picked by a rule called `hard8-turn-label-v2`: candidates were scored from the dataset's evidence labels and question types, and from the top of that list we required the evidence to be spread over at least two parts of the history that were bound to be compacted, with none of it among the recent messages that are kept. Seven of the eight that came out need information gathered from several sessions, and the eighth is about working out time spans. The IDs and their grouping are recorded in [`manifest.json`](../benchmark/data/release-0.1.0/manifest.json), which the extraction script reads directly. Sources and licenses are described [next to it](../benchmark/data/release-0.1.0/INDEX.md) (in Chinese).

## How answers are judged

Two judge models grade every answer; our recorded runs used `gpt-6-luna` (xhigh) and `gpt-6.1-sol` (medium). Strict judging accepts only the one final answer the response clearly commits to. Counts have to be exact, required lists must be complete with nothing extra, and offering several alternatives without choosing, or admitting to a guess, counts as wrong. A separate 1–10 grade leaves room for partial credit and doesn't affect the strict one. All numbers in the tables below are strict correct counts, and the two judges agreed on those counts for the main table.

## Results

This is one run answered by `gpt-6-luna` (high), which also wrote the compaction summaries, with three compactions at fixed points in every question. Per-question metrics for it, without question or answer text, are in [`lme16-current-three-arms-20261006.json`](../benchmark/data/lme16-current-three-arms-20261006.json).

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

## Before you read too much into the numbers

Sixteen questions is a small sample, and DEV8 was used over and over during development, so treat these results as a rough indication. They are neither a full LongMemEval score nor an independent test. The main table was measured on version 0.1.0 and doesn't reflect later changes. The stronger-model run used a different set of compacted sessions, with seven compactions per question, which is why Luna's score there doesn't line up with the main table.

A run of your own won't reproduce these figures exactly. Summaries are generated afresh and will never match word for word, and the current snapshot script lets Pi decide where to compact from its context threshold, about seven times per question, whereas the main table's run compacted three times. We also corrected three reference answers after checking them: the original for `28dc39ac` left out some playing time that the history states outright; `gpt4_731e37d7` involves an event dated after the question, so both counting and not counting it are accepted; and the wording of `778164c6` doesn't quite match the conversation, so the corrected reference spells out which answer counts. The extraction script writes the dataset's original answers, which means these three may be judged differently from the tables, so check them separately when you read the report.

## Running it

Follow the steps in order. Real runs cost money in model fees (step 6, building snapshots, and step 8, answering and judging), so tell the user before starting them.

You need Linux with cgroup v2 and systemd user services, Node.js 24.18.0 or later, Python 3 and 2.7 GB of disk for the dataset. Don't put the repository, the work directory or `TMPDIR` anywhere under a `.cache` directory, or the runner will leave files out when it freezes dependencies.

### 1. Clone, install, create a work directory

```sh
git clone https://github.com/shttty/compaction-recall.git
cd compaction-recall
npm ci --ignore-scripts
export BENCH="$HOME/lme16-bench"
mkdir -p "$BENCH/profile"
```

Run everything else from the repository root. `$BENCH` holds data, configuration and results and has to be outside the repository; export it again if you open a new shell.

### 2. Offline self-check

```sh
npm run check
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s test -p 'test_*.py'
node benchmark/smoke.mjs --three-arms "$PWD" "$BENCH/smoke"
```

None of these calls a model. The last one wires all three modes into the real Pi SDK using synthetic data; `$BENCH/smoke` must not exist yet.

### 3. Download the dataset

```sh
curl -L --fail -o "$BENCH/longmemeval_m" \
  https://huggingface.co/datasets/xiaowu0162/longmemeval/resolve/2ec2a557f339b6c0369619b1ed5793734cc87533/longmemeval_m
echo "fb5413e3b077c62927daab794836991a2fcfa61ceacab57dc679fb02daaff2d9  $BENCH/longmemeval_m" | sha256sum -c -
```

The URL is pinned to one revision. This is the original release, not the cleaned one.

### 4. Extract the questions

```sh
python3 benchmark/extract_lme16.py --source "$BENCH/longmemeval_m" --output "$BENCH/lme16"
```

The script checks the SHA-256 first and then parses one record at a time, never loading the whole file, and finishes within a minute. The result takes about 80 MB, after which you can delete the download. It looks like this:

```text
$BENCH/lme16/data/{dev8,hard8}/manifest.json        question IDs of the set, in run order
$BENCH/lme16/data/{dev8,hard8}/<id>/question.json   question and the date it is asked
$BENCH/lme16/data/{dev8,hard8}/<id>/corpus.json     past sessions
$BENCH/lme16/data/{dev8,hard8}/<id>/answer.json     reference answer, for judges only
```

### 5. Write the model configuration

There are two things to write: a benchmark configuration naming the models, and a profile directory with the model definitions and key that the Pi SDK reads. The example uses the models of our recorded runs.

`$BENCH/models.json`:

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

The `answer` model also writes the compaction summaries. `luna` and `sol` are just the names of the two judge slots and can hold any model. Relative `profiles` paths start from the directory of this file, and all three may point to the same place.

`$BENCH/profile/models.json`:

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

`$BENCH/profile/auth.json`, followed by `chmod 600`:

```json
{ "openai": { "type": "api_key", "key": "sk-..." } }
```

The key has to be written into the file itself, because the runner clears the environment of its subprocesses and a reference such as `$OPENAI_API_KEY` resolves to nothing. For another provider, change the provider name, `baseUrl`, `api` (for example `openai-completions` or `anthropic-messages`) and model IDs, keeping the names consistent across the files. Two requirements are strict: the compaction model must declare `contextWindow` as 200000, the only value the snapshot script accepts, and every thinking level you use must be enabled in the model definition, which means `reasoning: true`, plus an entry in `thinkingLevelMap` for `xhigh` and `max`.

### 6. Build compaction snapshots (costs money)

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/snapshots.py --config "$BENCH/models.json" \
    --data-root "$BENCH/lme16" --output "$BENCH/snapshots" --workers 8
```

The script feeds each question's history to Pi one message at a time, in chronological order. Pi's own automatic compaction decides where to cut and what the summary says, and the question itself never enters the history. That is about seven compactions per question, or roughly two hundred summary requests with very long inputs across the 16, so this step isn't cheap. `--workers` sets how many questions run at once (1 to 8). Lower it if your provider tends to rate limit, but decide before the first run, because it can't change on resume. When everything succeeds, the last line is `{"state": "complete", "completed": 16, "failures": 0}`. If the run is interrupted, the same command resumes it and reuses finished questions. Questions that failed, or were cut off in the middle of a request, are not sent again automatically; for those, start over with a new `--output`.

### 7. Prepare and preflight (free)

```sh
python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
  --snapshot-source "$BENCH/snapshots" --output "$BENCH/run" --arm all --stage prepare

systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$BENCH/snapshots" --output "$BENCH/run" --arm all --stage preflight
```

`prepare` freezes hashes of the source, dependencies, questions, configuration and snapshots. `preflight` goes one step further and has the Pi SDK assemble a request for each mode, stopping it before it is sent, so a wrong model name, thinking level or profile shows up here; a wrong key only shows up in a real run. Each command ends with one line giving the state of every mode, `prepared` and then `serialization-complete`.

### 8. Run it (costs money)

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$BENCH/snapshots" --output "$BENCH/run" --arm all --stage flow
```

The modes run one after another. Each answers and judges its first question, goes on to the other fifteen only if that worked, and adds the 1–10 grades once all strict judging is done, for 48 answers and 192 judgments in total. To check the whole path cheaply first, replace `flow` with `pilot`, which runs only the first question of each mode, then switch back to `flow` and that question is reused. The exit code is 0 when all three modes are `complete`; if one falls short, the following ones don't start.

### 9. Read the report

Each mode has its own directory, `$BENCH/run/pi-native`, `pi-lite` and `pi-full`, where `REPORT.md` is the overview and `aggregate.json` holds per-question and per-set results. To compare with the tables above, look at how many each set got right:

```sh
for arm in pi-native pi-lite pi-full; do
  python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(r["arm"], {g: s["strict"]["luna"]["correct"] for g, s in r["subsets"].items()})' \
    "$BENCH/run/$arm/aggregate.json"
done
```

`failed` and `pending` in the report mean that no grade was obtained, which is not the same as a wrong answer, and accuracy counts graded questions only. Look at the three corrected questions separately. The report also records the peak memory of answer processes, and `python3 benchmark/report.py --run "$BENCH/run/pi-full"` rebuilds it.

### Resuming and failures

The same command on the same directory resumes a run; finished phases are verified by hash and reused without new requests. The runner refuses if the source, questions, configuration, snapshots or `--workers` changed, or if a request went out and its outcome is unknown. In that case use a new `--output` rather than deleting ledgers or editing manifests. When a provider rejects a request for exceeding the context or output limit, the runner stops starting new questions and doesn't retry.

## Other uses

### Chinese questions

Only the Chinese wording of the 16 questions is public, in `benchmark/data/release-0.1.0/lme16/zh/`. The Chinese compaction snapshots and the earlier answer run that binds prompts and references are not, so you need your own. With those in hand, copy the questions into place and point the runner at them:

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

### Third-party Pi packages

`--arm package` evaluates another Pi extension on the same questions and snapshots. Point `--package-root` at the package directory with its dependencies installed (`npm ci --omit=dev` after unpacking, or `npm install --omit=dev` if there is no lockfile); its `package.json` must declare `pi.extensions`, and repeating the option loads several packages in that order. The default, `--compression native`, reuses the native snapshots. With `--compression package` the package's own compaction hooks compact at the same points instead, and they are not allowed to call any model. Reports for this arm include tool call times as well as peak memory, plus compaction times under `--compression package`.

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --config "$BENCH/models.json" --data-root "$BENCH/lme16" \
    --snapshot-source "$BENCH/snapshots" --package-root "$PACKAGE_ROOT" \
    --arm package --output "$BENCH/run-package" --stage preflight
```

Once preflight passes, change `preflight` to `flow`. To try just a few questions offline, add `--question-id <id>` (repeatable) to the preflight; an output directory made that way can't be reused for a full run.

### SWE-chat

There are also eight SWE-chat recall questions. We derived them from local coding sessions, so they are not an upstream QA set, and neither questions nor snapshots are published. If you have `freeze.json`, `questions.json`, `gold.json` and the snapshots the questions point to:

```sh
systemd-run --user --scope -p MemoryMax=14G -p MemorySwapMax=0 \
  python3 benchmark/run.py --dataset SWE-chat --config "$BENCH/models.json" \
    --data-root "$SWE_DATA_ROOT" --output "$BENCH/run-swe" --arm pi-full --stage flow
```
