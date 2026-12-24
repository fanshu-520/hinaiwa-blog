import {lstatSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const fixed = new Set(['ui.js', 'theme.js', 'harbour-day.webp', 'naiwa.svg', 'harbour.webp', 'coffee.png', 'train.png', 'signal.png', 'comment-avatars.webp']);
const media = /^[a-f0-9]{64}\.webp$/;

// Astro copies the entire public directory. Reject unknown files before copying.
export function checkAssets(root) {
  if (!lstatSync(root).isDirectory()) throw Error('public 必须是普通目录。');
  for (const file of readdirSync(root, {withFileTypes: true})) {
    if (file.isFile() && fixed.has(file.name)) continue;
    if (file.isDirectory() && file.name === 'media') {
      const images = readdirSync(join(root, 'media'), {withFileTypes: true});
      if (images.every(entry => entry.isFile() && media.test(entry.name))) continue;
    }
    throw Error('public 中含有清单之外的文件或链接。请先移走私人文件。');
  }
}
