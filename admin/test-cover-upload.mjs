import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import sharp from 'sharp';
import {registerCoverUpload} from './cover-upload.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');

function studio(t){
 const root=mkdtempSync(join(tmpdir(),'naiwa-cover-'));
 const media=join(root,'images'),index=join(root,'cover-uploads');
 mkdirSync(media,{mode:0o700});
 const app=Fastify();
 t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true})});
 app.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:8*1024*1024},(req,data,done)=>done(null,data));
 const slots={active:0};
 registerCoverUpload(app,media,()=>{
  if(slots.active>=3)return;
  slots.active++;
  return ()=>{slots.active--}
 });
 const post=(payload,type='application/octet-stream')=>app.inject({method:'POST',url:'/cover',headers:{'content-type':type},payload});
 return {root,media,index,slots,post};
}

test('rotates from EXIF, center crops, strips metadata and stores only two WebPs plus their private index',async t=>{
 const {media,index,post,slots}=studio(t);
 const pixels=Buffer.alloc(120*100*3);
 for(let y=0;y<100;y++)for(let x=0;x<120;x++){
  const channel=x<30||x>=90?1:y<50?0:2;
  pixels[(y*120+x)*3+channel]=255;
 }
 const jpeg=await sharp(pixels,{raw:{width:120,height:100,channels:3}}).withMetadata({orientation:6}).jpeg({quality:98}).toBuffer();
 const res=await post(jpeg);
 assert.equal(res.statusCode,200,res.body);
 const {art,coverChoice}=res.json();
 const large=art.large.split('/').at(-1),thumb=art.thumb.split('/').at(-1);
 assert.equal(coverChoice,sha(large+'\n'+thumb));
 assert.deepEqual(res.json(),{coverChoice,art:{large:'/blog/media/'+large,thumb:'/blog/media/'+thumb}});
 assert.deepEqual(readdirSync(media).sort(),[large,thumb].sort());
 assert.deepEqual(readdirSync(index),[coverChoice+'.json']);
 assert.deepEqual(JSON.parse(readFileSync(join(index,coverChoice+'.json'))),{type:'type',large,thumb});
 for(const [file,w,h] of [[large,1200,620],[thumb,600,310]]){
  const bytes=readFileSync(join(media,file));
  assert.equal(file,sha(bytes)+'.webp');
  const meta=await sharp(bytes).metadata();
  assert.deepEqual([meta.format,meta.width,meta.height],['webp',w,h]);
  for(const key of ['orientation','exif','xmp','icc','iptc'])assert.equal(meta[key],undefined);
  const rgb=await sharp(bytes).raw().toBuffer();
  assert.ok(rgb[(w*5+w/4)*3+2]>225&&rgb[((h-5)*w+3*w/4)*3]>225);
  if(process.getuid)assert.equal(statSync(join(media,file)).mode&0o777,0o600);
 }
 assert.equal(slots.active,0);
});

test('concurrent identical uploads reuse files and never replace conflicting contents',async t=>{
 const {media,index,post,slots,root}=studio(t);
 const png=await sharp({create:{width:50,height:80,channels:3,background:'navy'}}).png().toBuffer();
 const pair=await Promise.all([post(png),post(png)]);
 assert.equal(pair[0].statusCode,200);
 assert.equal(pair[0].body,pair[1].body);
 assert.equal(readdirSync(media).length,2);
 assert.equal(readdirSync(index).length,1);
 const path=join(index,pair[0].json().coverChoice+'.json');
 writeFileSync(path,'collision');
 const failure=await post(png);
 assert.equal(failure.statusCode,500);
 assert.ok(failure.json().error&&!failure.body.includes(root));
 assert.equal(readFileSync(path,'utf8'),'collision');
 assert.equal(readdirSync(index).length,1);
 assert.equal(slots.active,0);
});

test('valid static WebP uses shared slots, invalid, animated and oversized files never reach storage',async t=>{
 const {post,slots,media}=studio(t);
 const image=sharp({create:{width:16,height:16,channels:3,background:'red'}});
 const webp=await image.clone().webp().toBuffer();
 slots.active=3;
 assert.equal((await post(webp)).statusCode,429);
 assert.equal(slots.active,3);
 slots.active=0;
 const frames=Buffer.concat([Buffer.alloc(48,20),Buffer.alloc(48,230)]);
 const anim=await sharp(frames,{raw:{width:4,height:8,channels:3,pageHeight:4}}).webp({delay:[100,100]}).toBuffer();
 const png=await image.clone().png().toBuffer();
 const apng=Buffer.concat([png.subarray(0,33),Buffer.from('000000086163544c0000000200000000f38d9370','hex'),png.subarray(33)]);
 const huge=await sharp({create:{width:8001,height:4000,channels:3,background:'white'}}).png({compressionLevel:1}).toBuffer();
 for(const bad of [Buffer.from('GIF89a'),Buffer.from('ffd8ffa1','hex'),anim,apng,huge]){
  const res=await post(bad);
  assert.equal(res.statusCode,400,res.body);
  assert.ok(res.json().error);
  assert.equal(slots.active,0);
 }
 assert.equal((await post('not binary','text/plain')).statusCode,400);
 assert.equal((await post(Buffer.alloc(8*1024*1024+1))).statusCode,413);
 assert.deepEqual(readdirSync(media),[]);
 assert.equal((await post(webp)).statusCode,200);
 assert.equal(slots.active,0);
});
