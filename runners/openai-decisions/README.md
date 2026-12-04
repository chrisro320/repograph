# 素材分類複核

這支外部工具用 OpenAI Decisions API 的 `gpt-6-luna` 複核 Repograph 的待確認素材建議。需要 Node.js 22 以上或 Bun，不需安裝套件。`run` 讀取 Repograph，將**縮圖、相對路徑、檔名及分類指引**送到指定的 Decisions API，**不會送出原建議**；`apply` 不連外，只透過 `target/release/repograph` 寫入指定清冊，不改素材原檔。請先確認可將素材縮圖及檔名交給該 API。

## 產生複核結果

以下從 Repograph 專案根目錄執行。先用外部設定與清冊啟動唯讀伺服器：

```sh
repo=/mnt/data/Projects/game/rogue-rpg
config=presets/rogue-rpg/repograph.toml
catalog="$HOME/.local/share/repograph/rogue-rpg/catalog.json"
target/release/repograph serve "$repo" --config "$config" --catalog "$catalog" \
  --read-only --no-open --port 7911
```

另開終端機執行：

```sh
node runners/openai-decisions/judge.mjs run \
  --server http://127.0.0.1:7911 --out results.jsonl \
  --guide presets/rogue-rpg/GUIDE.md --concurrency 4 --threshold 0.8
```

- 金鑰優先讀 `--key-file`（預設 `~/.config/repograph/openai.env`）的 `OPENAI_API_KEY=…`，找不到才讀同名環境變數。支援引號、`#` 註解，亦可直接存放單行 `sk-…` 金鑰。工具只解析文字，不執行檔案，也不列印金鑰。
- `--paths FILE` 只選清單中的相對路徑，一行一筆，不加引號；`--limit N` 限制按路徑排序後的前 N 筆，也包含非點陣圖和已有結果的項目。`--api-base URL` 可指定其他相容端點的基底網址，例如本機 mock。
- 只複核 PNG、JPG、JPEG、WebP；其他格式標為 `skipped`。選擇題包含所有素材類別（含父類），另有 `unclear`。`--guide` 選填；像範例這樣有「素材」章節時，工具會取該章節的判定原則，不帶入有答案的具名案例。
- 每完成一筆就附加 JSONL，包含路徑、修改時間、原建議、原建議時間、判斷類別、信心、最高三項機率、狀態與可用的用量資料。`status` 為 `ok`、`refusal`、`skipped` 或 `error`；`unclear` 是 `ok` 的類別值，不是錯誤。429 和 5xx 最多重試四次，等待時間以 1、2、4、8 秒起跳；若 `Retry-After` 較長則依提示等待，最多 60 秒。
- 每 50 筆及結束時列出本次進度。只有兩邊各自選了實際類別才納入一致率，低信心仍列入一致率、但不計入「達自動接受門檻」。`run` 的門檻只影響摘要，結果一律保留原始信心。花費估算以 `usage.input_tokens × 0.10 / 1,000,000` 計算，不扣快取折扣，也不含區域或長上下文加價；另外列出 `usage.input_tokens_details.cached_tokens`。
- 按 Ctrl-C 後用同一個 `--out` 繼續。以每個路徑最後一筆結果為準，`mtime` 相同就跳過（包括錯誤）；若要複核相同版本的新結果，請改用另一個結果檔。不要同時對同一個結果檔執行兩次。

## 預覽及套用

```sh
node runners/openai-decisions/judge.mjs apply \
  --results results.jsonl --repo "$repo" --config "$config" --catalog "$catalog" \
  --threshold 0.8
```

不加 `--yes`，只列出計畫及各類件數。確認後再加 `--yes`：

- 兩個模型類別一致、且複核信心達門檻：接受原建議。
- 類別不同、但複核信心達門檻：重送並標成「意見不同」。若原建議已有類別，就保留原類別，否則改用複核類別；信心設為 `0.5`。理由會記下複核類別、複核信心與原理由，原提案的標籤及需看圖標記也會保留。最後由人工決定是否接受。試跑時，意見不同而複核信心又高的案例裡，原建議常常才是對的（例如把建造選單圖示判成建築本身），所以不直接改成複核類別。
- 低信心、`unclear`、拒答、跳過、錯誤，或素材修改時間／目前建議已變更：維持原樣。

`--yes` 會在寫入前建立 `<catalog>.before-judge-<時間>.json`，並在清冊同目錄產生 `judge-applied-<時間>.jsonl`，記錄每筆計畫與執行結果。接受與重送是兩次獨立的 CLI 寫入，不是同一筆交易；套用期間請勿另行編輯清冊。如果要整批復原，先停止其他清冊寫入，核對紀錄，再用備份還原；整份還原也會撤銷備份之後的其他清冊變更。

## 本機 mock

不使用真實金鑰。前述唯讀伺服器保持啟動，在另一個終端機執行 `node runners/openai-decisions/mock.mjs 7912`，並以以下方式試跑：

```sh
work=$(mktemp -d)
# 前九個有 mock 判斷的點陣素材，再加一個非點陣素材。
curl -fsS 'http://127.0.0.1:7911/api/assets?suggested=1&limit=500' |
  jq -r '.items | (.[0:9] + ([.[] | select(.ext == "glb")][0:1]))[] | .path' > "$work/paths"
printf '%s\n' 'sk-local-mock' > "$work/mock.env"
node runners/openai-decisions/judge.mjs run --server http://127.0.0.1:7911 \
  --out "$work/results.jsonl" --limit 10 --paths "$work/paths" \
  --api-base http://127.0.0.1:7912 --key-file "$work/mock.env" --guide presets/rogue-rpg/GUIDE.md
curl -fsS http://127.0.0.1:7912/stats
```

mock 首次啟動後會各回傳一次 HTTP 429 與 503，再於重試成功回應。相同指令續跑時，應略過 10 筆且 mock 請求次數不變。若要試套用，先把原清冊複製到 `$work/catalog.json`，`--results` 改用 `$work/results.jsonl`，`--catalog` 改用副本，再依序執行預覽及 `--yes`；預期接受 3 筆、重送 3 筆、維持原樣 4 筆。測完請關閉兩個伺服器。

## 規格來源

- [OpenAI Decisions 指南](https://developers.openai.com/api/docs/guides/decisions)：模型與端點、圖片 data URL、選擇題回答、快取及費率。共用指引在輸入開頭且標示快取界線；依文件仍須至少 1,024 個共用輸入 token 才能重用，不能以指引字數推定快取命中。
- [建立 Decision 的 API 參考](https://developers.openai.com/api/reference/resources/decisions/methods/create)：每題 2–255 個不重複選項（含 `unclear`）、回答類型、拒答與 `usage` 欄位。這個工具的整合測試使用 mock，未以真實素材驗證拒答、限流或快取命中。
- [Repograph HTTP／CLI 契約](../../contract/API.md)：待確認建議篩選、縮圖、分類指令及清冊行為。縮圖用最接近 768 的支援寬度 640；依實際回應的 MIME 類型編碼，通常是 JPEG 或 WebP。
