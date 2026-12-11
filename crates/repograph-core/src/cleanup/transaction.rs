use super::disk::Entry;
use crate::{error::DomainError, identity::Identity};
use anyhow::{Context, Result, ensure};
use crate::platform_fs::single_link;
use std::collections::HashMap;
pub(super) struct Moves {
    done: Vec<(Entry, Entry)>,
    hardlinks: HashMap<(u64, u64), (Identity, Identity)>,
}
impl Moves {
    pub(super) fn transaction<T>(f: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        let mut tx = Self {
            done: vec![],
            hardlinks: HashMap::new(),
        };
        match f(&mut tx) {
            Ok(v) => Ok(v),
            Err(e) => {
                let mut failures = vec![];
                for (src, dst) in tx.done.iter().rev() {
                    if let Err(r) = dst.rename_to(src) {
                        failures.push(format!("{r:#}"))
                    }
                }
                if failures.is_empty() {
                    Err(e)
                } else {
                    Err(e).context(format!(
                        "rollback incomplete; recover the retained batch: {}",
                        failures.join("; ")
                    ))
                }
            }
        }
    }
    pub(super) fn move_one(&mut self, src: Entry, dst: Entry, id: Identity) -> Result<()> {
        let file = src.open()?;
        let m = file.metadata()?;
        let current = Identity::file(&file)?;
        let inode = current.inode;
        let shared = !single_link(&file)?;
        if current != id && self.hardlinks.get(&inode) != Some(&(id, current)) {
            return Err(DomainError::SourceChanged(src.name.clone()).into());
        }
        src.rename_to(&dst)?;
        self.done.push((src, dst));
        let (_, dst) = self.done.last().unwrap();
        let moved_file = dst.open()?;
        let moved = moved_file.metadata()?;
        let moved_id = Identity::file(&moved_file)?;
        ensure!(
            inode == moved_id.inode
                && m.len() == moved.len()
                && m.modified()? == moved.modified()?,
            "file changed during rename"
        );
        if shared {
            self.hardlinks
                .entry(inode)
                .and_modify(|v| v.1 = moved_id)
                .or_insert_with(|| (id, moved_id));
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::cleanup::disk::Dir;
    #[test]
    fn mid_batch_rename_failure_rolls_back_files_and_sidecars_without_overwriting() {
        let d = tempfile::tempdir().unwrap();
        let root = Dir::at(d.path()).unwrap();
        let dst = root.create_new("trash").unwrap();
        for p in ["asset.png", "asset.png.import", "other.png"] {
            std::fs::write(d.path().join(p), p).unwrap();
        }
        std::fs::write(d.path().join("trash/other.png"), "occupied").unwrap();
        let result = Moves::transaction(|tx| {
            for p in ["asset.png", "asset.png.import", "other.png"] {
                let src = root.end(p, false)?;
                let id = Identity::file(&src.open()?)?;
                tx.move_one(src, dst.end(p, false)?, id)?;
            }
            Ok(())
        });
        assert!(result.is_err());
        for p in ["asset.png", "asset.png.import", "other.png"] {
            assert_eq!(std::fs::read_to_string(d.path().join(p)).unwrap(), p)
        }
        assert_eq!(
            std::fs::read_to_string(d.path().join("trash/other.png")).unwrap(),
            "occupied"
        );
        assert!(!d.path().join("trash/asset.png").exists());
    }
}
