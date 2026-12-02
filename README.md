# LegalAnon — local proof of concept

A local web interface to prepare a Word document before using an external AI tool. Import a `.docx`, review detected entities, select any word or phrase to mark its repeated occurrences, generate pseudonyms, then restore those values in an imported Word response. No AI integration or automatic external transmission is included.

## Run

For the standalone edition, open **`LegalAnon.html`** directly in a recent browser. This single file includes the interface, styles, JavaScript and detection rules. Word import, pseudonymization, restoration and text-only Word export run in the browser, without Python, a server, external libraries or network requests. Detection uses regex rules, not the spaCy model; names without an explicit cue may require manual selection. Correspondence tables remain in the current tab and are lost when it is closed, reloaded or reset. Word files must be `.docx`; scans need OCR before import. Rebuild the file after source changes with `python3 build_standalone.py`.

For the Python edition with optional spaCy detection:

Double-click `start.command` on macOS, or run:

```sh
python3 server.py
```

Open http://127.0.0.1:8765. Python 3.9+ is sufficient for the rule-based mode; no packages or internet connection are required. The server binds to loopback only. Keep the terminal open while using the app. Documents and their correspondence table stay in the current browser tab. Closing or reloading it clears them. If the port is occupied, use `python3 server.py --port 8766` and the matching address.

## Local connection recovery

The server uses a per-process request token, which changes when it restarts. The interface fetches current local status before every processing request and retries a refused request once after refreshing status. This updates engine/exclusion settings without clearing the loaded document or its correspondence table. Host, origin and token checks remain in force. A connection outage displays a retry message and leaves the document in memory; restart the engine and retry without reloading. A genuine repeated denial is still reported after one retry.

`node tests/reconnect.cjs` runs a separate local test server on an isolated port, restarts it with the same page open, and checks Word exports/restoration, bounded retries and outage recovery. The currently running user server is not restarted by this test. Results are in `artifacts/reconnect-report.json`.

## Local French NER

