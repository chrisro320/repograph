use repograph_desktop_core::{
    bridge::build_init_script,
    cli::{DesktopCli, StartupResolution},
    config::{
        AvailabilityIssue, DesktopState, DesktopStore, LaunchTarget, ProjectProfile,
        check_profile_availability, check_target_availability, resolve_project_name, window_title,
    },
    server::{ServerManager, shutdown_replaced},
};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU16, Ordering},
    },
};
use tauri::{
    AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
};
use tauri_plugin_dialog::DialogExt;

const MAIN_WINDOW: &str = "main";

/// GTK3 has no fractional scaling on Wayland: at 125 % it paints the webview at 200 % and the compositor
/// shrinks every frame, which measured 38 fps instead of 60 while scrolling and makes sticky areas flicker.
/// Through XWayland the webview paints at the real pixel size; `desktop_zoom` restores the 125 % look.
#[cfg(target_os = "linux")]
fn prefer_xwayland() {
    if std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var_os("GDK_BACKEND").is_none() {
        // SAFETY: called first in `run`, before any other thread exists.
        unsafe { std::env::set_var("GDK_BACKEND", "x11") };
    }
}

/// Desktop scale the toolkit does not apply itself: Xft.dpi / 96 divided by GTK's integer device scale
/// (1.25 on a 125 % KDE display). 1.0 when unknown.
#[cfg(target_os = "linux")]
fn desktop_zoom() -> f64 {
    use gtk::prelude::*;
    let dpi = gtk::Settings::default().map_or(-1, |s| s.property::<i32>("gtk-xft-dpi"));
    let device = gtk::gdk::Display::default()
        .and_then(|d| d.primary_monitor().or_else(|| d.monitor(0)))
        .map_or(1, |m| m.scale_factor().max(1));
    if dpi <= 0 {
        return 1.0;
    }
    let zoom = f64::from(dpi) / 1024.0 / 96.0 / f64::from(device);
    ((zoom * 100.0).round() / 100.0).clamp(1.0, 3.0)
}

#[cfg(not(target_os = "linux"))]
fn desktop_zoom() -> f64 {
    1.0
}

#[derive(Clone, Debug, Serialize)]
struct OfflineNotice {
    profile: ProjectProfile,
    issues: Vec<AvailabilityIssue>,
}

#[derive(Clone, Debug, Serialize)]
struct LauncherStatePayload {
    recent: Vec<ProjectProfile>,
    prefs: BTreeMap<String, String>,
    active_profile_id: Option<String>,
    active_project_name: Option<String>,
    offline: Option<OfflineNotice>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum OpenRecentOutcome {
    Opened,
    Offline {
        profile: ProjectProfile,
        issues: Vec<AvailabilityIssue>,
    },
}

struct DesktopRuntime {
    store: DesktopStore,
    state: Mutex<DesktopState>,
    servers: tokio::sync::Mutex<ServerManager>,
    active_port: Arc<AtomicU16>,
    active_profile_id: Mutex<Option<String>>,
    active_project_name: Mutex<Option<String>>,
    active_project_root: Mutex<Option<String>>,
    active_read_only: AtomicBool,
    offline: Mutex<Option<OfflineNotice>>,
    shutting_down: AtomicBool,
}

impl DesktopRuntime {
    fn new() -> Self {
        let store = DesktopStore::new(DesktopStore::default_path());
        let initial = store.load();
        Self {
            store,
            state: Mutex::new(initial),
            servers: tokio::sync::Mutex::new(ServerManager::new()),
            active_port: Arc::new(AtomicU16::new(0)),
            active_profile_id: Mutex::new(None),
            active_project_name: Mutex::new(None),
            active_project_root: Mutex::new(None),
            active_read_only: AtomicBool::new(false),
            offline: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        }
    }

    fn save_snapshot(&self) {
        let snapshot = self.state.lock().unwrap().clone();
        if let Err(err) = self.store.save(&snapshot) {
            eprintln!("repograph-desktop: save desktop state: {err:#}");
        }
    }

