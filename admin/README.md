# 奶娃 · 网页写作台

使用原来的 SSH 账户建立本地转发。终端中的示例主机名和账户名需要替换成自己的 SSH 目标。若平时已经使用 SSH 别名，直接用别名即可。

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:8787:127.0.0.1:8787 writer@example.org
```

在同一设备的浏览器地址栏输入 http://127.0.0.1:8787/ 。保持 SSH 连接，退出时断开转发即可。使用图形 SSH 客户端时，新建本地转发，源和目标都填 127.0.0.1，两个端口都填 8787。不要开启允许其他设备连接或将端口绑定到所有网卡。

## 写作

- 点击「写文章」，选择分类、填写标题，在富文本和 Markdown 之间切换。工具栏支持标题、强调、列表、引用、链接、表格、代码块和图片。使用预览查看博客的深色阅读效果。手机可在预览和写作之间切换。
- 先自动保存草稿，也可用 Ctrl+S 或「存草稿」。看到已保存提示后再关页。编辑线上文章只会建立修改稿，点击发布并确认后才更新网站。若隧道中断，请先复制未保存的内容，重连后重试。出现版本冲突时保留本地文本，刷新再合并。
- 点击「导入」选择本地 UTF-8 Markdown、TXT、常用代码文件或 DOCX、ODT、HTML、RTF、Org、RST。导入生成草稿。文档提取文字和基本格式，复杂样式或内嵌图片可能丢失。建议把文档中的图片单独上传。单个文件最多 8 MB，正文最多 256 KB。请只导入可信文件。
- 可上传 JPG、PNG 或 WebP 静态图片，也可粘贴或拖入编辑区。图片不超过 8 MB、3200 万像素。图片重新编码为 WebP，去掉源文件元数据，最长边限制为 2560 像素。只有公开文章引用的站内图片会进入发布目录，外部图片不加载。请检查图片画面中的隐私信息。
- 代码采用围栏和语言名，使用 Highlight.js 着色。预览使用与公开页面相同的 Markdown 渲染器。原始 HTML 作为文本显示。富文本模式可能调整 Markdown 排版，格式敏感的文章推荐使用 Markdown 编辑。
- 文章下线时保留草稿，已有修改稿优先。最后一篇文章不能下线。回收站可以恢复草稿。发布记录恢复的是整个博客，保留原有版本和草稿。已被访客保存的内容无法通过下线收回。

## 访问边界与数据

服务只监听 IPv4 回环地址。以 SSH 身份作为访问边界，不另设网页密码。只允许与服务相同 Linux UID 的本机反向连接，校验 Host、浏览器来源和会话令牌。此账户下运行的其他本机程序，以及可使用本地隧道的设备进程，属于同一信任范围。不要把管理账户、共享转发或这台设备提供给不受信任的人。不要把写作台接入公网反向代理。服务重启后请刷新浏览器。该方案需要 Linux 的 /proc/net/tcp 和 SSH 服务允许本地端口转发。

应用目录只读。服务仅可写入账户主目录下的 Blog 和独立发布目录。Blog 保存草稿、回收站、处理后的图片和最近构建日志。发布目录的 versions 保存文章源文件和可切换的静态版本。公开站点仅读取 current/public 下的白名单路径。先构建、校验，再切换并检查本机 HTTP 响应，检查失败回到上一个版本。保存历史时复用相同的静态文件。未引用图片仍在私人图片目录，清理前需核查草稿、回收站和历史版本。

程序不会把草稿、图片、运行配置、历史或后续新文章自动推送至 GitHub。请将 Blog 和版本目录单独加密备份。发布前人工检查个人信息，自动检查只能拦截部分疑似凭据。

## 从源码重建

1. 使用 Linux、Node.js 26、npm 11、Python 3.12、PyYAML、Pandoc 3 和 Caddy 2。以普通写作账户运行 npm ci --ignore-scripts、npm run prepare-ui 和 npm run studio。将兼容的 node 可执行文件放到项目根目录，文件名为 node。用 python3 admin/test.py 在临时目录测试转换、发布、下线和回滚。构建后可以用 npm ci --omit=dev --ignore-scripts 只保留运行依赖。
2. 应用放入写作账户主目录中的 .local/share/naiwa-studio，限制为该账户访问。创建仅用户可读写的 ~/Blog，管理员准备属于该账户的独立发布目录，如 /srv/journal，权限为 0711。复制 admin/config.example.json 到 admin/config.json，配置 site 和 store。不要提交这份文件。
3. 仅在全新部署且尚未有版本时，在项目根目录执行以下初始化命令。现有版本应保留原来的发布目录。

```sh
python3 -c 'import sys,json;sys.path.insert(0,"admin");import engine as b;b.setup(json.loads((b.BASE/"config.json").read_text()));b.publish("首次上线",initial=b.ENGINE/"src/posts")'
```

4. 根据 admin/Caddyfile.example 合并公开博客路由。确认回环 HTTP 源地址和 Host，对 Caddy 配置执行校验后加载。在 admin/config.json 中增加 local 字段，值为本机 HTTP 回环源地址，包含端口，不带路径。不要将管理服务的端口写入 local。
5. 将 admin/studio.service.example 里的 WRITER 替换为 SSH 用户及其组名，调整发布目录和主目录。注册为 systemd 服务并启动，核对只监听回环。以该 SSH 用户建立本地转发后访问。更新时保留 admin/config.json、~/Blog 和版本目录，重新构建并重启服务。
