"""LegalAnon: loopback-only, in-memory document processing. Python 3.9+."""
import io
import json
import re
import secrets
import unicodedata
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

ROOT = Path(__file__).parent
EXCLUDED_WORDS = json.loads((ROOT / 'config' / 'entity-exclusions.json').read_text(encoding='utf-8'))
EXCLUDED_WORD_SET = {word.casefold() for word in EXCLUDED_WORDS}
FIELD_LABELS = json.loads((ROOT / 'config' / 'field-labels.json').read_text(encoding='utf-8'))
FIELD_LABEL_SET = {word.casefold() for word in FIELD_LABELS}
FIELD_LABEL_PATTERN = '|'.join(re.escape(word) for word in sorted(FIELD_LABELS, key=len, reverse=True))
LEGAL_FORMS = json.loads((ROOT / 'config' / 'legal-forms.json').read_text(encoding='utf-8'))
LEGAL_FORM_SET = {word.casefold() for word in LEGAL_FORMS}
LEGAL_FORM_PATTERN = '|'.join(r'\.?'.join(word) + r'\.?' for word in sorted(LEGAL_FORMS, key=len, reverse=True))
LEGAL_FORM_RE = re.compile(r'(?<!\w)(?:' + LEGAL_FORM_PATTERN + r')(?!\w)')
UPPER_WORD = r"(?<![\w'’&-])[A-ZÀ-ÖØ-Þ0-9]+(?:['’&-][A-ZÀ-ÖØ-Þ0-9]+)*(?![\w'’&-])"
UPPER_RUN = UPPER_WORD + r'(?:[ \t\u00a0\u202f]+(?:&[ \t\u00a0\u202f]+)?' + UPPER_WORD + r'){0,7}'
MONTHS = r'janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre'
BIRTH_CUE = r'\bn[ée](?:e|\(e\))?[ \t\u00a0\u202f]+le[ \t\u00a0\u202f]*[:：]?[ \t\u00a0\u202f]*'
ID_SPACE = r'[ \t\u00a0\u202f]*'
ID_LABEL_GAP = r'\s*(?:(?:n[°ºo]|numéro|numero)\.?\s*)?[:：=#-]?\s*'
TOKEN = secrets.token_urlsafe(32)
MAX_BODY = 12 * 1024 * 1024
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
NLP = None
try:
    import spacy
    NLP = spacy.load('fr_core_news_sm')
except (ImportError, OSError):
    pass

PATTERNS = [
    ('IDENTIFIANT', r'\bSIRET\b' + ID_LABEL_GAP + r'([0-9](?:' + ID_SPACE + r'[0-9]){13})(?!' + ID_SPACE + r'[0-9])'),
    ('IDENTIFIANT', r'\bSIREN\b' + ID_LABEL_GAP + r'([0-9](?:' + ID_SPACE + r'[0-9]){8})(?!' + ID_SPACE + r'[0-9])'),
    ('EMAIL', r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}'),
    ('TELEPHONE', r'(?<!\w)(?:\+33\s?[1-9]|0[1-9])(?:[ .-]?\d{2}){4}(?!\w)'),
    ('IBAN', r'\bFR\d{2}(?:[ ]?[A-Z0-9]){23}\b'),
    ('IDENTIFIANT', r'(?<!\d)[12][ ]?\d{2}[ ]?(?:0[1-9]|1[0-2])[ ]?\d{2}[ ]?\d{3}[ ]?\d{3}[ ]?\d{2}(?!\d)'),
    ('ADRESSE', r'\b\d{1,4}(?:\s+(?:bis|ter))?[, ]+?(?:rue|avenue|boulevard|allée|chemin|place|impasse|route)\s+[^\n,;]+(?:,\s*\d{5}\s+[^\n,;.]+)?'),
    ('AGE', r'\b\d{1,3}\s+ans\b'),
    ('DATE', r'\b\d{1,2}[/-]\d{1,2}[/-]\d{4}\b'),
    ('DATE', BIRTH_CUE + r'(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)[ \t\u00a0\u202f]+)?((?:0?[1-9]|[12][0-9]|3[01])(?:er|ᵉʳ)?[ \t\u00a0\u202f]+(?:' + MONTHS + r')[ \t\u00a0\u202f]+[0-9]{4})\b'),
    ('DATE', BIRTH_CUE + r'((?:0?[1-9]|[12][0-9]|3[01])[ \t]*[./-][ \t]*(?:0?[1-9]|1[0-2])[ \t]*[./-][ \t]*[0-9]{4})\b'),
    ('IDENTIFIANT', r'\b(?:RG|Dossier|Référence)\s*(?:n[°o]\s*)?[:#]?\s*([A-Z0-9][A-Z0-9/-]*\d[A-Z0-9/-]*)\b'),
    ('PERSONNE', r'\b(?:Madame|Monsieur|Mme|M\.|Maître|Me)[ \t\u00a0\u202f]+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ\'-]+(?:[ -][A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ\'-]+){1,3})'),
]


