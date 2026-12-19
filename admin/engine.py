#!/usr/bin/python3
"""Static publishing engine for the private web editor."""
import datetime as dt, fcntl, io, json, os, re, resource, secrets, shutil, subprocess
import sys, tempfile, urllib.request, zipfile
from pathlib import Path
from zoneinfo import ZoneInfo
import yaml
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
def now():return dt.datetime.now(ZoneInfo('Asia/Hong_Kong'))
def stamp():return now().strftime('%Y%m%d-%H%M%S-')+secrets.token_hex(3)
def safe(s):return re.sub(r'[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]','',str(s))
def clean(s):return safe(s).replace('\n',' ').strip()
def require(ok,msg):
    if not ok:raise ValueError(msg)
def write(path,s):
    fd,tmp=tempfile.mkstemp(dir=path.parent,prefix='.save-')
    with os.fdopen(fd,'w') as f:
        f.write(s);f.flush();os.fsync(f.fileno())
    os.replace(tmp,path)
def setup(c):
    global STORE,LIVE,VER,CONF
    CONF=c;STORE=Path(c['store']);LIVE=STORE/'current';VER=STORE/'versions'
    os.umask(0o077)
    for p in (STATE,DRAFTS,MEDIA,BIN):
        p.mkdir(exist_ok=True);p.chmod(0o700)
    VER.mkdir(exist_ok=True);VER.chmod(0o711)
def read(p):
    m=re.fullmatch(r'---\n(.+?)\n---\n(.*)',p.read_text(encoding='utf-8-sig'),re.S)
    require(m,'文章头格式不正确。')
    meta=yaml.safe_load(m[1])
    return {**{k:str(meta[k]) for k in ['title','date','cover','category','summary']},'body':m[2].rstrip('\n')}
def pack(d):
    return '---\n'+''.join(k+': '+json.dumps(d[k],ensure_ascii=False)+'\n' for k in ('title','category','date','cover','summary'))+'---\n'+d['body'].rstrip('\n')+'\n'
def summary(s):
    x=re.sub(r'\x60{3}[\s\S]*?\x60{3}|~~~[\s\S]*?~~~',' ',s)
    x=' '.join(re.sub(r'[#>*_~\[\]\x60]','',x).split())
    return (x[:65]+'…' if len(x)>65 else x) or '代码笔记'
def draft(path,d):
    require(len(d['body'].encode())<=LIMIT,'正文超过 256 KB，请拆分。')
    write(path,pack(d))
def listing(folder):return sorted(folder.glob('*.md'),key=lambda p:p.stat().st_mtime_ns,reverse=True)
def secretcheck(text):
    if re.search(r'(?i)-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_[\w]{20,}|gh[pousr]_[a-z0-9]{25,}|AKIA[A-Z0-9]{16}|(?:api[_-]?key|authorization|access[_-]?token|password|secret)\s*[:=]\s*["\x27]?[^\s"\x27]{10,}|(?:vless|ss|anytls|trojan)://|https?://[^/\s]+:[^/@\s]+@',text):
        raise ValueError('发现疑似密钥、密码或私人连接。请先脱敏，草稿仍保留。')
def codeblock(text,lang):
    require(re.fullmatch('[a-zA-Z0-9_+.-]{1,30}',lang),'请填写简短的语言名称，如 python。')
    fence=chr(96)*max([3]+[len(v)+1 for v in re.findall(chr(96)+'+',text)])
    return fence+lang+'\n'+text.rstrip('\n')+'\n'+fence
def limits():
    resource.setrlimit(resource.RLIMIT_CPU,(8,10))
    resource.setrlimit(resource.RLIMIT_AS,(768*1024**2,768*1024**2))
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
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for item in ('','archive/','rss.xml',*(p.stem+'/' for p in (v/'posts').glob('*.md'))):
        req=urllib.request.Request(url+'/blog/'+item,headers={'Host':CONF['site'].split('://')[1]})
        with opener.open(req,timeout=4) as res:
            expected=v/'public'/'blog'/item
            if expected.is_dir():expected=expected/'index.html'
            require(res.read()==expected.read_bytes(),'站点内容校验失败。')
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
    for f in ('public','scripts','src'):shutil.copytree(ENGINE/f,folder/f,ignore=shutil.ignore_patterns('posts'))
    shutil.copytree(posts,folder/'src/posts')
    media=set()
    for article in posts.glob('*.md'):
        media.update(re.findall(r'/blog/media/([a-f0-9]{64}\.webp)',read(article)['body']))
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
        for cmd in [['node_modules/astro/bin/astro.mjs','build'],['scripts/check.mjs']]:
            res=subprocess.run([str(ENGINE/'node'),*cmd],cwd=folder,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=90)
            require(res.returncode==0,'构建未通过。线上未变，详情见 ~/Blog/build.log。')
    dist=folder/'dist'
    wanted={'index.html','about/index.html','archive/index.html','rss.xml','ui.js','harbour.webp','naiwa.svg','train.png','coffee.png','signal.png'}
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
def publish(action,slug='',initial=None):
    require(not slug or re.fullmatch('[a-z0-9-]{1,64}',slug),'网址格式不正确。')
    v=VER/stamp();v.mkdir()
    try:
        posts=v/'posts'
        shutil.copytree(initial or LIVE/'posts',posts);posts.chmod(0o700)
        target=posts/(slug+'.md')
        if action=='发布':
            d=read(DRAFTS/target.name)
            require(d['body'].strip() and d['title'].strip(),'标题和正文不能为空。')
            secretcheck(pack(d));write(target,pack(d))
        elif action=='下线':
            require(len(listing(posts))>1,'请保留至少一篇文章。')
            d=read(target)
            if not (DRAFTS/target.name).exists():draft(DRAFTS/target.name,d)
            target.unlink()
        elif action=='更新阅读样式':require(LIVE.is_symlink(),'站点未初始化。')
        else:require(initial is not None and not LIVE.exists(),'站点已经初始化。')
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
