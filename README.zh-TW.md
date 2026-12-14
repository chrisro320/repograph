<img src="desktop/icons/icon.png" width="72" height="72" align="right" alt="">

# Repograph

[English](README.md) · **繁體中文** · [简体中文](README.zh-CN.md)

Repograph 是在本機執行的專案總覽與整理工具。它掃描整個專案資料夾——程式碼、圖片、3D 模型、音訊、文件——讓你看清楚裡面有什麼、檔案之間怎麼互相參照、哪些文件是目前有效的版本，以及哪些東西可以放心清掉。

除非你動手，Repograph 不會改動你的檔案；你做的每一步都能復原。

![Repograph 專案總覽](docs/images/overview-zh-TW.webp)

## 適合誰

專案大到檔案樹已經說不清楚的時候：有上千張美術素材和企劃筆記的遊戲、設計系統、累積多年文件的 Monorepo、堆滿實驗的研究專案。任何資料夾都能用，有沒有 Git 都可以，也不需要為它修改專案本身。

## 你可以做什麼

- **專案總覽**：一眼看懂專案組成、健康狀態、待你處理的事和最近的變更。
- **資產畫廊**：先看子分類資料夾，再看本層的素材組和單檔，也能一次展開所有子分類的素材。未分類的素材按一下就能交給 AI 判讀：有把握的結果一次套用、可整批復原，沒把握的留在收件匣等你決定。
- **文件閱覽**：書架優先顯示目前有效的版本。舊版仍可釘選到總覽，並會標出已歸檔或已有新版。表格和流程圖可以展開寬讀，沿連結閱讀後能回到原來的位置。
- **專案結構**：真實的資料夾樹與各區用途，加上顯示依賴層次的模組圖；宣告好的邊界規則可以放進 CI 檢查。
- **健檢雷達**：優先列出失效連結、重複檔案、文件過期等問題。副檔名錯誤、目標已搬移或已刪除的連結都能一鍵全部修正，也能一次復原。未找到直接引用時，可查看分析範圍、資料夾和過程檔線索，也能逐層查看空間佔用。
- **待處理收件匣**：等你決定的建議逐筆處理，一個決定就完成一筆。
- **清理與回收**：把候選檔案放進清理籃，看清楚還有誰參照它，再移到 Repograph 的回收區。仍被參照或受保護的檔案預設不會移動，除非你明確允許；回收區可以還原。
- **Git 變更**：查看分支與合併歷史、搜尋提交、左右比對文字和圖片。停留在提交上即可預覽本機摘要，不會呼叫 AI。
- **專案單元**：規則包定義的工作單元（例如任務資料夾），各自的文件、素材與狀態集中在一起。
- **專案助理**：用問的了解專案，回答會附上依據的檔案與行號；它提出的修改會以差異呈現，由你審閱後才套用，自己不能寫入。

側欄會依專案調整順序：素材為主的專案先開資產畫廊，程式為主的先開專案結構。

## 怎麼對待你的專案

- **先讀不寫**：掃描不會修改任何檔案。整理結果存在清冊裡，可以放在專案內的 `.repograph/catalog.json`（純 JSON，能在 Git 裡審閱），也可以放在使用者資料夾。
- **處處可復原**：分類、移動、清理、套用助理的修改都能復原；只有清空 Repograph 的回收區無法復原。
- **在本機執行**：介面只在 `127.0.0.1` 上提供。AI 功能可自由選用，使用你自己設定的模型來源。
- **可以擴充**：規則包讓 Repograph 認識某一類專案（檔案種類、參照規則、單元、類別）；外掛可加入判讀、預覽、面板與檢查。

## 下載

