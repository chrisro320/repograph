# RepoGraph P0–P3 工程實作與模組邊界指南

> 本指南為 [repograph-platform-architecture.md](file:///mnt/data/Projects/repogarph/docs/repograph-platform-architecture.md) 的實作配套藍圖，將架構規格直接落到 Crate 依賴邊界、TypeScript 契約擴充、磁碟交易狀態機、執行期仲裁與多語言參考外掛驗收。

---

## 一、零循環 Crate 與模組依賴邊界（`docs/architecture/crate-architecture.json`）

嚴格遵守四層單向依賴，**`repograph-core` 絕對禁止引入 `axum`、`hyper`、`react` 或任何引擎／框架特例**：

```mermaid
flowchart TB
  CoreKF["core.kinds_facets\ncrates/repograph-core/src/kinds.rs"]
  CorePacks["core.config_packs\ncrates/repograph-core/src/config/packs.rs"]
  CoreScan["core.scan_content\ncrates/repograph-core/src/scan/content.rs"]
  CoreRefs["core.refs_graph\ncrates/repograph-core/src/refs/resolve.rs"]
  CoreCache["core.derived_cache\ncrates/repograph-core/src/thumbs/cache.rs"]
  CoreBlob["core.git_blobs\ncrates/repograph-core/src/git/blob.rs"]
  CoreTx["core.tx_engine\ncrates/repograph-core/src/cleanup/transaction.rs"]
  CoreReg["core.plugins_registry\ncrates/repograph-core/src/plugins/manifest.rs"]

  SrvSbx["server.plugins_sandbox\ncrates/repograph-server/src/plugins/network.rs"]
  SrvSup["server.plugins_supervisor\ncrates/repograph-server/src/plugins/process.rs"]
  SrvWb["server.workbench_manager\ncrates/repograph-server/src/plugins/mod.rs"]
  SrvHttp["server.http_routes\ncrates/repograph-server/src/routes/plugins.rs"]

  Cli["cli.agent_commands\ncrates/repograph/src/cli.rs"]
  WebC["web.contract_client\ncontract/api.ts"]
  WebUI["web.host_surfaces\nweb/src/app/registry.tsx"]

  CorePacks --> CoreKF
  CoreScan --> CoreKF
  CoreScan --> CorePacks
  CoreRefs --> CoreScan
  CoreCache --> CoreScan
  CoreBlob --> CoreCache
  CoreTx --> CoreScan
  CoreTx --> CoreRefs
  CoreReg --> CoreCache

  SrvSbx --> CoreReg
  SrvSup --> CoreReg
  SrvSup --> CoreBlob
  SrvSup --> SrvSbx
  SrvWb --> SrvSup
  SrvWb --> CoreTx
  SrvHttp --> SrvWb
  SrvHttp --> CoreRefs
  Cli --> SrvSup
  Cli --> CoreTx
  WebUI --> WebC
```

---

## 二、與 `contract/api.ts` 嚴格對齊的 TypeScript 契約擴充

- 新契約定義位於 `docs/architecture/contracts/extensions-v2.ts`，直接匯入既有 [api.ts](file:///mnt/data/Projects/repogarph/contract/api.ts) 的 `FileKind`、`JobState`、`Meta`、`PackInfo` 並通過嚴格模式 `tsc --noEmit` 編譯驗證。
- 所有新增介面沿用 `snake_case`、UTC ISO-8601 時間與 `null` 缺值語意，透過 `GET /api/extensions/summary` 惰性供應工作臺導覽與啟用統計，確保 `GET /api/meta` 維持零延遲且完全向下相容。
- Agent CLI 採用確定性退出碼表：`0`（成功）、`2`（參數或 Schema 錯誤）、`3`（唯讀或未授權）、`4`（`TxEngine` 前像或復原衝突）、`5`（外掛崩潰、超時或回應異常）、`6`（`check@1` 診斷超出嚴重度門檻）。

---

## 三、`TxEngine` WAL 磁碟交易狀態機（`docs/architecture/tx-engine-spec.json`）

狀態遷移：`pending` → `applied` → `restored`（整批復原）或 `aborted`（啟動崩潰回滾）。

1. **寫入前驗證**：取得 `.repograph/tx.lock` 排他鎖，拒絕任何 `..`、絕對路徑、反斜線與 symlink 目標；逐檔比對磁碟實際 SHA-256 等於 `expected_from_sha`，任一筆外部衝突立即中止整批。
2. **備份與日誌**：寫入 `.repograph/tx/<batch_id>/journal.json`（狀態 `pending`）前，先把所有原檔與配對附屬檔完整備份至 `backup/`。
3. **原子替換與當機回復**：每筆操作以同檔案系統暫存檔原子 `rename` 替換；若中途當機重啟，啟動掃描看到 `pending` 即逆序還原所有原檔與附屬檔並刪除新建殘檔。
4. **跨重啟整批復原**：`undo(batch_id)` 先驗證所有目標檔現況 SHA-256 等於 `to_sha`（外部已再編輯則保護新版並拒絕覆蓋），再逆序原子還原。

---

## 四、執行期仲裁、CoW 增量同步與 `git_blob` 跨提交比對（`docs/architecture/runtime-semantics.json`）

- **`git_blob` 虛擬來源**：由 [blob.rs](file:///mnt/data/Projects/repogarph/crates/repograph-core/src/git/blob.rs) 將歷史提交內容物化至倉外唯讀快照並納入快取鍵，使 `previewer`、`extractor`、`panel`、`workbench` 與 `check` 免改程式碼就能對任意兩個 commit 的 PDF、PCB、3D 模型、字型或場景進行差異檢視。
- **CoW 增量同步（`notify_files_changed`）**：隔離工作區依序嘗試 `fs_reflink_cow` → `hardlink_tree_with_writable_overlay` → `incremental_copy`，並由 [watcher.rs](file:///mnt/data/Projects/repogarph/crates/repograph-server/src/state/watcher.rs) 推送 `added`/`modified`/`deleted` 增量通知。
- **多外掛仲裁與斷路器**：資料包依 `builtin → use 順序 → 專案設定` 疊加且最長前綴勝出；多 `extractor` 以 `facets.<plugin_id>.*` 與 `origin` 標籤加法隔離，停用即撤回；多 `previewer` 採釘選＋抽屜切換＋崩潰自動遞補；連續崩潰達 3 次自動熔斷 60 秒並可手動重設。
- **Agent CLI 與本機 MCP 橋接**：可選的本機 stdio MCP 介面與 Agent CLI 共用同一套權限、唯讀與強制乾跑（`--dry-run`）閘門。

---

## 五、雙語言可執行參考外掛與一致性驗收範本

為了證明「零 SDK 鎖定、1 小時完成標準外掛」，規格庫內建兩支零外部相依、已通過真實子行程 NDJSON 雙向測試的參考實作：

1. **`ref-inspector-py`**（`docs/architecture/reference-plugins/ref-inspector-py/worker.py` ＋ `docs/architecture/reference-plugins/ref-inspector-py/plugin.toml`）：
   - 純 Python 標準庫實作 `extractor@1`＋`check@1`，示範握手能力協商（忽略未知選填能力、拒絕未知必要能力）、`git_blob` 虛擬快照解析、路徑穿越與畸形 JSON 防護、以及 EOF 優雅結束（退出碼 0）。
2. **`ref-action-node`**（`docs/architecture/reference-plugins/ref-action-node/worker.mjs` ＋ `docs/architecture/reference-plugins/ref-action-node/plugin.toml`）：
   - 純 Node.js 標準庫實作 `file_action@1`，嚴格把修改結果寫入 `stage_dir` 並交由核心 `TxEngine` 執行真實磁碟提交與逐位元組跨重啟復原，全程不對真實倉庫目錄開寫入權限。
