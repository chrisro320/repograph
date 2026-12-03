use std::{env, fmt::Write, fs, path::PathBuf};

fn main() -> std::io::Result<()> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packs");
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut paths = fs::read_dir(dir)?
        .map(|e| e.map(|v| v.path()))
        .collect::<Result<Vec<_>, _>>()?;
    paths.sort();
    let mut source = String::from("&[\n");
    for path in paths
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "toml"))
    {
        writeln!(
            source,
            "({:?}, include_str!({:?})),",
            path.file_stem().unwrap(),
            path
        )
        .unwrap();
    }
    source.push(']');
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("packs.rs"),
        source,
    )
}
