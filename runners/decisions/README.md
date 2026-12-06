# 素材分類複核

這支外部工具請決策模型獨立複核 Repograph 的待確認素材建議。需要 Node.js 22 以上或 Bun，不需安裝套件。`run` 只讀 Repograph，將**縮圖、相對路徑、檔名及分類指引**送到設定的供應商，不會送出原建議。請先確認可將素材及檔名交給這些服務。`apply` 不連外，只透過 `target/release/repograph` 寫入指定清冊，不改素材原檔。

## 在設定頁調整

在「設定 → 外掛」選取本資料夾安裝，再在需要的專案啟用。作者顯示為未驗證；模型判讀會把縮圖、檔名與類別送到設定的供應商，依模型可能收費。資料夾安裝版在個人的外掛設定目錄 `…/repograph/plugins/settings/decisions/` 下讀 `.config/repograph/decisions.json` 與金鑰，絕不從專案找設定。

資料夾安裝版使用 HTTPS 代理連到 `openrouter.ai` 或 `api.openai.com`，不連本機或自訂網址。請使用支援 `NODE_USE_ENV_PROXY` 的 Node.js（22.21 以上的 22 系列，或 24.5 以上）。既有本機登記仍可使用自己的供應商網址與本機模型。

若先前已在 `~/.config/repograph/tools.toml` 登記 `judge.mjs`，**不必重裝或改檔**。它會以原識別碼列為「本機登記」，沿用原來的模型、金鑰與設定檔；所有功能使用同一份外掛名單。

開啟頂部「設定」：把主要模型排第一，其後依序備援。可拖曳或聚焦模型列後按 ↑、↓；「新增模型」可搜尋名稱、供應商與免費／付費。儲存後下一次判讀就會套用，也可按「復原」或 Ctrl／⌘ Z 回到上次順序。只有本機工具讀取金鑰；畫面只顯示**已儲存的主要模型**是否設有金鑰。「測試連線」送一張內建測試圖給該模型，不會使用專案素材、啟用備援或修改清冊。若刻意選了付費主要模型，測試也可能產生費用。

### 工具協定

每次執行一個子命令，stdin 一個 JSON 物件（無參數可傳 `{}`），stdout 一個 JSON 物件。成功結束碼 0；失敗輸出固定代碼，例如 `{"error":"missing_key"}`、`unauthorized`、`rate_limited`、`unreachable`、`invalid_order` 或 `conflict`，結束碼非零。伺服器不轉送工具診斷文字或金鑰。可在下列命令最後加 `--settings FILE` 隔離設定。

| 子命令 | 輸入與輸出 |
|---|---|
| `describe` | 回傳名稱、版本、能力清單與 `settings_schema.model_order = "ordered_model_ids"`。 |
| `models` | `models` 列出 `{id,label,api,is_free,modalities,note}`。保留本機設定與工具已知的模型，並向已設定的 OpenRouter 端點查詢可看圖的判讀模型；目錄請求不送金鑰。離線時 `catalog_status` 為 `local_only`，不影響已知模型的排序。 |
| `config get` | 回傳 `model_order`（主要 → 備援的模型 ID）與主要模型的 `key_status`（`configured` 或 `missing`）。 |
| `config set` | stdin 只接受 `model_order` 與選填 `expected_order`（介面必傳，避免覆蓋別人的順序）。至少保留一個模型。回傳格式同 get。儲存前保留一份 `decisions.json.before-settings`，再以原子更名取代設定檔。 |
| `test --image FILE` | 只測已儲存的主要模型；送出提供的 PNG、JPEG 或 WebP，驗證它能回應圖片選擇題，成功回 `{"ok":true}`。 |
| `rehome --image FILE` | 一次工作一個程序；stdin 每行是主程式送來的單張圖資料（目標、用途提示、相對路徑、當前類別、指紋），從 FILE 讀當張縮圖。逐行只回「維持」或「建議」、信心與理由，不執行寫入。 |