def occurrences(text, value, numeric_labels=False):
    left, right = r'(?<!\w)', r'(?!\w)'
    if numeric_labels:
        # A value may touch its unit, e.g. 1200EUR or EUR1200.
        prefixes = ['(?<=' + (r'\b' if label[0].isalnum() else '') + re.escape(label) + ')' for label in FIELD_LABELS]
        left = '(?:' + left + '|' + '|'.join(prefixes) + ')'
        right = '(?:' + right + '|(?=(?:' + FIELD_LABEL_PATTERN + r')(?!\w)))'
    return list(re.finditer(left + re.escape(value) + right, text, re.I))


def excluded_entity(value):
    normalized = re.sub(r'\be[-‐‑–]mail\b', 'email', unicodedata.normalize('NFC', value).casefold())
    if normalized.strip() in EXCLUDED_WORD_SET:
        return True
    words = re.findall(r'\w+', normalized)
    return bool(words) and all(
        word in EXCLUDED_WORD_SET or (len(word) == 1 and word.isalpha())
        or re.fullmatch(r'[a-z]\d{1,3}', word) is not None
        for word in words
    )


def normalize_field_label(value):
    return re.sub(r'\b([ht])[ .]*t\b\.?', r'\1t', value.casefold()).strip()


def only_field_labels(value):
    normalized = normalize_field_label(value)
    if normalized in FIELD_LABEL_SET:
        return True
    words = re.findall(r'\w+', normalized)
    return bool(words) and all(word in FIELD_LABEL_SET for word in words)


def strip_field_labels(value):
    """Keep the numeric value when NER groups it with labels such as 'EUR HT'."""
    if not any(char.isdigit() for char in value):
        return value
    # Do not rewrite the matched number's spelling: exact restoration must remain possible.
    before = r'^(?:' + FIELD_LABEL_PATTERN + r')(?=\W|[0-9]|$)[\s:：=#-]*'
    after = r'[\s:：=#]*(?<![^\W\d_])(?:' + FIELD_LABEL_PATTERN + r')\.?$'
    previous = None
    while value != previous:
        previous = value
        value = re.sub(before, '', value, flags=re.I).strip()
        value = re.sub(after, '', value, flags=re.I).strip()
    return value


