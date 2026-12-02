"""Local recall/precision measurement on annotated text; no document uploads."""
import argparse
import json
from pathlib import Path
from server import detect


def evaluate(corpus):
    rows = []
    for doc in corpus:
        text = doc['text']
        expected = {(e['start'], e['end']) for e in doc['entities']}
        if any(not (0 <= a < b <= len(text)) for a, b in expected):
            raise ValueError('Invalid annotation offsets')
        predicted = {tuple(span) for e in detect(text) for span in e['spans']}
        tp = len(expected & predicted)
        row = dict(id=doc['id'], expected=len(expected), detected=len(predicted), true_positives=tp,
                   recall=tp / len(expected) if expected else None,
                   precision=tp / len(predicted) if predicted else None)
        baseline, assisted = doc.get('manual_minutes'), doc.get('assisted_minutes')
        row['minutes_saved'] = baseline - assisted if baseline is not None and assisted is not None else None
        rows.append(row)
    tp = sum(r['true_positives'] for r in rows)
    expected = sum(r['expected'] for r in rows)
    predicted = sum(r['detected'] for r in rows)
    times = [r['minutes_saved'] for r in rows if r['minutes_saved'] is not None]
    return dict(documents=len(rows), scope='Automatic detection only; exact character spans; categories not scored',
                recall=tp / expected if expected else None, precision=tp / predicted if predicted else None,
                mean_minutes_saved=sum(times) / len(times) if times else None, results=rows)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('corpus', type=Path)
    args = parser.parse_args()
    print(json.dumps(evaluate(json.loads(args.corpus.read_text())), ensure_ascii=False, indent=2))
