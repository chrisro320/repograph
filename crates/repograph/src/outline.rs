use repograph_core::{
    outline::{CliDir, CliTree, Counts},
    paths::name,
};
use std::io::{self, Write};
pub fn bytes(n: u64) -> String {
    let (u, scale) = if n >= 1_000_000_000 {
        ("GB", 1e9)
    } else if n >= 1_000_000 {
        ("MB", 1e6)
    } else if n >= 1000 {
        ("kB", 1e3)
    } else {
        return format!("{n} B");
    };
    let value = n as f64 / scale;
    if value >= 10.0 {
        format!("{value:.0} {u}")
    } else {
        format!("{value:.1} {u}")
    }
}
fn ext_list(counts: &Counts<'_>) -> String {
    let mut counts: Vec<_> = counts.iter().collect();
    counts.sort_unstable_by(|(a, x), (b, y)| y.cmp(x).then(a.cmp(b)));
    counts
        .into_iter()
        .map(|(k, v)| format!("{v} {k}"))
        .collect::<Vec<_>>()
        .join(", ")
}
fn render(out: &mut impl Write, dir: &CliDir<'_>, level: usize) -> io::Result<()> {
    let indent = level * 2;
    let label = if dir.path.is_empty() {
        "."
    } else if level == 1 {
        dir.path
    } else {
        name(dir.path)
    };
    write!(out, "{:indent$}{label}/  ", "")?;
    if dir.hidden {
        writeln!(out, "… hidden: {} · {} files", bytes(dir.bytes), dir.files)?;
        return Ok(());
    }
    write!(out, "{} files · {}", dir.files, bytes(dir.bytes))?;
    if dir.collapsed && !dir.ext_counts.is_empty() {
        write!(out, " · {}", ext_list(&dir.ext_counts))?;
    }
    writeln!(out)?;
    for child in &dir.dirs {
        render(out, child, level + 1)?;
    }
    // Pack short names on a line, wrapping long paths instead of one line per file.
    let mut width = 0;
    let child_indent = indent + 2;
    for file in &dir.listed_files {
        let len = file.chars().count();
        if width != 0 && width + 2 + len > 100 {
            writeln!(out)?;
            width = 0;
        }
        if width == 0 {
            write!(out, "{:child_indent$}", "")?;
            width = child_indent;
        } else {
            write!(out, ", ")?;
            width += 2;
        }
        write!(out, "{file}")?;
        width += len;
    }
    if width > 0 {
        writeln!(out)?;
    }
    if dir.more_files > 0 {
        writeln!(
            out,
            "{:child_indent$}… +{} more ({})",
            "",
            dir.more_files,
            ext_list(&dir.remainder)
        )?;
    }
    Ok(())
}
pub fn print(tree: &CliTree<'_>, out: &mut impl Write) -> io::Result<()> {
    writeln!(
        out,
        "{} · {} · {} files",
        tree.repo,
        bytes(tree.bytes),
        tree.files
    )?;
    for z in &tree.zones {
        write!(
            out,
            "\n[{}] {} · {} · {}",
            z.id, z.label, z.role, z.agent_policy
        )?;
        if !z.description.is_empty() {
            write!(out, " · {}", z.description)?;
        }
        if z.hidden {
            writeln!(out, " · … hidden: {} · {} files", bytes(z.bytes), z.files)?;
        } else {
            writeln!(out, " · {} · {} files", bytes(z.bytes), z.files)?;
            for d in &z.root {
                render(out, d, 1)?;
            }
        }
    }
    Ok(())
}
