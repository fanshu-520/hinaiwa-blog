#!/usr/bin/python3
"""Static publishing engine for the private web editor."""
import datetime as dt, fcntl, io, json, os, re, resource, secrets, shutil, subprocess
import sys, tempfile, urllib.request, zipfile
from pathlib import Path
from zoneinfo import ZoneInfo
import yaml
from catalog import article_art, base_cover, categories, read_map, uploaded_art
from validation import check_config, check_slug, local_opener, require
BASE=Path(__file__).resolve().parent
ENGINE=BASE.parent
STATE=Path.home()/'Blog'
DRAFTS=STATE/'drafts'
MEDIA=STATE/'images'
BIN=STATE/'trash'
CATS={'技术':'signal','旅行':'train','生活':'coffee'}
FORMATS={'docx':'docx','odt':'odt','html':'html','htm':'html','org':'org','rst':'rst','rtf':'rtf'}
CODE=dict(zip('py js ts sh yml rb rs cs ps1 kt jsx tsx h hpp'.split(),
              'python javascript typescript bash yaml ruby rust csharp powershell kotlin javascript typescript c cpp'.split()))
CODE.update({x:x for x in 'json sql css go java cpp c php xml toml yaml bash lua swift dart ini diff dockerfile nginx kotlin rust vue scala graphql perl'.split()})
LIMIT=256*1024
FIELDS=('title','category','date','cover','summary')
def now():return dt.datetime.now(ZoneInfo('Asia/Hong_Kong'))
def stamp():return now().strftime('%Y%m%d-%H%M%S-')+secrets.token_hex(3)
def safe(s):return re.sub(r'[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]','',str(s))
def clean(s):return safe(s).replace('\n',' ').strip()
def write(path,s):
    fd,tmp=tempfile.mkstemp(dir=path.parent,prefix='.save-')
    with os.fdopen(fd,'w') as f:
        f.write(s);f.flush();os.fsync(f.fileno())
    os.replace(tmp,path)
def setup(c):
    global STORE,LIVE,VER,CONF
    check_config(c)
    CONF=dict(c);STORE=Path(c['store']);LIVE=STORE/'current';VER=STORE/'versions'
    require(STORE.is_dir() and not STORE.is_symlink() and STORE.stat().st_uid==os.getuid()
            and not STORE.stat().st_mode & 0o022,'发布目录必须由写作账户持有，禁止其他账户写入。')
    require(not LIVE.is_symlink() or (LIVE.resolve().parent==VER.resolve() and LIVE.is_dir()),
            '当前发布版本目录无效。')
    os.umask(0o077)
    for p in (STATE,DRAFTS,MEDIA,BIN,VER):
        p.mkdir(exist_ok=True)
        require(p.is_dir() and not p.is_symlink() and p.stat().st_uid==os.getuid(),'请检查写作目录及其所有权。')
        p.chmod(0o711 if p==VER else 0o700)
def read(p):
    require(p.is_file() and not p.is_symlink(),'文章必须为普通文件。')
    m=re.fullmatch(r'---\n(.+?)\n---\n(.*)',p.read_text(encoding='utf-8-sig'),re.S)
    require(m,'文章头格式不正确。')
    meta=yaml.safe_load(m[1])
    require(isinstance(meta,dict) and not meta.get('draft'),'请将未发布的文章移至私有草稿目录。')
    return {**{k:str(meta[k]) for k in FIELDS},'body':m[2].rstrip('\n'),
            **({'coverChoice':meta['coverChoice']} if 'coverChoice' in meta else {}),
            'aiGenerated':meta.get('aiGenerated') is True,'updatedAt':str(meta.get('updatedAt') or '')}
def pack(d):
    fields=FIELDS+tuple(k for k in ('coverChoice','aiGenerated','updatedAt') if d.get(k))
    return '---\n'+''.join(k+': '+json.dumps(d[k],ensure_ascii=False)+'\n' for k in fields)+'---\n'+d['body'].rstrip('\n')+'\n'
