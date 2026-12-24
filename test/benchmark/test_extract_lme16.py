"""Synthetic LongMemEval-shaped input through extraction and the runner's loaders."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parents[2] / 'benchmark'
sys.path.insert(0, str(HERE))
import extract_lme16
from runner import artifacts as common
from runner import compression, prepare


def record(qid, filler=''):
    return {'question_id': qid, 'question_type': 'single-session-user', 'question': 'Question ' + qid + '?',
            'question_date': '2024/02/01 (Thu) 00:00', 'answer': 3, 'answer_session_ids': ['s'],
            'haystack_dates': ['2024/01/02 (Tue) 00:00', '2024/01/01 (Mon) 00:00'], 'haystack_session_ids': ['s', 't'],
            'haystack_sessions': [[{'role': 'user', 'content': '后来 ] , {"' + filler, 'has_answer': True}],
                                  [{'role': 'assistant', 'content': 'earlier'}]]}


class ExtractLme16(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.source, self.release, self.data = (self.root / name for name in ('longmemeval_m', 'release.json', 'lme16'))
        # One record spans several read chunks; unselected records sit between selected ones.
        rows = [record('dev-b'), record('other'), record('hard-a', 'x' * (3 << 20)), record('dev-a')]
        self.source.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf-8')

    def publish(self, digest):
        self.release.write_text(json.dumps({'sources': {'longMemEval': {'sha256': digest}}, 'chineseTranslations': [
            {'questionId': qid, 'path': 'lme16/zh/' + split + '/' + qid + '.json'}
            for qid, split in (('dev-a', 'dev8'), ('dev-b', 'dev8'), ('hard-a', 'hard8'))]}))

    def test_output_loads_in_the_runner_with_published_order_and_no_labels(self):
        self.publish(common.sha(self.source))
        self.assertEqual(extract_lme16.extract(self.source, self.data, self.release), 3)
        questions, inputs = prepare.load_questions(self.data, 'LME16-English')
        self.assertEqual([(row['id'], row['subset'], row['answer']) for row in questions],
                         [('dev-a', 'dev8', 3), ('dev-b', 'dev8', 3), ('hard-a', 'hard8', 3)])
        self.assertEqual(len(inputs), 8)
        corpus = json.loads((self.data / 'data/hard8/hard-a/corpus.json').read_text(encoding='utf-8'))
        self.assertEqual(corpus['haystack_sessions'][0], [{'role': 'user', 'content': '后来 ] , {"' + 'x' * (3 << 20)}])
        self.assertEqual([row[1] for row in compression.corpus_projection(corpus)], ['user', 'assistant', 'user'])

    def test_wrong_source_digest_writes_nothing(self):
        self.publish('0' * 64)
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            extract_lme16.extract(self.source, self.data, self.release)
        self.assertFalse(self.data.exists())


if __name__ == '__main__':
    unittest.main()