The local `/api/status` endpoint reports whether the actual model is loaded; technical engine labels and category-filter chips are not shown in the review interface. Without it, only local regex rules run; names without a recognized title and unstructured places may be missed. To add the open-source spaCy French model, use Python 3.9–3.12:

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements-ner.txt
.venv/bin/python server.py
```

An initial internet connection downloads software and model weights; document processing then runs offline. The launcher prefers the virtual environment only when its French model loads successfully. [spaCy French model documentation](https://spacy.io/models/fr), [model release](https://github.com/explosion/spacy-models/releases/tag/fr_core_news_sm-3.7.0).

The optional requirements pin spaCy 3.7.5 and `fr_core_news_sm` 3.7.0. Install them locally using the commands above; the virtual environment is not included in the repository. The model is trained on news text, not legal files; false positives must be reviewed.

## Review workflow

1. Use “Choisir un document” in the central area, or drop a Word file there. The app opens directly on this import screen; there is no project manager, account, password or example loader.
2. Inspect the highlighted entities. Click a word or drag over a phrase to add all its exact repeated occurrences, ignoring case. With a keyboard, select text and press Enter, or use the manual phrase field. Inflected names, aliases, initials and spelling variants require separate selections. Uncheck or remove erroneous detections. Longer selected expressions take precedence over overlapping shorter ones.
3. Confirm that you reviewed the text. Generate and inspect the pseudonymized version, then copy or download it as plain text or a new Word file. The source filename is not reused in exports. No original Word package parts are copied.
4. In Restore, use “Choisir un document” or drop the Word containing pseudonyms in the full-width import area. The download panel appears only after a successful import; the restored text is displayed beside it. Use “Remplacer” to import another response without changing the source table. The response import extracts text without running entity detection and without modifying the source document, selections or correspondence table. The app restores exact placeholders automatically after a successful Word import. There is no pasted-text editor in this simplified flow. A failed import keeps any previous restored result available. Download the restored result as a new text-only Word file. Unknown or altered placeholders remain for manual review.

Different letter-case variants receive distinct, stable placeholders so restoration preserves the original surface text. New documents receive a random document tag in each placeholder to distinguish different contracts. Already issued mappings remain available if selections change, so older responses can still be restored. Replacing the **source** document still clears its table after an explicit confirmation. Use the reset button in the left rail to start another document. Importing a response in **Restore** preserves this table.

## Contextual automatic detection

`config/entity-exclusions.json` is a vocabulary of generic labels for **automatic** detection. It includes legal/contact terms (such as pièces, suspension, annexe, compte, support, identité), determiners, currencies and administrative labels, including UE. Case and surrounding punctuation are ignored; “e-mail” is treated as “email”. Single letters and short section markers such as A1 are treated as generic too.

The automatic pipeline combines structured regex rules with spaCy entity recognition and lexical annotations. Every single-token NER proposal now requires independent context, even when the model tags it as PROPN. A capital letter or the model’s proper-name label is not sufficient. Generic multi-word proposals and likely verb/adjective headings also require an immediate category-specific cue on the same line. Examples include “Madame Rose”, “Nom : Rose” and “Société Support”. A context-dependent candidate is selected only at the occurrences with these cues; it is not automatically propagated into ordinary uses of the same word elsewhere. The browser converts Python character offsets to UTF-16 offsets so this also works after emoji.

Multi-word person-name-shaped proposals remain eligible, including names with particles, unless their grammatical annotations suggest a verb/adjective heading. Structured person-name rules with civilities retain priority. Complete contact values detected by regex (addresses, emails, phone numbers, IBANs, dates and identifiers matching the implemented patterns) retain priority. There is no dictionary-wide exclusion and no blanket rejection of uppercase names. These are heuristics, not a measured guarantee of detection on client files; review remains necessary. The rule-only mode does not have spaCy lexical annotations.

**Manual selection always takes precedence:** any word or phrase present in the document can be added, even if ignored automatically. Adding an already detected contextual entity manually expands selection to all exact repeated occurrences, ignoring case. Exclusions no longer block manual additions. Restart the server after changing the configuration; the frontend reconnects before processing files.

## Reanalysis and table boundaries

NER proposals spanning a line break, paragraph break or tab are rejected. The Word extractor separates paragraphs and table cells with line breaks; this prevents invented entities such as `Abonnement\nN` or `Sauvegardes\nCopies`. The local civility rule also requires the name on the same line as the title. Structured contact/date/identifier rules and manual phrase selection retain their own behavior. A real name intentionally split across paragraphs may require manual selection.

An imported document is not automatically reprocessed whenever the server code changes: its suggestions remain in the open tab. Use “Réanalyser” to recalculate the current source text without importing a replacement file. This keeps manual additions, unchecked choices, dismissed values, already issued pseudonyms and the imported/restored response. Automatic suggestions are refreshed; the review checkbox is cleared and a new preview requires validation. Starting a new source document clears these per-document choices. An older app tab needs the updated frontend loaded once before this button is available.

## Legal forms and full birth dates

`config/legal-forms.json` defines the legal-form markers used by a dedicated local company-name rule. Uppercase name runs immediately before or after an uppercase form are detected even without NER: `SAS ACME CONSEIL`, `ACME CONSEIL SA`, `EURL ALPHA`, and dotted forms such as `S.A.S.`. Accents, apostrophes, hyphens, digits and ampersands are supported. Only the name is selected; the legal form stays readable. Scanning stops at a line break, punctuation, another form, a numeric field or a field/currency caption; common capital/registration clauses are excluded. Mixed-case text outside the uppercase run is not captured by this dedicated rule. The lowercase possessive `sa` is not a legal-form anchor. A generic name such as `SUPPORT SAS` stays context-restricted so ordinary occurrences of “support” are not selected automatically.

A local birth-date rule captures the complete date after `né le`, `née le` or `né(e) le`, including a colon, ordinal first days and normal/nonbreaking spaces. It supports French month names (for example `12 mars 1985`, `1er août 1970`) and numeric date separators `/`, `-`, `.`. A weekday may precede the date; the selected value begins at the day number and ends at the year. The cue stays visible. These rules check a supported textual format, not a calendar-valid date or a verified identity.

## Company identifiers and value/label boundaries

SIREN and SIRET numbers have explicit local regex rules when introduced by their respective label. They capture only the numeric value: nine digits for SIREN, fourteen for SIRET, supporting compact notation, normal/nonbreaking/narrow spaces, `n°`, a colon and a line break between label and number. Repeated occurrences of the same spelling are selected. This checks format, not check-digit validity or existence in a registry. [INSEE SIREN definition](https://www.insee.fr/fr/metadonnees/definition/c2047), [INSEE SIRET definition](https://www.insee.fr/fr/metadonnees/definition/c1841).

`config/field-labels.json` keeps field/currency/tax labels such as SIRET, SIREN, EUR, HT and TTC out of automatic entity suggestions, even with a client/company cue or when grouped together by NER. If NER proposes a numeric value together with prefix/suffix labels (for example `1 200,50 EUR HT`), only `1 200,50` is retained. The labels stay readable and manual selection remains possible. Numeric values stripped from a monetary expression use the Montant category. This does not add blanket masking of every number or every monetary amount in a document.

## Local session

Documents, selections, previews and correspondence tables are held in memory in the current tab. This version does not save to IndexedDB or localStorage, and does not provide project creation, reopening or encrypted backups. Keep the tab open until restoration is complete. Closing, reloading or resetting clears the table; downloaded Word/TXT files remain on disk. A native browser confirmation protects against accidental reloads while a document is loaded.

Previously saved encrypted projects in browser storage are left untouched, but this simplified interface does not load or manage them. Existing downloaded project backups are also unchanged.

## Scope and limits

- This is **pseudonymization**, because values can be restored. It does not establish anonymity, compliance, professional secrecy protection, or suitability for any particular external model. Context can identify a person even after selected values are replaced.
- Import extracts main-body paragraphs and table text. It does not preserve layout, images, headers, footers, comments, notes, tracked-change semantics or source metadata. An annex warning appears when the package contains headers, footers, comments or notes. Scans, `.doc`, encrypted documents and OCR are unsupported. Deleted revision text may be present in extracted text; manually verify against the original.
- Exports are new text-only documents; they contain the currently displayed pseudonymized or restored text, without source media, metadata or comments. They are **not** redacted copies of the original file.
- Files are limited to 12 MiB compressed, 40 MiB uncompressed and 400,000 extracted characters. The browser tab holds original text and mappings in memory; the app does not persist them in browser storage. The Python process temporarily holds request data and does not write uploaded documents or mappings to disk or log them. The application makes no third-party requests. Browser/OS memory, clipboard, downloaded files, extensions and crash dumps are outside these application controls.
- The local HTTP service is a laptop process, not a hosted SaaS. It rejects unexpected hosts, cross-origin processing requests and requests without the per-process token. It is not designed for multi-user exposure or production deployment.

## Measure the POC on 10 documents

No real client documents or measured recall/time savings are supplied. Do not infer detection performance from the fictional example.

Create an uncommitted local JSON array with one record per document:

```json
[
  {
    "id": "doc-01",
    "text": "Contact Alice Martin.",
    "entities": [{"start": 8, "end": 20}],
    "manual_minutes": 8,
    "assisted_minutes": 3
  }
]
```

The example is annotation syntax, not a benchmark result. Annotate **every occurrence** independently before running detection; offsets are zero-based Python Unicode character indices, end exclusive. Use `python3 evaluate.py /path/to/corpus.json` to calculate exact-span recall (correct detections / annotated occurrences), precision (correct detections / all detections) and mean measured minutes saved. Categories are not scored. Time both complete workflows through export and final review, recording minutes per document in the JSON. Automatic metrics exclude manual corrections; measure residual misses separately after review. Keep client corpora outside this repository. An empty annotation set or missing timing yields `null`, not an invented score.

## Verification

```sh
python3 -m unittest discover -s tests -v
node --check static/app.js
node tests/reanalyze.cjs
```

Browser verification: `node tests/browser.cjs` with a resolvable Playwright package and Chrome installed. If needed, set `LEGALANON_PLAYWRIGHT` to its package path and `LEGALANON_CHROME` to the browser executable. The synthetic Word fixture is in `artifacts/import-test.docx`. The script covers central import, repeated occurrences, manual selection, pseudonymization, Word response import, source-table preservation, restored Word download, exact restoration, unknown placeholders, mobile overflow and clearing. Screenshots and `artifacts/browser-report.json` record the latest run. It uses fictional data only. This does not constitute a full accessibility audit or a detection benchmark on real client files. Export packages were opened and checked for expected source-name/email removal or restoration; native Microsoft Word rendering was not tested.

Standalone integration checks: `node tests/standalone.cjs` with a resolvable `jsdom` test dependency, or set `LEGALANON_JSDOM` to its package path. These checks execute the generated HTML in an emulated DOM, covering compressed Word import, detections, exact restoration through Word export/reimport, manual selection, malformed ZIP rejection, reset and absence of network requests. They do not verify native browser rendering. No DOM test dependency is needed to use `LegalAnon.html`.

## Product framing

The CNB published its announcement on **17 March 2026**. It describes a guide supporting generative AI use while recalling professional secrecy, GDPR, competence, prudence, independence, information and balanced fees. It does not establish a blanket ban on lawyers using AI or certify this prototype. [CNB announcement](https://cnb.avocat.fr/actualite/le-cnb-adopte-un-guide-sur-la-deontologie-et-l-intelligence-artificielle).

Reversible replacement is not anonymization: see the [CNIL explanation of anonymization and pseudonymization](https://www.cnil.fr/fr/technologies/lanonymisation-de-donnees-personnelles) and [GDPR Article 4(5)](https://eur-lex.europa.eu/eli/reg/2016/679/oj).
