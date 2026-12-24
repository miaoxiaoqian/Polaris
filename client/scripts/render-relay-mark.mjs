// Rasterize the same small vector master for macOS, the tray and the client.
import { chromium } from 'playwright';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
const dir = fileURLToPath(new URL('../src/brand/',import.meta.url));
const svg = await readFile(join(dir,'relay-mark.svg'),'utf8');
const work = await mkdtemp(join(tmpdir(),'relay-mark-'));
const iconset = join(work,'TaroBird.iconset');
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME});
try {
  const page = await browser.newPage();
  await mkdir(iconset);
  const png = async (size, mode, file) => {
    const data = await page.evaluate(async ({svg,size,mode}) => {
      const doc = new DOMParser().parseFromString(svg,'image/svg+xml');
      const root=doc.documentElement;
      if (mode==='web') root.setAttribute('viewBox','98 98 828 828');
      if (mode==='tray') {
        root.setAttribute('viewBox','196 184 616 616');
        doc.getElementById('plate')?.remove();
        doc.getElementById('facets')?.remove();
        doc.getElementById('north-facet')?.remove();
        doc.getElementById('orbit')?.remove();
        doc.getElementById('links')?.remove();
        for (const id of ['star-main','star-1','star-2','star-3','node-1','node-2','node-3']) {
          const el = doc.getElementById(id);
          if (el) { el.setAttribute('fill','black'); el.removeAttribute('fill-opacity'); }
        }
      }
      const img = new Image();
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(root));
      await img.decode();
      const draw=n=>{const c=document.createElement('canvas');c.width=c.height=n;return c};
      const hi=draw(Math.max(1024,size*2));
      hi.getContext('2d').drawImage(img,0,0,hi.width,hi.height);
      const dest=draw(size),ctx=dest.getContext('2d');
      ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(hi,0,0,size,size);
      return dest.toDataURL('image/png').split(',')[1];
    },{svg,size,mode});
    await writeFile(file, Buffer.from(data,'base64'));
  };
  for (const n of [16,32,128,256,512]) for (const scale of [1,2])
    await png(n*scale,'mac',join(iconset,`icon_${n}x${n}${scale===2?'@2x':''}.png`));
  execFileSync('/usr/bin/iconutil',['-c','icns','-o',join(dir,'relay-mark.icns'),iconset]);
  await png(1024,'mac',join(dir,'relay-mark-dock.png'));
  await png(512,'web',join(dir,'relay-mark.png'));
  for (const n of [64,180]) await png(n,'web',join(dir,`relay-mark-${n}.png`));
  await png(64,'tray',join(dir,'relay-mark-tray.png'));
  console.log('TaroBird: ICNS, Dock, menu template and web icons rendered');
} finally { await browser.close(); await rm(work,{recursive:true,force:true}); }
