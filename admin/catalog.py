"""Private studio metadata. Never accept a media path from the editor."""
import json
import hashlib
import re
import unicodedata


def read_map(path):
    if path.is_symlink():
        raise ValueError('索引不能使用符号链接。')
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict):
        raise ValueError('索引格式不正确。')
    return data


def category_name(value):
    if not isinstance(value, str) or any(unicodedata.category(c) in ('Cc', 'Cf', 'Cs') for c in value):
        raise ValueError('分类名称不能包含控制字符。')
    name = ' '.join(unicodedata.normalize('NFC', value).split())
    if not 1 <= len(name) <= 24 or name in ('全部', '全部分类') or any(c in name for c in '<>'):
        raise ValueError('请使用 1 至 24 个字符，避开“全部”、“全部分类”和尖括号。')
    return name


def uploaded_art(state, key):
    """Resolve only an ID issued by the upload endpoint, never a client path."""
    folder = state / 'cover-uploads'
    if not isinstance(key, str) or not re.fullmatch('[0-9a-f]{64}', key) or folder.is_symlink():
        raise ValueError('请选择已上传的封面。')
    art = read_map(folder / (key + '.json'))
    if art.get('type') != 'type' or set(art) != {'type', 'large', 'thumb'}:
        raise ValueError('找不到已上传的封面，请重新上传。')
    cover_art({key: art}, key)
    fingerprint = hashlib.sha256((art['large']+'\n'+art['thumb']).encode('ascii')).hexdigest()
    if fingerprint != key:
        raise ValueError('封面索引不匹配。')
    for size in ('large', 'thumb'):
        image = state / 'images' / art[size]
        if image.is_symlink() or not image.is_file():
            raise ValueError('封面文件缺失，请重新上传。')
    return art


def categories(state, defaults, version=None):
    result = dict(defaults)
    for name, cover in read_map(state / 'categories.json').items():
        if name != category_name(name) or name in defaults:
            raise ValueError('分类索引无效。')
        result[name] = cover
    if version:
        result.update(read_map(version / 'category-defaults.json'))
    for key in result.values():
        if key not in defaults.values() and not (isinstance(key, str) and re.fullmatch('[0-9a-f]{64}', key)):
            raise ValueError('分类封面索引无效。')
    return result


def add_category(state, defaults, name, cover, write):
    # The bridge holds the same exclusive lock as draft saves and publication.
    name = category_name(name)
    choices = categories(state, defaults)
    if any(k.casefold() == name.casefold() for k in choices):
        raise ValueError('这个分类已存在，请直接选择。')
    remember_default(state, defaults, name, cover, write)
    choices[name] = cover
    custom = {k: v for k, v in choices.items() if k not in defaults}
    write(state / 'categories.json', json.dumps(custom, ensure_ascii=False, indent=2) + '\n')
    return {'name': name, 'categories': choices}


def remember_default(state, defaults, name, key, write):
    if key in defaults.values():
        return
    uploaded_art(state, key)
    path = state / 'cover-library.json'
    library = read_map(path)
    if key not in library:
        library[key] = name
        write(path, json.dumps(library, ensure_ascii=False, indent=2)+'\n')


def base_cover(defaults, name, key):
    return key if key in defaults.values() else defaults.get(name, 'signal')


def category_options(state, defaults, version):
    choices = categories(state, defaults, version)
    library = {}
    for key, name in read_map(state / 'cover-library.json').items():
        try:
            art = uploaded_art(state, key)
        except ValueError:
            continue
        library[key] = {'name': name, **{k: '/blog/media/'+art[k] for k in ('thumb', 'large')}}
    return dict(categories={name: base_cover(defaults, name, key) for name, key in choices.items()},
                categoryDefaults=choices, coverLibrary=library)


def article_art(state, mapping, slug, doc, preview=False):
    choice = doc.get('coverChoice')
    if choice == 'default':
        return None
    if choice:
        return uploaded_art(state, choice)
    return cover_art(mapping, slug, None if preview else doc['body'])


def cover_art(mapping, slug, body=None):
    """With no body, keep the candidate for live preview while the text changes."""
    art = mapping.get(slug)
    if art is None:
        return None
    if not isinstance(art, dict) or art.get('type') not in ('photo', 'type'):
        raise ValueError('封面类型不正确。')
    keys = ['thumb', 'large']
    if art['type'] == 'photo':
        keys.append('original')
    for key in keys:
        if not isinstance(art.get(key), str) or not re.fullmatch(r'[a-f0-9]{64}\.webp', art[key]):
            raise ValueError('封面路径不正确。')
    if body is not None and art['type'] == 'photo' and '/blog/media/' + art['original'] not in body:
        return None
    return art


def studio_art(mapping, media, slug, body=None):
    # A missing image must not prevent opening the article to fix it.
    try:
        art = cover_art(mapping, slug, body)
    except ValueError:
        return None
    if not art:
        return None
    keys = ['thumb', 'large'] + (['original'] if art['type'] == 'photo' else [])
    if any((media / art[k]).is_symlink() or not (media / art[k]).is_file() for k in keys):
        return None
    return {k: '/blog/media/' + art[k] for k in keys}
