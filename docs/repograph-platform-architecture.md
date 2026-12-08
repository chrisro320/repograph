# RepoGraph 平台架構深化方案：通用強主幹、介面—擴展—相容體系與多類型代碼倉庫外掛生態

> **定位與核心命題**：RepoGraph 服務的對象是**各式各樣的真實代碼倉庫**（遊戲工程、前端設計系統、後端微服務與 IaC、多語言 Monorepo、AI/ML 研究倉、知識文件營運倉、跨平台行動應用、3D／影音製片倉、嵌入式硬體倉等）。本方案以 [DECISIONS.md](file:///mnt/data/Projects/repogarph/DECISIONS.md) 的「主幹零污染、外掛人工授權、安全可復原」為底線，將原本聚焦單一場景的 [workbench-v1-and-godot-design.md](file:///mnt/data/Projects/repogarph/docs/workbench-v1-and-godot-design.md) 向上昇華為**可長期演進的通用倉庫平台架構**。
>
> **機器可驗證規格對應**：本文件與 `docs/architecture/` 下的正式規格檔 1:1 同步並由自動化基準持續驗收，包含 `docs/architecture/trunk-primitives.json`、`docs/architecture/extension-points.json`、`docs/architecture/compatibility-policy.json`、`docs/architecture/security-rules.json`、`docs/architecture/pipelines.json` 與 `docs/architecture/roadmap.json`。

---

## 一、為何需要全面升級：以 10 類真實代碼倉庫檢視既有天花板

升級前（P0 動工前基線）對照既有主幹程式碼（[kinds.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/kinds.rs)、[manifest.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/manifest.rs)、[process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs)、[resolve.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/resolve.rs)、[transaction.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/cleanup/transaction.rs)、[registry.tsx](file:///mnt/data/Projects/repogarph/web/src/app/registry.tsx)），盤點 **10 類常見真實服務目標代碼倉庫** 得出六個待突破的天花板（以下第 1–5 項已於 P0／P1 主幹與 `extensions/docs-office-suite`、`extensions/sarif-hygiene-bridge` 陸續落地，第 6 項跨平台沙箱排於 P3）：

1. **檔案類型表靜態寫死**：升級前 [kinds.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/kinds.rs) 僅內建有限副檔名，缺乏宣告式擴充與結構化屬性（頁數、資料表欄位、3D 面數、音訊響度、Schema 方言），導致 PDF、試算表、Notebook、Protobuf、Terraform、KiCad、字型與設計權杖落入黑盒 `other`（已由 `pack@2` `[kinds]` 與 `extractor@1` 補齊）。
2. **參照解析止步於純文字正則與單層前綴**：升級前 [resolve.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/resolve.rs) 僅支援基礎前綴，面對 Unity `.meta` GUID、TypeScript `@/*` 路徑別名、pnpm/Cargo 工作區成員圖、OpenAPI `$ref`、Protobuf `import` 與二進位檔內參照時容易斷鏈（已由 `pack@2` `[[references.resolvers]]` 與 `extractor@1` 補齊）。
3. **擴充點契約斷層**：升級前 [manifest.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/manifest.rs) 僅實作 `judge@1`，[process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs) 僅支援一次性 `judge@1` 行程（P0/P1 已擴充至通用 Supervisor 與 6 個唯讀／安全變更擴充點；常駐對話 `assistant@1` 已落地並帶來可共用的常駐工作階段監督器；常駐 `workbench@1` 排於 P2）。
4. **寫入交易分散在各功能模組**：升級前 [transaction.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/cleanup/transaction.rs) 僅服務清理搬移，未來各類工作臺、批次動作與匯入外掛若各自寫檔將帶來損毀風險（已統一收斂為核心 `TxEngine`）。
5. **前端畫面宿主過於靜態**：升級前 [registry.tsx](file:///mnt/data/Projects/repogarph/web/src/app/registry.tsx) 缺乏「外掛送出資料、主幹統一渲染」的通用檢視卡片、預覽器、乾跑確認框與工作臺舞台（P1 檢視／預覽／動作／健檢宿主已落地；P2 通用工作臺舞台待接續）。
6. **版本相容與跨平台治理不足**：能力協商已定型；Linux `bubblewrap` 外的跨平台（macOS / Windows / Headless CI / 離線倉）策略排於 P3 落地。

### 10 類真實代碼倉庫原型與需求矩陣

| 倉庫原型 ID | 典型真實倉庫型態 | 關鍵檔案、附屬檔與雜訊 | 主幹＋資料包＋外掛共同解決的核心痛點 |
|---|---|---|---|
| `01_game_godot_3d` | Godot 3D/2D 遊戲倉 | `.tscn`/`.tres`/`.gd`、`.import`/`.uid`、`.glb`、`.godot` | `res://` 圖譜、畫面點選槽位 <200ms 熱換、貼圖預算健檢、多槽位原子套用 |
| `02_game_unity_mobile` | Unity 手遊工程倉 | `.unity`/`.prefab`、`.meta` GUID、`strings.csv`、`Library`/`Temp` | GUID 反向依賴圖、Prefab 檢視面板、孤兒 `.meta` 與缺漏語系檢查與修補 |
| `03_frontend_design_system` | 前端應用與設計系統倉 | `.stories.tsx`、`tokens/design-tokens.json`、`.woff2`、`.next` | `@/*` 別名解析、元件互動舞台、字型標本預覽、W3C 權杖對比度檢查與同步 |
| `04_backend_microservices` | 後端微服務與 IaC 倉 | `openapi.yaml`、`.proto`、`.sql`、`helm/`、`.tf`、`vendor` | OpenAPI `$ref`/Proto/TF 依賴圖、契約破壞性變更舞台、映像版號安全修補 |
| `05_polyglot_monorepo` | 多語言 Monorepo 倉 | `pnpm-workspace.yaml`、`Cargo.toml`、`turbo.json`、`.turbo` | 跨語言套件拓撲圖、架構邊界違規健檢、共用 UI 元件實時試換 |
| `06_ai_ml_research` | AI / ML 研究與評測倉 | `.ipynb`、`.parquet`、`.jsonl`、`.j2`、`.ipynb_checkpoints` | Parquet 表格式抽樣預覽、提示詞評測工作臺、未清輸出與疑似金鑰外洩清除 |
| `07_docs_knowledge_ops` | 文件庫、報表與知識營運倉 | `mkdocs.yml`、`.pdf`、`.xlsx`、`.pptx`、`.excalidraw`、`site/` | PDF/Office 全文擷取與分頁預覽、試算表預覽、外部報告帶血緣匯入、斷鏈健檢 |
| `08_mobile_crossplatform` | 跨平台行動應用倉 | `pubspec.yaml`、`Assets.xcassets`、`.arb`、Lottie `.json`、`.dart_tool` | `@1x/@2x/@3x` 變體工作臺與自動補齊、Lottie 預覽、多語系 ARB 鍵值對齊 |
| `09_creative_3d_media` | 3D 與影音製片倉 | `.blend`/`.blend1`、`.psd`、`.exr`、`.wav`、`.mp4`/`.srt` | 3D 材質轉盤工作臺、音訊波形預覽、響度削波與色彩空間檢查、安全正規化 |
| `10_embedded_hardware_iot` | 嵌入式韌體與 KiCad 硬體倉 | `.kicad_pro`/`.kicad_sch`/`.kicad_pcb`/`.kicad_prl`、`bom.csv`、規格書 PDF | PCB 銅箔層預覽與工作臺、BOM↔規格書參照圖、DRC 與缺漏規格書檢查修補 |

---

## 二、強大且零污染的通用主幹（8 大核心原語）

核心鐵律：**主幹做厚「抽象能力」，做薄「領域特例」**。主幹程式（`crates/`、`web/src/`、`desktop/`）與主幹規格檔（`docs/architecture/trunk-primitives.json`、`docs/architecture/extension-points.json`、`docs/architecture/compatibility-policy.json`、`docs/architecture/security-rules.json`）維持**絕對零專案、零引擎、零框架、零供應商名詞**（由 `cargo test -p repograph-core --test trunk` 與規格純淨度掃描雙重把關）。

```mermaid
flowchart TB
  subgraph UI["Web 宿主與低噪音 Agent CLI"]
    HostUI["trunk.host_ui_surface_system\n舞台 / 預覽 / 檢視卡 / 健檢雷達 / 乾跑確認框"]
    CLI["trunk.agent_cli_automation\n--json / --dry-run / ID-only / 確定性退出碼"]
  end

  subgraph Core["Repograph 通用核心主幹（零領域名詞）"]
    FCI["trunk.file_capability_index\n粗粒度 FileKind + 宣告式擴展 + 結構化 Facets"]
    RDG["trunk.reference_dependency_graph\n內建 + pack@2 解析器 + extractor 邊統一圖譜"]
    DAC["trunk.derived_artifact_cache\n倉外內容定址快取 / 暫存庫 / derived_from 血緣"]
    TX["trunk.atomic_tx_engine\nSHA-256 鎖定 / 附屬檔配對 / WAL 日誌 / 跨重啟復原"]
  end

  subgraph Runtime["受控執行層（按需啟動、行程群組回收）"]
    SUP["trunk.plugin_runtime_supervisor\none_shot / streaming_batch / warm_session + Lease"]
    SBX["trunk.capability_sandbox_governance\n最小權限 / 授權差分 / 隔離副本 / 網域代理"]
  end

  subgraph Ext["主幹外生態"]
    PACKS["宣告式資料包 pack@1 / pack@2\n零程式碼、可隨專案安全啟用"]
    PLUGINS["沙箱外掛（8 個正交擴充點）\n人工安裝、逐專案授權、多語言 stdio NDJSON"]
  end

  HostUI --> FCI
  HostUI --> RDG
  HostUI --> TX
  CLI --> TX
  CLI --> SUP
  PACKS --> FCI
  PACKS --> RDG
  SUP <--> SBX
  SBX <== "NDJSON over stdio + 頻外檔案交接" ==> PLUGINS
  SUP --> DAC
  SUP --> FCI
  SUP --> RDG
  DAC --> TX
```

### 8 大主幹原語與既有程式碼錨點

1. **`trunk.file_capability_index`**（錨點：[kinds.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/kinds.rs)、[content.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/scan/content.rs)、[dimensions.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/scan/dimensions.rs)、[schema.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/config/schema.rs)）
   - 保留既有 8 種粗粒度 `FileKind`（完全向下相容），疊加 `pack@2` `[kinds]` 宣告式副檔名歸類，並引入以 `(content_sha256, plugin_revision)` 為鍵的惰性結構化 `FileFacets`（頁數、資料表欄位、語系鍵、多邊形數、響度、Schema 版本等）。
2. **`trunk.reference_dependency_graph`**（錨點：[extract/mod.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/extract/mod.rs)、[resolve.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/resolve.rs)、[index.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/index.rs)、[protection.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/cleanup/protection.rs)）
   - 將「內建純文字參照」、「`pack@2` 宣告式解析器（前綴根、附屬檔鍵值映射、路徑別名表、工作區成員）」與「`extractor@1` 擷取邊」匯入同一張有向圖；清理保護、搬移防斷鏈與健檢雷達共用同一資料源，外掛停用即自動撤回其邊。
3. **`trunk.atomic_tx_engine`**（錨點：[transaction.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/cleanup/transaction.rs)、[journal.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/cleanup/journal.rs)、[recovery.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/cleanup/recovery.rs)、[read_only.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/security/read_only.rs)）
   - 把內建清理搬移、工作臺多槽位套用（`SwapBatch`）、檔案動作修補（`PatchSet`）與批次匯入統一收斂為單一核心交易引擎：排他鎖 → 全檔 SHA-256 前像比對（任一外部衝突即全批中止）→ 原檔與配對附屬檔備份＋WAL 日誌 → 同檔系統暫存檔原子 `rename` → 跨重啟一鍵整批復原，並在 API 與核心雙層鎖死 `--read-only`。
4. **`trunk.derived_artifact_cache`**（錨點：[cache.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/thumbs/cache.rs)、[thumbs/mod.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/thumbs/mod.rs)、[store.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/catalog/store.rs)、[metadata.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/catalog/metadata.rs)）
   - 嚴格位於真實倉庫外（`$XDG_CACHE_HOME/repograph/<repo_hash>/`），以 `H(source_sha256, plugin_id, revision, point, method, params)` 管理預覽幀、縮圖、擷取文字、診斷結果與暫存變更產物，並於套用時在清冊記錄 `derived_from` 血緣，確保真實專案目錄零污染。
5. **`trunk.plugin_runtime_supervisor`**（錨點：[server/plugins/mod.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/mod.rs)、[process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs)、[protocol.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/protocol.rs)、[core/plugins/mod.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/mod.rs)）
   - 以語言無關的 NDJSON-over-stdio 統一監督三種執行生命週期：`one_shot`、`streaming_batch` 與 `warm_session`；內建單調遞增請求 `id`（晚到回應自動丟棄）、閒置回收、連續崩潰斷路器，以及與 `Lease`＋`CancellationToken` 聯動的即時行程群組終止。
6. **`trunk.capability_sandbox_governance`**（錨點：[manifest.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/manifest.rs)、[package.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/package.rs)、[process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs)、[network.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/network.rs)）
   - 細粒度權限（`read` / `network` / `cost` / `exec` / `gpu` / `stage_write`）、安全解析專案外執行檔、預設無外網（`--unshare-net`）與公開 HTTPS:443 代理、專案隔離副本（`/workspace`）、升級授權差分（`needs_consent`）與資源配額控管。
7. **`trunk.host_ui_surface_system`**（錨點：[registry.tsx](file:///mnt/data/Projects/repogarph/web/src/app/registry.tsx)、[api.ts](file:///mnt/data/Projects/repogarph/contract/api.ts)、[API.md](file:///mnt/data/Projects/repogarph/contract/API.md)、[routes/plugins.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/routes/plugins.rs)）
   - 全站統一由主幹渲染 6 類宣告式介面宿主：`stage_workbench`、`rich_preview`、`inspector_panel`、`findings_radar`、`action_plan_dialog` 與 `assistant_drawer`。所有修改預覽（`file_action`、`importer`、`assistant`，以及日後 `workbench` 的套用）共用同一張主幹修改預覽卡。零外掛 HTML/CSS/JS，全面繼承暖紙／深石雙主題、零閃爍、零版面位移與 `UndoBar` 體驗標準。
8. **`trunk.agent_cli_automation`**（錨點：[cli.rs](file:///mnt/data/Projects/repogarph/crates/repograph/src/cli.rs)、[args.rs](file:///mnt/data/Projects/repogarph/crates/repograph/src/cli/args.rs)、[classify.rs](file:///mnt/data/Projects/repogarph/crates/repograph/src/cli/classify.rs)、[cleanup.rs](file:///mnt/data/Projects/repogarph/crates/repograph/src/cli/cleanup.rs)）
   - 讓人與 AI 代理都能透過 `--json`、`--dry-run`、僅接受外掛識別碼（`--plugin <id>`）及確定性退出碼，無縫呼叫檢查、擷取、動作計畫、批次匯入與交易復原。

### 零外掛與優雅降級不變量

- 打開任何沒有 `repograph.toml` 且未裝任何外掛的陌生倉庫，總覽、畫廊、文件書架、專案結構、Git、健檢與清理籃皆立即可用。
- 任一擴充點若無啟用外掛，主幹發起 **0 次** 外掛 IPC 與背景輪詢，啟動時 **0 個** 背景常駐行程。
- 外掛停用、缺執行檔、超時或崩潰時，影響嚴格鎖定於單一外掛卡片或工作臺分頁，絕不損壞主幹畫面、清冊或前一張有效預覽畫面。

---

## 三、介面 — 擴展 — 相容三維深化（IEC 架構）

### 3.1 嚴格三層邊界：主幹 vs 資料包（`pack@2`）vs 沙箱外掛

| 層級 | 責任範圍 | 明確禁止事項 | 安全信任模型 |
|---|---|---|---|
| **核心主幹（Trunk）** | 掃描、分區推斷、統一索引／圖譜／快取、原子交易引擎、沙箱與行程治理、宿主 UI、Agent CLI | 禁止任何引擎／框架／供應商名詞與特例邏輯；禁止執行倉庫內自帶命令；禁止渲染外掛原生 HTML/JS | 本機受信任核心 |
| **宣告式資料包（`pack@1` / `pack@2`）** | 專案偵測標記、雜訊目錄／檔名、附屬檔樣板（`{path}`、`{stem}`）、副檔名歸類（`[kinds]`）、宣告式參照解析器（`sidecar_guid`、`tsconfig_alias`、`workspace_package`、正則與前綴根）、單元與審閱欄位、推薦外掛 ID | 禁止夾帶任何可執行檔、腳本、命令列或外連端點；禁止自動啟用外掛 | 純資料，可安全隨倉庫啟用 |
| **沙箱外掛（Plugin）** | 非原生格式擷取、豐富預覽渲染、互動工作臺、結構化檢視面板、語意判讀、規範健檢、安全轉換與批次匯入 | 禁止直接寫入真實倉庫或呼叫 Git；禁止讀取使用者 `$HOME` 金鑰；禁止外掛間直接點對點 RPC 耦合 | 僅限人工安裝、預設關閉、逐專案授權 |

在既有 4 份內建資料包（[godot.toml](file:///mnt/data/Projects/repogarph/packs/godot.toml)、[omp-tasks.toml](file:///mnt/data/Projects/repogarph/packs/omp-tasks.toml)、[steam-ai.toml](file:///mnt/data/Projects/repogarph/packs/steam-ai.toml)、[web-public.toml](file:///mnt/data/Projects/repogarph/packs/web-public.toml)）完全零修改保留的前提下，本方案於 `packs/` 定義並實測驗證了 9 份 `pack@2` 資料包：`packs/unity.toml`、`packs/frontend-design-system.toml`、`packs/backend-api-iac.toml`、`packs/polyglot-monorepo.toml`、`packs/ai-ml-research.toml`、`packs/docs-knowledge.toml`、`packs/mobile-crossplatform.toml`、`packs/creative-3d-media.toml`、`packs/embedded-kicad.toml`，加上內建 `godot.toml` 完整涵蓋 10/10 類真實倉庫。

### 3.2 九個正交擴充點契約矩陣

完整 JSON Schema 與錯誤碼定義見 `docs/architecture/extension-points.json`。每個擴充點職責正交、可於同一套 `plugin.toml` 中自由多點組合，且嚴守「寫入必經 `trunk.atomic_tx_engine`、介面必經 `trunk.host_ui_surface_system`」鐵律：

| 擴充點 | 生命週期 | 核心輸入／輸出 | 寫入真實倉庫 | 宿主介面與 CLI |
|---|---|---|---|---|
| **`judge`**（`judge@1`） | `one_shot` | 縮圖／摘錄＋類別清單 → 分類建議、信心度與理由（100% 相容既有 [runners/decisions/plugin.toml](file:///mnt/data/Projects/repogarph/runners/decisions/plugin.toml)） | 禁止 | 模型順序設定、收件匣建議佇列；`repograph judge` |
| **`extractor`**（`extractor@1`） | `streaming_batch` | 唯讀檔案批次＋SHA-256 → 結構化 `facets`、可檢索 `text_excerpt`、`refs` 邊與 `symbols` | 禁止（寫派生快取） | 檔案屬性徽章、統一引用圖、全文搜尋；`repograph extract` |
| **`previewer`**（`previewer@1`） | `one_shot` | 唯讀檔案＋模式（`raster_frame`/`paged_frames`/`table_grid`/`waveform`/`structured_diff`）→ 頻外快取圖或結構資料 | 禁止（寫派生快取） | 畫廊縮圖海報、審閱抽屜豐富預覽；`repograph preview` |
| **`panel`**（`panel@1`） | `one_shot` | 掛載點（`file_detail`/`review_drawer`/`unit_detail`/`overview`）＋路徑 → 宣告式區塊（`kv`/`table`/`badge_list`/`file_links`/`metric_bar`/`tree`） | 禁止 | 詳情頁與抽屜結構化卡片；`repograph panel` |
| **`workbench`**（`workbench@1`） | `warm_session` | `probe` → `open_view`（畫面＋控制項＋正規化座標 `rects` 槽位）→ `set_overrides`（頻外熱換幀）→ 主幹批次套用 | 僅經 `TxEngine` | 獨立三欄舞台工作臺＋捲簾對比＋`UndoBar`；`repograph workbench` |
| **`file_action`**（`file_action@1`） | `one_shot` | 使用者選取的 1..N 檔案＋`stage_dir` → 暫存 `operations`（`replace`/`create`/`delete_to_trash`＋前像 SHA） | 僅經 `TxEngine` | 選取列動作＋乾跑差異確認框＋`UndoBar`；`repograph action` |
| **`importer`**（`importer@1`） | `streaming_batch` | 外部資料夾／壓縮包／結構化匯出＋`stage_dir` → 去重後暫存清單＋`derived_from` 血緣 | 僅經 `TxEngine` | 匯入乾跑清單與衝突解決框＋`UndoBar`；`repograph import` |
| **`check`**（`check@1`） | `streaming_batch` | 掃描範圍路徑 → SARIF 對齊診斷（`rule_id`/`severity`/`path`/`line`/`message`/選填 `quick_fix_action`） | 禁止（寫派生快取） | 健檢雷達分組診斷＋一鍵修復跳轉；`repograph check` |
| **`assistant`**（`assistant@1`） | `warm_session` | `session_open`（`conversation`＝主題）→ `send_message`（問題＋主幹組好的 `ContextPacket`＋圖片檔）→ 串流 `text_delta`／`text_rewind`／`status`／`evidence_links` → 回合結束可附暫存 `operations`、`incomplete`、`usage`；`cancel_turn`、`session_close` | 僅經 `TxEngine` | 全站右側助理抽屜（主題清單、貼圖）＋行內修改預覽卡＋整批復原；`repograph context` |

### 3.3 相容性、能力協商與跨平台策略

完整機器規格見 `docs/architecture/compatibility-policy.json`：

- **100% 向下相容**：
  - 保留 `~/.config/repograph/tools.toml` 本機登記（`LocalRegistration`）與既有 `judge@1` 命令列子協定，舊判讀工具免修改繼續運作。
  - 保留既有 `packs/*.toml`（預設 `pack@1`）、`repograph.toml` v1 設定與 `catalog.json` 格式，新欄位一律選填與零破壞預設。
- **向前演進與能力協商（避免頻繁打破 `api_version`）**：
  - `v1` 外掛跑在 `v2` 主幹 → `allow_via_compat_adapter`（相容轉接層無縫承接）。
  - `v2` 外掛宣告選填能力跑在 `v1` 主幹 → `negotiate_down_gracefully`（降級執行核心能力並提示）。
  - `v2` 外掛宣告必要能力跑在 `v1` 主幹 → `reject_with_upgrade_guidance`（清楚提示升級主幹，不靜默崩潰）。
  - 未知選填能力 → `ignore_with_warning`；未知必要能力 → `reject_cleanly`。
  - 僅修復 Bug 的小版號升級若作者、來源、權限與擴充宣告皆未變，保留使用者原專案啟用狀態；任何權限或表面擴張一律撤回啟用並重新確認同意。
- **6 環境跨平台與執行相容矩陣**：
  - `linux`：`bubblewrap` 命名空間隔離（`--die-with-parent --new-session --unshare-all --cap-drop ALL`）、選填唯讀 `/dev/dri`、Unix Socket HTTPS 代理；若驅動衝突於設定頁明報，絕不靜默裸跑。
  - `macos`：Seatbelt 沙箱設定檔限縮寫入僅限設定與暫存目錄；無顯示器時降級軟體離屏算圖。
  - `windows`：Win32 Job Object（`KILL_ON_JOB_CLOSE`）＋Restricted Token / AppContainer ACL，並封鎖磁碟機代號與反斜線逃逸。
  - `headless_ci`：虛擬幀緩衝或純 CLI 模式，輸出穩定 `--json` / SARIF 與確定性退出碼。
  - `offline_airgapped`：未宣告 `network` 的全數本地外掛（擷取、預覽、工作臺、動作、健檢）100% 離線正常運作。
  - `read_only`：所有檢視、擷取、預覽、健檢與工作臺記憶體試換照常運作，寫回／匯入／動作套用與復原於 API 與核心雙層擋下。
- **7 大開放標準橋接**：以薄殼外掛直接對接 `SARIF-2.1`、`OpenAPI-3.1`、`Protobuf-3`、`W3C-Design-Tokens`、`glTF-2.0`、`JSON-Schema-2020-12` 與 `LSP-Tree-sitter-Graph`，讓任何語言（Node、Python、Rust、Go、Shell）都能以 200–450 行薄殼把產業成熟 CLI 接入 RepoGraph。

---

## 四、安全隔離、交易一致性與 15 條對抗式守門邊界

完整可執行規則見 `docs/architecture/security-rules.json`，主幹對 15 類常見攻擊與異常提供結構性防禦（而非仰賴外掛自律）：

1. **路徑穿越與符號連結逃逸防護**：封鎖 `..`、絕對路徑、反斜線、控制字元與 symlink 逃逸，套件安裝延續 `openat(O_NOFOLLOW)` 複製普通檔案。
2. **`exec` 權限防命令注入**：僅接受純執行檔名稱正則（禁空白、路徑分隔符與 shell 元字元），由主幹嚴格於專案目錄外解析並支援設定頁手動覆寫，永不經 shell 字串拼接。
3. **禁止直接寫入真實倉庫**：真實專案目錄絕不以可寫掛載進沙箱；重型執行環境一律掛載倉外隔離副本（`/workspace`）。
4. **前像 SHA-256 衝突全批中止**：`TxEngine` 寫入前加排他鎖逐檔核對 SHA-256，任一檔被外部工具改過即中止整批，保護使用者最新編輯。
5. **中途失敗日誌回滾與附屬檔保護**：先備份原檔與附屬檔並寫入 WAL 日誌，再原子暫存檔 `rename`，支援當機復原與跨重啟整批復原。
6. **外連 SSRF 與萬用字元封鎖**：預設 `--unshare-net`；宣告 `network` 時僅允許明確公開網域的 HTTPS:443 CONNECT 代理，拒絕 `*` 萬用字元、IP 字面值、私網與 `localhost`。
7. **升級權限擴張強制重審同意**：新裝預設關閉；更新若變更作者、來源、描述、權限、擴充點或工作臺介面宣告，立即撤回所有專案啟用狀態。
8. **停用即殺整個行程群組**：`Lease` 持續監看授權狀態，停用／換版／切專案／關伺服器瞬間取消 token 並終止整組子行程，不留孤兒引擎或 `Xvfb`。
9. **亂序與過期回應丟棄**：單調遞增請求 `id` 確保快速連按鍵盤試換時，晚到的舊幀自動丟棄、不回捲畫面。
10. **惡意或超大回應故障隔離**：限制單筆 JSON 回應上限（4 MiB）、大型二進位幀改走頻外檔案交接、限制 stderr 環形緩衝，單筆失敗保留上一張有效畫面。
11. **超時掛死與連續崩潰斷路器**：`100..120000ms` 逾時上限、單專案並發工作階段上限、連續崩潰達門檻自動熔斷保護系統資源。
12. **唯讀模式雙層強制**：`--read-only` 下允許完整試換、比較、預覽與健檢，但 API 路由與 `TxEngine` 核心同時封鎖套用、匯入提交與復原。
13. **不信任倉庫零自動執行**：`repograph.toml` 只能啟用純宣告式資料包與推薦外掛 ID，絕不可宣告可執行指令或自動啟用外掛。
14. **金鑰與個人憑證隔離**：不掛載 `$HOME` 與 Git 憑證；外掛金鑰僅存於個別隔離設定目錄，絕不回傳前端或寫入事件日誌。
15. **宿主渲染防 UI 注入與 XSS**：封鎖外掛輸出原生 HTML/JS/`javascript:` URL，圖示限定封閉白名單（16 種核心語意圖示）。

---

## 五、高槓桿外掛生態與跨外掛主幹編排

### 5.1 13 款跨領域參考外掛藍圖（零主幹改動、覆蓋全部 10 類倉庫與 5 大典範）

所有藍圖均於 `docs/architecture/plugins/<id>/` 附上合法 `plugin.toml` 與通過 JSON Schema 驗證的黃金協定互動紀錄：

| 外掛 ID | 涵蓋擴充點 | 語言／薄殼包裝工具 | 預估 LOC | 服務倉庫原型 | 核心價值與高槓桿設計 |
|---|---|---|---|---|---|
| `godot-workbench` | `workbench`、`extractor`、`check` | Node (`godot`, `Xvfb`) | ~420 | `01_game_godot_3d` | 常駐場景記憶體熱換（<200ms）、`.tscn` 槽位掃描與 HUD 貼圖預算檢查 |
| `unity-bridge` | `extractor`、`panel`、`file_action`、`check` | Python (`python3`) | ~340 | `02_game_unity_mobile` | `.meta` GUID 依賴圖、Prefab 結構卡片、孤兒 `.meta` 與缺漏語系檢查修補 |
| `web-stage-workbench` | `workbench`、`previewer`、`panel` | Node (`chromium`, `storybook`) | ~380 | `03_frontend_design_system`、`05_polyglot_monorepo` | 元件故事即時舞台與斷點切換、`.woff2` 字型標本預覽、共用元件熱試換 |
| `design-tokens-suite` | `extractor`、`importer`、`file_action`、`check` | Node (`style-dictionary`) | ~320 | `03_frontend_design_system`、`08_mobile_crossplatform` | W3C Design Tokens 匯入帶血緣、WCAG 對比健檢、多平台 CSS/行動端同步 |
| `api-contract-workbench` | `workbench`、`extractor`、`check`、`file_action` | Go (`oasdiff`, `buf`) | ~440 | `04_backend_microservices`、`05_polyglot_monorepo` | OpenAPI 3.1/Protobuf/SQL 結構索引、契約差異舞台、Helm 映像版號固定修補 |
| `workspace-arch-suite` | `extractor`、`panel`、`check`、`file_action` | Rust (`cargo`, `tree-sitter`) | ~460 | `05_polyglot_monorepo`、`04_backend_microservices`、`10_embedded_hardware_iot` | 離線工作區拓撲圖、跨層引用邊界違規檢查與 `exports` 邊界修補 |
| `notebook-data-workbench` | `workbench`、`extractor`、`previewer`、`file_action`、`check` | Python (`duckdb`, `nbstripout`) | ~410 | `06_ai_ml_research`、`07_docs_knowledge_ops` | Parquet/XLSX 表格式預覽、提示詞評測工作臺、未清輸出與疑似金鑰剝離 |
| `docs-office-suite` | `extractor`、`previewer`、`panel`、`importer`、`check` | Python (`pdfinfo`, `pdftotext`, `pdftohtml`, `pdftoppm`) | ~790 | `07_docs_knowledge_ops`、`10_embedded_hardware_iot`、`06_ai_ml_research` | PDF/Office/Excalidraw 全文擷取與分頁預覽、報告匯入帶血緣、斷鏈檢查 |
| `mobile-assets-suite` | `workbench`、`previewer`、`file_action`、`check` | Rust (`oxipng`, `resvg`) | ~360 | `08_mobile_crossplatform`、`02_game_unity_mobile`、`03_frontend_design_system` | AppIcon 倍率舞台、Lottie 預覽、自動補齊 `@1x/@2x/@3x` 變體與 ARB 對齊檢查 |
| `media-3d-pipeline` | `workbench`、`previewer`、`extractor`、`file_action`、`check` | Shell (`blender`, `ffmpeg`) | ~430 | `09_creative_3d_media`、`01_game_godot_3d`、`02_game_unity_mobile` | 3D 轉盤材質工作臺、音訊波形與 PSD/EXR 預覽、響度削波檢查與 -14 LUFS 正規化 |
| `kicad-hw-workbench` | `workbench`、`previewer`、`extractor`、`file_action`、`check` | Python (`kicad-cli`) | ~370 | `10_embedded_hardware_iot` | PCB 銅箔層視覺預覽、BOM↔規格書參照圖、DRC 與缺漏規格書修補 |
| `vlm-semantic-judge` | `judge`、`importer` | Node (`node`) | ~290 | `01_game_godot_3d`、`02_game_unity_mobile`、`07_docs_knowledge_ops`、`09_creative_3d_media` | 完全相容 `judge@1` 多模態交叉判讀，整合外部素材套件去重帶血緣匯入 |
| `sarif-hygiene-bridge` | `check`、`file_action` | Python (`ruff`, `hadolint`) | ~160 | `03`、`04`、`05`、`06`、`10`（5 類倉庫通用） | 零侵入將本機既有靜態分析器以 SARIF 2.1 統一匯入健檢雷達，並以 `ruff --fix` 產生可預覽、可整批復原的修正 |

### 5.2 六條跨外掛零耦合主幹編排流水線

完整結構見 `docs/architecture/pipelines.json`。核心原則是**所有協作皆經由主幹索引、派生快取與 `TxEngine` 接力，外掛之間零直接相依**：

1. **`pipe_game_ingest_judge_swap`**（`01_game_godot_3d`）：`vlm-semantic-judge` (`judge`) 透過 `trunk.derived_artifact_cache` 歸類候選頭像 → `godot-workbench` (`extractor`) 透過 `trunk.reference_dependency_graph` 標出 `.tscn` 槽位 → `godot-workbench` (`workbench`) 透過 `trunk.atomic_tx_engine` 秒換並原子套用。
2. **`pipe_design_tokens_to_stage`**（`03_frontend_design_system`）：`design-tokens-suite` (`importer` → `check`) 透過 `trunk.atomic_tx_engine` 匯入權杖並在 `trunk.host_ui_surface_system` 健檢雷達回報對比問題 → `web-stage-workbench` (`workbench`) 透過 `trunk.derived_artifact_cache` 實時預覽更新後的按鈕與字型。
3. **`pipe_backend_contract_and_sarif`**（`04_backend_microservices`）：`api-contract-workbench` (`extractor`) 寫入 `trunk.reference_dependency_graph` → `sarif-hygiene-bridge` (`check`) 合併 Dockerfile/IaC 診斷於 `trunk.host_ui_surface_system` → `api-contract-workbench` (`file_action`) 經 `trunk.atomic_tx_engine` 固定映像版號並可復原。
4. **`pipe_ml_notebook_audit_strip`**（`06_ai_ml_research`）：`notebook-data-workbench` (`extractor`) 索引 Parquet 與 Notebook 屬性至 `trunk.file_capability_index` → `sarif-hygiene-bridge` (`check`) 匯入規則與機密診斷 → `notebook-data-workbench` (`file_action`) 原子剝離輸出。
5. **`pipe_docs_ingest_extract_preview`**（`07_docs_knowledge_ops`）：`docs-office-suite` (`importer` → `extractor`) 匯入季度報告並寫入全文摘錄 → `notebook-data-workbench` (`previewer`) 透過 `trunk.derived_artifact_cache` 在抽屜直接以表格預覽匯入的試算表。
6. **`pipe_hw_datasheet_bom_pcb`**（`10_embedded_hardware_iot`）：`docs-office-suite` (`extractor`) 擷取 MCU 規格書 PDF → `kicad-hw-workbench` (`extractor`) 透過 `trunk.reference_dependency_graph` 建立電路圖／BOM 到規格書的雙向跳轉 → `kicad-hw-workbench` (`file_action`) 經 `trunk.atomic_tx_engine` 安全補齊 BOM 並保護 `.kicad_prl` 附屬檔。

### 5.3 更多零改主幹的未來外掛想像空間

只要上述 8 大主幹原語與 8 個正交擴充點到位，RepoGraph 還能直接長出大量高價值外掛，而主幹程式碼不必改動一行：

- **去背切圖工作臺（`sheet-slicer-workbench`）**：利用 `workbench@1` 的 `slots[].rects` 疊加自動偵測出的元件切割框、控制綠幕／洋紅幕溢色強度，按下套用經 `TxEngine` 批次輸出子圖並記錄 `derived_from` 血緣。
- **資料庫 Schema 與遷移演進面板（`sql-migration-suite`）**：以 `extractor@1` 解析 SQL/Prisma/Drizzle 遷移檔、`panel@1` 呈現資料表欄位與索引變化、`check@1` 偵測鎖表風險遷移（`DROP COLUMN` / 無索引外鍵）。
- **多語系翻譯記憶與覆蓋率工作臺（`i18n-matrix-workbench`）**：統一管理 `.po`、`.arb`、`.strings`、`i18next` JSON 與遊戲 CSV，透過 `check@1` 找缺漏與佔位符不一致、透過 `file_action@1` 整批同步與復原。
- **效能基準與二進位體積追蹤面板（`bundle-perf-panel`）**：讀取建置產物報表與基準快照，以 `panel@1` 的 `metric_bar` 與 `table` 呈現體積膨脹熱點，以 `check@1` 守住預算門檻。
- **大型二進位與 Git LFS 健檢外掛（`lfs-budget-guard`）**：用 `check@1` 偵測誤入一般 Git 的大型二進位檔與未壓縮原始素材，提供 `file_action@1` 轉檔／壓縮或移入清理籃。
- **外部文件雙向匯入橋接（`cloud-docs-importer`）**：在明確宣告網域與人為授權下，將遠端設計系統、規格書或報表定格匯入本機倉庫暫存區，自動比對雜湊去重並留下血緣來源。

---

## 六、分期落地路線圖、相容遷移與治理決策

完整分期計畫、驗證模組與量化門檻見 `docs/architecture/roadmap.json`：

1. **P0 — 強化通用主幹底座（已落地）**：將 `cleanup` 原子交易升級為統一 `TxEngine`；擴充 [manifest.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/manifest.rs) 支援完整擴充點與新權限；升級 [process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs) 為通用 Supervisor；擴充 [schema.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/config/schema.rs) 與 [resolve.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/resolve.rs) 支援 `packs/` 中的 `pack@2`。
2. **P1 — 開放高槓桿唯讀與安全變更擴充點（已落地）**：落地 `extractor@1`、`previewer@1`、`panel@1`、`check@1`、`file_action@1`、`importer@1` 與主幹宣告式宿主介面（[registry.tsx](file:///mnt/data/Projects/repogarph/web/src/app/registry.tsx)、[API.md](file:///mnt/data/Projects/repogarph/contract/API.md)、[api.ts](file:///mnt/data/Projects/repogarph/contract/api.ts)），並以 `extensions/docs-office-suite` 與 `extensions/sarif-hygiene-bridge` 驗證真實跨倉庫收益。
3. **常駐對話助理（`assistant@1`，已落地）**：落地常駐工作階段監督器（雙向 NDJSON、串流、取消、閒置回收、授權撤銷即終止行程群組、每專案並行上限、斷路器）、`ContextPacket` 與 `repograph context`、全站右側助理抽屜與共用修改預覽卡；主幹不含任何模型、供應商或提示詞，首個後端 `runners/pi-assistant` 包裝本機 `pi --mode rpc` 並留在主幹之外。
4. **P2 — 常駐互動工作臺（`workbench@1`）與異質生態驗證（規劃中）**：實作 `WorkbenchManager` 與通用三欄工作臺宿主，首發落地 [workbench-v1-and-godot-design.md](file:///mnt/data/Projects/repogarph/docs/workbench-v1-and-godot-design.md) 的 `godot-workbench`（p95 ≤ 250ms、回切 ≤ 80ms），並沿用 `assistant@1` 的常駐工作階段監督器與修改預覽卡，以零主幹改動接上 `web-stage-workbench` 與 `api-contract-workbench` 驗證通用性上限。
5. **P3 — 跨平台沙箱對齊與 Agent CLI 自動化（規劃中）**：實作 Linux/macOS/Windows/Headless CI 沙箱策略、設定頁 `exec` 路徑健檢與確定性退出碼 CLI 閘門。

### 明確不做清單（防止架構膨脹）

- 不做線上外掛市集、自動下載或讓陌生倉庫透過 `repograph.toml` 自動啟用可執行外掛。
- 不開放外掛提供原生 HTML/CSS/JS/iframe 前端介面。
- 不允許外掛直接寫入真實倉庫、操作 Git 或繞過 `TxEngine` 刪除資料。
- 不把任何單一引擎、框架、供應商、模型、提示詞或二進位格式解析器寫進核心主幹；主幹也不保存助理對話紀錄。
- 不建立外掛對外掛的直接點對點 RPC 網格耦合。

---

## 七、大倉效能擴展、多外掛衝突仲裁與外掛開發者體驗

### 7.1 10k–100k 檔大倉與數十 GB 倉庫的效能天花板解法

面對真實的大型遊戲倉、影音製片倉與多語言 Monorepo，若天真地做全量複製與全倉背景掃描，效能會在開倉瞬間崩潰。主幹以下列三條結構機制守住大倉流暢度：

1. **寫時複製（CoW）隔離工作區**：`/workspace` 隔離副本優先使用檔案系統級零拷貝快照（Linux Btrfs/XFS `reflink`、macOS APFS `clonefile`），在不支援 CoW 的檔案系統上退回「唯讀硬連結樹＋可寫快取覆蓋層」，並直接連動既有檔案監看器（[watcher.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/state/watcher.rs)）只增量同步變更檔，使 50 GB 倉庫建立隔離副本只需數百毫秒且幾乎不佔額外磁碟。
2. **三級優先佇列與惰性排程**：`extractor@1` 與 `check@1` 絕不在開倉時同步掃描整倉。主幹以三級排程驅動：
   - **P0（即時互動）**：目前開啟的檔案、審閱抽屜預載窗、作用中的工作臺場景。
   - **P1（工作焦點）**：目前瀏覽目錄與 `git status` 變動檔案。
   - **P2（背景補齊）**：其餘檔案以低並發令牌桶逐批補齊並寫入內容定址快取，滑鼠移動或開啟檔案立即讓道。
3. **雜湊復用與變更無效化**：承襲 [content.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/scan/content.rs) 的 `reuse_hashes` 策略，檔案內容未變且外掛修訂號未變時 **100% 命中派生快取**，重開 RepoGraph 與切回分支近乎零重算。

### 7.2 多資料包與多外掛命中同一檔案時的確定性仲裁規則

真實倉庫經常是複合型（例如同時包含遊戲引擎與 TypeScript 前端原型，或同時啟用 `docs-office-suite` 與 `notebook-data-workbench` 都能預覽 `.xlsx`／`.csv`）。主幹定義無歧義的仲裁與合併語意：

| 擴充層 | 同時命中時的仲裁規則 |
|---|---|
| **`pack@1` / `pack@2` 資料包** | 依 `builtin 預設` → `use = [...]` 宣告順序 → 專案 `repograph.toml` 明確設定依序疊加；附屬檔與正則樣式取聯集，`references.roots` 採最長前綴優先（沿用 [resolve.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/refs/resolve.rs) 既有語意），明確分區覆蓋推斷分區。 |
| **`extractor@1`** | 採加法隔離不互覆：屬性依命名空間記錄（`facets.<plugin_id>.*`），標準核心屬性依使用者可調整的優先順序投影；參照邊各帶 `origin = plugin_id`，停用單一外掛只撤回其邊。 |
| **`previewer@1`** | 採「主預覽器＋快速切換膠囊」模型（與 `judge@1` 主備模型順序同源）：依副檔名特異度與使用者釘選順序決定預設預覽器，審閱抽屜右上角可一鍵切換至其他相容預覽器（例如 `.xlsx` 在分頁文件檢視與資料表格間切換）。 |
| **`panel@1` 與 `check@1`** | 天然可疊加：多個面板卡片依固定排序堆疊呈現；多個健檢外掛結果統一匯入健檢雷達，並以 `(path, line, rule_id)` 去重且保留來源外掛標記。 |
| **`workbench@1`、`file_action@1`、`importer@1`** | 強制以 `plugin_id` 命名空間隔離（路由 `#/workbench/:id`、動作鍵 `plugin_id:action_id`），永遠不存在全域命名衝突。 |

### 7.3 零 SDK 鎖定的外掛開發與認證體驗（DX）

一個能長出活躍生態的平台，開發門檻必須壓低到「一小時寫完一個可用外掛」：

- **零強制 SDK、純 stdio NDJSON**：外掛不需綁定任何特定語言框架或動態函式庫 ABI；任何能讀寫 stdin/stdout JSON 的語言（Node、Python、Rust、Go、甚至 Shell＋`jq`）都能在 80–450 行內把本機成熟工具包成標準外掛。
- **內建外掛一致性驗收工具（`repograph plugin verify <dir>`）**：開箱執行 manifest 靜態檢查、握手能力協商測試、畸形輸入／路徑穿越／超大回應模糊測試、SIGTERM/EOF 行程群組無孤兒回收檢查，以及暫存區外零寫入驗證。
- **本機快速除錯（`repograph plugin dev <dir>`）**：在單一測試專案熱重載 `plugin.toml` 與腳本，輸出自動遮罩金鑰的 NDJSON 雙向追蹤日誌，縮短開發除錯循環至秒級。

### 7.4 已拍板定案的 5 項核心產品與治理決策（1A / 2A / 3A / 4A / 5A）

以下 5 項決策已獲使用者確認並鎖定於 `docs/architecture/roadmap.json`：

1. **1A — 工作臺導覽位置**：放進頂部「工具」群組，且專案只啟用 1 個工作臺時直接顯露於頂欄。
2. **2A — 工作臺套用遇尺寸差異**：顯示黃色尺寸提醒徽章並維持逐位元組原樣覆寫（確保 SHA-256 可預測與無損復原）；明確縮放由獨立 `file_action@1` 執行。
3. **3A — 本機 `exec` 與沙箱策略**：資料夾安裝版一律跑沙箱，主幹自動於專案外解析 `exec` 並支援設定頁手動覆寫；驅動衝突明報修復步驟，絕不靜默退回裸跑。
4. **4A — 新增 `pack@2` 資料包分發方式**：純宣告式 TOML 全數內嵌於主幹 `packs/`（零程式碼、走既有 `detect` 建議啟用機制），讓 RepoGraph 開箱即覆蓋 14 類常見真實倉庫。
5. **5A — P1／P2 首發驗證組合**：P1 先以 **`docs-office-suite`＋`sarif-hygiene-bridge`** 驗證文件／報表倉與純程式倉；P2 接 **`godot-workbench`＋`web-stage-workbench`** 驗證複合遊戲與前端舞台倉。

---

## 八、倉庫型態 × 多元檔案類型能力矩陣（10 大檔案類型家族與 14 類真實倉庫）

真實倉庫之所以需要 RepoGraph，不只因為程式語言多元，更因為單一倉庫內往往混雜大量**非程式碼檔案類型**。本方案將能力模型從一維「語言分類」升級為二維 **「倉庫型態 × 檔案類型家族」**（完整機器規格見 `docs/architecture/file-type-matrix.json`，實作細則見 [implementation-guide.md](file:///mnt/data/Projects/repogarph/docs/architecture/implementation-guide.md)）。

### 8.1 十大多媒體與異質檔案類型家族矩陣

主幹採「**魔術位元組／MIME 優先嗅探 → 粗粒度 `FileKind` 兜底 → `pack@2` `[kinds]` 與 `[[families]]` 宣告式擴充 → 外掛深度能力**」四層管線，並對大型二進位檔強制**只讀檔頭或串流抽樣**（絕不把數 GB 權重或影片載入 RAM），對私鑰檔（`PRIVATE KEY`）強制拒絕索引與預覽：

| 檔案類型家族 ID | 代表格式 | 主幹內建＋`pack@2` 宣告 | 對應擴充點與參考外掛 | 大檔安全與 `git_blob` 跨提交比對 |
|---|---|---|---|---|
| `2d_raster_layered_gpu` | `.png`/`.webp`/`.svg`/`.psd`/`.aseprite`/`.exr`/`.ktx2`/`.dds` | 原生縮圖、棋盤格、捲簾對比、PBR `[[families]]` | `previewer`/`workbench`/`file_action`（`media-3d-pipeline`、`mobile-assets-suite`、`godot-workbench`） | 魔術位元組嗅探、串流縮圖、支援 `git_blob` |
| `3d_cad_shaders_scenes` | `.glb`/`.blend`/`.step`/`.tscn`/`.unity`/`.gdshader`/`.kicad_pcb` | 參照圖、附屬檔保護、原子 `TxEngine` | `workbench`/`previewer`/`extractor`/`panel`（`godot-workbench`、`unity-bridge`、`media-3d-pipeline`、`kicad-hw-workbench`） | 只讀檔頭／隔離副本算圖、支援 `git_blob` |
| `audio_video_motion` | `.wav`/`.flac`/`.ogg`/`.mp4`/`.srt`/Lottie `.json`/Rive `.riv` | 影片海報、播放控制、算圖＋字幕 `[[families]]` | `previewer`/`extractor`/`file_action`/`check`（`media-3d-pipeline`、`mobile-assets-suite`） | 串流波形與封裝檔頭、支援 `git_blob` |
| `typography_fonts` | `.woff2`/`.woff`/`.ttf`/`.otf` | CSS `@font-face` 參照追蹤 | `previewer`/`extractor`/`panel`（`web-stage-workbench`） | SFNT 表頭解析、支援 `git_blob` |
| `docs_typesetting_office_diagrams` | `.md`/`.mdx`/`.typ`/`.tex`/`.pdf`/`.xlsx`/`.pptx`/`.excalidraw`/`.drawio` | 文件書架、定案／取代鏈、Markdown 連結 | `extractor`/`previewer`/`panel`/`importer`/`check`（`docs-office-suite`、`notebook-data-workbench`、`gitops-k8s-suite`） | 分頁按需渲染、支援 `git_blob` |
| `tabular_db_notebooks_ml_weights` | `.csv`/`.parquet`/`.jsonl`/`.sqlite`/`.ipynb`/`.safetensors`/`.gguf` | 雜湊快取、體積與重複雷達 | `extractor`/`previewer`/`workbench`/`file_action`/`check`（`notebook-data-workbench`、`dbt-sql-workbench`） | 權重嚴格只讀 ≤256KB JSON 檔頭、資料表限抽樣 200 列 |
| `api_schema_iac_contracts` | OpenAPI、`.proto`、`.sql`、`.tf`、Kustomize/Helm | 統一相依圖與健檢雷達 | `workbench`/`extractor`/`panel`/`file_action`/`check`（`api-contract-workbench`、`dbt-sql-workbench`、`gitops-k8s-suite`、`sarif-hygiene-bridge`） | 支援 `git_blob` 破壞性契約比對 |
| `localization_content_tables` | `.arb`/`.ftl`/`.po`/`.strings`/`.xliff`/`.csv` | 多語系 `[[families]]` 與原子批次修補 | `extractor`/`check`/`file_action`/`panel`（`mobile-assets-suite`、`unity-bridge`、`sbom-compliance-suite`、`design-tokens-suite`） | 支援 `git_blob` 語系覆蓋率比對 |
| `packages_sbom_certs_binaries` | `Cargo.toml`/CycloneDX `.cdx.json`/公開 `.crt`/`.wasm` | 套件相依圖、明確封鎖私鑰索引 | `extractor`/`panel`/`check`/`file_action`（`workspace-arch-suite`、`sbom-compliance-suite`、`gitops-k8s-suite`） | WASM 僅讀區段檔頭不執行位元碼 |
| `cross_file_logical_families` | PBR 通道、`@1x/@2x/@3x`、元件共置、影片＋字幕、PCB、多語系組 | 透過 `pack@2` `[[families]]` 與既有素材組統一聯動 | `panel`/`workbench`/`file_action`/`check` | 整組同步選取、搬移與健檢 |

### 8.2 進階 4 類多格式倉庫擴展（總計 14 類真實服務目標倉庫）

在原有 10 類倉庫基礎上，新增 4 類高頻實戰多格式倉庫與對應 `pack@2`（`packs/dbt-sql.toml`、`packs/gitops-k8s.toml`、`packs/oss-sdk-compliance.toml`）、外掛藍圖與跨外掛流水線：

- **`11_hybrid_fullstack_game`（複合遊戲＋網頁原型＋任務多堆疊倉）**：實測 4 份資料包（`godot`、`web-public`、`omp-tasks`、`frontend-design-system`）同時並存零衝突，解析 `.tscn`、`.gdshader`、`.ktx2`、PBR `[[families]]` 與 `@/*` 路徑別名，由 `godot-workbench` 與 `web-stage-workbench` 協同支援。
- **`12_data_engineering_dbt_sql`（資料工程 dbt＋SQL＋SQLite＋權重檔頭倉）**：以 `dbt-sql-workbench` 解析 `{{ ref() }}` SQL DAG、`.sqlite` 唯讀表預覽、`.safetensors` 只讀檔頭與 `.typ` 文件，並透過 `pipe_dbt_sql_weights_test` 接力 `notebook-data-workbench` 完成表格式預覽與測試修補。
- **`13_devops_gitops_k8s`（GitOps Kubernetes＋Kustomize＋憑證＋拓撲圖倉）**：以 `gitops-k8s-suite` 解析 Kustomize 疊加參照、公開 X.509 `.crt` 效期與 `.drawio` 拓撲圖，並透過 `pipe_gitops_k8s_cert_pin` 結合 `sarif-hygiene-bridge` 鎖定不可變容器映像摘要。
- **`14_security_compliance_oss_sdk`（開源 SDK＋SBOM＋WASM＋Fluent 多語系倉）**：以 `sbom-compliance-suite` 檢查 CycloneDX 授權、`dist/*.wasm` 檔頭與 Fluent `.ftl` 家族對齊，並透過 `pipe_oss_sbom_l10n_audit` 結合 `workspace-arch-suite` 守住套件邊界與合規。

### 8.3 可編譯契約、磁碟交易驗證與雙語言實跑參考外掛

- **實際通過 `tsc --noEmit` 的型別契約**：`docs/architecture/contracts/extensions-v2.ts` 直接匯入並擴展 [contract/api.ts](file:///mnt/data/Projects/repogarph/contract/api.ts)，與 `docs/architecture/crate-architecture.json` 共同確保 15 個跨 Crate 模組零循環、`repograph-core` 零 HTTP/UI 相依。
- **磁碟級 `TxEngine` 與執行期語意驗證**：`docs/architecture/tx-engine-spec.json` 與 `docs/architecture/runtime-semantics.json` 經真實磁碟當機回滾、外部並發修改中止、跨重啟復原、CoW `notify_files_changed` 增量同步、斷路器與 `git_blob` 跨提交虛擬快照驗證。
- **零 SDK 鎖定雙語言實跑參考外掛**：`ref-inspector-py`（Python）與 `ref-action-node`（Node.js）已實際透過標準輸入輸出 NDJSON 子行程通過握手協商、`git_blob` 檢視、路徑穿越與畸形 JSON 模糊測試，並直接把暫存修補交由 `TxEngine` 完成真實磁碟提交與逐位元組復原。
