<img src="desktop/icons/icon.png" width="72" height="72" align="right" alt="">

# Repograph

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文**

Repograph 是在本地运行的项目总览与整理工具。它扫描整个项目文件夹——代码、图片、3D 模型、音频、文档——让你看清里面有什么、文件之间如何互相引用、哪些文档是当前有效的版本，以及哪些东西可以放心清理。

除非你亲自操作，Repograph 不会改动你的文件；你做的每一步都可以撤销。

![Repograph 项目总览](docs/images/overview-zh-CN.webp)

## 适合谁

项目大到文件树已经说不清楚的时候：有上千张美术素材和策划笔记的游戏、设计系统、积累多年文档的 Monorepo、堆满实验的研究项目。任何文件夹都能用，有没有 Git 都可以，也不需要为它修改项目本身。

## 你可以做什么

- **项目总览**：一眼看懂项目构成、健康状况、待你处理的事项和最近的变更。
- **资产画廊**：先看子分类文件夹，再看本层的素材组和单个文件，也能一次查看所有子分类的素材。未分类的素材一键交给 AI 分类：有把握的结果一次性应用、可整批撤销，没把握的留在收件箱等你决定。
- **文档阅览**：书架优先显示当前有效的版本。旧版仍可置顶到总览，并会标明已归档或已有新版。表格和流程图可以展开阅读，沿链接阅读后能回到原来的位置。
- **项目结构**：真实的文件夹树与各区用途，加上展示依赖层次的模块图；声明好的边界规则可以放进 CI 检查。
- **体检雷达**：优先列出失效链接、重复文件、文档过期等问题。扩展名错误、目标已移动或已删除的链接都能一键全部修正，也能一次撤销。未找到直接引用时，可查看分析范围、文件夹和过程文件线索，也能逐层查看空间占用。
- **待处理收件箱**：等你决定的建议逐条处理，一个决定就完成一条。
- **清理与回收**：把候选文件放进清理篮，看清还有谁引用它，再移到 Repograph 的回收站。仍被引用或受保护的文件默认不会移动，除非你明确允许；回收站可以还原。
- **Git 变更**：查看分支与合并历史、搜索提交、左右对比文本和图片。悬停在提交上即可预览本地摘要，不会调用 AI。
- **项目单元**：规则包定义的工作单元（例如任务文件夹），各自的文档、素材与状态集中在一起。
- **项目助手**：用提问的方式了解项目，回答会附上所依据的文件与行号；它提出的修改以差异形式呈现，由你审阅后才应用，自己无法写入。

侧边栏会根据项目调整顺序：以素材为主的项目先打开资产画廊，以代码为主的先打开项目结构。

## 如何对待你的项目

- **只读优先**：扫描不会修改任何文件。整理结果保存在图录中，可以放在项目内的 `.repograph/catalog.json`（纯 JSON，可在 Git 中审阅），也可以放在用户数据目录。
- **处处可撤销**：分类、移动、清理、应用助手的修改都可以撤销；只有清空 Repograph 的回收站无法撤销。
- **在本地运行**：界面只在 `127.0.0.1` 上提供。AI 功能可自由选用，使用你自己配置的模型来源。
- **可以扩展**：规则包让 Repograph 认识某一类项目（文件类型、引用规则、单元、类别）；插件可加入 AI 分类、预览、面板与检查。

## 下载