單張素材的獨立複核使用下列離線 `run`／`apply`，不是重新歸位。`judge@1` 不改版、不新增必要能力。新判讀器會請模型在同一次看圖時選類別及最符合的一句理由；只會選類別的舊回答仍可使用。`judgement_reason` 是模型所選原句，`judged_at` 是該張完成時間。舊結果可缺這兩項；不會拿類別、錯誤訊息或整批時間代填。

## 選擇模型與備援

設定檔是 `~/.config/repograph/decisions.json`，也可用 `--settings FILE` 指定其他檔案。沒有設定檔時，只啟用內建的免費模型；付費模型須自行加入。以下範例是**明確啟用付費備援**的寫法：

```json
{
  "providers": [
    { "api": "openrouter", "model": "perplexity/pplx-decider-v1.3:free", "key_file": "~/.config/repograph/openrouter.env", "rpm": 20 },
    { "api": "openai", "model": "gpt-6-luna", "key_file": "~/.config/repograph/openai.env" }
  ]
}
```

- **換模型**：更改 `model`。可查詢 [OpenRouter 支援圖片輸入的決策模型](https://openrouter.ai/api/v1/models?output_modalities=decisions&input_modalities=image)。`api` 選擇請求格式，目前支援 `openrouter`（`/api/alpha/decisions`）與 `openai`（`/v1/decisions`）。
- **換順序或關閉備援**：未設定 `model_order` 時，沿用 `providers` 原順序。從設定頁儲存後以 `model_order` 為準（ID 為 `api:model`）；`providers` 保留各模型的連線資料。只選一個模型就不使用備援。請求失敗、拒答或回答格式無效才試下一個；`unclear`、不一致及低信心都是有效回答，不會換模型。OpenRouter 回傳 401、402、403 或 404 時，本次執行會停用該模型設定；同供應商的其他備援仍依順序嘗試。
- **調整頻率**：`rpm` 選填，限制該設定項目每分鐘送出幾個請求（含重試），不填就不節流。429 與 5xx 會各按同一次呼叫的退避進度最多重試四次，等待時間為 1、2、4、8 秒起跳；若 `Retry-After` 較長則依提示等待，最多 60 秒。
- **金鑰**：先讀 `key_file` 中的 `OPENROUTER_API_KEY=…` 或 `OPENAI_API_KEY=…`，找不到才讀同名環境變數。用選填的 `key_env` 可以改變讀取的變數名稱。金鑰檔支援引號、`#` 註解及單行裸金鑰（OpenRouter `sk-or-…`、OpenAI `sk-…`）；建議檔案權限設為 600。`key_file` 支援 `~/`，其餘相對路徑以設定檔所在目錄為準。工具只解析文字，不執行檔案，也不列印金鑰；個別金鑰缺少會提示並跳過，所有設定都沒有金鑰才報錯。
- **測試端點**：選填的 `base` 支援自訂 HTTP(S) API 網址。請只使用受信任的端點；工具會將該設定的金鑰及素材送給它。

## 在畫廊請模型重新歸位

從專案根目錄啟動可寫入的服務：`repograph serve <儲存庫>`（照常加 `--config`、`--catalog`）。若有多個判讀器，可加 `--judge decisions`，桌面版也接受同一旗標。這裡填的是本機已啟用的識別碼，不是命令；省略時主程式會自動選擇。接著在目標類別選「請模型重新歸位」。

重新歸位沿用同一份模型順序、備援與頻率限制。工具只看縮圖與類別資料，回傳判讀；主程式將信心 ≥ **0.8** 且指紋未變的項目一次存為「待確認建議」，不直接改分類。可復原整次建議。

每筆建議只適用於領取工單時的內容。判讀期間若原圖被更換，該筆退回待判讀，不計入寫入數，也不擋住同批其他圖片；下次重新歸位時再看新圖。

## 產生複核結果

以下從 Repograph 專案根目錄執行。先啟動唯讀伺服器：

```sh
repo=/mnt/data/Projects/game/rogue-rpg
config=presets/rogue-rpg/repograph.toml
catalog="$HOME/.local/share/repograph/rogue-rpg/catalog.json"
target/release/repograph serve "$repo" --config "$config" --catalog "$catalog" \
  --read-only --no-open --port 7911
```

另開終端機執行：

```sh
node runners/decisions/judge.mjs run --server http://127.0.0.1:7911 --out results.jsonl \
  --guide presets/rogue-rpg/GUIDE.md --concurrency 4 --threshold 0.8
```

- `--paths FILE` 只選清單中的相對路徑，一行一筆，不加引號。`--limit N` 限制按路徑排序後的前 N 筆，也包含非點陣圖和已有結果的項目。
- 屬於待確認素材組的成員標為 `skipped`，進度另外顯示「略過（組提案中）」。素材組確認時會一併清除成員的建議，所以不需要再逐張複核。
- 只複核 PNG、JPG、JPEG、WebP；其他格式標為 `skipped`。選項是全部素材類別（含父類）加上 `unclear`。`--guide` 選填；有「素材」章節時，工具會取該章節的判定原則，不帶入有答案的具名案例。
- 每完成一筆就附加 JSONL，包含路徑、修改時間、原建議、判斷類別、信心、最高三項機率、狀態、供應商、回應中的模型名稱及可用的用量資料。`status` 為 `ok`、`refusal`、`skipped` 或 `error`；`unclear` 是 `ok` 的類別值。曾收到拒答或錯誤而使用其他供應商時，先前的呼叫會列在 `fallback_from`；未送出請求或未收到模型名稱時，相應欄位是 `null`。
- 每 50 筆及結束時列出本次進度，供應商筆數以各筆最終採用的回應為準。只有兩邊都選了實際類別才納入一致率；`run --threshold` 只影響摘要。費用優先使用回應的 `usage.cost`（包括 `0`）；OpenAI 未提供此欄位時，以 `usage.input_tokens × 0.10 / 1,000,000` 估算，不扣快取折扣，也不含區域或長上下文加價。有用量資料的備援前呼叫也會納入費用。
- Ctrl-C 後用同一個 `--out` 繼續。以每個路徑最後一筆結果為準，素材修改時間、原建議時間和 `sha256` 相同就跳過（包括錯誤）；若要換模型重判相同版本，請改用另一個結果檔。沒有指紋或原建議時間的舊結果不能套用。不要同時寫入同一個結果檔。

## 預覽及套用

```sh
node runners/decisions/judge.mjs apply --results results.jsonl \
  --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8
```

不加 `--yes`，只列出計畫及各類件數。確認後再加 `--yes`：

- 兩個模型類別一致、且複核信心達門檻：接受原建議，保留兩方完整意見，不放回待辦。
- 不同類別或一致但未達門檻：原建議不變，另一方的類別、理由、供應商、模型、信心及判讀時間另存。`unclear`、拒答、跳過、錯誤、缺必要識別資料或素材／原建議已改變的項目不寫入。

`--yes` 先備份將要修改的清冊版本（`<catalog>.before-judge-<時間>.json`），再由新版 `repograph classify judge` 鎖定清冊，一次核對並寫入。若備份後清冊已變，整批不寫入。`judge-applied-<時間>.jsonl` 留下每筆結果。要整批復原，先停止其他清冊寫入，核對紀錄，再用該次備份還原；整份還原也會撤銷備份之後的其他清冊變更，不等同網頁的 Ctrl+Z。

### 從舊備份重建兩方意見

將清冊與要核對的同批備份、套用紀錄一起複製到工作目錄，保留檔名。`--repo` 指向要唯讀核對內容的素材目錄。先預覽，再指定不存在的新檔；這支命令不覆寫原清冊，也不連外或重跑模型。

```sh
node runners/decisions/recover.mjs --repo "$repo" --catalog "$work/catalog.json" --dry-run
node runners/decisions/recover.mjs --repo "$repo" --catalog "$work/catalog.json" --out "$work/restored.json"
```

只還原已成功重送、或一致且已接受的項目。路徑、原建議時間、原建議類別、內容指紋與現況都要對得上；已有新意見或資料不足就列出略過原因。第二方理由與單筆判讀時間在舊紀錄中不存在，一律留空。第一方只保留當時實際留下的署名。

## 以素材組為單位複核

```sh
node runners/decisions/judge.mjs run-sets --server http://127.0.0.1:7911 \
  --out sets-results.jsonl --guide presets/rogue-rpg/GUIDE.md
node runners/decisions/judge.mjs apply-sets --results sets-results.jsonl \
  --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8
```

- `run-sets` 只看待確認的組。可用 `--ids FILE` 指定清單（一行一個組 ID），用 `--limit N` 限制組數。續跑使用相同結果檔：同一組的 `updated_at` 未變就不重判。
- 每組最多取四張 PNG、JPG、JPEG 或 WebP：先取可用封面，再依概念圖、算圖、截圖、線框圖、一般圖片、材質、參考圖的順序各取一張。不重複送圖；沒有可用點陣圖就跳過。
- 模型只收到共用指引、最多 40 筆成員的檔名、相對路徑、角色及選出的圖，不會收到原組名、類別與理由。每組獨立回答「是否同一主體」及「最合適的類別」；兩個結果與各自的信心均寫入 JSONL。
- **核准**：同一主體回答「是」，且類別與提案一致；兩題信心均須達門檻（預設 `0.8`）。
- **標記**：同一主體回答「否」且信心達門檻，或選了不同的實際類別且類別信心達門檻。保留原組名、成員、類別與角色，加入模型意見，信心設為 `0.5`，以 `provider:model` 重送到人工審閱；重送會產生新的組 ID。
- 其他結果維持原樣。組不存在、已非待確認或 `updated_at` 變更時，會跳過並說明。`apply-sets` 預設只列出計畫；加 `--yes` 才寫入，先建立 `<catalog>.before-judge-sets-<時間>.json`，並在同目錄留下 `judge-sets-applied-<時間>.jsonl`。核准與重送分別寫入，作業期間請勿另行編輯清冊。

## 從候選組自動看圖提案（免費模型優先）

```sh
node runners/decisions/judge.mjs run-candidates --server http://127.0.0.1:7911 \
  --repo "$repo" --config "$config" --catalog "$catalog" \
  --out candidates-results.jsonl --guide presets/rogue-rpg/GUIDE.md
node runners/decisions/judge.mjs apply-candidates --results candidates-results.jsonl \
  --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8
```

- `run-candidates` 呼叫 `repograph sets candidates --json` 取得尚未歸組的候選群組，預設**僅使用免費模型**（`model` 以 `:free` 結尾或設定 `"free": true`）；免費模型不可用時不會切到付費模型，而是記錄待重試並以狀態碼 `2` 結束，下次續跑會自動重試。如需允許付費備援可加 `--allow-paid`。
- 預設每組最多送 **8 張**點陣縮圖（可用 `--max-images N` 調整），像 `White_OWL`（5 張）這類小組會讓模型看到全部縮圖，並在結果 JSONL 與提案理由中明確記錄實際檢視了哪些圖與張數。
- 「是否為同一主體」與「屬於哪個類別」分開判定：同一主體達門檻（預設 `0.8`）才提案成組，看不清或意見不一致時保留散圖供人工挑選；若類別拿不準，仍會以未分類提出成組建議。
- `apply-candidates` 預設只預覽，加 `--yes` 才備份清冊並寫入提案；若成員已屬於既有素材組或檔案內容已變動則跳過，重跑不會產生重複提案。

## 本機 mock

只測內容版次時，不需要專案素材或真實金鑰：在專案根目錄準備好最新的 `target/debug/repograph`，執行 `node --test runners/decisions/judge.test.mjs`。也可用 `REPOGRAPH_BIN` 指定其他建好的執行檔。

保持前述唯讀伺服器啟動，另開終端機執行 `node runners/decisions/mock.mjs 7912`。下列設定只連本機，不用真實金鑰：

```sh
work=$(mktemp -d)
printf '%s\n' 'sk-or-local-mock' > "$work/router.env"
printf '%s\n' 'sk-local-mock' > "$work/openai.env"
cat > "$work/settings.json" <<'JSON'
{
  "providers": [
    { "api": "openrouter", "model": "perplexity/pplx-decider-v1.3:free", "key_file": "router.env", "base": "http://127.0.0.1:7912", "rpm": 600 },
    { "api": "openai", "model": "gpt-6-luna", "key_file": "openai.env", "base": "http://127.0.0.1:7912" }
  ]
}
JSON
curl -fsS 'http://127.0.0.1:7911/api/assets?suggested=1&limit=500' |
  jq -r '.items | (.[0:9] + ([.[] | select(.ext == "glb")][0:1]))[] | .path' > "$work/paths"
node runners/decisions/judge.mjs run --server http://127.0.0.1:7911 \
  --settings "$work/settings.json" --out "$work/results.jsonl" --limit 10 --paths "$work/paths" \
  --guide presets/rogue-rpg/GUIDE.md
curl -fsS http://127.0.0.1:7912/stats
```

以上樣本涵蓋 OpenRouter 正常、拒答、無效回答、429 後重試成功、502 用盡重試後改用 OpenAI。要測整次停用 OpenRouter，將暫存設定檔的兩個 `base` 改成 `http://127.0.0.1:7912/disable`，用新結果檔執行；mock 會讓 OpenRouter 回 404，後續只應呼叫 OpenAI。要試套用，先將原清冊複製到 `$work/catalog.json`，把 `--catalog` 指向副本，再用 `$work/results.jsonl` 做預覽和 `--yes`。測完請關閉兩個伺服器。

要測素材組，請用有提案的清冊**副本**啟動唯讀伺服器。測試用樣本可取素材組清單的前五組及超過 40 個成員的組：

```sh
curl -fsS 'http://127.0.0.1:7911/api/sets?state=proposed' |
  jq -r '.items | (.[0:5] + [.[] | select(.size > 40)])[].id' > "$work/ids"
node runners/decisions/judge.mjs run-sets --server http://127.0.0.1:7911 \
  --settings "$work/settings.json" --out "$work/sets-results.jsonl" --ids "$work/ids" --limit 6
```

素材組 mock 涵蓋同一主體且類別一致、不同主體、類別不一致、拒答，以及 429 後重試成功。測試 `apply-sets` 時，請將 `--catalog` 指向另一份清冊副本，不要套用到正式清冊；先預覽才加 `--yes`。

## 規格來源

- [OpenRouter Decisions 指南](https://openrouter.ai/docs/guides/features/decisions)：請求使用 `state` 與 `questions` 物件，機率以類別為鍵，`usage.cost` 為計費資料。
- [OpenAI Decisions 指南](https://developers.openai.com/api/docs/guides/decisions)與[建立 Decision 的 API 參考](https://developers.openai.com/api/reference/resources/decisions/methods/create)：選擇題 2–255 個選項、圖片 data URL、回答及用量格式；共用指引置於快取界線之前，但仍須至少 1,024 個共用輸入 token 才能重用。
- [Repograph HTTP／CLI 契約](../../contract/API.md)：待確認建議篩選、縮圖、分類指令及清冊行為。縮圖用最接近 768 的支援寬度 640，依實際 MIME 類型編碼。