def inherit_info(d,source):
    # Metadata belongs to this article. Never take it from the editor form.
    if not source.is_file():return d
    old=read(source)
    if 'coverChoice' not in d and 'coverChoice' in old:d={**d,'coverChoice':old['coverChoice']}
    same=all(d.get(k)==old.get(k) for k in (*FIELDS,'coverChoice')) and d['body'].rstrip('\n')==old['body']
    return {**d,'aiGenerated':old['aiGenerated'],'updatedAt':old['updatedAt'] if same else ''}
def summary(s):
    x=re.sub(r'\x60{3}[\s\S]*?\x60{3}|~~~[\s\S]*?~~~',' ',s)
    x=' '.join(re.sub(r'[#>*_~\[\]\x60]','',x).split())
    return (x[:65]+'…' if len(x)>65 else x) or '代码笔记'
def draft(path,d):
    require(len(d['body'].encode())<=LIMIT,'正文超过 256 KB，请拆分。')
    d=inherit_info(d,path if path.exists() else LIVE/'posts'/path.name)
    write(path,pack(d))
def listing(folder):return sorted(folder.glob('*.md'),key=lambda p:p.stat().st_mtime_ns,reverse=True)
def secretcheck(text):
    require(not re.search(r'/blog/media/[0-9a-f]{64}\.(?:mp4|webm)',text,re.I),
            '本地视频仅限私人预览，请先把视频换成公开平台链接。')
    if re.search(r'(?i)-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_[\w]{20,}|gh[pousr]_[a-z0-9]{25,}|AKIA[A-Z0-9]{16}|(?:api[_-]?key|authorization|access[_-]?token|password|secret)\s*[:=]\s*["\x27]?[^\s"\x27]{10,}|(?:vless|ss|anytls|trojan)://|https?://[^/\s]+:[^/@\s]+@',text):
        raise ValueError('发现疑似密钥、密码或私人连接。请先脱敏，草稿仍保留。')
def codeblock(text,lang):
    require(re.fullmatch('[a-zA-Z0-9_+.-]{1,30}',lang),'请填写简短的语言名称，如 python。')
    fence=chr(96)*max([3]+[len(v)+1 for v in re.findall(chr(96)+'+',text)])
    return fence+lang+'\n'+text.rstrip('\n')+'\n'+fence
def limits():
    resource.setrlimit(resource.RLIMIT_CPU,(8,10))
    # GHC reserves a large virtual address range before it starts worker
    # threads. Bound writable data here and total memory in the systemd unit.
    resource.setrlimit(resource.RLIMIT_DATA,(768*1024**2,768*1024**2))
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
def convert(data,kind):
    if kind in FORMATS:
        if kind in ('docx','odt'):
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                require(sum(i.file_size for i in z.infolist())<32*1024**2 and len(z.infolist())<2000,'文档解压后过大。')
        p=subprocess.run(['/usr/bin/pandoc','--sandbox','--wrap=none','-f',FORMATS[kind],'-t','gfm-raw_html'],
            cwd='/',env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','HOME':'/nonexistent'},input=data,
            capture_output=True,timeout=15,preexec_fn=limits)
        require(not p.returncode,'转换失败，请确认格式，或另存为 Markdown。')
        s=p.stdout.decode()
    else:
        s=data.decode('utf-8-sig').replace('\r\n','\n')
        if kind in CODE:s=codeblock(s,CODE[kind])
        elif kind=='txt':s=re.sub(r'([!#*+<=>\[\]\\_{}\x60|~.()\-])',r'\\\1',s)
        elif kind in ('md','markdown'):
            if s.startswith('---\n') and '\n---\n' in s[4:]:
                head,body=s[4:].split('\n---\n',1)
                if re.search(r'^\w+:',head,re.M):s=body
        else:raise ValueError('暂不支持此格式。')
    require(len(s.encode())<=LIMIT,'转换后正文超过 256 KB。')
    return safe(s).strip('\n')