到 [GitHub Releases](https://github.com/chrisro320/repograph/releases/latest) 下载最新版本。

| 系统 | 文件 |
|---|---|
| Windows 10 或 11（64 位） | `Repograph-<版本>-windows-x64-setup.exe` |
| macOS（Apple 芯片，M1 或更新） | `Repograph-<版本>-macos-arm64.dmg` |
| Debian、Ubuntu 及其衍生版（x64） | `repograph_<版本>_amd64.deb` |
| 其他 Linux 发行版（x64） | `Repograph-<版本>-linux-x86_64.AppImage` |
| 仅命令行 | `repograph-<版本>-linux-x64.tar.gz`、`-windows-x64.zip` 或 `-macos-arm64.tar.gz` |

### 首次打开

当前版本尚未进行代码签名，Windows 与 macOS 首次打开时会弹出警告。

**Windows**：运行安装程序。SmartScreen 显示“Windows 已保护你的电脑”时，点击“更多信息”，再点击“仍要运行”。

**macOS**：打开 `.dmg`，把 Repograph 拖进“应用程序”。首次打开时 macOS 会提示无法验证此 App，先点击“完成”。然后打开“系统设置 → 隐私与安全性”，滚动到“安全性”，在 Repograph 旁点击“仍要打开”并确认。如果 macOS 提示 App 已损坏，在“终端”中运行下面这行后再打开：

```sh
xattr -dr com.apple.quarantine /Applications/Repograph.app
```

**Linux（.deb）**：用 `sudo apt install ./repograph_<版本>_amd64.deb` 安装，然后从应用菜单打开 Repograph。

**Linux（AppImage）**：先运行 `chmod +x Repograph-*.AppImage` 使文件可执行，再直接打开。如果无法启动，请安装 FUSE 2（`libfuse2`）。插件需要 `bubblewrap`；`.deb` 会自动安装。

**命令行**：解压后运行 `repograph serve /项目/路径`（Windows：`repograph.exe serve C:\项目\路径`），界面会在浏览器中打开。如果 macOS 拦截了下载的可执行文件，在解压后的文件夹中运行 `xattr -d com.apple.quarantine repograph`。

## 各平台差异

| | Linux | Windows | macOS |
|---|---|---|---|
| 桌面版与命令行 | 支持 | 支持 | 支持 |
| 内置的 AI 分类、项目助手与代码符号 | 支持，在 `bubblewrap` 沙箱内运行 | 支持，不经沙箱 | 支持，不经沙箱 |
| 从文件夹安装的插件 | 支持，在 `bubblewrap` 沙箱内运行 | 不支持 | 不支持 |

在 Windows 与 macOS 上，内置插件以你的用户权限直接运行，并直接连接你配置的模型来源。其他作者的插件必须在 Linux 沙箱内运行，因此在其他系统上一律不运行。

桌面版自带 AI 分类与项目助手所需的 Node.js；使用命令行版时，请自行安装 Node.js 22 及以上。项目助手还需要 [Pi coding agent](https://www.npmjs.com/package/@mariozechner/pi-coding-agent)（`pi` 命令）；未安装时，助手会提示缺少 Pi。

## 界面语言

首次打开时，系统语言如果是英文、简体中文或繁体中文就直接使用，其他语言则使用英文。可在“设置 → 外观 → 语言”中切换；AI 分类的说明与助手的回复也会使用同一种语言。命令行依次采用 `--lang`、`REPOGRAPH_LANG`、系统语言。

## 设置与数据位置

| | Linux | macOS | Windows |
|---|---|---|---|
| 设置 | `~/.config/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| 项目内没有 `.repograph/` 时的图录 | `~/.local/share/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| 缩略图与缓存 | `~/.cache/repograph` | `~/Library/Caches/repograph` | `%LOCALAPPDATA%\repograph` |

Linux 会遵循 `XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`。

## 当前进度

Repograph 仍处于早期、持续开发中。每个版本的变更列在 [Releases](https://github.com/chrisro320/repograph/releases)。

## 从源码构建

需要：Rust（stable）、Node.js 22.12 及以上与 npm、Git。Windows 请在 PowerShell 7 或 Git Bash 中运行。

```sh
git clone https://github.com/chrisro320/repograph.git
cd repograph
cd web && npm ci && npm run build && cd ..
cargo build --release --locked -p repograph
./target/release/repograph serve /path/to/your/project
```

Windows 改为运行 `target\release\repograph.exe`。`serve` 会在浏览器中打开 `http://127.0.0.1:7878`。加上 `--read-only` 只浏览不做任何变更，`--port` 可改用其他端口。

构建当前系统的桌面版（Windows 安装程序、macOS `.dmg`，或 Linux `.deb` 与 AppImage），输出到 `desktop/dist/`：

```sh
node desktop/scripts/stage.mjs
cd desktop && npm ci && npx electron-builder --publish never
```

桌面版的选项见 [desktop/README.md](desktop/README.md)。

## 试用示例项目

[examples/demo-project](examples/demo-project) 是一个虚构的小项目（海岸调查团队的图资应用，含图片、3D 模型、音频、视频、文档与工作单元），让你不必打开自己的文件就能试用 Repograph。在本仓库的克隆中构建完成后：

```sh
./target/release/repograph serve examples/demo-project --read-only
```

桌面版则直接打开 `examples/demo-project` 文件夹。去掉 `--read-only` 即可一并试用整理与清理；之后运行 `git restore examples/demo-project && git clean -fdx examples/demo-project` 即可还原文件夹。

## 命令行

同一份索引也开放给脚本和编程代理使用，多数命令支持 `--json`。

| 命令 | 用途 |
|---|---|
| `repograph serve [路径]` | 为项目启动界面 |
| `repograph context --paths <文件…>` | 给编程代理的精简上下文：项目分区与关键文档，以及每个文件的类型、分区、Git 状态与引用 |
| `repograph refs <文件>` | 哪些地方引用了这个文件 |
| `repograph impact <文件>` | 修改它可能影响到哪些地方 |
| `repograph tree [路径]` | 按分区列出项目树 |
| `repograph modules --check` | 模块图；`--check` 检查声明的边界 |
| `repograph hygiene [路径]` | 体检结果：失效链接、重复文件、孤立文件 |
| `repograph drift` | 与代码对不上的文档 |
| `repograph init [路径]` | 生成一份初始的 `repograph.toml` |

完整列表请运行 `repograph --help`。

## 配置

不做配置也能用。想更精确地描述项目，可以在根目录添加 `repograph.toml`（分区、忽略规则、类别、单元），或在“设置”中启用规则包。内置规则包位于 [packs/](packs/)。

## 延伸阅读

- [DECISIONS.md](DECISIONS.md)：当前的产品与架构决策（英文）
- [contract/API.md](contract/API.md)：HTTP API
- [docs/repograph-platform-architecture.md](docs/repograph-platform-architecture.md)：平台架构（繁体中文）
- [runners/](runners/) 与 [extensions/](extensions/)：内置的 AI 执行器与插件

## 参与贡献

欢迎提交 Issue 与 Pull Request。提交修改前请先运行：

```sh
(cd web && npm run typecheck && npm test)
cargo test --workspace
```

## 许可证

本项目可按你的选择，采用 [Apache License 2.0](LICENSE-APACHE) 或 [MIT 许可证](LICENSE-MIT)。

除非你另有明确声明，你有意提交并纳入本项目的任何贡献（按 Apache-2.0 许可证的定义），均按上述方式双重许可，不附加任何其他条款或条件。
