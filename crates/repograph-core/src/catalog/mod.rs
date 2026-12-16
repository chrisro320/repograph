mod content;
mod metadata;
mod ops;
mod store;
pub mod suggestions;
pub use ops::fulfilled;
pub use crate::rename::AssetImports;
pub use store::{CatalogClock, CatalogStore, CatalogUndoResult, DiscardUndo, UndoHistory};
pub(crate) use store::backup_path;

pub struct Edit<T> {
    pub(crate) item: T,
    pub(crate) changed: bool,
}

impl<T> Edit<T> {
    pub fn new(item: T, changed: bool) -> Self { Self {item, changed} }
    pub fn map<U>(self, f: impl FnOnce(T) -> U) -> Edit<U> {
        Edit {
            item: f(self.item),
            changed: self.changed,
        }
    }
}
