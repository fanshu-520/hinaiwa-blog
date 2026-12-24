import {readFileSync,writeFileSync} from 'node:fs';
import {build} from 'esbuild';

// Keep tsc's existing output intact. The reader and studio bundle the same
// click handler without adding a second public script or a runtime import.
const marker='\n/* naiwa:video-ui */\n';
const file='public/ui.js';
const source=readFileSync(file,'utf8').split(marker,1)[0];
const {outputFiles}=await build({
  banner:{js:'/*! @fingerprintjs/fingerprintjs\n'+readFileSync('node_modules/@fingerprintjs/fingerprintjs/LICENSE','utf8')+'*/'},
  stdin:{contents:`
    import {bindVideos} from './src/video.mjs';
    import {bindDiscussion} from './src/discussion.mjs';
    bindVideos();
    bindDiscussion();
  `,resolveDir:process.cwd()},
  platform:'browser',format:'iife',target:'es2022',bundle:true,minify:true,write:false
});
writeFileSync(file,source+marker+outputFiles[0].text);
