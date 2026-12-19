# 奶娃的博客 · hinaiwa-blog

一套以 Markdown 为内容源的中文静态博客。归档、搜索、代码高亮、阅读进度和 RSS 都随静态文件发布。首页使用像素风夜景，访客可以关闭动效。文章本身不依赖数据库，公开站点无需运行 Node.js。可选的[同源阅读数服务](counter/README.md)使用独立的 SQLite 数据库，关闭后仍可正常阅读。

想在浏览器内整理文章时，可以额外部署 [SSH 网页写作台](admin/README.md)。它支持富文本与 Markdown 切换、文档导入、图片处理、版本恢复和下线。写作台面向单人使用，需要独立的 Linux 账户。只做静态博客时可以完全跳过这个组件。

## 第一次运行

使用符合锁文件约束的 Node.js（最低 22.23.4，推荐 26 系列）和 npm 11，在项目根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run dev
```

打开 [本地博客](http://localhost:4321/blog/)。应用默认挂在 `/blog/` 下，导航栏的站点入口指向 `/`。独立使用时可在 [布局](src/Layout.astro) 中修改该入口。正式部署前，请替换站名、个人介绍、示例文章和品牌素材。

## 添加文章

在 `src/posts/` 下创建 `first-note.md`，写入以下内容。文件名决定永久链接 `/blog/first-note/`。

```md
---
title: 第一篇文章
category: 技术
date: "2026-12-19"
updatedAt: "2026-12-19T18:54:37+08:00"
aiGenerated: false
cover: signal
summary: 用一句话说明这篇文章的内容。
---

这里是正文。支持表格、列表、引用和带语言标记的代码块。
```

- 文件名使用 1 至 64 个小写英文字母、数字或短横线，避开 `about`、`archive`、`media`、`admin`。
- 写作台提供技术、旅行和生活三类，分别使用 `signal`、`train`、`coffee` 封面。静态构建支持自定义分类。
- 原始 HTML 按文本展示。正文图片只使用 `/blog/media/` 下以 64 位小写十六进制摘要命名的 WebP。写作台会处理静态 JPG、PNG 或 WebP。
- `draft: true` 只影响网页生成。Git 仍会保留已提交的正文。私稿请放在仓库外，或保存在写作台的私有草稿箱。单独的 `*.draft.md` 文件会被忽略并跳过构建。

首页、归档和正文显示距上次编辑的时间。悬停可查看香港时间，关闭 JavaScript 后显示具体时间。三篇初始文章缺少编辑记录，使用首版静态页面的生成时间。写作台在新建文章或发布有改动的文章时记录时间。保存草稿、重复发布相同内容和重建站点都不会重置公开时间。

手动编辑 Markdown 时请同步更新 `updatedAt`，使用带时区的 ISO 8601 时间。缺少此字段的旧文件会回退到源文件修改时间，跨机器复制前请补齐。仅当 `aiGenerated: true` 时显示「AI 生成」标识，并在 RSS 摘要标注。写作台会保留已发布文章的标识，新文章默认不标注。

## 构建与发布

在 POSIX 终端运行以下命令。把示例域名换成站点的 HTTPS 源，省略路径和末尾斜杠。在 PowerShell 中可先运行 `$env:SITE_URL = "https://example.org"`，再执行 `npm run build`。

```sh
SITE_URL=https://example.org npm run build
npm run preview
```

构建会生成三张封面、编译前端脚本，检查资源清单、文章中疑似凭据、站内链接和 HTML。只有命令成功退出后，才把 `dist/` **里面的文件**放入目标站点的 `blog/` 目录。不要把整个仓库、管理端或发布历史当作网站根目录。

[Caddy 示例](Caddyfile.example) 适合在已有 HTTPS 反向代理后与导航站共用。先替换示例域名、根目录与回环端口，保留外层请求的 Host。构建生成的 `blog.caddy` 与 Caddyfile 同级存放，放在网站目录之外。每次构建都应同步更新路由清单，先校验配置，再切换静态目录。核对首页、文章、归档及 RSS，必要时恢复上一版静态目录和配置。使用写作台时改用 [管理端的静态路由示例](admin/Caddyfile.example)。

## 可选的阅读计数

文章前台连续显示 5 秒后发送同源统计请求，按香港自然日去重。启用前请阅读[统计口径与部署](counter/README.md)，使用博客项目内带统计路由的 Caddy 模板，并保留关于页面的数据说明。若只发布静态内容，请跳过计数服务与对应路由。写作台预览不计入阅读数。

## 测试与维护

| 命令 | 检查范围 |
| --- | --- |
| `npm test` | 仅需 Node.js，检查写作台请求、上传、文章和资源规则 |
| `python3 -B admin/test_validation.py` | 仅需 Python 标准库，检查发布配置、日期以及本机校验规则 |
| `python3 -B counter/test.py -v` | 在 Linux 临时目录检查阅读数接口、跨日去重与限流 |
| `npm run build` | 生成静态站并检查构建结果 |
| `npm run studio` | 打包可选的写作台前端 |
| `python3 admin/test.py` | 需要完整的 [Linux 写作台环境](admin/README.md)，在临时目录验证转换、发布、下线与回滚 |

项目不包含自动上线工作流。更新依赖时一并更新锁文件，复查依赖许可并重跑上面的检查。提交前请阅读[安全说明](SECURITY.md)。

## 许可

原创程序代码按 [MIT 许可证](LICENSE) 提供。示例文章、品牌标识、插画和其他美术素材不在该许可范围内，复用时请替换或另行取得许可。第三方代码和工具分别沿用[对应许可](THIRD_PARTY_NOTICES.md)。
