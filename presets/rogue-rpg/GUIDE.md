# 《血蝕症》分類指引

分類回答「這個檔案是什麼、拿來做什麼」，不是「放在哪裡、能不能直接用」。分區、任務歸屬、素材審閱與文件成熟度各自獨立。分類工單只提交建議與證據，不改原檔、不把建議視同使用者確認。這一輪先處理正式與實驗分區的圖片和 3D 模型。

領取 `classify pending --json` 工單時，保留每筆的 `path` 和 `sha256`；用 `classify submit` 交回判斷時原樣附上，不要重新計算指紋。如果回應的 `requeued` 列出路徑，只重新領取並閱讀這些檔案，再作判斷；其他已寫入的建議不用重送。舊工單沒有 `sha256`，必須重新領取。

## 素材：先辨用途，再辨主體

看檔名與同層檔名，再看說明、提示詞或引用處，確認它是實際遊戲素材、製作參考、還是審圖對照。一個檔案只選一個主類別；能確定子類就選子類，同一張圖跨數個子類才留在共同父類。不要按 PNG／GLB、製作工具、是否 AI 或目前審閱狀態另開分支。

末端類別估計超過 60 件時，按可說明的實際用途再拆，不按等級、檔名或格式湊數；有子類的父節點可以超過 60，必要時仍能選父類。

| 主類別 | 判定方式 |
| --- | --- |
| **建築** `building` | 關卡中的固定結構或工事。**一般民宅** `home` 以人居為主，**塔樓** `tower` 只收玩家可建造的防禦塔，**功能建築** `functional` 按營運、工事與地標用途細分；**敵方建築** `enemy` 需有供敵方使用的證據，優先於外形。 |
| **圖示** `icon` | 重點在小尺寸辨識語意。`building` 是建造選單的建物圖，`equipment` 是裝備、消耗品、技能書或聖物圖，`skill` 是招式或惡化網能力，`status` 是增益、異常、詛咒或運作狀態，`resource` 是資源與人口，`command` 是操作指令，`marker` 是位置、方向或警示。 |
| **材質貼圖** `texture` | 供模型、地表材質取樣的表面圖、材質通道或貼花；只看起來有木紋不算。 |
| **道具** `props` | 場景中可分離的獨立小物。可開、可用、可放置觸發或可成為背包裝備的物件是**互動道具** `interactive`；只有佈景或靜態碰撞作用的是**非互動道具** `passive`。 |
| **角色** `character` | `hero` 是召喚英雄，`architect` 是玩家操縱的建築師，`npc` 是劇情人物或服務角色，`allied-unit` 是泛用兵種或農民等友軍。頭像和模型的類別相同，不把放在 HUD 的立繪當作介面框。 |
| **怪物** `monster` | `humanoid`／`non-humanoid` 按輪廓區分；明確指定為章節領主或 Boss 選 `boss`，不看體型或稀有度猜測。 |
| **介面元件** `ui` | `panel` 是面板、版面區塊容器和底紋；`display` 是讀值框、量條、格槽；`control` 是按鈕、頁籤、游標等操作元件；`layout` 是可看出多塊介面位置的畫面版型。承載的圖符另歸圖示，混合的元件切片表不算畫面版型。 |
| **概念與插畫** `illustration` | 全幅構圖本身是作品；標題／宣傳主圖和字標是 `key-art`，玩家在序幕、結局或過場看到的單鏡畫面是 `story`；不是單件模型的設計稿。 |
| **環境與地形** `environment` | 地貌、水、植被、天然屏障、整體環境組合、供做地形配置的地圖。岩石與樹木即使可採集，仍是環境；一整個村景和其中可分離的單棟房屋不必同類。 |
| **參考與比對** `reference` | 外部來源、整體畫風研究、跨類審圖聯絡表、純比對用勘誤圖。不可拿來替無法辨識的項目兜底。 |

**塔樓** (`building/tower/`) 按作戰用途分：`projectile` 箭塔、火銃及迫擊砲等實體彈道塔；`elemental` 聖火及霜寒系列；`support` GDD 的戰術輔助塔。以系列的主要功能辨別，同系升級或專精不用換類。

**功能建築** (`building/functional/`) 按主要用途分：`command` 主城、兵營、領地或撤離烽火；`service` 英雄召喚、歸隊、覺醒或療癒；`resource` 原料採集和倉儲；`crafting` 工藝、鍛造或淬鍊；`walls` 連接城牆；`gates-obstacles` 門樓、拒馬等控口或獨立工事；`landmark` 提供探索定位或場景服務的固定設施，如關卡燈塔、風車。

### 容易搞混的真實案例

