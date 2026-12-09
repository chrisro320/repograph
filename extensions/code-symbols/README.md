# 程式宣告與引用（`code-symbols`）

這是可選的 `extractor@1` 外掛。啟用後，宣告會進入 RepoGraph 的共用索引：例如 `struct Wing` 與它的欄位 `power` 各有一筆符號；`power` 的 `scope` 是 `Wing`，`line` 是欄位名稱所在的行（從 1 起算）。可從 `GET /api/extracts?path=…` 查看來源外掛、版本與結果。

想知道改動一個檔案會影響哪些地方？在「專案結構 → 模組圖」查看模組之間的引用，或從單一檔案查看影響範圍。外掛會讀取專案自己的別名、套件與工作區設定，不把標準函式庫或第三方套件當成斷鏈。

## 建置與安裝

在 Linux 的 RepoGraph 儲存庫根目錄執行（需 Rust/Cargo、C 與 C++ 編譯器）：

```sh
sh extensions/code-symbols/build.sh
```

從原始碼建置後，在「設定 → 安裝外掛」選取 **`target/extension-packages/code-symbols/`**。使用 `.deb` 桌面版時，在「內附外掛」找「程式宣告與引用」，按「安裝」。新安裝預設關閉；閱讀「唯讀讀取專案」權限後，再為需要的專案啟用。停用會撤下該外掛的索引結果。

語法剖析器隨二進位檔提供。初次從原始碼建置時 Cargo 需要取得鎖定的依賴；安裝與執行不會下載語法、不需語言伺服器或專案工具鏈，也不執行專案程式。外掛不要求網路、外部程式或暫存寫入權限。

## 範圍與限制

- Rust、TypeScript／TSX、JavaScript／JSX、Python、Go、C、C++、C#、Java、Kotlin、GDScript、GDShader、Luau、Swift。另辨識 HTML 的 `id`、XML 的 ID 與具名資源、CSS 的選擇器、自訂屬性與動畫。完整副檔名表見 `plugin.toml`；`.h` 使用 C++ 語法。
- Rust、TypeScript／JavaScript、Python、Go、C／C++、Java／Kotlin 與 GDScript 另辨識檔案引用。Go 的目標是套件目錄。這不是編譯器：不做型別推論、跨檔符號解析或呼叫關係分析。`scope` 是最近一層容器名稱，不是完整限定名稱。
- 逐檔限制：2 MiB UTF-8 原始碼、2 秒解析時間、246 KiB 序列化結果。無法讀取、非普通檔、連結、語法不完整、逾時或結果超額時略過整檔，不發布殘缺的大綱。一檔失敗不影響同批其他檔案。
- 每批遵守主程式的 4 MiB 回覆上限。快取以外掛修訂、設定檔、來源路徑與內容指紋區分；別名、工作區或其他宣告的設定檔變動後，下次掃描會重新擷取。無法確認屬於專案的套件，以及只能透過產生的標頭搜尋目錄找到的引用，不列入模組圖。
- 如果 `extends` 指向自訂檔名（例如 `base.json`），外掛仍會讀取它，但只修改這個檔案不會自動更新引用索引。

## 驗證

建置後，在儲存庫根目錄執行：

```sh
python3 extensions/code-symbols/tests/protocol.py
python3 extensions/code-symbols/tests/server.py target/release/repograph
python3 extensions/code-symbols/tests/benchmark.py /path/to/repo
```

第二項需本機的 `repograph` 與 bubblewrap；它建立暫時專案與個人目錄，以臨時連接埠實際安裝、啟用並查詢索引。第三項需 Linux、Python 3.11+、ripgrep 與 bubblewrap；在獨立的 XDG 環境中列舉未忽略的支援檔案，以 16 檔一批啟動唯讀、無網路的沙箱。計時包含 SHA-256、程序啟動、協定握手、解析與讀取結果，不含列舉或伺服器快取寫入。記憶體是每 5 ms 取樣的沙箱程序樹 PSS 峰值。
