import unittest
from unittest.mock import patch
from evaluate import evaluate


class EvaluationTests(unittest.TestCase):
    def test_counts_misses_false_positives_and_measured_time(self):
        corpus = [dict(id='fictional', text='Alice Bob Eve', entities=[dict(start=0, end=5), dict(start=6, end=9)], manual_minutes=8, assisted_minutes=3)]
        with patch('evaluate.detect', return_value=[dict(spans=[[0, 5], [10, 13]])]):
            result = evaluate(corpus)
        self.assertEqual(result['recall'], 0.5)
        self.assertEqual(result['precision'], 0.5)
        self.assertEqual(result['mean_minutes_saved'], 5)

    def test_does_not_invent_performance_without_annotations(self):
        with patch('evaluate.detect', return_value=[]):
            result = evaluate([dict(id='empty', text='No annotations', entities=[])])
        self.assertIsNone(result['recall'])
        self.assertIsNone(result['precision'])
        self.assertIsNone(result['mean_minutes_saved'])

    def test_invalid_annotation_rejected(self):
        with self.assertRaises(ValueError):
            evaluate([dict(id='invalid', text='Short', entities=[dict(start=0, end=80)])])
