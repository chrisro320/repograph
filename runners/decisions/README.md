# 素材與文件判讀

外部決策模型外掛，獨立複核 Repograph 的待確認素材建議、素材組提案與候選組。需 Node.js 22+ 或 Bun，無外部 npm 相依；完整命令旗標與 JSONL 結構以 [judge.mjs](judge.mjs) 與 [tool.mjs](tool.mjs) 為準。

## 安全與隱私邊界

- **外送資料範圍**：`run` / `run-sets` / `run-candidates` 只將**縮圖（寬度 640px，依實際 MIME 編碼）、相對路徑、檔名與分類指引**送到設定的供應商，**不送原建議**；`apply*` 與 `recover.mjs` 完全離線，僅透過 `repograph` 寫入清冊、不更動素材原檔。
- **安裝與網路隔離**：資料夾安裝版從個人外掛設定目錄（`…/repograph/plugins/settings/decisions/`）讀設定與金鑰，絕不從專案讀取；透過主程式代理只能連 `openrouter.ai`、`api.openai.com`，以及使用者在設定頁加入的模型來源（確切主機與埠，含本機與區網）。需支援 `NODE_USE_ENV_PROXY` 的 Node 22.21+ 或 24.5+。本機登記於 `~/.config/repograph/tools.toml` 者沿用既有設定，支援自訂 `base`（請僅指向受信任端點）。
- **金鑰檔安全**：先讀 `key_file` 的 `OPENROUTER_API_KEY=…` / `OPENAI_API_KEY=…`（可用 `key_env` 覆寫），找不到才讀環境變數；支援單行裸金鑰（建議權限 `600`）。工具僅純文字解析，**絕不 `source`／執行金鑰檔或列印金鑰**。
- **寫入與備份**：`apply` / `apply-sets` / `apply-candidates` 預設乾跑預覽，須加 `--yes` 才先寫備份（`<catalog>.before-judge-*.json`）再於清冊鎖下驗證版本並寫入，同時留存 `judge-*-applied-*.jsonl`。整份備份還原會覆蓋備份後的所有變更，不等同介面 `Ctrl+Z`。

## 模型備援、重試與快取門檻

- 設定檔預設 `~/.config/repograph/decisions.json`（可用 `--settings FILE` 覆寫）；無設定時僅啟用內建免費模型，付費模型須自行加入。
- **草稿與整批分類**：規劃時只查模型清單與價格，不傳樣本。啟動後才依種類提供縮圖或文件摘錄、相對路徑、分類指引及類別。這兩項功能需要能輸出文字的模型；先試適用的免費模型，第二方避開第一方的模型。只有確認金額足夠才嘗試付費備援；沒有可靠價格時不扣款。上限按最高價位、限定的輸出、圖片張數及兩倍的請求大小（不超過模型可接受的輸入）計算；規劃時主程式提供每種類最大一件請求的字數，沒有時才以模型可接受的輸入估算。未知是否完成的付費請求按這一件的上限計入。
- **問題排序**：只在要求排序時傳送問題與候選片段，只使用可處理文字的免費模型。
- **模型測試**：只測已儲存的主要模型。圖片模型收到內建測試圖，純文字模型只收到文字測試題。重新歸位會跳過純文字模型，不會把縮圖傳給它。
- 選擇清單中的模型時會保存它支援的輸入與協定。自行設定且沒有模型清單的舊自訂端點仍依原本的圖片 Decisions 協定；自訂純文字端點請明列 `"modalities": ["text"]` 及 `"protocol": "chat"` 或 `"decisions"`。
- OpenRouter 的分類及排序使用即時模型清單，並在每次請求指定[供應端價格上限](https://openrouter.ai/docs/guides/routing/provider-selection#max-price)。直接連 OpenAI 時，這些功能支援 `gpt-4o`、`gpt-4o-mini`、`gpt-4.1` 與 `gpt-4.1-mini` 的標準費率；其他型號不會被當成免費模型。
- **本機 Ollama**：走原生 `/api/chat`，依輸入估算設定 `num_ctx`（8K 起跳、以模型訓練長度為上限）並要求 JSON 回覆；輸出額度依剩餘空間縮減，裝不下的請求直接跳過，不讓 Ollama 靜默截斷。
- **推理型模型**：OpenRouter 清單標示支援 `reasoning` 的模型改送低推理強度並隱藏推理內容，另加推理額度（分類 2,048、草稿 8,192、排序 1,024 token），費用上限一併計入。模型回覆類別名稱或完整路徑時，只對應一個類別才換成其識別碼。
- **時限**：每次呼叫依工作設上限（分類 45 秒、草稿 110 秒、排序 16 秒），同一件共用整體預算，不超過主程式給外掛的時限。
- **備援規則**：依 `model_order`（或 `providers` 順序）嘗試；僅在請求失敗、拒答或回答格式無效時切下一個，`unclear`、意見不一致與低信心皆屬有效回答，不觸發備援。OpenRouter 回 `401/402/403/404` 時本次停用該模型；`429` 與 `5xx` 採 1 / 2 / 4 / 8 秒指數退避最多重試 4 次（依 `Retry-After` 上限 60 秒）。
- **免費優先**：`run-candidates` 預設僅用免費模型（`:free` 或 `"free": true`），不可用時記錄待重試並以退出碼 `2` 結束，不靜默切付費（須顯式加 `--allow-paid`）。
- **Prompt 快取與計費**：OpenAI Decisions 共用指引置於快取界線前，須達至少 **1,024 個共用輸入 token** 才會重用快取。費用優先取 `usage.cost`；OpenAI 未提供時以 `usage.input_tokens × 0.10 / 1,000,000` 估算（不扣快取折扣）。

## 常用指令

```sh
node runners/decisions/judge.mjs run --server http://127.0.0.1:7911 --out results.jsonl --guide presets/<project>/GUIDE.md
node runners/decisions/judge.mjs apply --results results.jsonl --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8 [--yes]
node runners/decisions/judge.mjs run-sets --server http://127.0.0.1:7911 --out sets-results.jsonl
node runners/decisions/judge.mjs apply-sets --results sets-results.jsonl --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8 [--yes]
node runners/decisions/judge.mjs run-candidates --server http://127.0.0.1:7911 --repo "$repo" --config "$config" --catalog "$catalog" --out candidates.jsonl
node runners/decisions/judge.mjs apply-candidates --results candidates.jsonl --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8 [--yes]
node runners/decisions/recover.mjs --repo "$repo" --catalog "$work/catalog.json" --dry-run
node --test runners/decisions/*.test.mjs
```

## 規格來源

- [OpenRouter Decisions 指南](https://openrouter.ai/docs/guides/features/decisions)
- [OpenAI Decisions 指南](https://developers.openai.com/api/docs/guides/decisions)與[API 參考](https://developers.openai.com/api/reference/resources/decisions/methods/create)
- [Repograph 契約](../../contract/API.md)
