use crate::{
    api::GitFileState,
    git::runner::{available, command},
};
use std::{collections::HashMap, path::Path};
pub(super) fn git_states(root: &Path) -> anyhow::Result<Option<HashMap<String, GitFileState>>> {
    if !available(root)? {
        return Ok(None);
    }
    fn list(root: &Path, args: &[&str]) -> anyhow::Result<Vec<u8>> {
        let mut argv = vec!["ls-files", "-z"];
        argv.extend(args);
        argv.push("--");
        command(root, &argv)
    }
    // Ignored worktrees can be enormous. Ask for tracked and non-ignored others;
    // git's complement of those sets is ignored, without walking ignored builds twice.
    let (tracked, others) = rayon::join(
        || list(root, &["--cached"]),
        || list(root, &["--others", "--exclude-standard"]),
    );
    let mut states = HashMap::new();
    for (bytes, state) in [
        (others?, GitFileState::Untracked),
        (tracked?, GitFileState::Tracked),
    ] {
        for p in crate::git::parsers::paths(&bytes) {
            states.insert(p.trim_end_matches('/').into(), state);
        }
    }
    Ok(Some(states))
}
