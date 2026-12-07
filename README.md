# Web Config & Rule Editor

轻量级本地 / Docker Web 配置与规则编辑器（Python + `ruamel.yaml` + `paramiko` + 零外部依赖原生前端）。

## 功能特性

- **SSH / SFTP 多主机管理与快捷文件**：支持配置多台远程主机（密码或私钥认证），一键测试连通性并在左侧切换管理；支持「目录」与「单个文件」两种目标类型、目录树一键 `+ 快捷` 置顶、主机复制与凭据继承，默认优先进入 `⭐ 快捷文件` 并自动打开上次编辑的快捷文件；内置线程安全的 SFTP 短时连接复用池（60s 空闲回收）以提升连续读写响应速度。主机配置持久化于 `/data/.editor-hosts.json`，移除快捷项或删除主机仅删除本地配置，绝不触碰远程文件。
- **大文件高性能虚拟渲染**：行号与语法高亮采用视口虚拟滚动渲染（上下 40 行缓冲 + 整数像素行高对齐），支持万行级配置文件流畅编辑；提供 `Ctrl/Cmd+F` 文件内查找（上下跳转、顶部/底部直达）、点击状态栏光标位置跳转行号、规则视图每批 300 条分段加载及筛选防抖缓存。
- **轻量历史快照与回滚**：本地与远程主机每次保存前均自动在 `/data/.history/` 下按时间戳保存快照（恢复前也会自动备份当前内容），支持行号高亮预览、一键恢复与单条/全部删除。
- **双层语法高亮与行内纠错**：纯前端零依赖高亮支持 YAML、JSON、代理规则（`DOMAIN-SUFFIX`、`DOMAIN`、`DST-PORT`、`IP-CIDR` 等）及 `.acl`、`.cfg`、`.service` 等文本配置、Markdown、Shell、Python，适配深浅色主题；语法错误行标红底提示、规则重复行标黄底并标注重复行号。
- **语法校验与保留注释格式化**：支持 JSON、YAML（`ruamel.yaml` round-trip 模式保留 `#` 注释与字段顺序）、`.list` / `.rules` / `.txt` 规则去重，以及 `.sh`、`.py`、`.toml`、`.ini` 语法校验。
- **群晖与自定义目录过滤**：默认忽略 `@eaDir`、`#recycle` 等系统目录，自动排除二进制/媒体/规则库文件（`.mmdb`、`.dat`、`.mrs`、图片、压缩包等）；每台远程主机支持配置忽略目录，也可在目录树中一键「隐藏」（仅过滤显示，不删除远程文件）。
- **版本更新检查**：右上角提供独立「版本更新」按钮，对比当前版本与 GitHub `origin/main` 最新 commit，支持查看最近提交记录并复制更新命令。
- **移动端深度适配（随时随地改配置）**：
  - **丝滑滚动渲染**：单指滑动零 JS 阻塞原生硬件滚动 + GPU `translate3d` 合成层虚拟渲染 + 滞后缓冲窗口与行级高亮缓存，手机端编辑万行配置依旧跟手不掉帧。
  - **单手友好交互**：抽屉式文件侧边栏、单行横向滑动工具栏、快捷文件列表移动端常显操作按钮（`+ 快捷` / `✕`），无需悬停即可一键管理。
  - **字号缩放与软键盘适配**：支持双指捏合与底部 `A-`/`A+` 实时调字号（行号与高亮整数像素同步对齐）、`visualViewport` 动态跟踪软键盘上方悬浮「还原 / 保存」按钮，以及 iOS 视口防聚焦自动放大。

## 环境变量

可在 `.env` 中配置（参考 `.env.example`）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `DATA_PATH` | `./workspace` | 宿主机挂载到容器 `/data` 的目录 |
| `ENABLE_LOCAL_WORKSPACE` | `false` | 是否开启本地工作区编辑；关闭时 `/data` 仅用于保存主机配置与 `.history` 快照 |
| `HISTORY_MAX_VERSIONS` | `20` | 每个文件最多保留的历史快照份数 |
| `MAX_FILE_SIZE_MB` | `10` | 单文件读取与编辑体积上限（MB），防止误开超大文件卡死 |
| `EDITOR_PASSWORD` | 空 | 可选 Basic Auth 访问密码，留空则不启用鉴权 |
| `GITHUB_REPO` | `JeansTulovski/web-editor` | 版本更新检查的 GitHub 仓库 |
| `GITHUB_TOKEN` | 空 | 可选只读 Token（仓库为私有且需要检查更新时填写） |

## 快速运行

### 1. Docker 部署（推荐用于群晖 NAS / PVE）

```bash
cp .env.example .env
# 按需编辑 .env 中的 DATA_PATH、EDITOR_PASSWORD 等配置
docker compose up -d --build
```

访问 `http://<宿主机IP>:18090`。

### 2. 本地直接运行

```bash
cd web-editor
pip install -r requirements.txt
DATA_DIR=/你的配置目录 PORT=18090 python3 app.py
```

### 3. 运行单元测试

```bash
python3 -m unittest discover -s tests -v
```
