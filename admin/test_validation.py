"""Offline validation tests. Does not start a server, write posts or contact a host."""
import tempfile
import unittest
from pathlib import Path

from validation import NoRedirect, check_config, check_date, check_slug, local_opener
from catalog import add_category, categories, cover_art, studio_art


class CatalogTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.defaults = {'技术': 'signal', '旅行': 'train', '生活': 'coffee'}
        self.photo = {'type': 'photo', 'thumb': 'a'*64+'.webp',
                      'large': 'b'*64+'.webp', 'original': 'c'*64+'.webp'}
        for field in ('thumb', 'large', 'original'):
            (self.state / self.photo[field]).touch()

    def add(self, name, cover='train'):
        return add_category(self.state, self.defaults, name, cover,
                            lambda path, data: path.write_text(data, encoding='utf-8'))

    def test_categories_persist_independently_of_posts(self):
        self.assertEqual(categories(self.state, self.defaults), self.defaults)
        self.assertEqual(self.add('  摄影  ')['name'], '摄影')
        self.add('AI   笔记', 'coffee')
        self.assertEqual(categories(self.state, self.defaults),
                         {**self.defaults, '摄影': 'train', 'AI 笔记': 'coffee'})

    def test_invalid_and_duplicate_categories_do_not_change_the_index(self):
        self.add('AI')
        for name in [None, '', '  ', '技术', ' ai ', '全部', '全部分类', 'a'*25,
                     'a\nb', 'a\u202eb', '<img>']:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.add(name)
        with self.assertRaises(ValueError):
            self.add('摄影', '../x')
        self.assertEqual(categories(self.state, self.defaults), {**self.defaults, 'AI': 'train'})

    def test_photo_requires_original_in_body_for_listing_and_publication(self):
        mapping = {'post': self.photo}
        source = '/blog/media/' + self.photo['original']
        self.assertEqual(cover_art(mapping, 'post', source), self.photo)
        self.assertIsNone(cover_art(mapping, 'post', 'removed'))
        self.assertIsNone(studio_art(mapping, self.state, 'post', 'removed'))
        self.assertEqual(studio_art(mapping, self.state, 'post')['original'], source)
        self.assertIsNone(studio_art(mapping, self.state, 'other', source))

    def test_type_cover_and_missing_assets(self):
        art = {k: self.photo[k] for k in ('thumb', 'large')}
        mapping = {'post': {**art, 'type': 'type'}}
        self.assertEqual(studio_art(mapping, self.state, 'post', ''),
                         {k: '/blog/media/' + v for k, v in art.items()})
        (self.state / art['large']).unlink()
        self.assertIsNone(studio_art(mapping, self.state, 'post'))
        mapping['post']['thumb'] = '../private.webp'
        self.assertIsNone(studio_art(mapping, self.state, 'post'))
        with self.assertRaises(ValueError):
            cover_art(mapping, 'post', '')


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
