# DECISIONS

## 產品定位
- 決定：通用的倉庫視覺化控制台＋Agent 低噪音 CLI；倉庫根目錄 `repograph.toml` 可選，缺檔時自動推斷分區；V1 預設範本與體驗針對 `rogue-rpg` 打磨。
- 否決：只為 `rogue-rpg` 寫死的專用工具。理由：規範要能跨專案重用，但先用真實痛點校準。

## 技術載體
- 決定：單一 Rust 執行檔（Axum API＋CLI）內嵌 React + Vite 前端；`repograph serve <路徑>` 開本機服務與瀏覽器；Git 透過 `git` CLI 封裝；無外部資料庫。
- 否決：純 Tern 側欄（256 KiB / 2,000 節點畫布上限）、`libgit2`（C 依賴、worktree 相容性）。理由：零依賴部署、大倉效能與完整互動。

## 互動權限
- 決定：閱讀＋審閱＋整理——新增待生圖片、切換審核狀態、備註、AI 溯源、標記待清理／封存，寫回 catalog；檔案層面只允許「清理籃 → 回收區」這一種移動（見「清理與保護」）；`--read-only` 禁止一切寫入。
- 否決：在控制台內改碼、改名搬檔或做複雜 Git 操作。理由：控制台負責照亮、審閱與安全清理，結構重構交給本地 Agent。

## 非破壞性先行
- 決定：V1 開發與驗收期間不改動 `rogue-rpg` 原專案任何檔案；以外部 `--config` / `--catalog` 檢視，縮圖等快取放 `~/.cache/repograph/`；清理功能只在 rogue-rpg 的複本上真刪、真還原驗證，交件後由使用者決定何時用在原專案。
- 理由：先產出引用清單與健檢結果，確認工具可信後才讓它動檔案。

## 清理與保護
- 決定：兩段式清理——加入清理籃時逐項評估風險，執行時移入專案內回收區 `.repograph/trash/`（自帶忽略規則、不進 git、同磁碟瞬移、可一鍵還原），只有在回收區「永久清除」才真刪；執行前重驗內容指紋與引用，變了就跳過；Godot `.import`／`.uid` 附屬檔同進退；每次動作記入 `cleanup-log.jsonl`。清理籃是待辦清單，不是執行範圍：確認視窗逐項勾選，「安全」預設勾選、「需確認」須讀完說明後手動勾選，未勾選的留在籃內；加入清理籃不改審閱狀態。正式資產一律不能放進清理籃：被正式內容精確引用、審閱「通過」、Steam AI 申報、位於權威／正式素材／程式工程分區（canonical／production／code 角色，如 style-reference、ui-kit、prototype、bledsian-godot），需先在控制台解除原因；可清理的只在實驗、過程、封存、工具分區。
- 否決：直接刪除、系統垃圾桶、受保護資產輸入檔名即可刪。理由：`art-lab` 與 `.tasks` 不在 git，誤刪無法救回；正式資產誤刪會破壞遊戲與文件。

## 模組邊界
- 決定：Rust 拆成 Cargo workspace：`repograph-core`（設定、掃描、引用、健檢、清冊、Git、縮圖；不碰 HTTP／CLI）、`repograph-server`（路由與安全層）、`repograph`（CLI 執行檔），依賴只能往下；前端分 `app`／`routes`／`api`／`design`／`shared`／`features/*`，沒有人能匯入 `app`，功能之間只靠 `routes` 網址導覽與 `shared` 元件，只有 `api` 知道端點，由 lint 涵蓋所有匯入形式強制。細則見 `contract/API.md` 的 Module boundaries。
- 否決：單一 crate 靠慣例分模組、前端全域樣式與視圖互相 import。理由：使用者要求低耦合以利長期維護，邊界交給編譯器與 lint 守，而不是靠人記得。

## 資料契約
- 決定：`repograph.toml`（project / zones / assets / references）定義規範；`.repograph/catalog.json` 記錄待生需求與既有資產的狀態、備註、溯源（含 Steam AI 申報欄位），以 repo 相對路徑為 key，可 git diff。
- 理由：人與 Agent 讀同一份結構化來源，避免兩套清冊。

## 引用與孤兒判定
- 決定：資料夾指向（via_dir）與過程檔（`.tasks`、`dist` 等 ephemeral 來源）的引用一律列出供重構追蹤，但只有「非過程檔來源的精確引用」才算資產被使用；孤兒另標是否僅被資料夾或過程檔提到。
- 否決：任何引用都算使用。理由：rogue-rpg 實測中一句提到 `prototype/` 的任務筆記就會讓整個子樹看起來都有人用，孤兒清單失去意義。

## 視覺風格
- 決定：編輯部／工作室圖錄感（Editorial / Studio Workbench），暖紙與深石雙主題、高留白、圖錄級縮圖格線；介面文案以繁體中文為主。
- 否決：制式後台表格、霓虹科技風。
- 流程：前端設計依 oil-ui skill（`~/.omp/agent/skills/oil-ui`）——先定方向、真實截圖自查、無製作歷史的子代理獨立評審。理由：把審美要求落成可檢查的步驟。
