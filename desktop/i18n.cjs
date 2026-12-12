const catalogs = {
  en: {
    choosePlugin: 'Choose an extension folder', chooseImport: 'Choose a folder to import', chooseProgram: 'Choose a program',
    unsupportedPicker: 'This selection type is not supported.', pickerPermission: 'Only the active writable project page can select a file or folder.',
    launcherWindowTitle: 'Repograph — Open project', openingErrorTitle: 'Cannot open project', openingErrorMessage: 'The project was not changed. Your previous work was retained.', ok: 'OK',
    viewsReadDenied: 'Cannot read this project’s saved filters.', viewsWriteDenied: 'Cannot save filters from an inactive project window.', projectSwitchDenied: 'Only the active project page can switch projects.',
    removeActive: 'The active project cannot be removed from the list. Switch to another project first.', missingEntry: 'This project entry was not found. It may have been removed.', restoreEntry: 'This project entry can no longer be restored.',
    chooseProjectAdd: 'Choose a project folder to add', launcherOnly: 'This operation is only available from the Repograph launcher.', pickRootTitle: 'Choose a Repograph project folder',
    pickConfigTitle: 'Choose an external config file (repograph.toml)', pickCatalogTitle: 'Choose an external catalog file (catalog.json)', tomlFile: 'TOML config file', jsonFile: 'JSON catalog file', unknownFile: 'Unknown file type.', missingRecent: 'The requested recent project was not found.',
    readOnlyTitle: ' (read-only)', switchWindowTitle: 'Switch project (current: {name}) — Repograph',
    chooseProjectFolder: 'Choose a project folder first.', judgeInvalid: '--judge must be an enabled judge extension ID, not a command or path.', configNeedsRoot: 'A project folder path is required when specifying --config or --catalog.',
    rootLabel: 'Project folder', rootDetail: 'The project folder was not found. Its disk may not be mounted or its path may have changed.', rootMissing: 'Project folder {path} was not found. Its disk may not be mounted or its path may have changed.',
    configLabel: 'External config file', configDetail: 'The specified external repograph.toml config file was not found.', configMissing: 'External config file {path} was not found.',
    catalogDirLabel: 'External catalog directory', catalogDirDetail: 'The catalog directory is inaccessible. Its external or network disk may be offline.', catalogDirMissing: 'Catalog folder {path} is inaccessible. Its external or network disk may be offline.',
    catalogFileLabel: 'External catalog file', catalogFileDetail: 'The previously used catalog no longer exists. Choose its location again or check that its disk is mounted to avoid opening an empty catalog.', catalogFileMissing: 'The previously used catalog {path} no longer exists. Check that its disk is mounted to avoid opening an empty catalog.',
    settingsRead: 'Cannot read desktop settings:', settingsWatch: 'Cannot watch desktop settings:', settingsSave: 'Cannot save desktop settings:',
    viewInvalidOp: 'Invalid filter operation.', viewInvalidContent: 'Invalid filter contents.', viewDuplicate: 'Duplicate filter ID.', viewLimit: 'At most 30 filters can be saved.', viewNameInvalid: 'Invalid list name.', viewNotFound: 'Filter not found.', viewIdInvalid: 'Invalid filter ID.', viewRestoreFailed: 'Cannot restore this filter.', viewUnsupported: 'Unsupported filter operation.', viewFull: 'Filter storage is full or the format is invalid.', viewWriteFailed: 'Cannot write filters to local settings. Check the disk and permissions.',
    serverTimeout: 'Timed out waiting for the local server.', serverEnded: 'The local server exited.', serverInvalidOrigin: 'The local server did not provide a valid port.', serverReadMeta: 'Cannot read project information', serverReadCatalog: 'Cannot load the project index or catalog', serverResponseError: '{label}: {detail}', serverStartError: 'Failed to start the project server: {detail}', switchServerEnded: 'The new project’s local server exited.',
    minimize: 'Minimize', maximize: 'Maximize', restore: 'Restore', close: 'Close', subtitle: 'Organize local project structure, documents and assets', toggleTheme: 'Change interface theme', paper: 'Warm paper', stone: 'Dark stone',
    undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', delete: 'Delete', selectAll: 'Select All',
    offlineEyebrow: 'Disk or file unavailable', offlineDefaultTitle: 'The last project location was not found', relocate: 'Choose a new location', openOther: 'Open another project', openProject: 'Open project', chooseFolderHeading: 'Choose a project folder', relocating: 'Choosing a new location', projectFolder: 'Project folder', chooseFolder: 'Choose folder…',
    advanced: 'Open settings (external config, external catalog, read-only mode)', externalConfig: 'External config file', optionalConfig: 'Optional · repograph.toml', configPlaceholder: 'Not specified (use the project’s repograph.toml or default rules)', chooseFile: 'Choose file…', clearConfig: 'Clear external config file', clear: 'Clear', externalCatalog: 'External catalog file', optionalCatalog: 'Optional · catalog.json', catalogPlaceholder: 'Not specified (defaults to the project’s .repograph/catalog.json)', clearCatalog: 'Clear external catalog file', readOnlyMode: 'Read-only mode', readOnlyDescription: 'Browse and search without changing classifications, asset sets or cleanup.', cancelRelocate: 'Cancel relocation', recentHeading: 'Recently opened', recentHint: 'Each entry remembers its external config, catalog and access mode', recentEmpty: 'No recent projects. Choose a folder above to start browsing the catalog.',
    relocateHeading: 'Choose a new location for “{name}”', relocateOpen: 'Update location and open', offlineTitle: 'Cannot open “{name}”', offlineSummary: 'These original paths are inaccessible (an external or network disk may not be mounted, or files may have moved):', readOnly: 'Read-only', writable: 'Writable', lastView: 'Last: {view}', active: 'Currently open', configPath: 'Config: {path}', catalogPath: 'Catalog: {path}', removeRecent: 'Remove “{name}” from recent projects', returnActive: 'Return to “{name}”', openingRecent: 'Opening the project and starting the local server…', openingServer: 'Starting the project server. The page will switch automatically when ready…',
    routeOverview: 'Overview', routeTree: 'Structure', routeAssets: 'Gallery', routeDocs: 'Documents', routeGit: 'Git Changes', routeHygiene: 'Health Radar', routeCleanup: 'Cleanup', routeUnits: 'Project units', routeInbox: 'Inbox', routeSettings: 'Settings',
  },
  'zh-CN': {
    choosePlugin: '选择插件文件夹', chooseImport: '选择要导入的文件夹', chooseProgram: '选择程序',
    unsupportedPicker: '不支持这种选择方式。', pickerPermission: '只有当前可写入的项目页面能选择文件或文件夹。',
    launcherWindowTitle: 'Repograph — 打开项目', openingErrorTitle: '无法打开项目', openingErrorMessage: '未切换项目，原有工作已保留。', ok: '确定',
    viewsReadDenied: '无权读取此项目的筛选条件。', viewsWriteDenied: '当前窗口不是活动项目，无法保存筛选条件。', projectSwitchDenied: '只有当前打开的项目页面可以切换项目。',
    removeActive: '当前打开的项目不能从列表移除，请先切换到其他项目。', missingEntry: '找不到这条项目记录，可能已从列表移除。', restoreEntry: '这条项目记录已无法恢复。',
    chooseProjectAdd: '选择要加入的项目文件夹', launcherOnly: '此操作仅允许从 Repograph 启动器调用。', pickRootTitle: '选择 Repograph 项目文件夹',
    pickConfigTitle: '选择外部配置文件（repograph.toml）', pickCatalogTitle: '选择外部图录文件（catalog.json）', tomlFile: 'TOML 配置文件', jsonFile: 'JSON 图录文件', unknownFile: '未知的文件类型。', missingRecent: '找不到指定的最近项目记录。',
    readOnlyTitle: '（只读）', switchWindowTitle: '切换项目（当前：{name}）— Repograph',
    chooseProjectFolder: '请先选择项目文件夹。', judgeInvalid: '--judge 只能填写已启用的判读插件标识符，不能填写命令或路径。', configNeedsRoot: '指定 --config 或 --catalog 时必须同时提供项目文件夹路径。',
    rootLabel: '项目文件夹', rootDetail: '找不到此项目文件夹，可能是磁盘尚未挂载或路径已变更。', rootMissing: '找不到项目文件夹 {path}，可能是磁盘尚未挂载或路径已变更。',
    configLabel: '外部配置文件', configDetail: '找不到指定的外部 repograph.toml 配置文件。', configMissing: '找不到外部配置文件 {path}。',
    catalogDirLabel: '外部图录目录', catalogDirDetail: '图录所在的目录无法访问，可能是外接或网络磁盘离线。', catalogDirMissing: '图录所在的文件夹 {path} 无法访问，可能是外接或网络磁盘离线。',
    catalogFileLabel: '外部图录文件', catalogFileDetail: '上次使用的图录已不存在；为避免误开空白图录，请重新指定位置或确认磁盘已挂载。', catalogFileMissing: '上次使用的图录 {path} 已不存在；为避免打开空白图录，请先确认磁盘已挂载。',
    settingsRead: '无法读取桌面设置：', settingsWatch: '无法监看桌面设置：', settingsSave: '无法保存桌面设置：',
    viewInvalidOp: '筛选条件操作格式无效。', viewInvalidContent: '筛选条件内容格式无效。', viewDuplicate: '筛选条件标识符重复。', viewLimit: '最多可保存 30 组筛选条件。', viewNameInvalid: '列表名称格式无效。', viewNotFound: '找不到这组筛选条件。', viewIdInvalid: '筛选条件标识符无效。', viewRestoreFailed: '无法恢复这组筛选条件。', viewUnsupported: '不支持的筛选条件操作。', viewFull: '筛选条件存储空间已满或格式无效。', viewWriteFailed: '无法将筛选条件写入本地设置文件，请检查磁盘与权限。',
    serverTimeout: '等待本地服务超时。', serverEnded: '本地服务已结束。', serverInvalidOrigin: '本地服务未提供有效的端口。', serverReadMeta: '无法读取项目信息', serverReadCatalog: '无法加载项目索引或图录', serverResponseError: '{label}：{detail}', serverStartError: '启动项目服务失败：{detail}', switchServerEnded: '新项目的本地服务已结束。',
    minimize: '最小化', maximize: '最大化', restore: '还原', close: '关闭', subtitle: '整理本地项目的结构、文档与素材', toggleTheme: '切换界面主题', paper: '暖纸', stone: '深石',
    undo: '撤销', redo: '重做', cut: '剪切', copy: '复制', paste: '粘贴', delete: '删除', selectAll: '全选',
    offlineEyebrow: '磁盘或文件无法访问', offlineDefaultTitle: '找不到上次打开的项目位置', relocate: '重新指定位置', openOther: '打开其他项目', openProject: '打开项目', chooseFolderHeading: '选择项目文件夹', relocating: '正在重新指定位置', projectFolder: '项目文件夹', chooseFolder: '选择文件夹…',
    advanced: '打开设置（外部配置文件、外部图录、只读模式）', externalConfig: '外部配置文件', optionalConfig: '选填 · repograph.toml', configPlaceholder: '未指定（使用项目内的 repograph.toml 或默认规则）', chooseFile: '选择文件…', clearConfig: '清除外部配置文件', clear: '清除', externalCatalog: '外部图录文件', optionalCatalog: '选填 · catalog.json', catalogPlaceholder: '未指定（默认存放于项目 .repograph/catalog.json）', clearCatalog: '清除外部图录文件', readOnlyMode: '只读模式', readOnlyDescription: '可浏览与检索，但停用分类修改、素材组变更与清理写入。', cancelRelocate: '取消重新指定', recentHeading: '最近打开', recentHint: '每条记录会记住原有的外部配置文件、外部图录与读写模式', recentEmpty: '暂无最近打开的项目。点击上方“选择文件夹…”即可开始浏览图录。',
    relocateHeading: '重新指定“{name}”的位置', relocateOpen: '更新位置并打开', offlineTitle: '无法打开“{name}”', offlineSummary: '以下原路径目前无法访问（可能是外接或网络磁盘尚未挂载，或文件已移动）：', readOnly: '只读', writable: '可写入', lastView: '上次：{view}', active: '当前打开', configPath: '配置文件：{path}', catalogPath: '图录文件：{path}', removeRecent: '从最近打开移除“{name}”', returnActive: '返回“{name}”', openingRecent: '正在打开项目并启动本地服务…', openingServer: '正在启动项目服务，完成后会自动切换画面…',
    routeOverview: '项目总览', routeTree: '项目结构', routeAssets: '资产画廊', routeDocs: '文档阅览', routeGit: 'Git 变更', routeHygiene: '体检雷达', routeCleanup: '清理与回收', routeUnits: '项目单元', routeInbox: '待处理收件箱', routeSettings: '设置',
  },
  'zh-TW': {
    choosePlugin: '選擇外掛資料夾', chooseImport: '選擇要匯入的資料夾', chooseProgram: '選擇程式',
    unsupportedPicker: '不支援這種選擇方式。', pickerPermission: '只有目前可寫入的專案頁能選擇檔案或資料夾。',
    launcherWindowTitle: 'Repograph — 開啟專案', openingErrorTitle: '無法開啟專案', openingErrorMessage: '未切換專案，原本的工作已保留。', ok: '確定',
    viewsReadDenied: '無權讀取此專案的篩選條件。', viewsWriteDenied: '目前視窗非作用中專案，無法儲存篩選條件。', projectSwitchDenied: '只有目前開啟的專案頁可以切換專案。',
    removeActive: '目前開啟中的專案不能從清單移除，請先切換到其他專案。', missingEntry: '找不到這筆專案紀錄，可能已從清單移除。', restoreEntry: '這筆專案紀錄已無法復原。',
    chooseProjectAdd: '選擇要加入的專案資料夾', launcherOnly: '此操作僅允許從 Repograph 啟動器呼叫。', pickRootTitle: '選擇 Repograph 專案資料夾',
    pickConfigTitle: '選擇外部設定檔（repograph.toml）', pickCatalogTitle: '選擇外部清冊檔（catalog.json）', tomlFile: 'TOML 設定檔', jsonFile: 'JSON 清冊檔', unknownFile: '未知的檔案類型。', missingRecent: '找不到指定的最近專案記錄。',
    readOnlyTitle: '（唯讀）', switchWindowTitle: '切換專案（目前：{name}）— Repograph',
    chooseProjectFolder: '請先選擇專案資料夾。', judgeInvalid: '--judge 只能填已啟用的判讀外掛識別碼，不能填入命令或路徑。', configNeedsRoot: '指定 --config 或 --catalog 時必須一併提供專案資料夾路徑。',
    rootLabel: '專案資料夾', rootDetail: '找不到此專案資料夾，可能是磁碟尚未掛載或路徑已變更。', rootMissing: '找不到專案資料夾 {path}，可能是磁碟尚未掛載或路徑已變更。',
    configLabel: '外部設定檔', configDetail: '找不到指定的外部 repograph.toml 設定檔。', configMissing: '找不到外部設定檔 {path}。',
    catalogDirLabel: '外部清冊目錄', catalogDirDetail: '清冊所在的目錄無法存取，可能是外接或網路磁碟離線。', catalogDirMissing: '清冊所在的資料夾 {path} 無法存取，可能是外接或網路磁碟離線。',
    catalogFileLabel: '外部清冊檔案', catalogFileDetail: '上次使用的清冊已不存在；為避免誤開空白清冊，請重新指定位置或確認磁碟已掛載。', catalogFileMissing: '上次使用的清冊 {path} 已不存在；為避免開成空白清冊，請先確認磁碟已掛載。',
    settingsRead: '無法讀取桌面設定：', settingsWatch: '無法監看桌面設定：', settingsSave: '無法儲存桌面設定：',
    viewInvalidOp: '篩選條件操作格式無效。', viewInvalidContent: '篩選條件內容格式無效。', viewDuplicate: '篩選條件識別碼重複。', viewLimit: '最多可儲存 30 組篩選條件。', viewNameInvalid: '清單名稱格式無效。', viewNotFound: '找不到這組篩選條件。', viewIdInvalid: '篩選條件識別碼無效。', viewRestoreFailed: '無法復原這組篩選條件。', viewUnsupported: '不支援的篩選條件操作。', viewFull: '篩選條件儲存空間已滿或格式無效。', viewWriteFailed: '無法將篩選條件寫入本機設定檔，請檢查磁碟與權限。',
    serverTimeout: '等候本機服務逾時。', serverEnded: '本機服務已結束。', serverInvalidOrigin: '本機服務未提供有效的連接埠。', serverReadMeta: '無法讀取專案資訊', serverReadCatalog: '無法載入專案索引或清冊', serverResponseError: '{label}：{detail}', serverStartError: '啟動專案服務失敗：{detail}', switchServerEnded: '新專案的本機服務已結束。',
    minimize: '最小化', maximize: '最大化', restore: '還原', close: '關閉', subtitle: '整理本機專案的結構、文件與素材', toggleTheme: '切換介面主題', paper: '暖紙', stone: '深石',
    undo: '復原', redo: '重做', cut: '剪下', copy: '複製', paste: '貼上', delete: '刪除', selectAll: '全選',
    offlineEyebrow: '磁碟或檔案無法存取', offlineDefaultTitle: '找不到上次開啟的專案位置', relocate: '重新指定位置', openOther: '開啟其他專案', openProject: '開啟專案', chooseFolderHeading: '選擇專案資料夾', relocating: '正在重新指定位置', projectFolder: '專案資料夾', chooseFolder: '選擇資料夾…',
    advanced: '開啟設定（外部設定檔、外部清冊、唯讀模式）', externalConfig: '外部設定檔', optionalConfig: '選填 · repograph.toml', configPlaceholder: '未指定（使用專案內的 repograph.toml 或預設規則）', chooseFile: '選擇檔案…', clearConfig: '清除外部設定檔', clear: '清除', externalCatalog: '外部清冊檔', optionalCatalog: '選填 · catalog.json', catalogPlaceholder: '未指定（預設存放於專案 .repograph/catalog.json）', clearCatalog: '清除外部清冊檔', readOnlyMode: '唯讀模式', readOnlyDescription: '可瀏覽與檢索，但停用分類修改、素材組異動與清理寫入。', cancelRelocate: '取消重新指定', recentHeading: '最近開啟', recentHint: '每筆記錄會記住原本的外部設定檔、外部清冊與讀寫模式', recentEmpty: '尚無最近開啟的專案。點選上方「選擇資料夾…」即可開始瀏覽圖錄。',
    relocateHeading: '重新指定「{name}」的位置', relocateOpen: '更新位置並開啟', offlineTitle: '無法開啟「{name}」', offlineSummary: '以下原路徑目前無法存取（可能是外接或網路磁碟尚未掛載，或檔案已移動）：', readOnly: '唯讀', writable: '可寫入', lastView: '上次：{view}', active: '目前開啟', configPath: '設定檔：{path}', catalogPath: '清冊檔：{path}', removeRecent: '從最近開啟移除「{name}」', returnActive: '返回「{name}」', openingRecent: '正在開啟專案並啟動本機服務…', openingServer: '正在啟動專案服務，完成後會自動切換畫面…',
    routeOverview: '專案總覽', routeTree: '專案結構', routeAssets: '資產畫廊', routeDocs: '文件閱覽', routeGit: 'Git 變更', routeHygiene: '健檢雷達', routeCleanup: '清理與回收', routeUnits: '專案單元', routeInbox: '待處理收件匣', routeSettings: '設定',
  },
};

function resolveLocale(preference, systemLanguages = []) {
  if (Object.hasOwn(catalogs, preference)) return preference;
  for (const tag of systemLanguages) {
    if (typeof tag !== 'string') continue;
    const lower = tag.toLowerCase();
    if (lower === 'zh' || lower.startsWith('zh-')) return /^zh-(tw|hk|mo|hant)(-|$)/.test(lower) ? 'zh-TW' : 'zh-CN';
    if (lower === 'en' || lower.startsWith('en-')) return 'en';
  }
  return 'en';
}

let locale = 'en';
function setLocale(next) { locale = Object.hasOwn(catalogs, next) ? next : 'en'; }
function getLocale() { return locale; }
function messagesFor(next = locale) { return catalogs[next] || catalogs.en; }
function t(key, params = {}) {
  const text = messagesFor()[key] ?? catalogs.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(params, name) ? String(params[name]) : match);
}

module.exports = { catalogs, resolveLocale, setLocale, getLocale, messagesFor, t };
