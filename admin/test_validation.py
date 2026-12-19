"""Offline validation tests. Does not start a server, write posts or contact a host."""
import tempfile
import unittest
from pathlib import Path

from validation import NoRedirect, check_config, check_date, check_slug, local_opener


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.config = {'site': 'https://example.org', 'store': str(Path(tempfile.gettempdir()) / 'blog-test')}

    def test_valid_config(self):
        check_config(self.config)
        check_config({**self.config, 'local': 'http://127.0.0.1:8080'})

    def test_local_only(self):
        for local in ('https://example.org', 'http://127.0.0.1:0', 'http://127.0.0.1:99999',
                      'http://127.0.0.1:8080/blog/', 'http://localhost:8080', ''):
            with self.subTest(local=local), self.assertRaises(ValueError):
                check_config({**self.config, 'local': local})

    def test_no_redirects(self):
        handlers = [h for h in local_opener().handlers if isinstance(h, NoRedirect)]
        self.assertEqual(len(handlers), 1)
        self.assertIsNone(handlers[0].redirect_request(None, None, 302, '', {}, 'https://example.org'))

    def test_public_origin_and_storage(self):
        for invalid in ({'site': 'http://example.org'}, {'site': 'https://example.org/blog'},
                        {'site': 'https://user@example.org'}, {'store': 'relative'}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                check_config({**self.config, **invalid})

    def test_post_metadata(self):
        check_slug('2026-hello')
        check_date('2024-02-29')
        for slug in ('about', 'archive', 'media', 'admin', '', 'x' * 65):
            with self.assertRaises(ValueError):
                check_slug(slug)
        for date in ('2025-02-29', '2026-02-30', '2026-1-1'):
            with self.assertRaises(ValueError):
                check_date(date)


if __name__ == '__main__':
    unittest.main()
