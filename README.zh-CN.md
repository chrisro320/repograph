# Repograph

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文**

Repograph 是在本地运行的项目总览与整理工具。它扫描整个项目文件夹——代码、图片、3D 模型、音频、文档——让你看清里面有什么、文件之间如何互相引用、哪些文档是当前有效的版本，以及哪些东西可以放心清理。

除非你亲自操作，Repograph 不会改动你的文件；你做的每一步都可以撤销。

## 适合谁

项目大到文件树已经说不清楚的时候：有上千张美术素材和策划笔记的游戏、设计系统、积累多年文档的 Monorepo、堆满实验的研究项目。任何文件夹都能用，有没有 Git 都可以，也不需要为它修改项目本身。

## 你可以做什么

- **项目总览**：一眼看懂项目构成、健康状况、待你处理的事项和最近的变更。
- **资产画廊**：按类别浏览图片、模型和音频，把同一主题的变体归成素材组。未分类的素材一键交给 AI 分类：有把握的结果一次性应用、可整批撤销，没把握的留在收件箱等你决定。
- **文档阅览**：文档书架只摆当前有效的版本，草稿和被取代的旧版另外存放。文档内容与代码对不上时会被标出，例如链接失效、提到的文件已改名或删除。
- **项目结构**：真实的文件夹树与各区用途，加上展示依赖层次的模块图；声明好的边界规则可以放进 CI 检查。
- **体检雷达**：失效引用、重复文件、没有任何地方用到的孤立文件、格式异常，每一项都附上判断依据。
- **待处理收件箱**：等你决定的建议逐条处理，一个决定就完成一条。
- **清理与回收**：把候选文件放进清理篮，看清还有谁引用它，再移到 Repograph 的回收站。仍被引用或受保护的文件默认不会移动，除非你明确允许；回收站可以还原。
- **Git 变更**：提交历史与左右对照的差异，图片也能比对。
- **项目单元**：规则包定义的工作单元（例如任务文件夹），各自的文档、素材与状态集中在一起。
- **项目助手**：用提问的方式了解项目，回答会附上所依据的文件与行号；它提出的修改以差异形式呈现，由你审阅后才应用，自己无法写入。

侧边栏会根据项目调整顺序：以素材为主的项目先打开资产画廊，以代码为主的先打开项目结构。

## 如何对待你的项目

- **只读优先**：扫描不会修改任何文件。整理结果保存在目录清单中，可以放在项目内的 `.repograph/catalog.json`（纯 JSON，可在 Git 中审阅），也可以放在用户数据目录。
- **处处可撤销**：分类、移动、清理、应用助手的修改都可以撤销；只有清空 Repograph 的回收站无法撤销。
- **在本地运行**：界面只在 `127.0.0.1` 上提供。AI 功能可自由选用，使用你自己配置的模型来源。
- **可以扩展**：规则包让 Repograph 认识某一类项目（文件类型、引用规则、单元、类别）；插件可加入判断、预览、面板与检查，在 Linux 上于 `bubblewrap` 沙箱内运行。

## 当前进度

Repograph 仍处于早期、持续开发中。

| | 现在 | 下一版（0.2） |
|---|---|---|
| 平台 | Linux 桌面版（`.deb`）、命令行 | Windows 安装程序、macOS（Apple 芯片）、Linux `.deb` 与 AppImage，以及三个系统的命令行版 |
| 界面语言 | 繁体中文 | 英文、简体中文、繁体中文 |
| 下载 | 从源码构建 | 在 [GitHub Releases](https://github.com/chrisro320/repograph/releases) 提供构建好的文件 |

## 从源码构建

需要：Rust（stable）、Node.js 22.12 及以上与 npm、Git。

```sh
git clone https://github.com/chrisro320/repograph.git
cd repograph
(cd web && npm ci && npm run build)
cargo build --release --locked -p repograph
./target/release/repograph serve /path/to/your/project
```

`serve` 会在浏览器中打开 `http://127.0.0.1:7878`。加上 `--read-only` 只浏览不做任何变更，`--port` 可改用其他端口。

Linux 桌面版：在仓库根目录运行 `./desktop/build-deb.sh`，安装包会输出到 `desktop/dist/`。详见 [desktop/README.md](desktop/README.md)。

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