- **塔樓、敵方、功能**：`art-lab/model-list/thumbs/tower-arrow-lv1.jpg` 是可建防禦塔，歸 `building/tower/projectile`；`art-lab/model-list/thumbs/spawn-bell-tower.jpg` 屬出怪場景，歸 `building/enemy`；`art-lab/model-list/thumbs/sea-mistlock_lighthouse.jpg` 是地標，歸 `building/functional/landmark`。`art-lab/model-list/thumbs/keep-lv3.jpg` 雖帶塔，仍是主城，歸 `building/functional/command`。民居加人口仍歸一般民宅；`art-lab/buildings-v1/slices/housing/housing-d1-granary.png` 是糧倉，歸 `building/functional/resource`。
- **圖符不是本體**：`prototype/public/ui/base/build-tower-arrow.png` 歸 `icon/building`，`art-lab/buildings-v1/slices/tower-arrow/tower-arrow-d1-lv1.png` 歸 `building/tower/projectile`。野外寶箱 `art-lab/model-list/thumbs/field-chest-closed.jpg` 歸 `props/interactive`；地圖上的 `prototype/public/ui/markers/marker-chest.png` 歸 `icon/marker`。能開箱不等於能把箱子拾進背包。
- **裝備、指令、狀態**：`prototype/public/ui/skills/paladin-g-ashen-censer.png` 畫的是灰燼聖骸香爐，依 `docs/gdd/hero-equipment-catalog.md` 是第七格主動聖物；歸 `icon/equipment`，不同於 `paladin-q-holy-cleave.png` 的技能。`prototype/public/ui/buffs/art-crimson-feast.png` 依套件說明表達流派效果，歸 `icon/status`，不是裝備欄的物件。`prototype/public/ui/icons/cmd-backpack.png` 是指令，`prototype/public/ui/buttons/round-iron.png` 是介面按鈕。`prototype/public/ui/markers/alert-boss.png` 是警示圖示，不是首領本體或粒子資產。
- **材質與展示圖**：`art-lab/windmill-nrftw/textures/Windmill_Opaque_BaseColor.png` 是材質貼圖；`art-lab/windmill-nrftw/renders/turntable-front.png` 是風車本體預覽，歸 `building/functional/landmark`；`prototype/public/ui/panels/skin-texture.jpg` 供面板用，歸 `ui/panel`。
- **人物立繪與框**：`prototype/public/ui/portraits/roland.png` 歸 `character/hero`，`prototype/public/ui/frames/portrait-round.png` 是讀值框，歸 `ui/display`。`docs/art/review-batch/portraits/portrait-marcus.png` 歸 `monster/boss`；即使與友方立繪同批亦不改首領身分。劇情指稱「瘟疫醫」時，查引用判斷是村中 NPC 還是可解鎖英雄；單看職稱不能定。
- **同樣是圖，交付目的不同**：`bledsian-godot/assets/generated/oakford_windmill_concept_v2.png` 是單一風車設計，歸 `building/functional/landmark`；`docs/art/style-reference/01-river-ford-composition-hud.jpg` 依 README 只供對齊畫風，歸參考與比對。`docs/art/review-batch/prologue/ch1-map-layout-clean.png` 是地圖構形，歸環境與地形；`prototype/public/story/prologue-08.jpg` 是玩家看到的敘事鏡頭，歸劇情靜幀。`docs/art/ui-kit/keyed/b-overlay-u4.png` 可見 HUD 各區配置，歸 `ui/layout`，不是供切片的元件表。
- **無法辨識時**：`docs/art/review-batch/ui-equip/equip-and-frames-slices/01.png` 所在批次混有裝備圖示、游標和外框。先查原表、對應命名與引用；若只有流水號、泛稱或混合表來源，沒有證據能判定，送 `needs_vision = true`、`category = null`，理由寫要看哪個差異。能確定共同父類但仍需看圖辨子類時，可建議父類並註明需看圖；檔名雖是流水號但其來源只有一類（例如已明確標定的單一 Boss 警示表），不必標需看圖。若缺的是玩法或角色身分證據，不是視覺線索，應保留父類或未分類，不交給看圖硬猜。

### 標籤只描述可以重疊的特徵

