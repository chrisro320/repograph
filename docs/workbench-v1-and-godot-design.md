# RepoGraph `workbench@1` 核心擴充契約與 `godot-workbench` 獨立外掛設計方案

> 設計原則：遵循 Pi / OMP Harness 分層——**主幹只做通用、安全、可複用的核心原語，絕不出現任何引擎或專案名詞；Godot 能力全部封裝為可獨立安裝、逐專案授權的外掛**，並以獨立全功能工作臺呈現，與資產畫廊徹底解耦。

> **目前狀態**：P0（通用主幹、`TxEngine`、`pack@2`）與 P1（唯讀與安全變更擴充點）已落地；本文件對應的 `workbench@1` 與 `godot-workbench` 排定於 **P2**（見 `docs/architecture/roadmap.json`），前端 `web/src/features/workbench/` 尚未動工。第六節三項決策皆已拍板並收錄於 [DECISIONS.md](file:///mnt/data/Projects/repogarph/DECISIONS.md)。
>
> 總覽延伸：本文件聚焦 `workbench@1` 與首發 `godot-workbench` 的互動細節；跨 10 類真實代碼倉庫的通用主幹 8 大原語、8 個正交擴充點、相容與安全策略及完整外掛生態規劃見 [repograph-platform-architecture.md](file:///mnt/data/Projects/repogarph/docs/repograph-platform-architecture.md)。

---

## 一、核心問題與架構翻轉

前一次嘗試（[12-05-scene-swap-preview/TASK.md](file:///mnt/data/Projects/repogarph/.tasks/archive/12-05-scene-swap-preview/TASK.md)）暴露出三個結構性問題：

1. **心智模型顛倒與畫廊耦合**：實際需求是「盯著遊戲畫面覺得某個頭像或介面醜，想直接點它、秒換候選圖看整體搭配」，而不是「逛畫廊時猜這張圖被哪個場景用到」。把預覽入口塞進畫廊迫使主幹在點每張圖時查詢外掛，污染了畫廊的單純性。
2. **短命子程序導致 5 秒延遲**：舊版每次試換都重新跑 `godot --headless --import` 並重啟整個場景（重載 10 MB 地形網格與 4.6 MB 配置資料），每試一張約 5 秒，無法流暢連續比較。
3. **缺少通用工作臺底座**：[manifest.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/manifest.rs) 雖宣告了 5 個擴充點，但 [process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs) 只實作了 `judge@1` 一次性子程序；前端 [registry.tsx](file:///mnt/data/Projects/repogarph/web/src/app/registry.tsx) 也全為編譯期靜態頁面。

**解法**：
- 主幹新增 **`workbench@1`** 通用擴充點（常駐外掛 Session ＋ 主幹渲染的通用舞台工作臺骨架 ＋ 批次原子寫回／復原交易引擎）。
- `godot-workbench` 成為第一個接上 `workbench@1` 的獨立外掛，啟動一次常駐 Godot 場景，以記憶體熱替換紋理達成 **<200ms 秒換**，支援畫面上直接點選槽位與多槽位成套試搭。

```mermaid
flowchart LR
  subgraph Core["RepoGraph 主幹（零引擎名詞）"]
    UI["通用工作臺骨架\nWeb Workbench Host"]
    Assets["既有資產庫 / 分類樹 /\n素材組 / 縮圖快取"]
    SessionMgr["WorkbenchManager\n常駐行程與 Lease 管控"]
    Tx["SafeSwapBatch\n指紋驗證 / 備份 / 原子寫回 / 復原"]
    UI --> Assets
    UI <--> SessionMgr
    UI --> Tx
  end

  subgraph Sandbox["Bubblewrap 隔離（無專案寫權、無外網）"]
    Plugin["godot-workbench 外掛\nNode NDJSON Worker"]
    Xvfb["私有 Xvfb"]
    Godot["常駐 Godot 4.7 場景\n+ 注入式 bridge.gd"]
    Copy["核心托管隔離副本\n+ 唯讀候選暫存區"]
    Plugin <--> Godot
    Godot --- Xvfb
    Godot --- Copy
  end

  SessionMgr <== "NDJSON over stdio" ==> Plugin
  Tx -- "僅使用者按「套用」時原子寫入" --> RealRepo["真實專案目錄"]
```

---

## 二、主幹核心契約：`workbench@1`（完全通用）

### 2.1 `plugin.toml` 擴充宣告

在既有 [manifest.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/plugins/manifest.rs) 基礎上擴充：
- `Point` 新增 `Workbench`（`point = "workbench", version = 1`）。
- `PermissionKind` 新增 `Exec`（宣告需呼叫的本機執行檔名稱，如 `godot`、`Xvfb`，**絕不可填任意路徑或命令參數**，由主幹於專案外安全路徑解析並唯讀掛載進沙箱）與 `Gpu`（宣告是否需唯讀綁定 `/dev/dri` 進行硬體渲染）。
- 新增選填區段 `[workbench]`，**所有使用者可見名稱與文案一律由外掛宣告**，主幹不寫死：

```toml
id = "godot-workbench"
name = "Godot 場景工作臺"
description = "在背景開啟專案場景，直接點選畫面上的介面與材質槽位，快速試換全倉候選素材。"
author = "Repograph Extensions"
version = "0.1.0"
api_version = 1
program = "bin/worker.mjs"
timeout_ms = 20000

[[extensions]]
point = "workbench"
version = 1

[[permissions]]
kind = "read"
target = "project_copy"
purpose = "讀取專案隔離副本與所選候選素材以渲染即時畫面"

[[permissions]]
kind = "exec"
target = "godot"
purpose = "於背景隔離視窗啟動專案場景進行即時渲染"

[[permissions]]
kind = "exec"
target = "Xvfb"
purpose = "建立背景虛擬顯示器承載引擎畫面，不干擾桌面"

[[permissions]]
kind = "gpu"
target = "dri"
purpose = "使用本機顯示卡加速場景渲染"

[workbench]
nav_label = "Godot 工作臺"
nav_icon = "gamepad"
view_noun = "場景"
slot_noun = "槽位"
empty_hint = "這個專案裡沒有找到可預覽的場景。"
accepts_kinds = ["image", "model", "data"]
capabilities = ["stage_slots", "multi_swap", "hot_frame", "stage_controls"]
idle_timeout_sec = 300
```

> 安全限制：`nav_icon` 僅允許主幹內建的封閉白名單（`gamepad`、`layers`、`scissors`、`cube`、`monitor`、`wand`）；權限或 `[workbench]` 欄位變更時沿用既有 `needs_consent` 機制，強制重新授權。

### 2.2 沙箱與行程治理（延伸 [process.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/process.rs) 與 [mod.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/plugins/mod.rs)）

| 項目 | 規格 |
|---|---|
| 隔離模型 | Linux `bubblewrap`：`--die-with-parent --new-session --unshare-all --cap-drop ALL`。未宣告 `network` 權限時維持 `--unshare-net`（完全無外網；沙箱內透過 Unix Domain Socket 或 stdin/stdout 通訊）。 |
| 檔案系統邊界 | **真實專案目錄絕不掛載進沙箱**。主幹於使用者快取目錄建立專案隔離副本（增量同步變更檔，保留引擎匯入快取），將副本掛為 `/workspace`，將使用者點選試換的候選快照以唯讀掛載至 `/candidates/<id>.<ext>`，畫面輸出掛為 `/frames`。 |
| 本機執行檔與顯示 | 僅掛載 manifest 宣告的 `exec` 工具（由主幹自專案外路徑解析）與必要系統函式庫；宣告 `gpu` 時唯讀綁定 `/dev/dri`。不暴露使用者 `$HOME`、金鑰與 Git 憑證。 |
| 生命週期 | **按需啟動**（進入工作臺分頁才啟動，不在開 App 時預跑）。每個 `(project, plugin_id)` 最多 1 個常駐 Session；離開分頁逾 `idle_timeout_sec` 自動收尾；外掛停用、更新、切換專案、關閉伺服器時由既有 `Lease` + `CancellationToken` 立即終止整個行程群組（不留孤兒引擎或 Xvfb）。 |

### 2.3 常駐外掛通訊協議（NDJSON over stdio）

主幹與外掛間採用單行 JSON 請求／回應（每筆附單調遞增 `id`；晚到或已被新操作取代的回應由主幹直接丟棄）：

1. **`probe`**（快速檢查與清單探索，不啟動重型引擎）
   - 輸入：`{ "id": 1, "method": "probe", "params": { "workspace": "/workspace" } }`
   - 輸出：`{ "id": 1, "ok": true, "result": { "ready": true, "runtime_info": "Godot 4.7", "missing": [], "views": [{ "id": "bledsian-godot/wc3/wc3_view.tscn", "label": "wc3_view（主場景）", "group": "wc3", "default": true }] } }`
   - 缺執行檔時回傳 `ready: false` 與可執行的繁中修復指引，工作臺畫面直接引導補齊，不報生硬錯誤。

2. **`open_view`**（啟動／切換場景並萃取所有可換槽位與畫面）
   - 輸入：`{ "id": 2, "method": "open_view", "params": { "view_id": "...", "viewport": { "width": 1280, "height": 720 } } }`
   - 輸出：
     ```json
     {
       "id": 2,
       "ok": true,
       "result": {
         "frame": { "file": "f_0001.jpg", "width": 1280, "height": 720, "mime": "image/jpeg" },
         "controls": [
           { "id": "hud_only", "label": "畫面", "kind": "select", "value": "full", "options": [
             { "value": "full", "label": "完整場景" },
             { "value": "hud", "label": "只看介面" }
           ]},
           { "id": "light", "label": "光照", "kind": "select", "value": "default", "options": [
             { "value": "default", "label": "預設" },
             { "value": "dim", "label": "暗光檢視" }
           ]}
         ],
         "slots": [
           {
             "id": "bledsian-godot/assets/ui/portraits/hero-roland.png",
             "label": "英雄頭像",
             "group": "HUD / 角色狀態",
             "target_path": "bledsian-godot/assets/ui/portraits/hero-roland.png",
             "kind": "image",
             "swap_mode": "instant",
             "instances": 1,
             "natural_size": [256, 256],
             "rects": [{ "x": 0.0086, "y": 0.783, "w": 0.097, "h": 0.172 }],
             "hints": { "same_dir": "bledsian-godot/assets/ui/portraits", "aspect": 1.0 }
           }
         ]
       }
     }
     ```

3. **`set_overrides`**（熱替換單一或多個槽位；`candidate` 為 `null` 表示該槽還原為原版）
   - 輸入：`{ "id": 3, "method": "set_overrides", "params": { "changes": [{ "slot_id": "...", "candidate": "/candidates/c_09.png" }] } }`
   - 輸出：`{ "id": 3, "ok": true, "result": { "frame": { "file": "f_0002.jpg", "width": 1280, "height": 720, "mime": "image/jpeg" }, "latency_ms": 64, "warnings": [{ "slot_id": "...", "code": "size_mismatch", "message": "候選為 1024×1024，原圖為 256×256" }] } }`
   - 若候選檔損壞或格式不支援：回傳 `ok: false, error: { code: "invalid_candidate", message: "引擎無法讀取這份圖片，畫面已保留上一版" }`，**外掛不得變更現有活畫面**。

4. **`set_control`**（切換舞台控制項，如光照、鏡頭預設、純介面視角）
   - 輸入：`{ "id": 4, "method": "set_control", "params": { "control_id": "light", "value": "dim" } }`
   - 輸出：更新後的 `frame`（與若版面改變時更新的 `slots` 座標）。

5. **`reset_all`** / **`close`**
   - `reset_all` 一次清除所有記憶體覆蓋並回傳原版畫面；`close` 優雅結束引擎。

### 2.4 主幹批次安全寫回與復原引擎（沿用並升級 `swaps.rs`）

直接承襲 `scene-swap-preview` 分支已驗證過的 [swaps.rs](file:///home/chris/checkouts/scene-swap-preview/crates/repograph-core/src/preview/swaps.rs) 安全機制，並由「單檔替換」升級為**通用的多檔原子批次替換（`SwapBatch`）**：

- **凍結原版與候選快照**：每個待套用槽位記錄 `(target_path, candidate_path, from_sha, to_sha, snapshot_file)`。
- **全有或全無（All-or-Nothing）衝突檢查**：寫入前鎖定交易目錄，逐一驗證所有 `target_path` 磁碟現況 SHA-256 皆等於 `from_sha`；只要有一筆在外部被修改，整批中止並明確指出衝突檔案。
- **備份與原子替換**：先將所有原檔備份進批次復原目錄、再逐檔以暫存檔原子 `rename` 替換；保留並核對 sidecars（如 `.import`、`.uid`）不誤刪；可選寫入清冊 `derived_from` 血緣註記。
- **跨重啟整批復原**：復原時同樣先檢查所有目標檔是否等於 `to_sha`（未被後續修改），一次還原整批，並同步觸發常駐外掛重載或還原原版畫面。
- **唯讀模式保障**：唯讀模式（`--read-only`）下允許完整試換、比較與點選，但 API 層直接封鎖 `apply` 與 `undo`，介面顯示唯讀說明。

### 2.5 HTTP API（完全通用，不帶引擎名稱）

| Method & Path | 用途 |
|---|---|
| `GET /api/workbenches` | 列出本專案已啟用的 `workbench@1` 外掛及基本宣告（供導覽列動態註冊分頁） |
| `GET /api/workbenches/{id}/probe` | 探索可用檢視（場景）與本機環境就緒狀態 |
| `POST /api/workbenches/{id}/session/open` | 開啟或切換檢視，回傳初始原版畫面、槽位清單與控制項 |
| `POST /api/workbenches/{id}/session/override` | 設定或清除單筆／多筆槽位覆蓋（由主幹先將候選快照掛入 `/candidates`） |
| `POST /api/workbenches/{id}/session/control` | 更新舞台控制項並取得新畫面 |
| `POST /api/workbenches/{id}/session/reset` | 全部還原為原版畫面 |
| `DELETE /api/workbenches/{id}/session` | 主動關閉常駐工作階段 |
| `GET /api/workbenches/{id}/frames/{frame}` | 讀取暫存畫面（支援原版定格與目前試換畫面） |
| `POST /api/workbenches/{id}/apply` | 將勾選的試換清單送入核心 `SwapBatch` 原子寫回 |
| `GET /api/workbenches/{id}/batches` | 查詢已套用批次與可復原狀態 |
| `POST /api/workbenches/{id}/batches/{batch_id}/undo` | 整批復原上一次套用 |

### 2.6 前端通用工作臺骨架（`web/src/features/workbench/`）

- **導覽與零耦合**：頂部／工具導覽依 `GET /api/workbenches` 動態呈現每個已啟用工作臺分頁（路由 `#/workbench/:id`）。**資產畫廊完全不向工作臺發查詢**；最多僅於既有通用操作選單依 `accepts_kinds` 提供輕量的「在『XXX』中試用」跳轉入口。
- **三欄建築圖鑑版面**（雙主題、可拖曳調寬並記住寬度、全站共用彈簧與滑動膠囊動效、零閃爍）：
  1. **頂部工具列**：檢視選擇器（如 `wc3_view`）、外掛宣告的舞台控制項（以 `SlidingSelection` 渲染）、對比模式（`試換` / `原版` / `捲簾` / `並排`，複用既有 `ImageComparison`）、「顯示全部可換框」開關、Session 狀態與延遲徽章（如 `就緒 · 65ms`）。
  2. **左欄（可收合）— 槽位樹**：依 `group` 分組列出所有可替換槽位，顯示目前縮圖、實例數（如 `×6` 代表 6 個技能框共用同一張圖）與已修改暖色圓點；點擊後舞台自動聚焦框選該槽位。
  3. **中央舞台**：固定長寬比呈現即時畫面，**直接疊加前端透明互動熱區（依 `slots[].rects`）**——游標移到遊戲畫面上的英雄頭像、血條或技能圖時，**0ms 即時浮出外框與名稱提示，點一下就選中該槽位**！切換候選圖時嚴格保留上一張有效畫面，不閃黑、不閃讀取框（僅超過 250ms 才在角落顯示輕量進度點）。
  4. **右欄 — 核心資產挑選器（100% 複用 RepoGraph 畫廊能力）**：
     - 兩個預設視角：**「推薦候選」**（依目前槽位在清冊所屬類別、同素材組、同資料夾、或長寬比相近自動排序）與 **「全倉瀏覽」**（直接使用 RepoGraph 的類別樹、搜尋欄與素材組展開，連 `art-lab/`、`docs/art/` 的未歸類圖都能點了即看！）。
     - **鍵盤連拍體驗**：選中槽位後在右欄按 `↑` / `↓` 或 `←` / `→` 就能以 <150ms 延遲連續把十幾張頭像或圖示直接套在活生生的遊戲畫面裡看效果；按 `Space` 瞬間按住對比原版、放開回試換版。
  5. **底部浮動套用列**（有試換項目時以 `usePresenceMotion` 彈出）：列出目前修改中的槽位籌碼（可個別取消或勾選）、`全部還原`、以及主按鈕 **`套用到專案（N 項）`**；套用完成彈出標準 `UndoBar` 支援 `Ctrl+Z` 整批復原。

---

## 三、`godot-workbench` 獨立外掛規格（針對 `rogue-rpg` 極速優化）

### 3.1 核心突破：從 5,000ms 重啟 → <200ms 執行中記憶體熱換

對照 [wc3_view.tscn](file:///mnt/data/Projects/repograph-preview-samples/rogue-copy/bledsian-godot/wc3/wc3_view.tscn) 與舊版 [preview-engine.mjs](file:///home/chris/checkouts/scene-swap-preview/runners/godot-preview/preview-engine.mjs)：
- **冷啟動（進工作臺或切場景時只跑一次）**：
  1. 沿用舊版 `prepareConfig()` 在隔離副本的 `project.godot` 移除編輯器與 `godot_mcp` autoload（避免與使用者正開著的 Godot MCP 衝突），改注入輕量 `bridge.gd`。
  2. 只在首次或副本匯入快取過期時跑一次 `--headless --import`；接著於私有 `Xvfb` 啟動**常駐** `godot 4.7` 載入目標場景。
  3. 場景進入穩態後（首 3 幀渲染完畢），擷取凍結原版畫面並回傳所有槽位。
- **執行期場景樹掃描（`bridge.gd` Introspection）**：
  - 遞迴巡覽 `get_tree().current_scene`，不只看 `.tscn` 靜態宣告，連腳本在 `_ready()` 動態載入的紋理也能掃到。
  - 支援的綁定目標（涵蓋 `rogue-rpg` HUD、2D 介面與 3D 建築／物件）：
    - `TextureRect.texture`、`TextureButton.texture_normal / hover / pressed / disabled`
    - `NinePatchRect.texture`、`TextureProgressBar.texture_under / progress / over`
    - `Panel` / `Button` 的 `StyleBoxTexture.texture`
    - `Sprite2D.texture`、`Sprite3D.texture`
    - `MeshInstance3D` 的 `StandardMaterial3D.albedo_texture`（如 `OakfordWindmill` 等 3D 建築貼圖）
  - **按 `res://` 目標檔歸組**：像 [wc3_view.tscn](file:///mnt/data/Projects/repograph-preview-samples/rogue-copy/bledsian-godot/wc3/wc3_view.tscn) 裡 6 個技能按鈕共用 `button-frame.png`，會合併成同一個槽位、帶出 6 個 `rects`，換一張圖 6 個技能框同步更新，完全符合覆寫檔案後的真實結果。
  - **精準畫面座標計算**：針對 `project.godot` 啟用的 `canvas_items` 縮放模式，對每個 `Control` 透過 `get_global_transform_with_canvas()` 映射至實際視口正規化座標 `[0..1]`（含 `CanvasLayer` 與裁切遮罩外框如 `PortraitMask`），確保畫面上點擊精準對齊。
- **記憶體熱替換（`swap_mode: "instant"`）**：
  1. 收到 `set_overrides` 後，透過外掛內部本機 socket 將指令送進活著的 `bridge.gd`（不重開 Godot、不跑 `--import`、不重載地形 `mesh.bin`）。
  2. `bridge.gd` 用 `Image.new().load(candidate_path)`（SVG 走 `load_svg_from_buffer`）在記憶體解碼並建立 `ImageTexture.create_from_image(img)`；內建小型 LRU 快取（例如最近 32 張），**在候選 A ↔ B ↔ C ↔ 原版間來回切換甚至零磁碟讀取（<40ms）**。
  3. 首次覆蓋某槽位時先保留原始 `Texture2D` 物件參考，還原時直接掛回原參考。
  4. 覆蓋完成後等待下 1 幀 `RenderingServer.frame_post_draw`，擷取視口影像寫出 JPEG（品質 88，1280×720 約 15–25ms）並回報 `latency_ms`。
  5. **降級相容**：若遇到非貼圖資源（如替換整個 `.glb` 模型或 `wc3/30-minutes/manifest.json` 地形資料），槽位標為 `swap_mode: "reload"`，改走同常駐 `Xvfb` 下的 `get_tree().reload_current_scene()`（免重開 Xvfb），仍比舊版快且介面明確標示「需重載場景」。

### 3.2 `rogue-rpg` 實戰情境走查

1. 使用者在 RepoGraph 打開 `rogue-rpg`（或在 `rogue-copy` 驗證），於「設定 → 外掛」安裝並啟用 `godot-workbench`。
2. 頂部工具列出現「Godot 工作臺」，點入後自動選中主場景 `wc3_view.tscn`（約 4–6 秒冷啟動一次，之後常駐）。
3. 看到遊戲畫面左下角英雄頭像不好看 → **直接滑鼠點遊戲畫面裡的英雄頭像**，左欄高亮「英雄頭像（`hero-roland.png`）」，右欄自動列出專案裡所有「立繪／頭像」與 `docs/art/review-batch/portraits/` 候選圖。
4. 按鍵盤 `↓` 連看 8 張候選頭像，每按一下 **~80ms** 遊戲裡頭像即刻換上；按住 `Space` 瞬間對比原版。
5. 接著直接點畫面上的「血條框」和「聖火斬圖示」，順手再試兩張來自 `docs/art/ui-kit/c-kit/` 的新圖，一起看整條 HUD 在真實地圖與光照下的協調度；切「暗光檢視」確認夜晚可讀性。
6. 滿意後點底部 **`套用到專案（3 項）`** → 核心驗證指紋、備份原檔、一次原子寫入 3 個目標檔 → 若反悔按 `Ctrl+Z` 三個檔一起逐位元組還原。

---

## 四、未來可複用性驗證（為何 `workbench@1` 是 100x 底座）

同一套 `workbench@1` 核心完全不改一行主幹程式，就能直接承載後續 `rogue-rpg` 最需要的另外三個工作臺：

| 未來外掛 | `views` | `slots` | `controls` | 複用的核心能力 |
|---|---|---|---|---|
| **`godot-workbench`**（本次） | `.tscn` 場景清單 | HUD / 材質 / 2D / 3D 槽位 | 畫面模式、光照、縮放 | 畫廊挑圖、捲簾對比、批次原子寫回與復原 |
| **`web-proto-workbench`**（`prototype/` TS 原型） | 原型頁面／關卡 | UI／角色／建築貼圖槽位 | 波次狀態、解析度 | 同樣秒換 `prototype/public/` 並與 Godot 對照 |
| **`sheet-slicer-workbench`**（去背切圖工作臺） | `sheets/*.jpg` 素材表 | 偵測出的每個切割元件框 | 綠幕／洋紅幕、溢色強度、間距 | 畫布即時框選、標紅溢色檢查、切完批次寫入與血緣 |
| **`3d-inspect-workbench`**（3D 體檢工作臺） | `.glb` / `.blend` 清單 | 材質槽位／節點 | 等距 45° 視角、線框、比例格網 | 規格檢核、貼圖替換、匯出寫回 |

---

## 五、實作切片與驗收門檻

### 建議切工（主幹、外掛、前端三條可並行切片）

1. **切片 A — 核心契約與安全交易（`crates/repograph-core`）**
   - 擴充 `plugins/manifest.rs` 與 `plugins/mod.rs`（`Point::Workbench`、`PermissionKind::Exec / Gpu`、`[workbench]` 宣告、`Registry::resolve_point`）。
   - 自 `scene-swap-preview` 分支抽離並泛化隔離副本與 `SwapBatch` 多檔原子寫回／跨重啟復原／故障注入測試至通用模組（零 `godot`/`tscn` 字眼）。
   - 更新 `contract/API.md` 與 `contract/api.ts` 的 `Workbench*` 型別。

2. **切片 B — 常駐 Session 管理器與沙箱（`crates/repograph-server`）**
   - 建立通用 `WorkbenchManager`（常駐 NDJSON worker、請求序號防亂序、候選唯讀暫存掛載、閒置回收、與 `Lease` 聯動立即終止）。
   - 擴充 `plugins/process.rs` 支援 `Exec` 安全解析與 `Gpu` `/dev/dri` 綁定。
   - 新增 `/api/workbenches/*` 路由與唯讀模式保護、整合測試。

3. **切片 C — 前端通用工作臺宿主（`web/src/features/workbench/`）**
   - 依 `GET /api/workbenches` 動態掛載導覽與 `#/workbench/:id` 路由；**絕不改動畫廊去呼叫工作臺查詢**。
   - 實作三欄骨架：槽位樹、直接點選熱區＋對比舞台、複用資產庫的右欄挑選器＋鍵盤連拍、底部批次套用與 `UndoBar` 復原。
   - 新增前端 mock 與單元測試。

4. **切片 D — 獨立外掛 `godot-workbench`（置於主幹外獨立外掛目錄）**
   - 撰寫 `plugin.toml`、`bin/worker.mjs`（沿用舊版 `prepareConfig`、私有 `Xvfb`、行程回收）與全新常駐 `bridge.gd`（場景樹掃描、座標映射、記憶體 LRU `ImageTexture` 熱換、逐幀擷取、降級重載）。
   - 附自測腳本與計時基準（在 `swatch` 與 `rogue-copy` 兩個範例副本上實測）。

### 驗收門檻（全部可量化實測）

- **解耦門檻**：`rg -i 'godot|tscn' crates/*/src web/src` 必須為 **0 筆**；未安裝／未啟用外掛時，資產畫廊與專案結構零額外 API 呼叫。
- **速度門檻**：於 `rogue-copy` 的 `wc3_view.tscn` 實測連續 10 次熱換頭像／技能圖，**p95 ≤ 250ms**（目標 ~60–150ms），且已看過的候選回切 **≤ 80ms**；另實測紀錄首次冷啟動時間。
- **操作直覺門檻**：開啟工作臺後直接點擊畫面上的英雄頭像、血條或技能框即可切換目標；一次同時試換 ≥3 個槽位、切換原版／捲簾對比、整批套用，重開 RepoGraph 後仍可一鍵整批逐位元組還原。
- **安全與異常門檻**：損壞圖片試換失敗不污染活畫面、不影響其他槽位；外部改寫其中任一目標檔時整批套用拒絕並保護外部版本；唯讀模式可完整試換但禁止套用；停用外掛或關閉伺服器後無任何殘留 `godot` / `Xvfb` 子程序。
- **動態與視覺門檻**：全站暖紙／深石雙主題切換正常，換圖與開關面板經 60fps 錄影與 `media-viewer` 驗證無閃黑、無版面跳動、無殘影。

---

## 六、已拍板的設計決策（對齊 `DECISIONS.md`）

原三項待定設計已全部拍板並鎖定於 [DECISIONS.md](file:///mnt/data/Projects/repogarph/DECISIONS.md) 與 `docs/architecture/roadmap.json`：

1. **工作臺入口（採用選項 A）**：收納於頂部「工具」選單，專案僅啟用單一工作臺時直接顯示於頂欄（見 `DECISIONS.md#extensions.presentation`）。
2. **尺寸差異套用策略（採用選項 A）**：顯示黃色尺寸提醒徽章，套用時仍維持**逐位元組原樣覆寫**，縮放改由獨立 `file_action@1` 處理（見 `DECISIONS.md#extensions.transactions`）。
3. **沙箱與本機執行檔授權（採用選項 A）**：資料夾安裝版一律於 `bubblewrap` 執行（無外網、無真實專案寫權），於專案外解析 `exec` 並於設定頁支援覆寫與修復指引，不靜默裸跑（見 `DECISIONS.md#extensions.protocol`）。
