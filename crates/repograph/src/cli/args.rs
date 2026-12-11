use clap::{Parser, Subcommand};
use repograph_core::api::{AssetStatus, Priority};
use std::path::PathBuf;
#[derive(Parser)]
#[command(
    name = "repograph",
    version = repograph_server::BUILD_VERSION_LABEL,
    about = "Read a repository as zones, references, assets and review decisions"
)]
pub(super) struct Cli {
    #[arg(long, global = true, value_name = "FILE")]
    pub(super) config: Option<PathBuf>,
    #[arg(long, global = true, value_name = "FILE")]
    pub(super) catalog: Option<PathBuf>,
    #[arg(long, global = true, value_name = "LOCALE", value_parser = parse_locale, help = "Message language: en, zh-CN or zh-TW (default: REPOGRAPH_LANG, then LANG)")]
    pub(super) lang: Option<repograph_core::i18n::Locale>,
    #[command(subcommand)]
    pub(super) command: Command,
}
fn parse_locale(tag: &str) -> Result<repograph_core::i18n::Locale, String> {
    repograph_core::i18n::Locale::parse(tag).ok_or_else(|| repograph_core::tr!("cli.unsupported_language", tag = format!("{tag:?}")))
}
#[derive(clap::Args)]
pub(crate) struct ServeArgs {
    #[arg(default_value = ".")]
    pub path: PathBuf,
    #[arg(long, default_value_t = 7878)]
    pub port: u16,
    #[arg(long, default_value = "127.0.0.1")]
    pub host: String,
    #[arg(long)]
    pub read_only: bool,
    #[arg(long)]
    pub no_open: bool,
    #[arg(long, value_name = "PLUGIN_ID", help = "Use an enabled classifier extension by ID; omit to select automatically")]
    pub judge: Option<String>,
    #[arg(long, help = "Serve one project without project switching")]
    pub single_project: bool,
}
#[derive(Subcommand)]
pub(super) enum Command {
    Serve(ServeArgs),
    Drift(super::drift::Args),
    #[command(flatten)]
    Extensions(super::extensions::Command),
    #[command(flatten)]
    Modules(super::modules::Command),
    Tree {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        zone: Option<String>,
        #[arg(long, default_value_t = 3)]
        depth: usize,
        #[arg(long)]
        include_noise: bool,
        #[arg(long)]
        json: bool,
    },
    Refs {
        target: String,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Context {
        #[arg(long, num_args = 1.., required = true)]
        paths: Vec<String>,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Hygiene {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long, default_value_t = 10)]
        top: usize,
        #[arg(long)]
        json: bool,
    },
    Catalog {
        #[command(subcommand)]
        action: CatalogCommand,
    },
    Classify {
        #[command(subcommand)]
        action: super::classify::Action,
    },
    Sets {
        #[command(subcommand)]
        action: super::sets::Action,
    },
    Packs {
        #[command(subcommand)]
        action: super::packs::Action,
    },
    Cleanup {
        #[command(subcommand)]
        action: super::cleanup::CleanupCommand,
    },
    Trash {
        #[command(subcommand)]
        action: super::cleanup::TrashCommand,
    },
    Init {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        print: bool,
    },
}
#[derive(Subcommand)]
pub(super) enum CatalogCommand {
    List {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        status: Option<AssetStatus>,
        #[arg(long)]
        json: bool,
    },
    Add {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        title: String,
        #[arg(long)]
        target: String,
        #[arg(long)]
        category: Option<String>,
        #[arg(long, default_value = "normal")]
        priority: Priority,
        #[arg(long, default_value = "")]
        prompt: String,
        #[arg(long, default_value = "")]
        used_in: String,
    },
    SetStatus {
        #[arg(num_args = 2..=3, value_name = "[PATH] TARGET STATUS")]
        args: Vec<String>,
        #[arg(long)]
        note: Option<String>,
    },
}
