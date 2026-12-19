# 奶娃的博客

简体中文静态博客，部署在主站的 /blog/ 下。主页展示最新文章，支持分类、按标题和摘要搜索、阅读进度、归档、RSS。像素风夜景用 Canvas 叠加流星和水面反光，画面离开视口或进入后台会暂停。用右下角按钮可停用动效，浏览器只记住这项偏好。

## 网页写作台

使用 SSH 本地转发访问私有网页，支持富文本和 Markdown、实时预览、草稿、图片、文件导入、下线、回收站和版本恢复。[访问方式与部署说明](admin/README.md)。下文适用于独立静态构建，在线写作无需手动构建。

## 本地开发

使用 Node.js 26 和 npm 11。在项目根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run dev
```

访问 http://localhost:4321/blog/ 。构建使用 Astro 7、TypeScript 7 和 Node.js。博客内容为静态文件，没有公开登录接口、第三方字体或统计 SDK。首页和文章可从本站独立的[阅读数服务](counter/README.md)查询累计次数。统计服务使用本机 SQLite，关闭时仍可正常阅读。锁文件固定依赖。css-what 通过 overrides 更新到 8.1.0，升级 Astro 时重新检查上游依赖、npm audit 和构建结果。

## 新文章

在 src/posts 下用英文小写、数字和连字符命名 Markdown 文件。文件名决定永久链接，请避开 archive、about 等页面名。以下为示例。

```md
---
title: 观察一个小问题
category: 技术
date: "2026-12-19"
cover: signal
summary: 用一两句话概括文章。
draft: true
---

在这里写正文。
```

封面选 signal、train 或 coffee。确认公开内容后移除 draft 并重新构建。草稿源文件仍可能被 Git 收录，私密笔记请放在项目目录之外。不要写入真实地址、账户、密钥、网络拓扑或含定位信息的照片。Markdown 只接收可信作者的内容。支持围栏代码块、表格、引用和列表。Markdown 使用 markdown-it，代码使用 Highlight.js 在构建期着色。原始 HTML 作为文字展示。

## 发布与回滚

```sh
npm audit
SITE_URL=https://example.org npm run build
npm run preview
```

SITE_URL 指定主站 HTTPS 源，不含路径或末尾斜杠。未设置时使用示例域名。构建后自动检查文件类型、站内链接和内联代码，并在项目根目录生成 blog.caddy。只有 dist 的内容可复制至新版本的网站根目录下的 blog 子目录。将 blog.caddy 放在 Caddy 配置旁边，切勿放入网站根目录。

Caddyfile.example 是与导航站组合部署的模板，使用时配置自己的域名、回环端口和静态目录。由独立的低权限服务读取只读发布目录，外层 HTTPS 代理保留 Host。用 caddy validate 校验后再切换软链接并加载配置。每次改动文章路径或 CSS 文件名，都需要同步发布新的 blog.caddy。核验 /blog/、文章、脚本、样式和 RSS，再检查导航站链接。如失败，恢复上一版配置与目录软链接。

GitHub 只存源码和版本快照，提交不会触发自动上线。生产域名、主机信息、隧道配置、凭据和日志均不随包分发。

hinaiwa版权所有
