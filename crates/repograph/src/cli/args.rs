use clap::{Parser, Subcommand};
use repograph_core::api::{AssetStatus, Priority};
use std::path::PathBuf;
#[derive(Parser)]
#[command(
    name = "repograph",
    version,
    about = "Read a repository as zones, references, assets and review decisions"
)]
pub(super) struct Cli {
    /// Use an external repograph.toml instead of the repository's configuration.
    #[arg(long, global = true, value_name = "FILE")]
    pub(super) config: Option<PathBuf>,
    /// Read/write the catalog here instead of .repograph/catalog.json.
    #[arg(long, global = true, value_name = "FILE")]
    pub(super) catalog: Option<PathBuf>,
    #[command(subcommand)]
    pub(super) command: Command,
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
    /// External re-homing command (program and whitespace-separated arguments, never a shell).
    #[arg(long, value_name = "COMMAND")]
    pub judge: Option<String>,
}
#[derive(Subcommand)]
pub(super) enum Command {
    /// Open the local web console (loopback only).
    Serve(ServeArgs),
    /// Low-noise semantic outline; noise still contributes to every total.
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
    /// Find references to/from a repository-relative file or directory.
    Refs {
        target: String,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long)]
        json: bool,
    },
    /// Report size hotspots, identical content, unreferenced media and broken paths.
    Hygiene {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long, default_value_t = 10)]
        top: usize,
        #[arg(long)]
        json: bool,
    },
    /// Manage planned and existing media without modifying the assets themselves.
    Catalog {
        #[command(subcommand)]
        action: CatalogCommand,
    },
    /// Prepare classification work orders and review suggestions.
    Classify {
        #[command(subcommand)]
        action: super::classify::Action,
    },
    /// Group related media across folders and review them together.
    Sets {
        #[command(subcommand)]
        action: super::sets::Action,
    },
    /// Inspect the cleanup basket or move confirmed items into reversible trash.
    Cleanup {
        #[command(subcommand)]
        action: super::cleanup::CleanupCommand,
    },
    /// List, restore or permanently purge a trash batch.
    Trash {
        #[command(subcommand)]
        action: super::cleanup::TrashCommand,
    },
    /// Infer a repograph.toml; never overwrite an existing configuration.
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
    /// Set a planned ID's or an existing media file's status: [PATH] TARGET STATUS.
    SetStatus {
        #[arg(num_args = 2..=3, value_name = "[PATH] TARGET STATUS")]
        args: Vec<String>,
        #[arg(long)]
        note: Option<String>,
    },
}
