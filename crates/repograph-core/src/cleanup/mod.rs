mod apply;
mod basket;
mod deduplicate;
#[cfg(test)]
mod deduplicate_tests;
pub(crate) mod disk;
mod journal;
#[cfg(test)]
mod journal_tests;
mod plan;
pub(crate) mod protection;
mod recovery;
pub(crate) mod sidecars;
mod store;
mod transaction;
mod trash;
mod tx;
pub use tx::{TxBatch, TxEngine, TxKind, TxOperation};
pub use apply::{apply, discard};
pub use basket::{patch_many, patch_one};
pub use deduplicate::{DeduplicateInput, deduplicate};
pub use plan::plan;
pub(crate) use protection::{evidence, reasons};
pub(crate) use trash::held_paths;
pub use trash::{list, purge, restore, restore_undo};
