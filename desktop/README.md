# Repograph 桌面版

在 Linux 安裝建置好的 `.deb`，從應用程式選單啟動 Repograph，或執行：

```sh
repograph-desktop [專案資料夾] [--config 設定檔] [--catalog 清冊] [--read-only] [--judge 外掛識別碼]
```

預設返回上次的專案與頁面。按左上角的專案名稱可切換最近的專案、從清單移除（可復原）、切換唯讀或加入本機專案資料夾；`--launcher` 或 `Ctrl+Shift+O` 開啟完整的專案啟動器，可另外指定設定檔與清冊。最近專案和介面偏好存於 `$XDG_CONFIG_HOME/repograph/desktop-state.json`（預設 `~/.config/repograph/`），瀏覽器版 `repograph serve` 共用同一份最近專案清單。

`--judge` 僅選擇已在該專案啟用的判讀外掛，省略會自動選擇；不能填入命令。原有本機判讀工具的登記與模型順序繼續有效。執行外掛需要 Linux 的 `bubblewrap` 隔離工具，程式不會在缺少隔離時直接執行。

在「設定 → 外掛 → 安裝外掛…」可直接查看「內附外掛」的用途與權限，按「安裝」即可，不必下載工具或尋找安裝路徑。若本專案建議的外掛已有內附版本，也能直接從詳情按「安裝內附版本」。安裝只複製檔案，不會啟用；需要時再打開本專案的開關並確認權限。

其他來源仍可用「選擇資料夾…」選擇作者提供的外掛。外掛詳情的「本機程式」可用「指定程式位置…」改選執行檔，專案結構的「匯入到這裡」也用系統對話框選來源資料夾。瀏覽器版則輸入完整路徑。

開啟啟動器或切換專案不會關掉手上的工作。按「返回」或 Esc 可繼續編輯；只有新專案的索引、清冊和畫面都載入成功，才會切換專案。新加入的資料夾若本身沒有 `.repograph/catalog.json`，清冊會放在 `$XDG_DATA_HOME/repograph/` 下，不會寫入該資料夾。

從原始碼建置：在專案根目錄執行 `./desktop/build-deb.sh`；需要 Node.js 22.12 以上、npm 及 Rust 工具鏈。套件輸出到 `desktop/dist/`。

每次交付前，從專案根目錄執行 `node desktop/check-delivery.mjs desktop/dist/實際產出的套件.deb`，並且等所有項目都通過才交付。檢查會直接解開該套件、不安裝，使用包內的執行檔開啟一個臨時專案，核對版本、外掛清單和文件頁的「目前可採用」。本機開發也可以用 `node desktop/check-delivery.mjs --binary target/release/repograph` 做相同檢查，但不能代替檢查實際交付的套件。

僅供開發量測：以獨立的 `XDG_CONFIG_HOME` 和 `REPOGRAPH_DESKTOP_DEVTOOLS=1` 啟動測試實例，Chromium 會在隨機的本機連接埠提供 DevTools（網址見 stderr）。連線者可以控制該實例；一般使用不必設定此變數。