def activate(v):
    require(v.parent==VER and v.is_dir() and not v.is_symlink(),'找不到此版本。')
    tmp=STORE/('.switch-'+stamp())
    tmp.symlink_to('versions/'+v.name)
    os.replace(tmp,LIVE)
def verify(v):
    url=CONF.get('local')
    if not url:return
    check_config(CONF)
    opener=local_opener()
    for item in ('','archive/','rss.xml',*(p.stem+'/' for p in (v/'posts').glob('*.md'))):
        req=urllib.request.Request(url+'/blog/'+item,headers={'Host':CONF['site'].split('://')[1]})
        with opener.open(req,timeout=4) as res:
            expected=v/'public'/'blog'/item
            if expected.is_dir():expected=expected/'index.html'
            content=expected.read_bytes()
            require(res.status==200 and res.read(len(content)+1)==content,'站点内容校验失败。')
def switch(v):
    old=LIVE.resolve() if LIVE.is_symlink() else None
    try:
        activate(v);verify(v)
    except BaseException:
        if old:activate(old)
        elif LIVE.is_symlink():LIVE.unlink()
        raise
def runbuild(folder,posts):
    for f in ('astro.config.mjs','package.json','tsconfig.json'):shutil.copy2(ENGINE/f,folder/f)
    for f in ('public','scripts','src'):
        ignore=shutil.ignore_patterns('media') if f=='public' else shutil.ignore_patterns('posts','covers.json')
        shutil.copytree(ENGINE/f,folder/f,ignore=ignore,symlinks=True)
    shutil.copytree(posts,folder/'src/posts')
    media=set()
    mapping=read_map(STATE/'covers.json')
    choices=categories(STATE,CATS,posts.parent)
    selected={}
    for article in posts.glob('*.md'):
        doc=read(article);body=doc['body']
        media.update(re.findall(r'/blog/media/([a-f0-9]{64}\.webp)',body))
        art=article_art(STATE,mapping,article.stem,doc)
        name=doc['category']
        key=choices.get(name,doc['cover'])
        if not art and key not in CATS.values():art=uploaded_art(STATE,key)
        # Only adjust the temporary build copy. Keep the original post and its revision intact.
        fallback=base_cover(CATS,name,key)
        if not art and fallback!=doc['cover']:
            copy=folder/'src/posts'/article.name
            write(copy,pack({**doc,'cover':fallback}))
            shutil.copystat(article,copy)
        if art:
            selected[article.stem]=art
            media.update((art['large'],art['thumb']))
    if selected:
        write(folder/'src/covers.json',json.dumps(selected))
    if media:
        (folder/'public/media').mkdir()
        for f in media:
            require((MEDIA/f).is_file() and not (MEDIA/f).is_symlink(),'文章图片缺失，请重新上传。')
            shutil.copyfile(MEDIA/f,folder/'public/media'/f)
    modules=folder/'node_modules';modules.mkdir()
    for dep in (ENGINE/'node_modules').iterdir():
        if not dep.name.startswith('.'):(modules/dep.name).symlink_to(dep)
    env={'PATH':'/usr/bin:/bin','HOME':str(folder),'LANG':'C.UTF-8','SITE_URL':CONF['site'],'ASTRO_TELEMETRY_DISABLED':'1','NODE_OPTIONS':'--max-old-space-size=512'}
    with (STATE/'build.log').open('w') as log:
        for cmd in [['node_modules/astro/bin/astro.mjs','build'],['scripts/check.mjs','--studio']]:
            res=subprocess.run([str(ENGINE/'node'),*cmd],cwd=folder,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=90)
            require(res.returncode==0,'构建未通过。线上未变，详情见 ~/Blog/build.log。')
    dist=folder/'dist'
    wanted={'index.html','about/index.html','archive/index.html','rss.xml','sitemap.xml','llms.txt','ui.js','theme.js','harbour-day.webp','harbour.webp','naiwa.svg','train.png','coffee.png','signal.png'}
    wanted.add('comment-avatars.webp')
    wanted.update(p.stem+'/index.html' for p in posts.glob('*.md'))
    used=set(json.loads((folder/'media-used.json').read_text()))
    for name in media:
        if 'media/'+name not in used:(dist/'media'/name).unlink()
    wanted.update(used)
    files=set()
    for p in dist.rglob('*'):
        require(not p.is_symlink(),'不接受软链接。')
        if not p.is_file():continue
        f=p.relative_to(dist).as_posix()
        if re.fullmatch(r'_astro/Layout\.[\w-]+\.css',f):continue
        files.add(f)
    require(files==wanted and len(list((dist/'_astro').glob('Layout.*.css')))==1,'静态文件清单异常，已取消发布。')
    return dist
