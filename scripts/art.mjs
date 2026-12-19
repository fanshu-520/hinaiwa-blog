// Render three original, deterministic pixel scenes at build time.
import {writeFileSync} from 'node:fs';
import {crc32,deflateSync} from 'node:zlib';
const W=240,H=124, stride=W*3+1, buf=Buffer.alloc(stride*H);
let seed=79;
const random=()=> (seed=seed*16807%2147483647)/2147483647;
const rand=n=>Math.floor(random()*n);
const rgb=c=>[c>>16&255,c>>8&255,c&255];
function box(x,y,w,h,c){
 const color=Array.isArray(c)?c:rgb(c);
 for(let j=Math.max(0,y|0);j<Math.min(H,y+h|0);j++)
 for(let i=Math.max(0,x|0);i<Math.min(W,x+w|0);i++)buf.set(color,j*stride+1+i*3);
}
function line(x,y,a,b,c,t=1){
 const n=Math.max(Math.abs(x-a),Math.abs(y-b),1);
 for(let i=0;i<=n;i++)box(Math.round(x+(a-x)*i/n),Math.round(y+(b-y)*i/n),t,t,c);
}
function oval(x,y,w,h,c){
 for(let i=-h;i<=h;i++){let d=Math.round(w*Math.sqrt(1-(i/h)**2));box(x-d,y+i,2*d+1,1,c)}
}
function gradient(y,h,a,b){
 const p=rgb(a),q=rgb(b);
 for(let i=0;i<h;i++)box(0,y+i,W,1,p.map((z,j)=>z+(q[j]-z)*i/h))
}
function u(n){let a=Buffer.alloc(4);a.writeUInt32BE(n);return a}
function chunk(id,body){let k=Buffer.concat([Buffer.from(id),body]);return Buffer.concat([u(body.length),k,u(crc32(k))])}
function save(name){
 const head=Buffer.concat([u(W),u(H),Buffer.from([8,2,0,0,0])]);
 writeFileSync('public/'+name+'.png',Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),chunk('IDAT',deflateSync(buf)),chunk('IEND',Buffer.alloc(0))]))
}
function hills(y,c){
 let d=0;
 for(let x=0;x<W;x++){d=d*.9+random()*2-1;box(x,y+5*Math.sin(x/15)+3*Math.sin(x/7)+d,1,120,c)}
}
function spark(x,y,c){box(x-2,y,5,1,c);box(x,y-2,1,5,c);box(x,y,1,1,0xffffff)}
function city(y,base,lit){
 for(let x=0;x<W;){let w=4+rand(10),h=2+rand(21);box(x,y-h,w,h,base);
 for(let a=x+1;a<x+w-1;a+=3)for(let b=y-h+1;b<y;b+=3)if(rand(4)===0)box(a,b,2,1,lit);
 x+=w+rand(3)}
}
// Coastal local train and Fuji
gradient(0,79,0x488bce,0xffddd4);
for(let i=0;i<46;i++)box(rand(W),14+rand(42),3+rand(27),1+rand(2),0xffefd9);
oval(178,32,13,13,0xfff1b5);
for(let y=20;y<74;y++){
 let d=(y-20)*(.78+(y-20)/85)+rand(3);
 box(96-d,y,d*2+7,1,0x737cb6);box(97-d,y,d*1.32+5,1,0x999dd2);
 if(y<34)box(96-d,y,2*d+7,1,0xffefe6);
}
for(let i=0;i<16;i++)line(96+rand(9),25,74+rand(48),33+rand(11),0xffefe6);
hills(59,0x6277a4);hills(67,0x37578a);city(76,0x465688,0xffd6a5);
gradient(76,26,0x73cfdc,0x477fae);
for(let i=0;i<110;i++)box(rand(W),77+rand(21),rand(10)+1,1,i%3?0xb0e2df:0xffe1c6);
const ink=0x222448;
box(0,105,W,19,ink);
for(let j of [16,82,150,223]){box(j,57,2,52,ink);box(j-5,62,14,2,ink);line(j,63,j+9,71,ink)}
for(let y of [54,62,71])line(0,y,240,y-7,ink);
for(let x of [-8,47,102,157]){
 box(x,82,54,22,ink);box(x+1,79,52,21,0xfdcf8a);box(x+3,77,47,2,0x73718b);box(x+8,75,15,2,0x3a3c5e);
 box(x+1,93,52,7,0xd53f3f);box(x+1,94,52,1,0xff8762);
 for(let i=0;i<6;i++){box(x+3+8*i,83,6,8,0x253558);box(x+4+8*i,84,4,5,i%3?0x587892:0xff9c61)}
 for(let i of [10,34]){box(x+i,82,9,18,0x983348);box(x+i+1,83,7,16,0xe76b49);box(x+i+2,84,5,8,ink)}
}
box(204,82,6,11,ink);box(206,94,4,2,0xffff99);
for(let i=0;i<550;i++){let x=rand(240),y=104+rand(22);box(x,y,rand(5)+1,2,[0x163956,0x287466,0x75a661,0xffb64b,0x394568][rand(5)])}
for(let i=0;i<180;i++){let x=rand(59),y=rand(38)-x*.39;oval(x,y,rand(7)+1,rand(5)+1,[0xa44670,0xe8778d,0xffb7ad,0x65325c][rand(4)])}
save('train');
// Radio mast above the city
gradient(0,94,0x101548,0x7751c8);gradient(67,28,0x6045b9,0xff958a);
for(let i=0;i<90;i++)box(rand(W),rand(76),1,1,0xb7dfff);
for(let i=0;i<5;i++)spark(rand(W),rand(60)+5,0xbbdbff);
oval(62,32,12,12,0xffe5a1);oval(57,28,12,12,0x312978);
for(let i=0;i<40;i++)box(rand(W),68+rand(18),rand(40),1,0xd179bc);
hills(89,0x403779);city(108,0x2e285e,0xff94a7);city(122,0x1c1b47,0x7bcfff);
box(0,118,240,6,0x12132e);box(112,106,88,15,0x12132e);box(110,105,92,2,0x9261a5);
for(let side of [-1,1]){
 line(154,36,154+side*17,105,ink,3);
 for(let i=0;i<4;i++){let a=i*4,b=(i+1)*4;line(155+side*a,38+i*16,155-side*b,54+i*16,0x221941,2)}
 for(let r of [14,24,34])for(let a=-.81;a<.81;a+=.02)box(155+side*r*Math.cos(a),38+r*Math.sin(a),2,2,r===34?0x7fa8fb:0x8efffa)
}
box(154,24,3,81,ink);box(148,49,15,3,0x171530);box(144,67,23,3,0x171530);
oval(155,37,5,5,0x397ed3);oval(155,37,3,3,0x72fff9);spark(155,37,0xffffff);spark(155,23,0xff6258);
for(let i=0;i<4;i++){box(13+21*i,76,3,41,ink);box(12+21*i,76,3,1,0xfc92c0)}
box(0,79,90,3,ink);box(0,93,90,2,ink);
save('signal');
// Morning light, steam, windowsill and mug
gradient(0,91,0xd35e64,0xffd278);
oval(157,42,24,24,0xffed9f);
for(let i=0;i<22;i++)box(rand(W),26+rand(38),rand(40),1+rand(2),0xffcb80);
city(90,0xb65b5c,0xffaa55);city(98,0x713655,0xffae57);
for(let x of [9,62,193,232]){box(x,0,6,99,0x452038);box(x,0,1,98,0xff9945)}
box(0,74,W,6,0x56223e);box(0,88,W,6,0x321d38);gradient(94,30,0xf89a50,0x9a4342);
for(let i=0;i<72;i++)box(rand(W),94+rand(32),rand(32),1,0xc66742);
for(let i=0;i<38;i++){let x=rand(70),y=rand(55);line(14,75,x,y,0x382439,2);oval(x,y,5,3,[0x43303f,0x652f3a,0x994037][rand(3)])}
box(4,73,38,26,ink);box(0,70,46,7,0x472039);box(36,77,6,22,0x87333b);
oval(108,110,58,6,0x773037);oval(125,105,45,7,0x4c2036);oval(125,103,45,7,0xffc373);
oval(152,82,15,13,0xffe8ae);oval(152,82,10,8,0xb6503c);
oval(122,96,25,9,0xffbc62);box(95,68,55,27,0xffce7e);box(95,68,12,25,0xe88745);box(142,68,8,25,0xffedaf);box(139,72,2,20,0xffffff);
oval(122,68,27,7,0xfff0c0);oval(122,68,23,5,0x944134);oval(122,69,20,4,0x4a1b29);
for(let i of [111,122,133])for(let y=34;y<60;y++)box(i+3*Math.sin((y+i)/4),y,2,1,0xffedbb);
for(let i=0;i<9;i++){let x=179+rand(54),y=97+rand(24);oval(x,y,4,2,0x542030);line(x-2,y+1,x+2,y-1,0x9b4b38)}
save('coffee');