- **裝備** `equipment`：明確佔用英雄紙娃娃七格之一；可附在場景物件、單件建模圖或對應圖示。技能書、消耗品與不可拆換的人物模型服裝不因外觀而加此標籤。
- **可拾取** `pickable`：設計或實作有地上掉落或可拾入背包的機制，自動拾取也算。圖示依證據可加「裝備」「可拾取」，標籤查找會一起帶出，類別仍是圖示。箱子本身、採集用樹木、只交易直入背包或只在 U9 展示的馬庫斯橙裝不因此加標籤。不要按 `equip-*` 檔名批次加上。
- **立繪／頭像** `portrait`：以特定人物或怪物的臉部／半身為主體的肖像；不把角色圖拆到另一棵樹，也不標空框。
- **建模參考** `model-reference`：文件或明確脈絡將圖用作特定單件的造型輸入，如 `art-lab/buildings-v1/` 的已記載建模圖；一般風格研究、實拍審查截圖與 GLB 本身不自動加此標籤。

## 文件：先分內容，另看成熟度

| 類別 | 判定方式 |
| --- | --- |
| **遊戲設計（GDD）** `design` | `overview` 全作總綱；`world` 世界設定與跨章戰役；`base-economy` 基地、塔防、兵營與資源；`heroes-combat` 英雄、技能與戰鬥；`equipment-builds` 裝備、流派與肉鴿；`enemies-waves` 怪物與波次導演；`chapter-spec` 無法歸給單一系統的章節整合規格。 |
| **美術規範與製作** `art` | 美術聖經、動畫、VFX、音訊製作手冊、UI 套件規範、提示詞與製作交接；不看資料夾或是否已採納。 |
| **劇情與敘事** `story` | 劇本、台詞、人物敘事或分鏡稿；以提出寫作取捨為主的 `docs/story/TEXT-DECISIONS.md` 另歸決策紀錄。 |
| **關卡與地圖** `level` | 地圖地形、地標與關卡資料格式，例如 `docs/levels/level-format.md`；`docs/gdd/06-chapter1-spec.md` 同時規範波次、介面、教學與交付，不是單純地圖。 |
| **決策紀錄** `decision` | 以「選擇／排除／理由」或類似方式記錄共識和取捨，例如 `DECISIONS.md`；個別結論可能已失效，需另判成熟度。 |
| **程式與資料契約** `engineering` | 給程式實作用的資料欄位、座標與擺位表、阻擋格、模組契約、整合待辦與連結檢查結果，例如任務 `research/contract.md`、`data-contract.md`。 |
| **工作流程與踩坑筆記** `workflow` | 專案怎麼運作：進度快照 `.omp/STATE.md`、踩坑筆記 `.tasks/lessons.md`、待審區與封存區說明。任務的 `TASK.md` 依它處理的主題歸類，不歸這裡。 |

提案、簡報及規格都按主題分類，不設「提案」類。從文件開頭的狀態、現行決策或取代連結找到明確證據再填成熟度。位置是正式文件區、任務已結案、版本號大，均不是定案證據。

任務工作區的過程檔同樣按主題分類：模型預算、高度量測與選圖歸 `art`，提案稽核與裁決歸 `decision`。一次性的量測、稽核或交接紀錄只反映當時，任務驗收不代表內容仍是現行基準：仍被現行規格引用才建議「定案」，已被後續版本取代建議「封存」，無法判斷就留空。持續生效的工作守則（如踩坑筆記）依現況判斷。

- **討論中** `discussing`：仍在徵求採納、另有選項、等待整併、正在改寫或重要規格明確待驗證。`docs/proposals/ch1-completion-specs/03-siege-architect-skills-and-growth.md` 是待整併的 `design/heroes-combat`，成熟度建議「討論中」。依使用者判定，`docs/gdd/01-world-and-campaign.md`（世界觀、劇本待重寫）與 `docs/gdd/02-base-defense-and-economy.md`（資源體系仍在討論）也建議「討論中」，類別仍是 GDD。`docs/story/ch1-full-script.md` 自稱「完整」但文件明說為待更新的臨時劇本，也不是定案。
- **定案** `settled`：有明確採納且是目前可依循的基準，例如 `docs/briefs/dialogue-ui-spec.md` 自述為定稿交付規格；日期、狀態與上位決策沒有矛盾才建議定案。交付格式明確不代表其中引用的劇本亦已定案。
- **封存** `archived`：文件或舊提案已明確撤下、由新規格取代或只留歷史查閱。`docs/archive/proposals/equipment-paperdoll-items-spec.md` 開頭指明已由 `04` 和裝備附錄取代；仍歸 `design/equipment-builds`，成熟度是「封存」。不在 `archive/` 的提案也可能已退場。
- **未判定**：找不到可信的現行決策，或同一檔案的核心章節有相互衝突的狀態而不能用單一成熟度概括。保留空值、說明缺哪項證據；仍可建議類別。待細修的範例數字不必否定已鎖定主規格，但不可用已定案的局部掩蓋未定的核心，例如第一章玩法可用而敘事仍臨時。
