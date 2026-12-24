import {createHash,randomUUID} from 'node:crypto';
import {closeSync,linkSync,lstatSync,mkdirSync,openSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import sharp from 'sharp';

const LIMIT=8*1024*1024;
const PIXELS=32_000_000;
const hash=data=>createHash('sha256').update(data).digest('hex');
const invalid='请上传 8 MB、3200 万像素以内的静态 JPG、PNG 或 WebP 封面。';

function imageFormat(bytes){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>LIMIT)return;
 if(bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'jpeg';
 if(bytes.toString('latin1',0,4)==='RIFF'&&bytes.toString('latin1',8,12)==='WEBP')return 'webp';
 if(!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return;
 // Some PNG decoders silently read only the first frame of an APNG.
 for(let offset=8;offset+12<=bytes.length;){
  const kind=bytes.toString('latin1',offset+4,offset+8);
  if(kind==='acTL'||kind==='fcTL'||kind==='fdAT')return;
  offset+=bytes.readUInt32BE(offset)+12;
  if(kind==='IEND'&&offset<=bytes.length)return 'png';
 }
}

function checkDirectory(path){
 const stat=lstatSync(path);
 if(!stat.isDirectory()||(process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o022))))throw Error();
}

// Link a complete file into place without clobbering an existing upload.
function putOnce(dir,name,bytes){
 const file=join(dir,name),temp=join(dir,'.upload-'+randomUUID());
 const fd=openSync(temp,'wx',0o600);
 try{
  try{writeFileSync(fd,bytes)}finally{closeSync(fd)}
  try{linkSync(temp,file)}catch(err){
   if(err.code!=='EEXIST')throw err;
   const stat=lstatSync(file);
   if(!stat.isFile()||stat.size!==bytes.length||!readFileSync(file).equals(bytes))throw err;
  }
 }finally{unlinkSync(temp)}
}

function store(media,full,small){
 const root=dirname(media),index=join(root,'cover-uploads');
 checkDirectory(root);
 checkDirectory(media);
 mkdirSync(index,{recursive:true,mode:0o700});
 checkDirectory(index);
 const large=hash(full)+'.webp',thumb=hash(small)+'.webp';
 const coverChoice=hash(large+'\n'+thumb);
 putOnce(media,large,full);
 putOnce(media,thumb,small);
 putOnce(index,coverChoice+'.json',Buffer.from(JSON.stringify({type:'type',large,thumb})+'\n'));
 return {coverChoice,art:{thumb:'/blog/media/'+thumb,large:'/blog/media/'+large}};
}

export function registerCoverUpload(app,media,acquire){
 app.post('/cover',{bodyLimit:LIMIT},async(req,reply)=>{
  const format=req.headers['content-type']==='application/octet-stream'&&imageFormat(req.body);
  if(!format)return reply.code(400).send({error:invalid});
  const release=acquire();
  if(!release)return reply.code(429).send({error:'有操作正在进行，请稍后重试。'});
  try{
   const pic=sharp(req.body,{limitInputPixels:PIXELS,failOn:'warning'});
   const meta=await pic.metadata();
   if(meta.format!==format||meta.pages>1||meta.delay||meta.width*meta.height>PIXELS)throw Error();
   const render=(width,height)=>pic.clone().rotate().resize(width,height,{fit:'cover',position:'centre'}).webp({quality:87}).toBuffer();
   const full=await render(1200,620),small=await render(600,310);
   try{return store(resolve(media),full,small)}
   catch{return reply.code(500).send({error:'封面未能保存，请检查写作台存储后重试。'})}
  }catch{return reply.code(400).send({error:invalid})}
  finally{release()}
 });
}
