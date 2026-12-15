"""One independent English LME16 verdict in a fresh output directory."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys

BENCHMARK = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BENCHMARK))
from judging import score_contract, strict
from runner import artifacts, prepare


def grade():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('config', type=Path)
    cli.add_argument('case', type=Path)
    cli.add_argument('arm')
    cli.add_argument('label', choices=('luna', 'sol'))
    cli.add_argument('metric', choices=('strict', 'numeric'))
    args = cli.parse_args()
    qid = args.case.name
    arm_dir = args.case / args.arm
    config = json.loads(args.config.read_text(encoding='utf-8'))
    original = json.loads((arm_dir / 'answer.json').read_text(encoding='utf-8'))
    answer = original['answer']
    if (original['id'] != qid or original['arm'] != args.arm
            or not isinstance(answer, str) or not answer.strip()):
        raise ValueError('Missing or mismatched answer')
    questions, _ = prepare.load_questions(Path(config['dataRoot']), 'LME16-English')
    question, = (q for q in questions if q['id'] == qid)
    if args.metric == 'strict':
        prompt = strict.build_prompt(question['question'], question['answer'], answer, question['question_date'])
    else:
        fields = {'question_en': question['question'], 'question_zh': '',
                  'reference_answer': question['answer'], 'model_answer': answer}
        prompt = score_contract.JUDGE_PROMPT + '\n\n' + json.dumps(fields, ensure_ascii=False, allow_nan=False)

    output = arm_dir / f'{args.label}-{args.metric}'
    request = {'phase': config['judges'][args.label], 'systemPrompt': config['systemPrompt'],
               'label': args.label, 'prompt': prompt}
    output.mkdir(mode=0o700)  # Existing directories include unknown in-flight requests.
    raw_path = output / 'raw.json'
    subprocess.run(['node', str(BENCHMARK / 'sdk/lme-judge.mjs'), str(raw_path)],
                   input=json.dumps(request, ensure_ascii=False, allow_nan=False).encode('utf-8'),
                   capture_output=True, check=True)
    response = json.loads(raw_path.read_text(encoding='utf-8'))
    text = response.pop('rawVerdict')
    verdict = strict.parse_verdict(text, answer) if args.metric == 'strict' else score_contract.parse_score(text)
    usage = response.pop('usage')
    artifacts.write_json(output / 'result.json', {
        'id': qid, 'arm': args.arm, 'label': args.label, 'metric': args.metric,
        'verdict': verdict, **response,
        'usage': {key: usage[key] for key in ('input', 'output', 'cacheRead', 'cacheWrite')},
    })


if __name__ == '__main__':
    try:
        grade()
    except Exception as error:
        # Neither provider diagnostics nor parser exceptions are safe to print verbatim.
        print(datetime.now(timezone.utc).isoformat(), 'LME judgment failed:', type(error).__name__, file=sys.stderr)
        sys.exit(1)
