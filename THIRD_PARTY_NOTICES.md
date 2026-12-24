# 第三方软件与素材

项目源代码使用 [package.json](package.json) 声明依赖，精确版本、完整性与依赖树见 [package-lock.json](package-lock.json)。下表按锁文件记录直接依赖的许可标识。上游软件仍受各自的许可与版权声明约束。

| 组件 | 用途 | 许可标识 |
| --- | --- | --- |
| Astro、Fastify、markdown-it、parse5 | 静态站、管理服务、Markdown 与构建检查 | MIT |
| Highlight.js | 代码高亮 | BSD-3-Clause |
| Sharp | WebP 转换 | Apache-2.0 |
| Mediabunny | 校验私人视频的容器与轨道 | MPL-2.0 |
| range-parser | 解析私人视频播放的 HTTP Range 请求 | MIT |
| FingerprintJS | 在读者提交评论时，本地计算浏览器特征摘要用于限流 | MIT |
| yaml | 文章元数据解析 | ISC |
| Tiptap（core、starter-kit、pm、markdown、extension-image、extension-table） | 写作台编辑器 | MIT |
| DOMPurify | 预览内容清理 | MPL-2.0 OR Apache-2.0 |
| Lucide | 编辑工具图标 | ISC，另请保留上游随附的图标版权声明 |
| esbuild | 写作台打包 | MIT |
| TypeScript | 编译浏览器脚本 | Apache-2.0 |

管理端还需用户自行安装 Python、PyYAML、Pandoc 和兼容的 Node.js 运行时。部署示例使用 Caddy 和 systemd。本仓库不附带这些工具的二进制发行包。

可选阅读数服务使用 Python 标准库、SQLite 和系统时区数据。运行时依赖由部署者安装，用户数据不随源码提供。

## 再分发

- 生成管理端脚本时，构建命令使用 `--legal-comments=inline` 保留打包器识别出的法律声明。分发编译产物时，另行核对实际包含组件的 LICENSE、NOTICE、版权及归属信息，不能只附这张表。
- Sharp 的可选平台依赖包含以 LGPL-3.0-or-later 等许可提供的 libvips 相关组件。若分发预装依赖、容器或二进制包，应按目标平台及实际包含的组件复核相应许可。
- 本项目的 MIT 许可只适用于原创代码。示例文章、站点名称与标识、插画和其他美术素材保留各自权利。部署自己的站点时请换成已获授权的内容。
