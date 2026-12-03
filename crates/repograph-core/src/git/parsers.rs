//! Git -z plumbing emits raw, NUL-delimited paths without shell quoting.
pub(crate) fn paths(bytes: &[u8]) -> impl Iterator<Item = &str> {
    bytes
        .split(|&b| b == 0)
        .filter(|p| !p.is_empty())
        .filter_map(|p| std::str::from_utf8(p).ok())
}
