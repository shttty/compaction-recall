"""Extract the fixed LME16 questions from LongMemEval_M into the layout the runner reads."""
import argparse
import json
from pathlib import Path

from runner import artifacts as common


RELEASE = common.ROOT / 'benchmark/data/release-0.1.0/manifest.json'


def records(path):
    """Yield the items of a top-level JSON array; the M file is too large to load whole."""
    decoder = json.JSONDecoder()
    with path.open(encoding='utf-8') as source:
        if source.read(1) != '[':
            raise ValueError('Expected a JSON array: ' + str(path))
        buffer = ''
        while True:
            buffer = buffer.lstrip(' \t\r\n,')
            if buffer.startswith(']'):
                return
            try:
                record, end = decoder.raw_decode(buffer)
            except json.JSONDecodeError:
                # Double the buffer so a multi-megabyte record is not reparsed once per chunk.
                chunk = source.read(max(len(buffer), 1 << 20))
                if not chunk:
                    raise
                buffer += chunk
                continue
            yield record
            buffer = buffer[end:]


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


def extract(source, output, release=RELEASE):
    published = json.loads(release.read_text(encoding='utf-8'))
    digest = published['sources']['longMemEval']['sha256']
    if common.sha(source) != digest:
        raise ValueError('Source is not the published LongMemEval_M file (SHA-256 differs): ' + str(source))
    # The published Chinese question paths carry the dev8/hard8 grouping in run order.
    splits = {row['questionId']: row['path'].split('/')[2] for row in published['chineseTranslations']}
    missing = set(splits)
    for record in records(source):
        qid = record['question_id']
        if qid not in missing:
            continue
        folder = output / 'data' / splits[qid] / qid
        write(folder / 'question.json', {key: record[key] for key in ('question_id', 'question_type', 'question', 'question_date')})
        write(folder / 'corpus.json', {'haystack_dates': record['haystack_dates'], 'haystack_sessions': [
            [{'role': turn['role'], 'content': turn['content']} for turn in session]
            for session in record['haystack_sessions']]})
        write(folder / 'answer.json', {'question_id': qid, 'answer': record['answer']})
        missing.remove(qid)
    if missing:
        raise ValueError('Questions missing from source: ' + ', '.join(sorted(missing)))
    for split in ('dev8', 'hard8'):
        selected = [qid for qid, group in splits.items() if group == split]
        write(output / 'data' / split / 'manifest.json', {'set': split, 'source_sha256': digest, 'selected': selected})
    return len(splits)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True, help='the downloaded longmemeval_m file')
    parser.add_argument('--output', type=Path, required=True, help='data root to pass to run.py as --data-root')
    args = parser.parse_args()
    print(json.dumps({'questions': extract(args.source, args.output), 'dataRoot': str(args.output)}))


if __name__ == '__main__':
    main()
