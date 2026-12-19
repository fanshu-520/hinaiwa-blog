import {defineConfig} from 'astro/config';
const site=process.env.SITE_URL || 'https://example.org';
if (!/^https:\/\/[a-z0-9.-]+$/i.test(site)) throw Error('SITE_URL must be an HTTPS origin');
export default defineConfig({site,base:'/blog',output:'static',trailingSlash:'always',build:{inlineStylesheets:'never'},markdown:{syntaxHighlight:false},devToolbar:{enabled:false}});