    fn launcher_payload(&self) -> LauncherStatePayload {
        let state = self.state.lock().unwrap().clone();
        let active_profile_id = self.active_profile_id.lock().unwrap().clone();
        let active_project_name = self.active_project_name.lock().unwrap().clone();
        let offline = self.offline.lock().unwrap().clone();
        LauncherStatePayload {
            recent: state.recent,
            prefs: state.prefs,
            active_profile_id,
            active_project_name,
            offline,
        }
    }
}

fn launcher_url() -> Url {
    #[cfg(target_os = "windows")]
    let raw = "http://tauri.localhost/index.html";
    #[cfg(not(target_os = "windows"))]
    let raw = "tauri://localhost/index.html";
    Url::parse(raw).expect("static launcher URL is valid")
}

fn is_launcher_origin(url: &Url) -> bool {
    url.scheme() == "tauri"
        || matches!(url.host_str(), Some("tauri.localhost"))
        || url.as_str() == "about:blank"
}

fn is_allowed_workspace_origin(url: &Url, active_port: u16) -> bool {
    active_port != 0
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(active_port)
}

fn ensure_launcher_caller(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    if is_launcher_origin(&url) {
        Ok(())
    } else {
        Err("此操作僅允許從 Repograph 啟動器呼叫。".into())
    }
}

fn ensure_trusted_caller(window: &WebviewWindow, runtime: &DesktopRuntime) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    let port = runtime.active_port.load(Ordering::Acquire);
    if is_launcher_origin(&url) || is_allowed_workspace_origin(&url, port) {
        Ok(())
    } else {
        Err("不允許的來源呼叫桌面設定介面。".into())
    }
}

