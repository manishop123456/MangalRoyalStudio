// Generates apps/storefront/public/3d/studio-tent.hdr (used by the "View in 3D" viewer):
//   node tools/3d/make-studio-tent-hdr.cjs apps/storefront/public/3d/studio-tent.hdr 0.005 6 18 0.25 0.55
// args: out flagLevel nFlags flagWidthDeg domeScale softboxScale. Chosen after a close-up comparison on 3 rings (2026-12-22).
// Synthetic "jewellery tent" HDR: bright white dome, 3 softboxes, a few narrow black flags (for diamond facet contrast).
const fs=require('fs');const [,,out,flagLvl='0.03',nFlags='6',flagW='7',dome='1',soft='1']=process.argv;
const W=512,H=256,buf=Buffer.alloc(W*H*4);
const rgbe=(r,g,b,o)=>{const v=Math.max(r,g,b);if(v<1e-32){buf.fill(0,o,o+4);return;}const e=Math.ceil(Math.log2(v));const s=256/Math.pow(2,e);buf[o]=Math.min(255,r*s);buf[o+1]=Math.min(255,g*s);buf[o+2]=Math.min(255,b*s);buf[o+3]=e+128;};
const box=(lon,lat,c,dl,dt)=>Math.abs(((lon-c[0]+540)%360)-180)<dl&&Math.abs(lat-c[1])<dt;
for(let y=0;y<H;y++)for(let x=0;x<W;x++){const lon=x/W*360-180,lat=90-y/H*180;
 let L=(+dome)*(lat>0?1.0+0.4*lat/90:0.75+0.25*(1+lat/90));          // white tent, slightly darker floor
 if(box(lon,lat,[-60,25],28,22))L=7*soft; if(box(lon,lat,[70,20],24,18))L=6*soft; if(lat>62)L=5*soft; // softboxes + top light
 for(let k=0;k<+nFlags;k++){const c=-180+k*360/+nFlags+15;if(Math.abs(((lon-c+540)%360)-180)<+flagW/2&&lat>-20&&lat<55)L=+flagLvl;} // black flags
 rgbe(L,L*0.995,L*0.985,(y*W+x)*4);}
fs.writeFileSync(out,Buffer.concat([Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${H} +X ${W}\n`),buf]));console.log(out,fs.statSync(out).size);
