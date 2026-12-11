use repograph_core::{
    outline::{CliDir, CliTree, Counts},
    paths::name,
};
use std::io::{self, Write};

pub(crate) fn plural(count: usize, one: &'static str, other: &'static str) -> &'static str {
    if repograph_core::i18n::current() != repograph_core::i18n::Locale::En { "" }
    else if count == 1 { one } else { other }
}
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
        writeln!(out, "{}", repograph_core::tr!("cli.output_008", arg0 = bytes(dir.bytes), arg1 = dir.files, plural_arg1 = plural(dir.files, "", "s")))?;
        return Ok(());
    }
    write!(out, "{}", repograph_core::tr!("cli.output_009", arg0 = dir.files, arg1 = bytes(dir.bytes), plural_arg0 = plural(dir.files, "", "s")))?;
    if dir.collapsed && !dir.ext_counts.is_empty() {
        write!(out, " · {}", ext_list(&dir.ext_counts))?;
    }
    writeln!(out)?;
    for child in &dir.dirs {
        render(out, child, level + 1)?;
    }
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
        write!(out, "{:child_indent$}", "")?;
        writeln!(out, "{}", repograph_core::tr!("cli.more_files", count = dir.more_files, extensions = ext_list(&dir.remainder)))?;
    }
    Ok(())
}
pub fn print(tree: &CliTree<'_>, out: &mut impl Write) -> io::Result<()> {
    writeln!(out, "{}", repograph_core::tr!("cli.output_013", arg0 = tree.repo, arg1 = bytes(tree.bytes), arg2 = tree.files, plural_arg2 = plural(tree.files, "", "s")))?;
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
            writeln!(out, "{}", repograph_core::tr!("cli.output_014", arg0 = bytes(z.bytes), arg1 = z.files, plural_arg1 = plural(z.files, "", "s")))?;
        } else {
            writeln!(out, "{}", repograph_core::tr!("cli.output_015", arg0 = bytes(z.bytes), arg1 = z.files, plural_arg1 = plural(z.files, "", "s")))?;
            for d in &z.root {
                render(out, d, 1)?;
            }
        }
    }
    Ok(())
}
