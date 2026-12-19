"""Pure validation and local-only transport used by the Linux publisher."""
import datetime as dt
import re
import urllib.request
from pathlib import Path


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def check_config(config):
    require(isinstance(config, dict), '需要 JSON 配置。')
    site = config.get('site')
    label = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    require(isinstance(site, str) and len(site) <= 261 and
            re.fullmatch(r'https://' + label + r'(?:\.' + label + r')+', site),
            'site 必须是 HTTPS 域名，不含端口、路径或凭据。')
    folder = config.get('store')
    require(isinstance(folder, str) and Path(folder).is_absolute() and
            Path(folder).parent != Path(folder) and '..' not in Path(folder).parts,
            'store 必须指向独立的绝对路径。')
    if 'local' in config:
        url = config['local']
        require(isinstance(url, str) and re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', url)
                and int(url.rsplit(':', 1)[1]) <= 65535,
                'local 只能使用 http://127.0.0.1 加本机博客端口。')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def local_opener():
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def check_slug(slug):
    require(isinstance(slug, str) and re.fullmatch('[a-z0-9-]{1,64}', slug)
            and slug not in ('about', 'archive', 'media', 'admin'), '文章地址无效。')


def check_date(value):
    require(isinstance(value, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value), '日期无效。')
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        raise ValueError('日期无效。') from None
