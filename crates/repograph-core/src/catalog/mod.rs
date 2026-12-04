mod content;
mod metadata;
mod ops;
mod store;
pub mod suggestions;
pub use ops::fulfilled;
pub use store::{CatalogClock, CatalogStore, UndoHistory};
pub(crate) use store::backup_path;

/// Distinguishes accepting a patch from modifying the on-disk catalog.
pub struct Edit<T> {
    pub(crate) item: T,
    pub(crate) changed: bool,
}

impl<T> Edit<T> {
    pub fn map<U>(self, f: impl FnOnce(T) -> U) -> Edit<U> {
        Edit {
            item: f(self.item),
            changed: self.changed,
        }
    }
}
