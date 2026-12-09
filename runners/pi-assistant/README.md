# 專案助理（Pi）

RepoGraph 的 `assistant@1` 本機程式。透過 Pi 的 RPC 模式與模型交談，可讀取、列出與搜尋專案檔案，也可提出新增、替換或移入垃圾桶的提案。原始檔不會被助理直接修改；提案須在 RepoGraph 預覽後由使用者套用。唯讀模式也能交談與預覽提案，但不能套用。

## 本機登記

需要 Linux、bubblewrap、Node.js 22 以上及 Pi 1.8.0。先在終端機確認 `pi` 可以使用；若供應商需要登入，請先在 Pi 執行 `/login`。RepoGraph 伺服器的 `PATH` 必須能找到 `node` 和 `pi`。將下列區塊加入 `~/.config/repograph/tools.toml`，並換成實際的絕對路徑：

```toml
[tools.pi-assistant]
path = "/home/<使用者>/<RepoGraph 目錄>/runners/pi-assistant/assistant.mjs"
points = ["assistant"]
label = "Pi 專案助理"
timeout_ms = 120000
writable_state_dirs = ["/home/<使用者>/.pi/agent"]
```

若有設定 `PI_CODING_AGENT_DIR`，請改登記該目錄的絕對路徑。它必須是家目錄內已存在的子目錄，且不能與專案、RepoGraph 設定目錄或外掛資料目錄重疊。

- **使用 Pi 的登入或全域設定**：保留 `writable_state_dirs`。Pi 需要在設定目錄建立鎖並更新登入憑證；請使用 Pi 可寫入且由目前使用者擁有的普通檔案，不要複製憑證到暫存目錄。
- **使用助理自己的模型來源**：在設定的助理區塊新增來源及選擇模型。助理與判讀各自管理來源與金鑰；若不需要 Pi 的登入或全域設定，可省略 `writable_state_dirs`。

## 圖片與對話

- 每輪可附上最多 12 張 PNG、JPEG、WebP 或 GIF。助理會按順序收到圖片及其編號、說明。若目前模型不支援圖片，這輪不會送出；可以移除圖片再問，或在 Pi 改用支援圖片輸入的模型。
- 助理也能直接查看專案內這四種格式的圖片，每個檔案上限 20 MiB。其他格式請附上 RepoGraph 可產生的預覽。
- 等候、思考、使用工具、重試或整理對話記憶時，助理會定期回報狀態。重試會撤回失敗片段；若模型修正文字，畫面會以最終版本為準。模型達到輸出上限時，回答會標記為未完成；有用量資料時，會回報輸入、輸出及快取讀寫的 token 數。
- 每段對話沿用自己的 Pi 工作階段及快取識別碼。Pi 意外結束後，再問一次會直接重開這段對話的已儲存檔案，不會自動重送中斷的問題。最後 8 KiB 的 Pi 錯誤輸出僅供伺服器診斷，不會傳到對話中。同一個助理程序內只在專案概況變更時重送概況，每輪仍會送出當下選取的項目。

## 安全與隱私邊界

- **外送資料**：使用者輸入與附圖、RepoGraph 提供的脈絡（例如選取項目、區域、關鍵文件與引用）及模型工具讀到的文字、圖片，會送往 Pi 所選的模型供應商。對話與工具結果可能保存在 RepoGraph 為助理建立的工作階段目錄。只應使用信任的模型端點，不要輸入或要求讀取機密。
- **專案存取**：預設工具沒有 shell 或 Git；本機程式沙箱將專案掛成唯讀。內建工具限於專案內的文字、圖片、目錄、搜尋與提案，拒絕越界路徑、符號連結、`.git`、`.repograph` 及可識別的私鑰。Pi 不自動探索使用者或專案的延伸套件、技能、提示模板、佈景或 `AGENTS.md`。已授予的 Pi 設定目錄仍可由 Pi 寫入；本機程式沙箱不限制模型供應商的連網目的地。
- **提案**：替換與刪除帶有原始內容的 SHA-256；若檔案在助理讀取後有變動，RepoGraph 會拒絕過時提案。每輪的暫存檔都在 RepoGraph 配置的獨立目錄，不會寫回專案。

## 模型設定與測試

在 RepoGraph 設定的助理區塊新增模型來源、選擇模型，或選擇「Pi 預設」沿用 Pi 的登入與模型設定；思考強度可以分開設定。設定儲存在 `~/.config/repograph/pi-assistant.json`，檔案權限為 0600，金鑰寫入後不會由設定介面顯示。助理只將選定來源的金鑰以環境變數交給 Pi；設定變更後，下一輪會重啟 Pi 並沿用原對話。來源須提供 OpenAI 相容的聊天完成介面；因所選模型的輸入能力未知，透過助理來源選擇的模型目前只接收文字。

來源未提供模型的推理能力；若要使用推理模型，請明確選擇思考強度。未選強度且未設定 `PI_ASSISTANT_THINKING` 時，助理會保守地將來源模型視為不支援推理，避免一般模型端點拒絕不支援的參數。

若沒有選擇助理模型，會依序使用啟動 RepoGraph 伺服器時的 `PI_ASSISTANT_PROVIDER`、`PI_ASSISTANT_MODEL` 設定，或 Pi 自己的預設。未在 RepoGraph 設定思考強度時，使用 `PI_ASSISTANT_THINKING`（例如 `off`、`low`、`medium`、`high`）或 Pi 的預設。`PI_ASSISTANT_PI` 可覆寫 `pi` 的執行檔，`PI_ASSISTANT_SETTINGS` 可覆寫助理設定檔的絕對路徑，供本機測試使用。

`PI_ASSISTANT_SILENCE_SEC` 設定一輪內能等待 Pi 完全沒有輸出的秒數（正數，預設 600）。這不是整輪的時間上限。逾時會先中止回答；若 5 秒內仍未停止，會關閉 Pi，下次提問時再啟動。

若要明確載入額外的 Pi 延伸套件，可設定 `PI_ASSISTANT_EXTENSIONS`，以冒號分隔已安裝的本機絕對路徑。套件會在內建工具之後依列出的順序載入；保持順序不變有助於提示詞快取。Pi 仍以 `--offline` 啟動，不會下載套件。延伸套件會在 Pi 的權限下執行，請只指定信任的套件。

**遠端對話壓縮（選用，只限 ChatGPT 登入）**：先把套件裝到本機資料夾，例如 `npm install --prefix ~/.local/share/pi-extensions @narumitw/pi-codex-compact`，再設定 `PI_ASSISTANT_REMOTE_COMPACTION=$HOME/.local/share/pi-extensions/node_modules/@narumitw/pi-codex-compact`，不要把它放進 `PI_ASSISTANT_EXTENSIONS`。只有用 ChatGPT 帳號登入的 `openai-codex` 模型會載入它：對話太長時，較早的對話交給 OpenAI 壓縮成加密檢查點，細節比 Pi 內建的文字摘要保留得更完整。其他模型，包括用 API 金鑰的 OpenAI，一律使用 Pi 內建摘要。遠端壓縮失敗（例如連線中斷或後端拒絕）時當場改用 Pi 內建摘要；若這次整理只能取消（例如檢查點損壞），這段對話之後都改用 Pi 內建摘要，當輪回答會請你再問一次。刪除工作階段目錄裡的 `<對話識別碼>.native-compaction` 可讓該對話重新使用遠端壓縮。啟用後請不要移除套件，也不要把已遠端壓縮的對話換到其他模型，否則較早的內容只剩最近的訊息。

```sh
node --test runners/pi-assistant/*.test.mjs
```
