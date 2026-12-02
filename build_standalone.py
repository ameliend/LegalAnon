"""Build a single offline HTML file from the shared interface and regex rules."""
import json
from pathlib import Path
import server

ROOT = Path(__file__).parent


def build():
    settings = {
        'patterns': server.PATTERNS,
        'excluded': server.EXCLUDED_WORDS,
        'fields': server.FIELD_LABELS,
        'forms': server.LEGAL_FORMS,
    }
    engine = 'const STANDALONE_RULES=' + json.dumps(settings, ensure_ascii=False) + ';\n'
    engine += (ROOT / 'static/standalone.js').read_text()
    app = (ROOT / 'static/app.js').read_text()
    # Escape closing script tags even if they occur inside a JS string.
    script = (engine + '\n' + app).replace('</script', '<\\/script')
    html = (ROOT / 'static/index.html').read_text()
    html = html.replace('<link rel="stylesheet" href="/style.css">', '<style>' + (ROOT / 'static/style.css').read_text() + '</style>')
    html = html.replace('<script src="/app.js" defer></script>', '')
    html = html.replace('class="brand" href="/"', 'class="brand" href="#"')
    html = html.replace('Prototype · sans compte', 'Autonome · sans compte')
    html = html.replace('</body>', '<script>' + script + '</script></body>')
    target = ROOT / 'LegalAnon.html'
    target.write_text(html, encoding='utf-8')
    print(target)


if __name__ == '__main__':
    build()
