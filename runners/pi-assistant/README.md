# 專案助理（Pi）

RepoGraph 的 `assistant@1` 本機程式。透過 Pi 的 RPC 模式與模型交談，可讀取、列出與搜尋專案檔案，也可提出新增、替換或移入垃圾桶的提案。原始檔不會被助理直接修改；提案須在 RepoGraph 預覽後由使用者套用。唯讀模式也能交談與預覽提案，但不能套用。

## 本機登記

需要 Linux、bubblewrap、Node.js 22 以上及 Pi 0.82.1。先在終端機確認 `pi` 可以使用；若供應商需要登入，請先在 Pi 執行 `/login`。RepoGraph 伺服器的 `PATH` 必須能找到 `node` 和 `pi`。將下列區塊加入 `~/.config/repograph/tools.toml`，並換成實際的絕對路徑：

```toml
[tools.pi-assistant]
path = "/home/<使用者>/<RepoGraph 目錄>/runners/pi-assistant/assistant.mjs"
points = ["assistant"]
label = "Pi 專案助理"
timeout_ms = 120000
writable_state_dirs = ["/home/<使用者>/.pi/agent"]
```

若有設定 `PI_CODING_AGENT_DIR`，請改登記該目錄的絕對路徑。它必須是家目錄內已存在的子目錄，且不能與專案、RepoGraph 設定目錄或外掛資料目錄重疊。

- **使用 Pi 的登入或全域設定**：保留 `writable_state_dirs`。Pi 0.82.1 的 `AuthStorage.reload()` 和 `FileSettingsStorage.withLock()` 會先在同一個目錄建立鎖，才能讀取 `auth.json` 和既有的 `settings.json`。唯讀時，Pi 無法載入這些登入資料或設定。OAuth 更新也會先鎖定目錄再向供應商更新憑證，且須將新憑證寫回同一個 `auth.json`；請使用 Pi 可寫入且由目前使用者擁有的普通檔案，不要複製憑證到暫存目錄。
- **只使用環境變數提供的 API 金鑰**：若不需要 Pi 的登入或全域設定，可省略 `writable_state_dirs`。有需要時請明確覆寫模型和供應商。

## 安全與隱私邊界

- **外送資料**：使用者輸入、RepoGraph 提供的脈絡（例如選取項目、區域、關鍵文件與引用）及模型工具讀到的內容，會送往 Pi 所選的模型供應商。對話與工具結果可能保存在 RepoGraph 為助理建立的工作階段目錄。只應使用信任的模型端點，不要輸入或要求讀取機密。
- **專案存取**：本機程式沙箱將專案掛成唯讀；模型沒有 shell 或 Git 工具。工具限於專案內的純文字檔、目錄與文字搜尋，拒絕越界路徑、符號連結、`.git`、`.repograph` 及可識別的私鑰。Pi 不載入使用者或專案的延伸套件、技能、提示模板、佈景或 `AGENTS.md`，只為模型提供本程式的五個工具。已授予的 Pi 設定目錄仍可由 Pi 寫入；本機程式沙箱不限制模型供應商的連網目的地。
- **提案**：替換與刪除帶有原始內容的 SHA-256；若檔案在助理讀取後有變動，RepoGraph 會拒絕過時提案。每輪的暫存檔都在 RepoGraph 配置的獨立目錄，不會寫回專案。

## 模型設定與測試

預設使用 Pi 的模型與推理設定。在啟動 RepoGraph 伺服器時可設定 `PI_ASSISTANT_PROVIDER`（供應商）、`PI_ASSISTANT_MODEL`（模型）和 `PI_ASSISTANT_THINKING`（例如 `off`、`low`、`medium`、`high`）。`PI_ASSISTANT_PI` 可覆寫 `pi` 的執行檔，供指定安裝路徑或離線測試使用。

```sh
node --test runners/pi-assistant/*.test.mjs
```
