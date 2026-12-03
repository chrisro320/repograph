pub(super) fn valid(host: &str, port: u16) -> bool {
    host.rsplit_once(':').is_some_and(|(name, p)| {
        matches!(name, "127.0.0.1" | "localhost" | "[::1]")
            && p.parse::<u16>() == Ok(port)
            && !p.starts_with('0')
    })
}
