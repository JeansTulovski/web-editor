# Web Config & Rule Editor

轻量级本地 / Docker Web 配置与规则编辑器（Python + `ruamel.yaml` + `paramiko` + 零外部依赖原生前端）。

## 功能特性

- **SSH / SFTP 多主机管理**：支持配置多台远程主机（密码或私钥认证），一键测试连通性并在左侧切换管理，默认自动连接上次选中的远程主机；主机配置持久化于 `/data/.editor-hosts.json`。
- **轻量历史快照与回滚**：本地与远程主机每次保存前均自动在 `/data/.history/` 下按时间戳保存快照（恢复前也会自动备份当前内容），支持行号高亮预览、一键恢复与单条/全部删除。
- **双层语法高亮与行内纠错**：纯前端零依赖高亮支持 YAML、JSON、代理规则（`DOMAIN-SUFFIX`、`DOMAIN`、`DST-PORT`、`IP-CIDR` 等）、Markdown、Shell、Python，适配深浅色主题；语法错误行标红底提示、规则重复行标黄底并标注重复行号。
- **语法校验与保留注释格式化**：支持 JSON、YAML（`ruamel.yaml` round-trip 模式保留 `#` 注释与字段顺序）、`.list` / `.rules` / `.txt` 规则去重，以及 `.sh`、`.py`、`.toml`、`.ini` 语法校验。
- **群晖与自定义目录过滤**：默认忽略 `@eaDir`、`#recycle` 等系统目录；每台远程主机支持配置忽略目录，也可在目录树中一键「隐藏」（仅过滤显示，不删除远程文件）。
- **版本更新检查**：右上角提供独立「版本更新」按钮，对比当前版本与 GitHub `origin/main` 最新 commit，支持查看最近提交记录并复制更新命令。
- **移动端适配**：支持抽屉式侧边栏、单行横向滑动工具栏、代码区双指捏合与底部 `A-`/`A+` 字号缩放、未保存时自动跟随软键盘上方的悬浮「还原 / 保存」按钮，以及 iOS 视口防自动放大适配。

## 环境变量

可在 `.env` 中配置（参考 `.env.example`）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `DATA_PATH` | `./workspace` | 宿主机挂载到容器 `/data` 的目录 |
| `ENABLE_LOCAL_WORKSPACE` | `false` | 是否开启本地工作区编辑；关闭时 `/data` 仅用于保存主机配置与 `.history` 快照 |
| `HISTORY_MAX_VERSIONS` | `20` | 每个文件最多保留的历史快照份数 |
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
