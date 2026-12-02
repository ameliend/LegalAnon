#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
if [ -x .venv/bin/python ] && .venv/bin/python -c "import spacy; spacy.load('fr_core_news_sm')" >/dev/null 2>&1; then
  LEGALANON_PYTHON=.venv/bin/python
else
  LEGALANON_PYTHON=python3
fi
echo 'Ouvrez http://127.0.0.1:8765 dans votre navigateur. Ctrl+C pour arrêter.'
"$LEGALANON_PYTHON" server.py