def publish(action,slug='',initial=None,category_change=None):
    if slug:check_slug(slug)
    v=VER/stamp();v.mkdir()
    try:
        posts=v/'posts'
        source=initial or LIVE/'posts'
        require(source.is_dir() and not source.is_symlink(),'文章源目录无效。')
        posts.mkdir(mode=0o700)
        for src in source.glob('*.md'):
            if src.name.endswith('.draft.md'):continue
            require(src.is_file() and not src.is_symlink(),'文章必须为普通文件。')
            check_slug(src.stem)
            shutil.copy2(src,posts/src.name)
        target=posts/(slug+'.md')
        overrides=read_map(LIVE/'category-defaults.json')
        if action=='更新分类封面':
            require(LIVE.is_symlink() and category_change,'请选择分类。')
            overrides[category_change[0]]=category_change[1]
        if overrides:write(v/'category-defaults.json',json.dumps(overrides,ensure_ascii=False))
        if action=='发布':
            d=read(DRAFTS/target.name)
            require(d['body'].strip() and d['title'].strip(),'标题和正文不能为空。')
            d=inherit_info(d,target)
            if not d.get('updatedAt'):d['updatedAt']=now().isoformat(timespec='seconds')
            secretcheck(pack(d))
            if not target.exists() or read(target)!=d:write(target,pack(d))
        elif action=='下线':
            require(len(listing(posts))>1,'请保留至少一篇文章。')
            d=read(target)
            if not (DRAFTS/target.name).exists():draft(DRAFTS/target.name,d)
            target.unlink()
        elif action in ('更新阅读样式','更新分类封面'):require(LIVE.is_symlink(),'站点未初始化。')
        else:require(initial is not None and not LIVE.exists(),'站点已经初始化。')
        for article in posts.glob('*.md'):
            read(article)
            secretcheck(article.read_text(encoding='utf-8-sig'))
        write(v/'label',clean(action+(' · '+d['title'] if slug else '')))
        with tempfile.TemporaryDirectory(dir=STATE) as t:
            dist=runbuild(Path(t),posts)
            public=v/'public'
            def shared(src,dst):
                old=LIVE/'public/blog'/Path(src).relative_to(dist)
                if old.is_file() and not old.is_symlink() and old.stat().st_size==Path(src).stat().st_size and old.read_bytes()==Path(src).read_bytes():
                    try:os.link(old,dst);return dst
                    except OSError:pass
                return shutil.copyfile(src,dst)
            shutil.copytree(dist,public/'blog',copy_function=shared)
            for p in [public,*public.rglob('*')]:p.chmod(0o755 if p.is_dir() else 0o644)
        v.chmod(0o711);switch(v)
    except BaseException:
        if LIVE.resolve()!=v and v.exists():shutil.rmtree(v)
        raise
    if action=='发布':(DRAFTS/target.name).unlink(missing_ok=True)
    return v
