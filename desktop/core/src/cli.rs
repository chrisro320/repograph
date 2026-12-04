use crate::config::{LaunchTarget, ProjectProfile};
use clap::Parser;
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Parser)]
#[command(
    name = "repograph-desktop",
    about = "Repograph 桌面版（本機專案素材與文件典藏圖錄）",
    ignore_errors = true
)]
pub struct DesktopCli {
    /// 要直接開啟的專案資料夾
    pub path: Option<PathBuf>,

    /// 外部設定檔（repograph.toml）
    #[arg(long)]
    pub config: Option<PathBuf>,

    /// 外部清冊檔（catalog.json）
    #[arg(long)]
    pub catalog: Option<PathBuf>,

    /// 唯讀模式，不允許寫入清冊或清理檔案
    #[arg(long)]
    pub read_only: bool,

    /// 輔助判斷模型名稱（可選）
    #[arg(long)]
    pub judge: Option<String>,

    /// 強制顯示專案啟動器，不自動開啟上次專案
    #[arg(long)]
    pub launcher: bool,
}

impl DesktopCli {
    pub fn parse_from_args<I, S>(args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<std::ffi::OsString> + Clone,
    {
        Self::try_parse_from(args).unwrap_or_default()
    }

    pub fn to_launch_target(&self, cwd: &Path) -> Option<LaunchTarget> {
        let raw_root = self.path.as_ref()?;
        let root = resolve_against(cwd, raw_root);
        let config = self.config.as_deref().map(|p| resolve_against(cwd, p));
        let catalog = self.catalog.as_deref().map(|p| resolve_against(cwd, p));
        Some(LaunchTarget {
            root,
            config,
            catalog,
            read_only: self.read_only,
            judge: self.judge.clone(),
        })
    }

    /// Resolves what the desktop app should open on startup.
    /// Explicit `--read-only` without a path forces read-only on the last project (never silently writable);
    /// `--config` / `--catalog` without a path is rejected instead of pairing with an unrelated recent repo.
    pub fn resolve_startup(
        &self,
        cwd: &Path,
        last_project: Option<&ProjectProfile>,
    ) -> StartupResolution {
        if self.launcher {
            return StartupResolution::ShowLauncher;
        }
        if let Some(target) = self.to_launch_target(cwd) {
            return StartupResolution::OpenTarget(target);
        }
        if self.config.is_some() || self.catalog.is_some() {
            return StartupResolution::Reject(
                "指定 --config 或 --catalog 時必須一併提供專案資料夾路徑。".into(),
            );
        }
        match last_project {
            Some(profile) => {
                let mut resolved = profile.clone();
                if self.read_only {
                    resolved.read_only = true;
                }
                if let Some(judge) = self
                    .judge
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    resolved.judge = Some(judge.to_owned());
                }
                StartupResolution::OpenProfile(resolved)
            }
            None => StartupResolution::ShowLauncher,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StartupResolution {
    ShowLauncher,
    OpenTarget(LaunchTarget),
    OpenProfile(ProjectProfile),
    Reject(String),
}

fn resolve_against(cwd: &Path, path: &Path) -> PathBuf {
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    std::path::absolute(&joined).unwrap_or(joined)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_project_path_and_external_options() {
        let cli = DesktopCli::parse_from_args([
            "repograph-desktop",
            "./game",
            "--config",
            "/etc/repograph/game.toml",
            "--catalog",
            "data/catalog.json",
            "--read-only",
        ]);
        let target = cli.to_launch_target(Path::new("/work")).unwrap();
        assert_eq!(target.root, PathBuf::from("/work/game"));
        assert_eq!(target.config, Some(PathBuf::from("/etc/repograph/game.toml")));
        assert_eq!(
            target.catalog,
            Some(PathBuf::from("/work/data/catalog.json"))
        );
        assert!(target.read_only);
    }

    #[test]
    fn ignores_unknown_desktop_launcher_flags() {
        let cli = DesktopCli::parse_from_args(["repograph-desktop", "--unknown-flag"]);
        assert!(cli.path.is_none());
        assert!(!cli.launcher);
    }

    #[test]
    fn read_only_without_path_forces_read_only_on_last_project() {
        let last = ProjectProfile {
            id: "p1".into(),
            name: "Demo".into(),
            root: PathBuf::from("/work/demo"),
            config: Some(PathBuf::from("/work/demo.toml")),
            catalog: Some(PathBuf::from("/work/catalog.json")),
            read_only: false,
            judge: None,
            last_hash: "#/assets".into(),
            last_opened_at: String::new(),
            catalog_existed: true,
        };
        let cli = DesktopCli::parse_from_args(["repograph-desktop", "--read-only"]);
        match cli.resolve_startup(Path::new("/work"), Some(&last)) {
            StartupResolution::OpenProfile(profile) => {
                assert!(profile.read_only);
                assert_eq!(profile.root, last.root);
                assert_eq!(profile.last_hash, "#/assets");
            }
            other => panic!("expected read-only OpenProfile, got {other:?}"),
        }

        assert_eq!(
            cli.resolve_startup(Path::new("/work"), None),
            StartupResolution::ShowLauncher
        );
    }

    #[test]
    fn external_config_or_catalog_without_path_is_rejected() {
        let cli = DesktopCli::parse_from_args(["repograph-desktop", "--config", "/tmp/a.toml"]);
        assert!(matches!(
            cli.resolve_startup(Path::new("/work"), None),
            StartupResolution::Reject(_)
        ));
    }
}
