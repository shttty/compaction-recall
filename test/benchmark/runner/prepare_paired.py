"""Prepare offline paired SDK cases without copying reference answers into case directories."""
import argparse
import json
import shutil
import hashlib
from pathlib import Path
import sys

BENCHMARK = Path(__file__).resolve().parents[3] / 'benchmark'
sys.path.insert(0, str(BENCHMARK))
from runner import artifacts, compression, prepare
from snapshots import source_rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('data', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--snapshot-source', type=Path, required=True)
    parser.add_argument('--question-id')
    args = parser.parse_args()
    record = json.loads((BENCHMARK / 'data/lme16-current-three-arms-20261006.json').read_text())
    questions, _ = prepare.load_questions(args.data, 'LME16-English')
    selected = {entry['id']: entry for entry in record['selected']}
    if [q['id'] for q in questions] != list(selected):
        raise ValueError('Question set differs from frozen English run')
    if args.question_id and args.question_id not in selected:
        raise ValueError('Unknown question')
    if args.question_id:
        questions = [q for q in questions if q['id'] == args.question_id]
    snapshots, binding = prepare.bind_snapshots(args.snapshot_source, args.output.resolve(), questions, 'LME16-English')
    if binding['compression'] != record['answer']:
        raise ValueError('Snapshot provider, model or effort differs from answer model')
    native = json.loads(Path(binding['manifestPath']).read_text())
    system = native['identity']['config']['sdkConfig']['system_prompt']
    prompts = {item['id']: item['answerPromptSha256'] for item in record['arms']['pi-full']['perQuestion']}
    args.output.mkdir(parents=True, exist_ok=False)
    for q in questions:
        key = q['id']
        source = args.data / 'data' / q['subset'] / key
        if artifacts.sha(source / 'question.json') != selected[key]['questionFileSha256']:
            raise ValueError(f'Question file changed: {key}')
        if artifacts.sha(source / 'answer.json') != selected[key]['referenceFileSha256']:
            raise ValueError(f'Reference file changed: {key}')
        suffix = artifacts.answer_system_prompt(q)
        if hashlib.sha256(suffix.encode()).hexdigest() != prompts[key]:
            raise ValueError(f'Answer prompt changed: {key}')
        case = args.output / key
        case.mkdir()
        corpus = json.loads((source / 'corpus.json').read_text())
        rows = source_rows(corpus, record['answer'], case.resolve())
        original = snapshots['pi/' + key]
        path = Path(original['path'])
        transcript = artifacts.transcript(path)
        messages = [row for row in transcript if row['type'] == 'message']
        if list(map(compression.projection, messages)) != list(map(compression.projection, rows[1:])):
            raise ValueError(f'Native snapshot does not match chronological corpus: {key}')
        cuts = prepare.native_compaction_cuts(transcript)
        shutil.copyfile(path, case / 'native.jsonl')
        artifacts.write_json(case / 'cuts.json', cuts)
        with (case / 'source.jsonl').open('x') as stream:
            for row in rows:
                stream.write(json.dumps(row, ensure_ascii=False, separators=(',', ':')) + '\n')
        (case / 'prompt.txt').write_text(q['question'])
        (case / 'system.txt').write_text(system + '\n\n' + suffix)
        print(key, q['subset'], len(messages), len(cuts), original['sha256'], flush=True)


if __name__ == '__main__':
    main()
