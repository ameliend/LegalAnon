import io
import json
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from types import SimpleNamespace
from unittest.mock import patch
from xml.etree import ElementTree as ET

import server


class LexicalSpan(list):
    def __init__(self, value, label, pos='NOUN'):
        super().__init__([SimpleNamespace(pos_=pos, is_stop=False, is_punct=False, is_space=False) for _ in value.split()])
        self.text = value
        self.label_ = label


class CoreTests(unittest.TestCase):
    def test_ner_does_not_merge_paragraphs_or_table_cells(self):
        invalid = [('Catégorie\nExemples de champs', 'PER'), ('Abonnement\nN', 'ORG'),
                   ('Sauvegardes\nCopies', 'LOC'), ('Identité\tCompte', 'ORG')]
        text = '\n'.join(value for value, _ in invalid) + '\nCamille Moreau\n12/11/2026'
        spans = [LexicalSpan(value, label, 'PROPN') for value, label in invalid]
        spans.append(LexicalSpan('Camille Moreau', 'PER', 'PROPN'))
        with patch('server.NLP', return_value=SimpleNamespace(ents=spans)):
            detected = server.detect(text)
        self.assertEqual({entity['value'] for entity in detected}, {'Camille Moreau', '12/11/2026'})

    def test_civility_rule_does_not_cross_a_paragraph_boundary(self):
        with patch('server.NLP', None):
            self.assertEqual(server.detect('Monsieur\nStockage Documentaire'), [])
            self.assertEqual(server.detect('Monsieur Camille Moreau')[0]['value'], 'Camille Moreau')

    def test_unknown_single_words_need_context_even_if_ner_says_proper_name(self):
        for value in ['Facturation', 'Archivage', 'Réception', 'Financement', 'Logistique']:
            self.assertNotIn(value.casefold(), server.EXCLUDED_WORD_SET)
            for label in ['PER', 'LOC', 'ORG']:
                with self.subTest(value=value, label=label), patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan(value, label, 'PROPN')])):
                    self.assertEqual(server.detect(value + ' : informations.'), [])

    def test_unlisted_person_name_still_works_with_an_explicit_cue(self):
        with patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan('Dupont', 'PER', 'PROPN')])):
            detected = server.detect('Champ quelconque Dupont.\nNom : Dupont')
        self.assertEqual(len(detected), 1)
        start = 'Champ quelconque Dupont.\nNom : Dupont'.rindex('Dupont')
        self.assertEqual(detected[0]['spans'], [[start, start + 6]])

    def test_multiword_verb_or_adjective_heading_requires_context(self):
        for value in ['Conditions Générales', 'Valider Documents']:
            with self.subTest(value=value), patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan(value, 'PER', 'ADJ')])):
                self.assertEqual(server.detect(value + ' :'), [])

    def test_legal_company_names_before_and_after_forms_work_without_ner(self):
        for form in server.LEGAL_FORMS:
            for text in [form + ' ALPHA CONSEIL', 'ALPHA CONSEIL ' + form]:
                with self.subTest(text=text), patch('server.NLP', None):
                    detected = server.detect(text)
                    self.assertEqual({e['value'] for e in detected}, {'ALPHA CONSEIL'})
                    self.assertEqual(detected[0]['category'], 'ORGANISATION')
        for text, value in [('S.A.S. ÉTOILE CONSEIL', 'ÉTOILE CONSEIL'), ('ACME-TECH (SARL)', 'ACME-TECH'),
                            ('EURL L’ÉTOILE CONSEIL', 'L’ÉTOILE CONSEIL'), ('SA ACME & FILS', 'ACME & FILS'),
                            ('SAS 3M', '3M'), ('SAS ACME France', 'ACME')]:
            with self.subTest(text=text), patch('server.NLP', None):
                self.assertEqual({e['value'] for e in server.detect(text)}, {value})

    def test_legal_form_uses_only_company_name_not_adjacent_fields(self):
        with patch('server.NLP', None):
            detected = server.detect('SAS ACME SIRET : 123 456 789 00012\nBETA SAS AU CAPITAL DE 1200 EUR HT')
        self.assertEqual({e['value'] for e in detected}, {'ACME', 'BETA', '123 456 789 00012'})
        with patch('server.NLP', None):
            self.assertEqual(server.detect('sa LIVRAISON'), [])

    def test_generic_company_name_near_legal_form_does_not_select_ordinary_uses(self):
        text = 'SUPPORT SAS.\nLe support est disponible.'
        with patch('server.NLP', None):
            detected = server.detect(text)
        self.assertEqual(detected[0]['spans'], [[0, 7]])
        self.assertTrue(detected[0]['contextual'])

    def test_complete_birth_date_after_born_cue(self):
        cases = [('née le 12 mars 1985', '12 mars 1985'), ('né le 2 février 1988', '2 février 1988'),
                 ('né(e) le 1er août 1970', '1er août 1970'), ('NÉE LE : 31 DECEMBRE 1990', '31 DECEMBRE 1990'),
                 ('née\u202fle\u202f07\u202favril\u202f1981', '07\u202favril\u202f1981'),
                 ('né le lundi 12 mars 1985', '12 mars 1985'), ('née le 12.03.1985', '12.03.1985'),
                 ('né le 12 / 03 / 1985', '12 / 03 / 1985')]
        for text, value in cases:
            with self.subTest(text=text), patch('server.NLP', None):
                detected = server.detect(text)
                self.assertEqual({e['value'] for e in detected}, {value})
                self.assertEqual(detected[0]['category'], 'DATE')

    def test_delivery_labels_are_ignored_even_when_tagged_as_proper_names(self):
        for value in ['Livraison', 'LIVRAISONS', 'Date de Livraison', 'Livraison des pièces au client']:
            for label in ['PER', 'LOC']:
                with self.subTest(value=value, label=label), patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan(value, label, 'PROPN')])):
                    detected = server.detect(value + ' : 15/12/2026')
                    self.assertEqual({e['value'] for e in detected}, {'15/12/2026'})

    def test_siret_siren_values_are_detected_without_the_labels(self):
        cases = [('SIRET', '12345678900012'), ('SIRET', '123 456 789 00012'),
                 ('SIRET', '123\u00a0456\u00a0789\u00a000012'), ('SIRET', '123\u202f456\u202f789\u202f00012'),
                 ('SIREN', '987654321'), ('SIREN', '987 654 321')]
        for label, number in cases:
            for gap in [': ', ' n° : ', '\n']:
                with self.subTest(label=label, number=number, gap=gap), patch('server.NLP', None):
                    text = label + gap + number + '.\nRappel : ' + number
                    detected = server.detect(text)
                    self.assertEqual(len(detected), 1)
                    self.assertEqual(detected[0]['value'], number)
                    self.assertEqual(detected[0]['category'], 'IDENTIFIANT')
                    self.assertEqual(len(detected[0]['spans']), 2)
                    for start, end in detected[0]['spans']:
                        self.assertEqual(text[start:end], number)

    def test_company_ids_require_the_right_number_length(self):
        for text in ['SIRET : 123456789', 'SIRET : 123456789000123',
                     'SIREN : 12345678', 'SIREN : 1234567890', 'SIREN : 123 456 789 00012']:
            with self.subTest(text=text), patch('server.NLP', None):
                self.assertEqual(server.detect(text), [])

    def test_currency_and_tax_labels_never_become_automatic_entities(self):
        for value in ['EUR', 'HT', 'EUR HT', 'H.T.', 'TTC', 'EUR TTC']:
            with self.subTest(value=value), patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan(value, 'ORG')])):
                self.assertEqual(server.detect('Client : ' + value), [])
        with patch('server.NLP', None):
            self.assertEqual(server.detect('Monsieur EUR HT'), [])

    def test_ner_grouped_amount_is_kept_without_currency_or_tax_labels(self):
        for value in ['1 200,50 EUR HT', 'EUR 1 200,50 HT', '1 200,50EUR HT', 'EUR1 200,50 HT', '1 200,50 EUR H.T.']:
            with self.subTest(value=value), patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan(value, 'PER')])):
                detected = server.detect('Prix : ' + value)
                self.assertEqual(len(detected), 1)
                self.assertEqual(detected[0]['value'], '1 200,50')
                self.assertEqual(detected[0]['category'], 'MONTANT')

    def test_common_noun_outside_the_exclusion_list_requires_context(self):
        self.assertNotIn('contradiction', server.EXCLUDED_WORD_SET)
        with patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan('Contradiction', 'ORG')])):
            self.assertEqual(server.detect('Contradiction dans le dossier.'), [])

    def test_common_word_is_selected_only_in_sensitive_context(self):
        text = 'Support : assistance.\nSociété Support\nLe support est disponible.'
        with patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan('Support', 'ORG')])):
            detected = server.detect(text)
        self.assertEqual(len(detected), 1)
        start = text.index('Support', len('Support'))
        self.assertEqual(detected[0]['spans'], [[start, start + len('Support')]])
        self.assertTrue(detected[0]['contextual'])

    def test_common_first_name_with_title_is_not_globally_propagated(self):
        text = 'Une rose dans le jardin.\nMadame Rose\nLa rose est rouge.'
        with patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan('Rose', 'PER')])):
            detected = server.detect(text)
        start = text.index('Rose')
        self.assertEqual(detected[0]['spans'], [[start, start + 4]])

    def test_full_person_name_survives_common_noun_annotations(self):
        with patch('server.NLP', return_value=SimpleNamespace(ents=[LexicalSpan('Pierre Rose', 'PER')])):
            detected = server.detect('Pierre Rose signe. Pierre Rose confirme.')
        self.assertEqual(detected[0]['value'], 'Pierre Rose')
        self.assertEqual(len(detected[0]['spans']), 2)
        self.assertFalse(detected[0]['contextual'])

    def test_full_contact_values_survive_generic_field_labels(self):
        text = 'Pièces, suspension, annexe, compte, UE, support, identité.\nMonsieur Pierre Rose, 38 ans\nAdresse : 24 rue de la Paix, 44000 Nantes\nCourriel : support@example.test\nTéléphone : 06 00 00 00 00'
        with patch('server.NLP', None):
            detected = server.detect(text)
        values = {e['value'] for e in detected}
        self.assertTrue({'Pierre Rose', '38 ans', '24 rue de la Paix, 44000 Nantes', 'support@example.test', '06 00 00 00 00'} <= values)

    def test_generic_words_are_ignored_even_when_ner_detects_them(self):
        words = ['Document', 'VALEUR', 'Juridique', 'dossier', 'DATE', 'contrat', 'Client', 'CLIENTE', 'signature', 'Document juridique', 'Courriel', 'COORDONNÉES', 'Email', 'E-mail', 'TÉLÉPHONE']
        text = '\n'.join(words + ['Camille Moreau', '12/11/2026'])
        fake_entities = [SimpleNamespace(text=word, label_='PER') for word in words + ['Camille Moreau']]
        with patch('server.NLP', return_value=SimpleNamespace(ents=fake_entities)):
            detected = server.detect(text)
        self.assertEqual({e['value'] for e in detected}, {'Camille Moreau', '12/11/2026'})

    def test_exclusions_do_not_remove_real_values_or_substrings(self):
        text = 'Madame Claire Contratier signe le 12/11/2026. Courriel : client@example.test. Téléphone : 06 00 00 00 00'
        with patch('server.NLP', None):
            detected = server.detect(text)
        self.assertEqual({e['value'] for e in detected}, {'Claire Contratier', '12/11/2026', 'client@example.test', '06 00 00 00 00'})

    def test_generic_markers_and_business_labels_are_not_entities(self):
        ignored = ['LE', 'des', 'cette', 'vos', 'leurs', 'A', 'z', 'É', 'A1', 'b12', 'C123',
                   'EUROS', 'dollars', 'USD', '€', '$', 'SIRET', 'SIREN', 'SARL', 'RGPD',
                   'Pouvoir', 'NOTIFICATION', 'livrable', 'Annexe', 'anomalie', 'commande',
                   'prix', 'recette', 'échéance', 'montant', 'import', 'ÉCHÉANCES', 'annexes',
                   'Annexe A1']
        for value in ignored:
            with self.subTest(value=value):
                self.assertTrue(server.excluded_entity(value))
        fake_entities = [SimpleNamespace(text=value, label_='ORG') for value in ignored]
        with patch('server.NLP', return_value=SimpleNamespace(ents=fake_entities)):
            self.assertEqual(server.detect('\n'.join(ignored)), [])

    def test_exclusions_preserve_names_identifiers_and_numeric_values(self):
        for value in ['LEGRAND', 'PARIS', 'Camille Moreau', 'M. Dupont', 'Acme SARL',
                      '123456789', '12345678901234', 'SIRET 12345678901234', '1200 EUR',
                      'FR7630006000011234567890189', 'A12345', '12/11/2026', '45 ans',
                      '24 rue de la Paix', 'import@example.test']:
            with self.subTest(value=value):
                self.assertFalse(server.excluded_entity(value))

    def test_repeat_propagation_and_boundaries(self):
        text = 'Madame Camille Moreau a 38 ans. Camille Moreau. camille moreau. Camille Moreaux.'
        entities = server.detect(text)
        person = next(e for e in entities if e['value'] == 'Camille Moreau')
        self.assertEqual(len(person['spans']), 3)
        self.assertTrue(any(e['category'] == 'AGE' for e in entities))

    def test_structured_identifiers(self):
        text = 'a@example.test 06 00 00 00 00 RG 2026/0842 FR76 3000 6000 0112 3456 7890 189'
        categories = {e['category'] for e in server.detect(text)}
        self.assertTrue({'EMAIL', 'TELEPHONE', 'IDENTIFIANT', 'IBAN'} <= categories)

    def test_new_word_package_does_not_copy_metadata(self):
        text = 'Texte [PERSONNE_01] & <élément>\nLigne 2\n\nFin 😀'
        data = server.make_docx(text)
        extracted, extra = server.extract_docx(data)
        self.assertEqual(extracted, text)
        self.assertFalse(extra)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertEqual(len(archive.namelist()), 3)
            for name in archive.namelist():
                ET.fromstring(archive.read(name))

    def test_split_runs_tables_and_excluded_headers(self):
        with io.BytesIO() as data:
            with zipfile.ZipFile(data, 'w') as archive:
                archive.writestr('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Camille </w:t></w:r><w:r><w:t>Moreau</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
                archive.writestr('word/header1.xml', 'SECRET')
            text, extra = server.extract_docx(data.getvalue())
        self.assertEqual(text, 'Camille Moreau\nTable')
        self.assertTrue(extra)
        self.assertNotIn('SECRET', text)

    def test_invalid_word_rejected(self):
        with self.assertRaises(zipfile.BadZipFile):
            server.extract_docx(b'not a docx')


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = 'http://127.0.0.1:%s' % cls.server.server_port

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def request(self, headers=None, text='Contact test@example.test'):
        return urllib.request.urlopen(urllib.request.Request(self.base + '/api/detect', data=json.dumps({'text': text}).encode(), headers=headers or {}))

    def test_requires_local_token(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request()
        self.assertEqual(error.exception.code, 403)

    def test_rejects_external_origin(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request({'X-LegalAnon-Token': server.TOKEN, 'Origin': 'https://external.example'})
        self.assertEqual(error.exception.code, 403)

    def test_rejects_rebinding_host(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(urllib.request.Request(self.base, headers={'Host': 'external.example'}))
        self.assertEqual(error.exception.code, 403)

    def test_processes_in_memory_with_no_cache(self):
        with self.request({'X-LegalAnon-Token': server.TOKEN}) as response:
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            self.assertEqual(json.load(response)['entities'][0]['value'], 'test@example.test')

    def test_restore_word_extracts_without_running_detection(self):
        text = 'Réponse de test : [PERSONNE_01] et [ADRESSE_03].\nSuite 😀'
        request = urllib.request.Request(self.base + '/api/extract', data=server.make_docx(text), headers={'X-LegalAnon-Token': server.TOKEN})
        with patch('server.detect', side_effect=AssertionError('Restoration must not redetect source entities')):
            with urllib.request.urlopen(request) as response:
                result = json.load(response)
        self.assertEqual(result['text'], text)
        self.assertFalse(result['extra'])
        self.assertNotIn('entities', result)

    def test_restore_rejects_bad_word(self):
        request = urllib.request.Request(self.base + '/api/extract', data=b'not a Word file', headers={'X-LegalAnon-Token': server.TOKEN})
        with self.assertRaises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(request)
        self.assertEqual(error.exception.code, 400)
        error.exception.close()


if __name__ == '__main__':
    unittest.main()