fn open_in_system_browser(url: &str) {
    let _ = Command::new("xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn format_recent_menu_label(profile: &ProjectProfile) -> String {
    let mode = if profile.read_only { "唯讀" } else { "可寫入" };
    let mut extras = Vec::new();
    if profile.config.is_some() {
        extras.push("外部設定");
    }
    if profile.catalog.is_some() {
        extras.push("外部清冊");
    }
    if extras.is_empty() {
        format!("{}（{}）", profile.name, mode)
    } else {
        format!("{}（{} · {}）", profile.name, mode, extras.join("、"))
    }
}

fn rebuild_menu(app: &AppHandle, runtime: &DesktopRuntime) {
    let active_root = runtime.active_project_root.lock().unwrap().clone();
    let active_ro = runtime.active_read_only.load(Ordering::Acquire);
    let recent = runtime.state.lock().unwrap().recent.clone();

    let status_label = match active_root {
        Some(path) => format!(
            "目前：{}（{}）",
            path,
            if active_ro { "唯讀" } else { "可寫入" }
        ),
        None => "尚未開啟專案".into(),
    };

    let Ok(current_info) = MenuItemBuilder::new(status_label)
        .id("current-info")
        .enabled(false)
        .build(app)
    else {
        return;
    };
    let Ok(open_launcher) = MenuItemBuilder::new("開啟 / 切換專案…")
        .id("open-launcher")
        .accelerator("CmdOrCtrl+Shift+O")
        .build(app)
    else {
        return;
    };

    let mut recent_builder = SubmenuBuilder::new(app, "最近開啟");
    if recent.is_empty() {
        if let Ok(empty_item) = MenuItemBuilder::new("（尚無記錄）")
            .id("recent-empty")
            .enabled(false)
            .build(app)
        {
            recent_builder = recent_builder.item(&empty_item);
        }
    } else {
        for profile in &recent {
            if let Ok(item) = MenuItemBuilder::new(format_recent_menu_label(profile))
                .id(format!("recent:{}", profile.id))
                .build(app)
            {
                recent_builder = recent_builder.item(&item);
            }
        }
    }
    let Ok(recent_submenu) = recent_builder.build() else {
        return;
    };

    let Ok(reload) = MenuItemBuilder::new("重新載入畫面")
        .id("reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)
    else {
        return;
    };
    let Ok(open_browser) = MenuItemBuilder::new("在系統瀏覽器中開啟")
        .id("open-browser")
        .enabled(runtime.active_port.load(Ordering::Acquire) != 0)
        .build(app)
    else {
        return;
    };
    let Ok(quit) = MenuItemBuilder::new("結束 Repograph")
        .id("quit")
        .accelerator("CmdOrCtrl+Q")
        .build(app)
    else {
        return;
    };

    let Ok(project_menu) = SubmenuBuilder::new(app, "專案")
        .item(&current_info)
        .separator()
        .item(&open_launcher)
        .item(&recent_submenu)
        .separator()
        .item(&reload)
        .item(&open_browser)
        .separator()
        .item(&quit)
        .build()
    else {
        return;
    };

    if let Ok(menu) = MenuBuilder::new(app).items(&[&project_menu]).build() {
        let _ = app.set_menu(menu);
    }
}

fn navigate_to_launcher(app: &AppHandle, runtime: &DesktopRuntime) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let active_name = runtime.active_project_name.lock().unwrap().clone();
        let title = match active_name {
            Some(name) => format!("切換專案（目前：{name}）— Repograph"),
            None => "Repograph — 開啟專案".into(),
        };
        let _ = window.set_title(&title);
        window.navigate(launcher_url()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Safely opens or switches to a target project:
/// 1. Starts the candidate in-process server BEFORE disturbing the currently running project.
/// 2. Only swaps active server, navigates the WebView, and drains the old server once ready.
async fn open_target_safely(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    target: LaunchTarget,
    initial_hash: Option<String>,
) -> Result<(), String> {
    let issues = check_target_availability(&target);
    if let Some(first) = issues.first() {
        return Err(format!("{}無法存取：{}（{}）", first.label, first.path, first.detail));
    }

    // Hold the switch lock across server boot, state/port publication, menu/title update,
    // and WebView navigation so concurrent switches (startup / menu / second instance)
    // can never interleave and navigate into a retired server.
    let previous = {
        let mut servers = runtime.servers.lock().await;
        let candidate = servers
            .prepare_switch(&target)
            .await
            .map_err(|e| format!("啟動專案服務失敗：{e:#}"))?;
        let (info, previous) = servers.commit_switch(candidate);

        let profile = {
            let mut state = runtime.state.lock().unwrap();
            state.record_opened(&info.target, info.project_name.clone())
        };
        runtime.save_snapshot();

        let hash_to_load = initial_hash
            .filter(|h| h.starts_with("#/"))
            .unwrap_or_else(|| profile.last_hash.clone());
        let dest_raw = if hash_to_load.is_empty() {
            format!("{}/", info.base_url)
        } else {
            format!("{}/{}", info.base_url, hash_to_load)
        };
        let dest_url = Url::parse(&dest_raw).map_err(|e| format!("無法建立本機網址：{e}"))?;

        runtime.active_port.store(info.port, Ordering::Release);
        *runtime.active_profile_id.lock().unwrap() = Some(profile.id.clone());
        *runtime.active_project_name.lock().unwrap() = Some(info.project_name.clone());
        *runtime.active_project_root.lock().unwrap() = Some(info.target.root.display().to_string());
        runtime
            .active_read_only
            .store(info.target.read_only, Ordering::Release);
        *runtime.offline.lock().unwrap() = None;

        rebuild_menu(app, runtime);

        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.set_title(&window_title(&info.project_name, info.target.read_only));
            window.navigate(dest_url).map_err(|e| e.to_string())?;
        }
        previous
    };

    // Drain previous project's in-flight writes and release its loopback port in the background.
    tauri::async_runtime::spawn(async move {
        shutdown_replaced(previous).await;
    });

    Ok(())
}

async fn open_profile_or_report_offline(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    profile: ProjectProfile,
) -> Result<OpenRecentOutcome, String> {
    let issues = check_profile_availability(&profile);
    if !issues.is_empty() {
        let notice = OfflineNotice {
            profile: profile.clone(),
            issues: issues.clone(),
        };
        *runtime.offline.lock().unwrap() = Some(notice);
        let _ = navigate_to_launcher(app, runtime);
        return Ok(OpenRecentOutcome::Offline { profile, issues });
    }
    let last_hash = if profile.last_hash.is_empty() {
        None
    } else {
        Some(profile.last_hash.clone())
    };
    open_target_safely(app, runtime, profile.target(), last_hash).await?;
    Ok(OpenRecentOutcome::Opened)
}

fn trigger_graceful_exit(app: AppHandle) {
    let runtime = app.state::<DesktopRuntime>();
    if runtime.shutting_down.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_for_task = app.clone();
    tauri::async_runtime::spawn(async move {
        let runtime = app_for_task.state::<DesktopRuntime>();
        runtime.save_snapshot();
        runtime.servers.lock().await.shutdown_current().await;
        runtime.active_port.store(0, Ordering::Release);
        app_for_task.exit(0);
    });
}

#[tauri::command]
fn desktop_get_launcher_state(
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
) -> Result<LauncherStatePayload, String> {
    ensure_launcher_caller(&window)?;
    Ok(runtime.launcher_payload())
}

#[tauri::command]
async fn desktop_pick_folder(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    initial_path: Option<String>,
) -> Result<Option<String>, String> {
    ensure_launcher_caller(&window)?;
    let mut builder = app.dialog().file().set_title(title).set_parent(&window);
    if let Some(dir) = initial_path
        .as_deref()
        .map(Path::new)
        .filter(|p| p.is_dir())
    {
        builder = builder.set_directory(dir);
    }
    let picked = builder.blocking_pick_folder();
    match picked {
        Some(file_path) => {
            let path = file_path.into_path().map_err(|e| e.to_string())?;
            Ok(Some(path.display().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn desktop_pick_file(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    filter_name: String,
    extensions: Vec<String>,
    initial_path: Option<String>,
) -> Result<Option<String>, String> {
    ensure_launcher_caller(&window)?;
    let ext_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let mut builder = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter(filter_name, &ext_refs)
        .set_parent(&window);
    if let Some(initial) = initial_path.as_deref().map(Path::new) {
        let dir = if initial.is_dir() {
            Some(initial)
        } else {
            initial.parent().filter(|p| p.is_dir())
        };
        if let Some(d) = dir {
            builder = builder.set_directory(d);
        }
    }
    let picked = builder.blocking_pick_file();
    match picked {
        Some(file_path) => {
            let path = file_path.into_path().map_err(|e| e.to_string())?;
            Ok(Some(path.display().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn desktop_open_project(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
    root: String,
    config: Option<String>,
    catalog: Option<String>,
    read_only: bool,
) -> Result<(), String> {
    ensure_launcher_caller(&window)?;
    let target = LaunchTarget {
        root: PathBuf::from(root),
        config: config.filter(|s| !s.trim().is_empty()).map(PathBuf::from),
        catalog: catalog.filter(|s| !s.trim().is_empty()).map(PathBuf::from),
        read_only,
        judge: None,
    };
    open_target_safely(&app, &runtime, target, None).await
}

#[tauri::command]
async fn desktop_open_recent(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
    id: String,
) -> Result<OpenRecentOutcome, String> {
    ensure_launcher_caller(&window)?;
    let profile = runtime
        .state
        .lock()
        .unwrap()
        .find_recent(&id)
        .cloned()
        .ok_or_else(|| "找不到指定的最近專案記錄。".to_owned())?;
    open_profile_or_report_offline(&app, &runtime, profile).await
}

#[tauri::command]
async fn desktop_relocate_and_open(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
    id: String,
    root: String,
    config: Option<String>,
    catalog: Option<String>,
    read_only: bool,
) -> Result<(), String> {
    ensure_launcher_caller(&window)?;
    let target = LaunchTarget {
        root: PathBuf::from(&root),
        config: config
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from),
        catalog: catalog
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from),
        read_only,
        judge: None,
    };
    let issues = check_target_availability(&target);
    if let Some(first) = issues.first() {
        return Err(format!("{}無法存取：{}（{}）", first.label, first.path, first.detail));
    }
    let preserved_hash = {
        let mut state = runtime.state.lock().unwrap();
        state
            .relocate_recent(
                &id,
                target.root.clone(),
                target.config.clone(),
                target.catalog.clone(),
                Some(read_only),
            )
            .map(|p| p.last_hash)
    };
    runtime.save_snapshot();
    open_target_safely(&app, &runtime, target, preserved_hash).await
}

#[tauri::command]
fn desktop_remove_recent(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
    id: String,
) -> Result<(), String> {
    ensure_launcher_caller(&window)?;
    let removed = runtime.state.lock().unwrap().remove_recent(&id);
    if removed {
        runtime.save_snapshot();
        rebuild_menu(&app, &runtime);
    }
    Ok(())
}

#[tauri::command]
fn desktop_clear_offline(
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
) -> Result<(), String> {
    ensure_launcher_caller(&window)?;
    *runtime.offline.lock().unwrap() = None;
    Ok(())
}

#[tauri::command]
async fn desktop_return_to_active(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
) -> Result<(), String> {
    ensure_launcher_caller(&window)?;
    let _servers = runtime.servers.lock().await;
    let port = runtime.active_port.load(Ordering::Acquire);
    if port == 0 {
        return Ok(());
    }
    let active_id = runtime.active_profile_id.lock().unwrap().clone();
    let hash = active_id
        .as_deref()
        .and_then(|id| {
            runtime
                .state
                .lock()
                .unwrap()
                .find_recent(id)
                .map(|p| p.last_hash.clone())
        })
        .unwrap_or_default();
    let dest = if hash.starts_with("#/") {
        format!("http://127.0.0.1:{port}/{hash}")
    } else {
        format!("http://127.0.0.1:{port}/")
    };
    let name = runtime
        .active_project_name
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| "Repograph".into());
    let ro = runtime.active_read_only.load(Ordering::Acquire);
    let _ = window.set_title(&window_title(&name, ro));
    window
        .navigate(Url::parse(&dest).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let _ = app;
    Ok(())
}

#[tauri::command]
fn desktop_get_prefs(
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
) -> Result<BTreeMap<String, String>, String> {
    ensure_trusted_caller(&window, &runtime)?;
    Ok(runtime.state.lock().unwrap().prefs.clone())
}

#[tauri::command]
fn desktop_set_pref(
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    ensure_trusted_caller(&window, &runtime)?;
    let changed = runtime.state.lock().unwrap().set_pref(&key, value);
    if changed {
        runtime.save_snapshot();
    }
    Ok(())
}

#[tauri::command]
fn desktop_set_last_hash(
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
    hash: String,
) -> Result<(), String> {
    ensure_trusted_caller(&window, &runtime)?;
    let active_id = runtime.active_profile_id.lock().unwrap().clone();
    if let Some(id) = active_id {
        let changed = runtime.state.lock().unwrap().set_last_hash(&id, &hash);
        if changed {
            runtime.save_snapshot();
        }
    }
    Ok(())
}

#[tauri::command]
fn desktop_show_launcher(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, DesktopRuntime>,
) -> Result<(), String> {
    ensure_trusted_caller(&window, &runtime)?;
    navigate_to_launcher(&app, &runtime)
}

pub fn run() {
    #[cfg(target_os = "linux")]
    prefer_xwayland();
    let runtime = DesktopRuntime::new();
    let initial_prefs = runtime.state.lock().unwrap().prefs.clone();
    let active_port_for_nav = runtime.active_port.clone();

    tauri::Builder::default()
        // Single-instance plugin MUST be registered first to intercept duplicate icon launches.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            focus_main_window(app);
            let cli = DesktopCli::parse_from_args(argv);
            if cli.launcher {
                let runtime = app.state::<DesktopRuntime>();
                let _ = navigate_to_launcher(app, &runtime);
                return;
            }
            if let Some(target) = cli.to_launch_target(Path::new(&cwd)) {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let runtime = app_handle.state::<DesktopRuntime>();
                    if let Err(err) = open_target_safely(&app_handle, &runtime, target, None).await
                    {
                        eprintln!("repograph-desktop: open from second instance failed: {err}");
                    }
                });
                return;
            }
            if cli.config.is_some() || cli.catalog.is_some() {
                eprintln!(
                    "repograph-desktop: 指定 --config 或 --catalog 時必須一併提供專案資料夾路徑。"
                );
                return;
            }
            if cli.read_only {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let runtime = app_handle.state::<DesktopRuntime>();
                    if runtime.active_port.load(Ordering::Acquire) != 0
                        && runtime.active_read_only.load(Ordering::Acquire)
                    {
                        return;
                    }
                    let active_or_last = {
                        let active_id = runtime.active_profile_id.lock().unwrap().clone();
                        let state = runtime.state.lock().unwrap();
                        active_id
                            .as_deref()
                            .and_then(|id| state.find_recent(id).cloned())
                            .or_else(|| state.last_project().cloned())
                    };
                    if let Some(mut profile) = active_or_last {
                        profile.read_only = true;
                        let _ =
                            open_profile_or_report_offline(&app_handle, &runtime, profile).await;
                    }
                });
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(runtime)
        .invoke_handler(tauri::generate_handler![
            desktop_get_launcher_state,
            desktop_pick_folder,
            desktop_pick_file,
            desktop_open_project,
            desktop_open_recent,
            desktop_relocate_and_open,
            desktop_remove_recent,
            desktop_clear_offline,
            desktop_return_to_active,
            desktop_get_prefs,
            desktop_set_pref,
            desktop_set_last_hash,
            desktop_show_launcher,
        ])
        .setup(move |app| {
            let init_script = build_init_script(&initial_prefs);
            let nav_port = active_port_for_nav.clone();
            let zoom = desktop_zoom();

            let window = WebviewWindowBuilder::new(
                app,
                MAIN_WINDOW,
                WebviewUrl::App("index.html".into()),
            )
            .title("Repograph — 開啟專案")
            .inner_size(1400.0 * zoom, 900.0 * zoom)
            .min_inner_size(960.0 * zoom, 640.0 * zoom)
            .initialization_script(&init_script)
            .on_navigation(move |url| {
                let allowed_port = nav_port.load(Ordering::Acquire);
                if is_launcher_origin(url) || is_allowed_workspace_origin(url, allowed_port) {
                    return true;
                }
                if matches!(url.scheme(), "http" | "https") {
                    open_in_system_browser(url.as_str());
                }
                false
            })
            .build()?;
            if zoom > 1.0 {
                window.set_zoom(zoom)?;
            }

            let app_for_close = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let runtime = app_for_close.state::<DesktopRuntime>();
                    if !runtime.shutting_down.load(Ordering::SeqCst) {
                        api.prevent_close();
                        trigger_graceful_exit(app_for_close.clone());
                    }
                }
            });

            let runtime_state = app.state::<DesktopRuntime>();
            rebuild_menu(app.handle(), &runtime_state);

            app.on_menu_event(|app_handle, event| match event.id().as_ref() {
                "open-launcher" => {
                    let runtime = app_handle.state::<DesktopRuntime>();
                    let _ = navigate_to_launcher(app_handle, &runtime);
                }
                "reload" => {
                    if let Some(win) = app_handle.get_webview_window(MAIN_WINDOW) {
                        let _ = win.eval("window.location.reload()");
                    }
                }
                "open-browser" => {
                    let runtime = app_handle.state::<DesktopRuntime>();
                    let port = runtime.active_port.load(Ordering::Acquire);
                    if port != 0 {
                        let active_id = runtime.active_profile_id.lock().unwrap().clone();
                        let hash = active_id
                            .as_deref()
                            .and_then(|id| {
                                runtime
                                    .state
                                    .lock()
                                    .unwrap()
                                    .find_recent(id)
                                    .map(|p| p.last_hash.clone())
                            })
                            .unwrap_or_default();
                        let url = if hash.starts_with("#/") {
                            format!("http://127.0.0.1:{port}/{hash}")
                        } else {
                            format!("http://127.0.0.1:{port}/")
                        };
                        open_in_system_browser(&url);
                    }
                }
                "quit" => {
                    trigger_graceful_exit(app_handle.clone());
                }
                id if id.starts_with("recent:") => {
                    let profile_id = id.trim_start_matches("recent:").to_owned();
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let runtime = app_clone.state::<DesktopRuntime>();
                        let profile = runtime
                            .state
                            .lock()
                            .unwrap()
                            .find_recent(&profile_id)
                            .cloned();
                        if let Some(profile) = profile {
                            let _ =
                                open_profile_or_report_offline(&app_clone, &runtime, profile).await;
                        }
                    });
                }
                _ => {}
            });

            // Auto-open CLI target or last used project & view on startup.
            let app_for_boot = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let runtime = app_for_boot.state::<DesktopRuntime>();
                let cli = DesktopCli::parse_from_args(std::env::args_os());
                let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                let last = runtime.state.lock().unwrap().last_project().cloned();
                match cli.resolve_startup(&cwd, last.as_ref()) {
                    StartupResolution::ShowLauncher => {}
                    StartupResolution::Reject(reason) => {
                        eprintln!("repograph-desktop: {reason}");
                    }
                    StartupResolution::OpenTarget(target) => {
                        let issues = check_target_availability(&target);
                        if !issues.is_empty() {
                            let name =
                                resolve_project_name(&target.root, target.config.as_deref());
                            let placeholder = ProjectProfile {
                                id: String::new(),
                                name,
                                root: target.root,
                                config: target.config,
                                catalog: target.catalog,
                                read_only: target.read_only,
                                judge: target.judge,
                                last_hash: String::new(),
                                last_opened_at: String::new(),
                                catalog_existed: false,
                            };
                            *runtime.offline.lock().unwrap() = Some(OfflineNotice {
                                profile: placeholder,
                                issues,
                            });
                            let _ = navigate_to_launcher(&app_for_boot, &runtime);
                            return;
                        }
                        let _ = open_target_safely(&app_for_boot, &runtime, target, None).await;
                    }
                    StartupResolution::OpenProfile(profile) => {
                        let _ =
                            open_profile_or_report_offline(&app_for_boot, &runtime, profile).await;
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Repograph desktop application");
}
