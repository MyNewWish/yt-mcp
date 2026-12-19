# yt-mcp

[English](README.md) | 简体中文

用 AI 助手（Claude Code 或任何 MCP 客户端）或自带的控制台，把视频上传到你的 YouTube 频道。它在你自己的电脑上用 Docker 运行：不部署到任何地方，不产生任何费用，你的 Google 登录信息只保存在容器里。

- **多个频道，一个列表**，可以来自任意多个 Google 账号。
- **由你决定 AI 填写哪些字段：**每个频道可设置必填字段，其余字段使用默认值。暂停（pause）一个频道即可对 AI 隐藏它。
- **上传在 yt-mcp 内部进行**，最多同时两个，AI 无需等待。因重启或断网而中断的上传会标记为失败；点 **Try again** 会从头重新上传。
- **只有你能进入：**用 Google 或 GitHub 登录，也可以选择不登录。

**观看安装和使用视频**（在 YouTube 上打开）：

[![yt-mcp 的安装和使用：YouTube 视频](docs/video-thumbnail.svg)](https://www.youtube.com/watch?v=rVcf_DGHLw4)

## 1. 运行

只需要 Docker；镜像下载约 55 MB，解压后约 153 MB（amd64）或 161 MB（arm64）。选一种方式并一直使用它，每种方式有自己的更新命令。（方式 1 的数据卷与方式 2、3 不同。）

### 方式 1：docker run

```sh
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
docker logs yt-mcp | grep "setup code"
```

更新：

```sh
docker pull ghcr.io/mynewwish/yt-mcp:latest
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
```

### 方式 2：docker compose，使用已发布的镜像

```sh
mkdir yt-mcp && cd yt-mcp
curl -O https://raw.githubusercontent.com/MyNewWish/yt-mcp/main/compose.yaml
docker compose up -d
docker compose logs yt-mcp | grep "setup code"
```

更新（在该文件夹中运行）：

```sh
docker compose pull
docker compose up -d
```

### 方式 3：从源码构建

```sh
git clone https://github.com/MyNewWish/yt-mcp && cd yt-mcp
docker compose -f compose.dev.yaml up -d --build
docker compose -f compose.dev.yaml logs yt-mcp | grep "setup code"
```

更新（在克隆的目录中运行）：

```sh
git pull
docker compose -f compose.dev.yaml up -d --build
```

## 2. 初始设置

打开 http://localhost:8787。第一次访问会进入设置页面：

1. **设置码（setup code）**：用上面你所选方式的日志命令获取。
2. **一个 Google OAuth 客户端**，用于上传到 YouTube 和登录。免费，大约需要 20 分钟：见 [docs/connectors/youtube.md](docs/connectors/youtube.md)（英文）。把设置页面显示的两个重定向 URI 都添加上。
3. **谁可以进入：**Google 登录（可选再加 GitHub）并配合允许的邮箱列表，或者不登录。如果容器里的 AI 能访问这个端口，建议开启登录。

## 3. 连接你的频道

在 **Channels** 页面点 **Connect a channel**，用一个 Google 账号登录；它管理的所有频道都会出现。打开某个频道可以设置必填字段、默认值，或者暂停它。

## 4. 连接 Claude Code

```sh
claude mcp add --transport http yt-mcp http://localhost:8787/mcp
# 在 devcontainer 或其他容器中：
claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp
```

开启登录时，Claude Code 第一次会打开浏览器（或运行 `/mcp`）：登录并批准即可。然后就可以这样说，例如：*"把 ~/videos/rye.mp4 上传到我的 Bakery 频道，标题为 'Rye day'。"*

不用 AI 发布的话，在控制台中使用 **Post a video**。

## 进阶

### 从 v1 升级

v2 不读取 v1 的数据。在 v1 的数据卷上它会全新启动：用日志里的新设置码重新设置，然后重新连接你的 Google 频道。v1 的发布记录（Post）不会保留。

### 重置设置

如果还能登录，在 **Settings** 中修改邮箱、GitHub 和登录方式。如果无法登录，用 `YT_MCP_SETUP=1` 重新打开设置页；你的频道和发布记录都会保留。用新的设置码保存设置页后，再正常启动一次，避免重启时又打开设置页。

方式 1：

```sh
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data -e YT_MCP_SETUP=1 ghcr.io/mynewwish/yt-mcp:latest
docker logs yt-mcp | grep "setup code"
# 保存设置后：
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
```

方式 2：

```sh
YT_MCP_SETUP=1 docker compose up -d
docker compose logs yt-mcp | grep "setup code"
# 保存设置后：
docker compose up -d
```

方式 3：

```sh
YT_MCP_SETUP=1 docker compose -f compose.dev.yaml up -d
docker compose -f compose.dev.yaml logs yt-mcp | grep "setup code"
# 保存设置后：
docker compose -f compose.dev.yaml up -d
```

完全从头开始（会删除所有频道、发布记录和登录信息）：

- 方式 1：`docker rm -f yt-mcp && docker volume rm yt-mcp-data`
- 方式 2：`docker compose down -v`
- 方式 3：`docker compose -f compose.dev.yaml down -v`

### 加密密钥

yt-mcp 第一次启动时会自己生成密钥，并保存在数据卷中。如果想把它保存在外部，请在保存任何内容之前设置 `ENCRYPTION_KEY`（32 个以上的随机字符）：方式 1 用 `-e ENCRYPTION_KEY=...`，方式 2 和 3 用 `ENCRYPTION_KEY=... docker compose ...`，并妥善保管：以后换了密钥，就需要重新连接所有内容。

### Google 的限制

- **审核前只能私享。**未经审核的 Google Cloud 项目上传的视频会被锁定为私享（private）。可以在 YouTube Studio 中公开，或申请 [YouTube API 审核](https://support.google.com/youtube/contact/yt_api_form)。
- **每日配额：**每个项目每天 100 次上传，由它的所有频道共享，在太平洋时间午夜重置。超出配额的发布会在开始前失败；稍后点 **Try again**。
- **测试模式的登录会过期：**同意屏幕处于测试（Testing）状态时，登录 7 天后过期。一键重新连接即可，或者把应用发布。

### MCP 工具

| 工具 | 作用 |
| --- | --- |
| `list_channels` | 未暂停的频道及其必填字段。 |
| `create_media_upload` | 一个一次性 URL，用来 `PUT` 上传视频或缩略图。 |
| `post_media` | 把已上传的视频发布到一个频道；上传在 yt-mcp 中进行，不会触发客户端的超时。 |
| `list_posted_media` | 你的发布记录，包含状态、YouTube 链接和错误。 |

在没有 Docker Desktop 的 Linux 上，启动 AI 的容器时加上 `--add-host=host.docker.internal:host-gateway`。

### 让 AI 碰不到你的登录信息

已批准的 AI 客户端只能发布视频，不能做别的——前提是它的容器**没有 Docker socket**，并且**没有挂载数据卷**。只要有其中一个，它就可能读取密钥、日志（以及设置码）或数据卷。

容器只与 Google 通信：没有遥测，也不检查更新。

### 查看内部

所有数据都在数据卷中：数据库 `/data/yt-mcp.db` 和上传的文件 `/data/media/`。当使用某个视频或图片的所有发布都上传完成后，它就会被删除；或者在上传 7 天后、没有发布还在等待或上传它时删除；它的小预览图会保留，供控制台显示。需要 shell：`docker exec -it yt-mcp sh`。

### 开发

```sh
npm ci
npm run dev      # 服务器运行在 http://localhost:8787，数据在 .data/；设置码在这个输出中
npm run check    # 许可证头、类型检查、测试、控制台构建、服务器打包
npm run start    # 像镜像那样运行 npm run check 生成的打包文件
```

请先阅读 [CLAUDE.md](CLAUDE.md)、[CODING_STANDARDS.md](CODING_STANDARDS.md) 和 [GLOSSARY.md](GLOSSARY.md)（英文）。它是 [Fanout](https://github.com/MyNewWish/fanout) 的精简版；规格说明在 [.scratch/](.scratch/) 中。

## 许可证

[AGPL-3.0-only](LICENSE)。
