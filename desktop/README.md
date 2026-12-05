# Repograph 桌面版

在 Linux 安裝建置好的 `.deb`，從應用程式選單啟動 Repograph，或執行：

```sh
repograph-desktop [專案資料夾] [--config 設定檔] [--catalog 清冊] [--read-only]
```

預設返回上次的專案與頁面；`--launcher` 或 `Ctrl+Shift+O` 開啟專案啟動器。最近專案和介面偏好存於 `$XDG_CONFIG_HOME/repograph/desktop-state.json`（預設 `~/.config/repograph/`）。

開啟啟動器不會關掉手上的工作。按「返回」或 Esc 可繼續編輯；只有新專案的索引、清冊和畫面都載入成功，才會切換專案。

從原始碼建置：在專案根目錄執行 `./desktop/build-deb.sh`；需要 Node.js 22.12 以上、npm 及 Rust 工具鏈。套件輸出到 `desktop/dist/`。

場景預覽外掛（在「專案結構」對 Godot 場景試換素材）隨安裝檔附在 `/opt/Repograph/resources/runners/godot-preview/`。需要 Node.js、Godot 4（`godot` 在 `PATH` 上，或用環境變數 `REPOGRAPH_GODOT` 指定）和 Xvfb（`sudo apt install xvfb`）。在 `~/.config/repograph/tools.toml` 登記：

```toml
[previewers.godot]
path = "/opt/Repograph/resources/runners/godot-preview/preview.mjs"
```

再到 Repograph 的「設定」頁，為要使用的專案打開「場景預覽外掛」。

僅供開發量測：以獨立的 `XDG_CONFIG_HOME` 和 `REPOGRAPH_DESKTOP_DEVTOOLS=1` 啟動測試實例，Chromium 會在隨機的本機連接埠提供 DevTools（網址見 stderr）。連線者可以控制該實例；一般使用不必設定此變數。
