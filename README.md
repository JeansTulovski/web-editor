# Local Web Editor

轻量级本地 / Docker Web 配置与规则编辑器（Python 标准库 + PyYAML + 原生前端，无 Node/构建链依赖）。

## 功能特性

- **多格式编辑**：支持 `.yaml` / `.yml` / `.json` / `.md` / `.list` / `.rules` / `.txt` / `.conf` 等常见配置文件，带行号、`Tab` 2 空格缩进与 `Cmd/Ctrl + S` 快捷键保存。
- **语法校验与格式化**：内置 JSON / YAML 语法校验（精确到行列）与一键格式化；支持 Markdown 实时预览。
- **规则视图（表格模式）**：针对 `.list` / `.rules` / `.txt` 规则文件提供筛选搜索、重复项高亮、一键去重/排序、快速添加与 `#` 注释启用切换。
- **全局搜索与文件管理**：支持目录树浏览、跨文件关键词搜索跳转、新建/删除文件与目录（带路径穿越防护）。
- **Git 同步**：自动识别挂载目录的 Git 状态，支持一键 `add` / `commit` / `pull --rebase` / `push`。

## 快速运行

### 1. Docker 部署（推荐用于群晖 NAS / PVE）

修改 `docker-compose.yml` 中的 `volumes` 挂载目录，然后启动：

```bash
docker compose up -d --build
```

访问 `http://<宿主机IP>:18090`。

### 2. Mac / 本地直接运行

```bash
cd /Users/jeans/Desktop/gemini/web-editor
DATA_DIR=/你的配置目录 PORT=18090 python3 app.py
```

### 3. 运行单元测试

```bash
python3 -m unittest discover -s tests -v
```
