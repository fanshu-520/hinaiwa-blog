"""Run with an installed engine and a local Node binary at ./node. No live changes."""
import tempfile, os, subprocess, sys
from pathlib import Path
with tempfile.TemporaryDirectory() as tmp:
    os.environ['HOME']=tmp
    import engine as b
    store=Path(tmp)/'store';store.mkdir()
    b.setup({'site':'https://example.org','store':str(store)})
    for kind in ('html','rtf','docx','odt','org','rst'):
        raw=subprocess.check_output(['pandoc','-f','markdown','-t',kind,'-o','-'],input=b'**Hello**')
        assert 'Hello' in b.convert(raw,kind),kind
        print('converted',kind,flush=True)
    assert '*Hello*' in b.convert(b'*Hello*','md')
    assert b.convert(b'*Hello*','txt').startswith('\\*')
    assert 'python' in b.convert(b'print(42)','py')
    first=b.publish('initial',initial=b.ENGINE/'src/posts')
    original=b.read(first/'posts/latency.md')
    assert original['aiGenerated'] and original['updatedAt']
    example=b.DRAFTS/'latency.md'
    clean={k:original[k] for k in (*b.FIELDS,'body')}
    b.draft(example,clean)
    assert b.read(example)==original
    b.draft(example,{**clean,'body':'修改后的正文'})
    changed=b.read(example)
    assert changed['aiGenerated'] and not changed['updatedAt']
    assert b.read(first/'posts/latency.md')==original
    example.unlink()
    name='20261201-sample'
    draft=b.DRAFTS/(name+'.md')
    d=dict(title='标题',date='2026-12-01',summary='测试',category='技术',cover='signal',body='password='+'x'*18)
    b.draft(draft,d)
    try:b.publish('发布',name)
    except ValueError as e:assert '密钥' in str(e)
    else:raise AssertionError('secret detector')
    assert b.LIVE.resolve()==first
    d['body']='## Heading\n\n<script>alert(42)</script>\n\n| A | B |\n|:--|--:|\n| a | b |\n\n'+b.codeblock('print(42)','python')
    b.draft(draft,d)
    b.draft(b.DRAFTS/'private.md',{**d,'body':'unpublished-marker'})
    second=b.publish('发布',name)
    created=b.read(second/'posts'/draft.name)
    assert created['updatedAt'] and not created['aiGenerated']
    assert b.read(second/'posts/latency.md')==original
    page=second/'public/blog'/name/'index.html'
    s=page.read_text()
    assert 'data-edited' in s and 'class="ai-label"' not in s
    assert '<script>alert' not in s and '&lt;script&gt;' in s
    assert 'hljs-built_in' in s and '复制代码' in s and '<table>' in s
    assert all(b'unpublished-marker' not in p.read_bytes() for p in (second/'public').rglob('*') if p.is_file())
    d['body']='edited article body';b.draft(draft,d)
    assert '<p>edited article body</p>' not in page.read_text()
    third=b.publish('发布',name)
    assert b.read(third/'posts'/draft.name)['updatedAt']!=created['updatedAt']
    assert '<p>edited article body</p>' in (third/'public/blog'/name/'index.html').read_text()
    b.draft(draft,d)
    again=b.publish('发布',name)
    assert b.read(again/'posts'/draft.name)==b.read(third/'posts'/draft.name)
    b.draft(example,{**clean,'body':'修改后的正文'})
    revised=b.publish('发布','latency')
    updated=b.read(revised/'posts/latency.md')
    assert updated['aiGenerated'] and updated['updatedAt']!=original['updatedAt']
    assert b.read(revised/'posts/slow-train.md')==b.read(first/'posts/slow-train.md')
    removed=b.publish('下线',name)
    assert not (removed/'public/blog'/name).exists() and draft.exists()
    b.switch(second);assert b.LIVE.resolve()==second
    b.CONF['local']='http://127.0.0.1:1'
    try:b.switch(first)
    except OSError:pass
    else:raise AssertionError('health check')
    assert b.LIVE.resolve()==second
    print('OK: privacy, AI attribution, edit timestamps, create, edit, republish, unpublish, switch, failed health check')
