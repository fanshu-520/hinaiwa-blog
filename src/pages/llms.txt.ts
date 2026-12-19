import type { APIRoute } from 'astro';
import { groups, posts } from '../data';

// Keep each title and summary on a single line, as text within a Markdown list.
function plain(value: string) {
  return value.replace(/\s+/gu, ' ').trim()
    .replace(/[\\[\]*_`<>~|]/g, ch => '\\' + ch);
}

export const GET: APIRoute = ({ site }) => {
  const url = (path: string) => new URL(path, site).href;
  const lines = [
    '# Hi, Naiwa · 奶娃导航与博客',
    '',
    '> 奶娃的中文个人网站。博客记录网络技术、旅行见闻和日常生活。导航页以香港维多利亚港为背景，提供文章搜索、旅行足迹和本机收藏。',
    '',
    '文章正文可直接阅读，无需登录或运行脚本。下方按分类列出已公开的文章，每类按发布日期倒序排列。引用时请保留文章标题、页面标注的作者信息和原文链接。标有「AI 生成」的文章请保留该说明。',
    '',
    '推荐顺序和阅读统计会变化。站内阅读与抖音播放是两种不同的指标，统计方式见「关于奶娃」。访客的网络、天气和本机收藏不属于公开文章内容。',
    '',
    '## 站点入口',
    '',
    '- [奶娃导航](' + url('/') + ')',
    '- [博客首页](' + url('/blog/') + ')',
    '- [文章归档](' + url('/blog/archive/') + ')',
    '- [关于奶娃](' + url('/blog/about/') + ')',
    '- [RSS 订阅](' + url('/blog/rss.xml') + ')',
    '- [站点地图](' + url('/sitemap.xml') + ')',
    '- [爬虫访问规则](' + url('/robots.txt') + ')',
  ];
  for (const group of groups) {
    lines.push('', '## ' + plain(group), '');
    for (const p of posts.filter(p => p.category === group)) {
      const label = p.aiGenerated ? ' · AI 生成' : '';
      lines.push(`- [${plain(p.title)}](${url(p.href)}): ${p.date}${label} · ${plain(p.summary)}`);
    }
  }
  return new Response(lines.join('\n') + '\n', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
};