def generic_ner_entity(ent, value, category):
    """A singleton needs independent evidence even when NER wrongly calls it a proper name."""
    if excluded_entity(value):
        return True
    words = re.findall(r'\w+', value)
    if len(words) < 2:
        return True
    tokens = [token for token in ent if not token.is_punct and not token.is_space] if hasattr(ent, '__iter__') else []
    if category == 'PERSONNE':
        particles = {'de', 'du', 'des', 'd', 'le', 'la', 'van', 'von', 'da', 'di', 'del', 'dos'}
        core = [word for word in words if word.casefold() not in particles]
        name_shape = len(core) >= 2 and all(word.isalpha() and word[0].isupper() for word in core)
        # A complete name such as Pierre Rose remains eligible; verb/adjective headings do not.
        if name_shape and not any(token.pos_ in {'ADJ', 'VERB', 'AUX', 'ADV'} for token in tokens):
            return False
        return True
    common_pos = {'NOUN', 'ADJ', 'VERB', 'ADV', 'DET', 'PRON', 'ADP', 'AUX', 'CCONJ', 'SCONJ', 'INTJ', 'PART'}
    return bool(tokens) and all(token.pos_ in common_pos or token.is_stop for token in tokens)


def has_legal_form_context(text, start, end):
    before = text[max(0, start - 80):start].rsplit('\n', 1)[-1]
    after = text[end:end + 80].split('\n', 1)[0]
    return bool(re.search(r'(?<!\w)(?:' + LEGAL_FORM_PATTERN + r')[ \t,:«"(]*$', before)
                or re.match(r'[ \t,"»)]*(?:' + LEGAL_FORM_PATTERN + r')(?!\w)', after))


def legal_company_names(text):
    """Names in uppercase next to a legal form, excluding the form itself."""
    for form in LEGAL_FORM_RE.finditer(text):
        line_start = text.rfind('\n', 0, form.start()) + 1
        line_end = text.find('\n', form.end())
        line_end = len(text) if line_end < 0 else line_end
        before, after = text[line_start:form.start()], text[form.end():line_end]
        left = re.search(r'(' + UPPER_RUN + r')[ \t,(«"]*$', before)
        right = re.match(r'[ \t,:"«)]*(' + UPPER_RUN + r')', after)
        names = []
        for side, match in [('left', left), ('right', right)]:
            if not match:
                continue
            value = match.group(1)
            if side == 'left':
                value = re.sub(r"^(?:(?:LA|LE)[ ]+)?(?:SOCIÉTÉ|SOCIETE|ENTREPRISE|CLIENTE?|PRESTATAIRE)[ ]+", '', value)
            if re.match(r'^(?:AU CAPITAL|DONT LE|AYANT SON|IMMATRICUL[ÉE])\b', value):
                continue
            parts = list(re.finditer(UPPER_WORD + r'|&', value))
            # Stop at another form, a numeric field or a field/currency caption.
            stops = [i for i, part in enumerate(parts) if part.group().casefold() in LEGAL_FORM_SET
                     or only_field_labels(part.group()) or part.group().isdigit()]
            if stops:
                if side == 'right':
                    value = value[:parts[stops[0]].start()].rstrip()
                else:
                    value = value[parts[stops[-1]].end():].lstrip()
            value = value.strip(' &')
            if not value or (sum(char.isalpha() for char in value) < 2 and not
                             (any(char.isalpha() for char in value) and any(char.isdigit() for char in value))):
                continue
            names.append(value)
        for value in names:
            # Avoid capturing a generic heading on the other side of a clear company name.
            if len(names) > 1 and excluded_entity(value) and any(not excluded_entity(other) for other in names):
                continue
            yield value


def has_sensitive_context(text, start, category):
    # Require an immediate, category-specific cue on the same line.
    before = text[max(0, start - 120):start].rsplit('\n', 1)[-1]
    cues = {
        'PERSONNE': r'(?:\b(?:Madame|Monsieur|Mme|Maître|Me)|\bM\.)[ \t]+|\b(?:nom(?: de famille)?|prénom|signataire|identité|contact)[ \t]*:[ \t]*',
        'ORGANISATION': r'\b(?:société|entreprise|cabinet|association)[ \t]+(?:dénommée?[ \t]+)?[«"“]?|\b(?:raison sociale|dénomination sociale|client|cliente|prestataire)[ \t]*:[ \t]*',
        'LIEU': r'\b(?:adresse|ville|commune|domicile)[ \t]*:[ \t]*|\b(?:domiciliée?|demeurant|résidant|réside|située?)[ \t]+(?:(?:au|à|en)[ \t]+)?|\bnée?[ \t]+à[ \t]+',
    }
    cue = cues.get(category)
    return bool(cue and re.search('(?:' + cue + ')$', before, re.I))


