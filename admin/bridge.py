"""JSON RPC on private stdin. No HTTP listener or shell expansion."""
import sys, json, re, os, fcntl, base64, hashlib, zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import engine as b
from engine import require
def rev(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else ''
def version():return b.LIVE.resolve().name
def listing():
    posts=b.LIVE/'posts';docs=[]
    for state,folder in [('draft',b.DRAFTS),('live',posts),('trash',b.BIN)]:
        for p in b.listing(folder):
            d=b.read(p);size=len(d.pop('body'))
            docs.append({**d,'id':p.stem,'state':state,'size':size,'rev':rev(p),'mtime':int(p.stat().st_mtime)})
    history=[]
    for v in sorted(b.VER.iterdir(),reverse=True):
        if (v/'label').is_file() and (v/'public/blog/index.html').exists():
            history.append(dict(id=v.name,label=(v/'label').read_text(),count=len(b.listing(v/'posts'))))
    return dict(docs=docs,history=history,current=version(),site=b.CONF['site'])
def main(r):
    a=r['action']
    if a=='list':return listing()
    if a=='new':return dict(id=b.stamp(),date=b.now().date().isoformat(),rev='',body='',category='技术',summary='',title='')
    if a=='import':
        kind=r['kind'].lower()
        data=base64.b64decode(r['data'],validate=True)
        require(len(data)<=8*1024**2,'文件不能超过 8 MB')
        return dict(body=b.convert(data,kind),category='技术' if kind in b.CODE else '生活')
    if a=='rollback':
        require(r['current']==version(),'版本已变化，请刷新列表')
        require(re.fullmatch(r'\d{8}-\d{6}-[a-f0-9]{6}',r['version']),'版本无效')
        v=b.VER/r['version']
        require((v/'public/blog/index.html').is_file(),'版本不存在')
        b.switch(v);return {}
    slug=r['id']
    require(re.fullmatch('[a-z0-9-]{1,64}',slug) and slug not in ['about','archive','media','admin'],'文章地址无效')
    p=b.DRAFTS/(slug+'.md');live=b.LIVE/'posts'/p.name;trash=b.BIN/p.name
    if a=='open':
        src=p if r['state']=='draft' else live
        require(src.is_file(),'文章已变化，请刷新')
        require(rev(src)==r['rev'],'文章在其他窗口有更新，请刷新。')
        require(src==p or not p.exists(),'这篇文章已有修改稿，请在草稿箱继续。')
        return {**b.read(src),'id':slug,'summary':b.read(src)['summary'],'rev':rev(p)}
    if a=='restore':
        require(trash.is_file() and not p.exists() and rev(trash)==r['rev'],'草稿已变化，请刷新')
        trash.rename(p);return {}
    require(r['current']==version(),'已有新版本。请先复制正文保存，再刷新页面。')
    if a=='offline':
        require(rev(live)==r['rev'] and live.exists(),'当前版本已变化')
        b.publish('下线',slug);return {}
    require(rev(p)==r['rev'],'草稿已在其他窗口更新。请先复制正文保存，再刷新页面。')
    if a=='save':
        d=r['doc']
        body=b.safe(d['body'].replace('\r\n','\n'))
        category=d['category'];title=b.clean(d['title'])
        require(category in b.CATS and len(title)<=100,'请检查标题和分类')
        require(re.fullmatch(r'\d{4}-\d\d-\d\d',d['date']),'日期无效')
        require(live.exists() or p.exists() or re.fullmatch(r'\d{8}-\d{6}-[a-f0-9]{6}',slug),'新文章地址无效')
        summary=b.clean(d['summary'])[:180]
        b.draft(p,dict(body=body,title=title,date=d['date'],category=category,cover=b.CATS[category],summary=summary))
        return dict(rev=rev(p))
    if a=='trash':
        require(p.exists(),'草稿不存在')
        if trash.exists():trash.rename(b.BIN/(b.stamp()+'.bak'))
        p.rename(trash);return {}
    if a=='publish':
        require(p.exists(),'请先保存草稿')
        d=b.read(p);require(d['title'] and d['body'].strip(),'请填写标题和正文')
        require(d['summary'],'请确认文章摘要')
        b.publish('发布',slug);return {}
    raise ValueError('未知操作')
try:
    require(os.getuid()!=0,'禁止以 root 身份运行')
    b.setup(json.loads((b.BASE/'config.json').read_text()))
    with (b.STATE/'.lock').open('w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        result=main(json.load(sys.stdin))
    print(json.dumps(result,ensure_ascii=False))
except UnicodeError:print(json.dumps({'error':'文件不是 UTF-8 文本。请另存为 UTF-8 再导入。'}))
except (ValueError,zipfile.BadZipFile) as e:print(json.dumps({'error':str(e)[:180]}))
except Exception:print(json.dumps({'error':'操作未完成。请检查文章格式、图片或版本状态。'}))