到 [GitHub Releases](https://github.com/chrisro320/repograph/releases/latest) 下載最新版本。

| 系統 | 檔案 |
|---|---|
| Windows 10 或 11（64 位元） | `Repograph-<版本>-windows-x64-setup.exe` |
| macOS（Apple 晶片，M1 或更新） | `Repograph-<版本>-macos-arm64.dmg` |
| Debian、Ubuntu 及其衍生版（x64） | `repograph_<版本>_amd64.deb` |
| 其他 Linux 發行版（x64） | `Repograph-<版本>-linux-x86_64.AppImage` |
| 只要命令列 | `repograph-<版本>-linux-x64.tar.gz`、`-windows-x64.zip` 或 `-macos-arm64.tar.gz` |

### 第一次開啟

目前的版本還沒有程式碼簽章，Windows 與 macOS 第一次開啟時會跳出警告。

**Windows**：執行安裝程式。SmartScreen 顯示「Windows 已保護您的電腦」時，按「其他資訊」，再按「仍要執行」。

**macOS**：打開 `.dmg`，把 Repograph 拖進「應用程式」。第一次開啟時 macOS 會說無法驗證此 App，先按「完成」。接著打開「系統設定 → 隱私權與安全性」，捲到「安全性」，在 Repograph 旁按「強制打開」並確認。如果 macOS 改說 App 已損毀，在「終端機」執行下面這行後再開一次：

```sh
xattr -dr com.apple.quarantine /Applications/Repograph.app
```

**Linux（.deb）**：用 `sudo apt install ./repograph_<版本>_amd64.deb` 安裝，再從應用程式選單開啟 Repograph。

**Linux（AppImage）**：先執行 `chmod +x Repograph-*.AppImage` 讓檔案可執行，再直接開啟。如果開不起來，請安裝 FUSE 2（`libfuse2`）。外掛需要 `bubblewrap`；`.deb` 會自動安裝。

**命令列**：解壓縮後執行 `repograph serve /專案/路徑`（Windows：`repograph.exe serve C:\專案\路徑`），介面會在瀏覽器開啟。若 macOS 擋下下載的執行檔，在解壓縮的資料夾執行 `xattr -d com.apple.quarantine repograph`。

## 各平台差異

| | Linux | Windows | macOS |
|---|---|---|---|
| 桌面版與命令列 | 有 | 有 | 有 |
| 內附的 AI 判讀、專案助理與程式符號 | 有，在 `bubblewrap` 沙箱內執行 | 有，不經沙箱 | 有，不經沙箱 |
| 從資料夾安裝的外掛 | 有，在 `bubblewrap` 沙箱內執行 | 無 | 無 |

在 Windows 與 macOS 上，內附外掛以你的使用者權限直接執行，並直接連線到你設定的模型來源。其他作者的外掛必須在 Linux 沙箱內執行，因此在其他系統上一律不執行。

桌面版自帶 AI 判讀與專案助理所需的 Node.js；使用命令列版時，請自行安裝 Node.js 22 以上。專案助理另外需要 [Pi coding agent](https://www.npmjs.com/package/@mariozechner/pi-coding-agent)（`pi` 指令）；沒有安裝時，助理會說明缺少 Pi。

## 介面語言

第一次開啟時，系統語言若是英文、簡體中文或繁體中文就直接使用，其他語言則使用英文。可在「設定 → 外觀 → 語言」切換；AI 判讀的說明與助理的回覆也會跟著使用同一種語言。命令列依序採用 `--lang`、`REPOGRAPH_LANG`、系統語言。

## 設定與資料位置

| | Linux | macOS | Windows |
|---|---|---|---|
| 設定 | `~/.config/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| 專案內沒有 `.repograph/` 時的清冊 | `~/.local/share/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| 縮圖與快取 | `~/.cache/repograph` | `~/Library/Caches/repograph` | `%LOCALAPPDATA%\repograph` |

Linux 會遵循 `XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`。

## 目前進度

Repograph 仍在早期、持續開發中。每一版的變更列在 [Releases](https://github.com/chrisro320/repograph/releases)。

## 從原始碼建置

需要：Rust（stable）、Node.js 22.12 以上與 npm、Git。Windows 請在 PowerShell 7 或 Git Bash 執行。

```sh
git clone https://github.com/chrisro320/repograph.git
cd repograph
cd web && npm ci && npm run build && cd ..
cargo build --release --locked -p repograph
./target/release/repograph serve /path/to/your/project
```

Windows 改為執行 `target\release\repograph.exe`。`serve` 會在瀏覽器開啟 `http://127.0.0.1:7878`。加上 `--read-only` 只瀏覽不做任何變更，`--port` 可改用其他連接埠。

建置目前所用系統的桌面版（Windows 安裝程式、macOS `.dmg`，或 Linux `.deb` 與 AppImage），輸出到 `desktop/dist/`：

```sh
node desktop/scripts/stage.mjs
cd desktop && npm ci && npx electron-builder --publish never
```

桌面版的選項見 [desktop/README.md](desktop/README.md)。

## 試用示範專案

[examples/demo-project](examples/demo-project) 是一個虛構的小專案（海岸調查團隊的圖資應用，含圖片、3D 模型、音訊、影片、文件與工作單元），讓你不必打開自己的檔案就能試用 Repograph。在本儲存庫的複本中建置完成後：

```sh
./target/release/repograph serve examples/demo-project --read-only
```

桌面版則直接開啟 `examples/demo-project` 資料夾。拿掉 `--read-only` 就能一併試用整理與清理；之後執行 `git restore examples/demo-project && git clean -fdx examples/demo-project` 即可還原資料夾。

## 命令列

同一份索引也開放給腳本和程式代理使用，多數指令支援 `--json`。

| 指令 | 用途 |
|---|---|
| `repograph serve [路徑]` | 為專案啟動介面 |
| `repograph context --paths <檔案…>` | 給程式代理的精簡脈絡：專案分區與關鍵文件，以及每個檔案的種類、分區、Git 狀態與參照 |
| `repograph refs <檔案>` | 哪些地方參照了這個檔案 |
| `repograph impact <檔案>` | 修改它可能影響到哪些地方 |
| `repograph tree [路徑]` | 依分區列出專案樹 |
| `repograph modules --check` | 模組圖；`--check` 檢查宣告的邊界 |
| `repograph hygiene [路徑]` | 健檢結果：失效連結、重複檔案、孤立檔案 |
| `repograph drift` | 和程式碼對不上的文件 |
| `repograph init [路徑]` | 產生一份起始的 `repograph.toml` |

完整清單請執行 `repograph --help`。

## 設定

不設定也能用。想更精確地描述專案，可以在根目錄加上 `repograph.toml`（分區、忽略規則、類別、單元），或在「設定」裡啟用規則包。內附的規則包在 [packs/](packs/)。

## 延伸閱讀

- [DECISIONS.md](DECISIONS.md)：目前的產品與架構決策（英文）
- [contract/API.md](contract/API.md)：HTTP API
- [docs/repograph-platform-architecture.md](docs/repograph-platform-architecture.md)：平台架構
- [runners/](runners/) 與 [extensions/](extensions/)：內附的 AI 執行器與外掛

## 參與貢獻

歡迎提出 Issue 與 Pull Request。送出修改前請先執行：

```sh
(cd web && npm run typecheck && npm test)
cargo test --workspace
```

## 授權

本專案可依你的選擇，採用 [Apache License 2.0](LICENSE-APACHE) 或 [MIT 授權](LICENSE-MIT)。

除非你另有明確聲明，你有意提交並納入本專案的任何貢獻（依 Apache-2.0 授權的定義），均依上述方式雙重授權，不附加其他條款或條件。