def detect(text):
    candidates = []
    for value in legal_company_names(text):
        candidates.append((value, 'ORGANISATION', 'Règle locale', excluded_entity(value), False))
    for category, pattern in PATTERNS:
        for match in re.finditer(pattern, text, re.M if category == 'PERSONNE' else re.I | re.M):
            value = match.group(1) if match.lastindex else match.group()
            value = value.strip()
            if only_field_labels(value):
                continue
            candidates.append((value, category, 'Règle locale', excluded_entity(value), False))
    if NLP:
        for ent in NLP(text).ents:
            category = {'PER': 'PERSONNE', 'LOC': 'LIEU', 'ORG': 'ORGANISATION'}.get(ent.label_)
            if category:
                value = ent.text
                # Body paragraphs and Word table cells are separated by line breaks.
                # NER must not invent a person/company by joining unrelated fields.
                if any(separator in value for separator in ('\n', '\r', '\t')):
                    continue
                if category == 'PERSONNE':
                    value = re.sub(r'^(?:Madame|Monsieur|Mme|M\.|Maître|Me)\s+', '', value)
                    if value in ('Madame', 'Monsieur', 'Mme', 'M.', 'Maître', 'Me'):
                        continue
                if only_field_labels(value):
                    continue
                stripped = strip_field_labels(value)
                numeric_value = stripped != value and re.fullmatch(r'[0-9][0-9\s.,]*', stripped)
                if numeric_value:
                    category = 'MONTANT' if not re.search(r'\bsire[nt]\b', value, re.I) else 'IDENTIFIANT'
                value = stripped
                if not value:
                    continue
                candidates.append((value, category, 'spaCy · modèle français', False if numeric_value else generic_ner_entity(ent, value, category), bool(numeric_value)))
    # Longest candidates own overlapping ranges; repeat matches are propagated.
    occupied, output, seen = [], [], set()
    for value, category, source, contextual, numeric_labels in sorted(candidates, key=lambda x: (x[2] != 'Règle locale', -len(x[0]))):
        if value.casefold() in seen:
            continue
        seen.add(value.casefold())
        matches = [m for m in occurrences(text, value, numeric_labels)
                   if (not contextual or
                       (category == 'ORGANISATION' and has_legal_form_context(text, m.start(), m.end()))
                       or (not only_field_labels(value) and has_sensitive_context(text, m.start(), category)))
                   and not any(m.start() < b and m.end() > a for a, b in occupied)]
        if matches:
            spans = [[m.start(), m.end()] for m in matches]
            occupied.extend(spans)
            output.append(dict(value=value, category=category, source=source, spans=spans, contextual=contextual, restricted=numeric_labels))
    return sorted(output, key=lambda x: x['spans'][0][0])


def extract_docx(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        if len(infos) > 2500 or sum(i.file_size for i in infos) > 40 * 1024 * 1024:
            raise ValueError('Document trop volumineux une fois décompressé (40 Mo maximum).')
        names = {i.filename for i in infos}
        if 'word/document.xml' not in names:
            raise ValueError('Ce fichier ne contient pas de document Word valide.')
        root = ET.fromstring(archive.read('word/document.xml'))
        paragraphs = []
        for paragraph in root.iter(W + 'p'):
            chunks = []
            for node in paragraph.iter():
                if node.tag == W + 't':
                    chunks.append(node.text or '')
                elif node.tag == W + 'tab':
                    chunks.append('\t')
                elif node.tag in (W + 'br', W + 'cr'):
                    chunks.append('\n')
            paragraphs.append(''.join(chunks))
        text = '\n'.join(paragraphs).strip()
        if not text:
            raise ValueError('Aucun texte exploitable. Les documents scannés nécessitent un OCR.')
        extra = any(re.search(r'word/(?:header|footer|comments|footnotes|endnotes)', name) for name in names)
        return text, extra


def make_docx(text):
    # New package: never copy source metadata, images, comments or revision history.
    paragraphs = ''.join('<w:p><w:r><w:t xml:space="preserve">' + escape(line) + '</w:t></w:r></w:p>' for line in text.split('\n'))
    parts = {
        '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        'word/document.xml': '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paragraphs + '</w:body></w:document>',
    }
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, value in parts.items():
            archive.writestr(name, value)
    return output.getvalue()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass  # Document contents and filenames are never logged.

    def respond(self, status, data, kind='application/json; charset=utf-8'):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False).encode()
        elif isinstance(data, str):
            data = data.encode()
        self.send_response(status)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)

    def valid_host(self):
        return self.headers.get('Host') == '127.0.0.1:%s' % self.server.server_port

    def do_GET(self):
        if not self.valid_host():
            return self.respond(403, {'error': 'Hôte refusé. Utilisez l’adresse 127.0.0.1 affichée au lancement.'})
        if self.path == '/api/status':
            return self.respond(200, {'token': TOKEN, 'ner': bool(NLP), 'excluded_words': EXCLUDED_WORDS, 'engine': 'spaCy · fr_core_news_sm + règles' if NLP else 'Règles locales · NER non installé'})
        files = {'/': ('index.html', 'text/html; charset=utf-8'), '/app.js': ('app.js', 'text/javascript; charset=utf-8'), '/style.css': ('style.css', 'text/css; charset=utf-8')}
        if self.path not in files:
            return self.respond(404, {'error': 'Introuvable'})
        filename, kind = files[self.path]
        return self.respond(200, (ROOT / 'static' / filename).read_bytes(), kind)

    def do_POST(self):
        origin = self.headers.get('Origin')
        if not self.valid_host() or self.headers.get('X-LegalAnon-Token') != TOKEN or (origin and origin != 'http://' + self.headers['Host']):
            return self.respond(403, {'error': 'Requête locale non autorisée.'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if size < 1 or size > MAX_BODY:
                return self.respond(413, {'error': 'Taille maximale : 12 Mo.'})
            data = self.rfile.read(size)
            if self.path in ('/api/import', '/api/extract'):
                text, extra = extract_docx(data)
                if len(text) > 400000:
                    raise ValueError('Texte limité à 400 000 caractères pour ce prototype.')
                result = {'text': text, 'extra': extra}
                if self.path == '/api/import':
                    result['entities'] = detect(text)
                return self.respond(200, result)
            payload = json.loads(data)
            text = payload.get('text')
            if not isinstance(text, str) or not text.strip() or len(text) > 400000 or re.search('[\x00-\x08\x0b\x0c\x0e-\x1f]', text):
                raise ValueError('Texte invalide, vide ou trop long (400 000 caractères maximum).')
            if self.path == '/api/detect':
                return self.respond(200, {'entities': detect(text)})
            if self.path == '/api/docx':
                return self.respond(200, make_docx(text), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
            return self.respond(404, {'error': 'Introuvable'})
        except (ValueError, KeyError, zipfile.BadZipFile, ET.ParseError, RuntimeError):
            return self.respond(400, {'error': 'Document invalide ou non pris en charge. Importez un .docx non chiffré, de moins de 12 Mo (texte extrait : 400 000 caractères maximum).'})
        except Exception:
            return self.respond(500, {'error': 'Le traitement local a échoué. Le document n’a pas été conservé par le serveur.'})


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print('LegalAnon : http://127.0.0.1:%s — %s' % (args.port, 'spaCy français actif' if NLP else 'règles locales, NER non installé'), flush=True)
    server.serve_forever()
