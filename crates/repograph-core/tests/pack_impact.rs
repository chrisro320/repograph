use repograph_core::{api::{AssetMeta, CatalogFile, FieldValue}, config::Settings, impact::PackImpact, index::Index};
use std::{fs, path::Path, time::{Duration, Instant}};

fn put(root: &Path, path: &str, text: &str) {
    let p = root.join(path);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}
fn preview(root: &Path, rules: &str, project: &str, files: &[(&str, &str)]) -> Index {
    put(root, "repograph.toml", project);
    put(root, ".repograph/packs/trial.toml", &format!("[pack]\nname='trial'\nlabel='Trial'\ndescription=''\npack_version=2\ndetect=['repograph.toml']\n{rules}"));
    for &(path, text) in files { put(root, path, text); }
    Index::build(root.into(), Settings::load_choosing(root, None, Default::default()).unwrap()).unwrap()
}
fn estimate(i: &Index, c: &CatalogFile) -> PackImpact {
    i.pack_impact("trial", c, Instant::now() + Duration::from_secs(5)).unwrap().unwrap()
}
#[test]
fn estimates_changes_to_scanned_files_not_hypothetical_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let index = preview(root, r#"
[kinds]
mesh = 'model'
[zones.stable]
paths = ['work/stable']
role = 'production'
[scan]
exclude = ['scratch']
noise_files = ['*.aux']
[cleanup]
sidecars = ['{path}.aux']
[[families]]
id='layers'
label='Layers'
pattern='^(.+)_[abc]\.mesh$'
[[units]]
id='record'
label='Record'
manifest='INDEX.md'
roots=['work/*']
[[review.fields]]
id='keep'
label='Keep'
type='bool'
protects=true
protect_label='Keep'
"#, "[zones.work]\npaths=['work']\nrole='experiment'", &[("work/stable/item", ""), ("work/demo/INDEX.md", ""), ("work/hero_a.mesh", ""), ("work/hero_b.mesh", ""), ("work/hero_c.mesh", ""), ("work/hero_c.mesh.aux", ""), ("work/scratch/lost.mesh", "")]);
    put(root, "work/after_scan.mesh", "");
    let mut catalog = CatalogFile::default();
    let mut meta = AssetMeta::default();
    meta.fields.insert("keep".into(), FieldValue::Bool(true));
    catalog.assets.insert("work/hero_a.mesh".into(), meta);
    let m = estimate(&index, &catalog);
    assert_eq!(m.kind_changed.count, 3);
    assert_eq!(m.zone_changed.examples, ["work/stable/item"]);
    assert_eq!(m.units_added.examples, ["work/demo/INDEX.md"]);
    assert_eq!(m.family_pairs_added.count, 3);
    assert_eq!(m.sidecar_pairs_added.examples, ["work/hero_c.mesh.aux"]);
    assert_eq!(m.newly_protected.examples, ["work/hero_a.mesh", "work/stable/item"]);
    assert_eq!(m.newly_excluded.examples, ["work/scratch/lost.mesh", "work/hero_c.mesh.aux"]);
    assert!(index.pack_impact("trial", &catalog, Instant::now()).unwrap().is_none());
}
#[test]
fn resolver_replays_existing_broken_rows_without_reopening_the_source() {
    let temp = tempfile::tempdir().unwrap();
    let i = preview(temp.path(), "[[references.resolvers]]\nkind='file_stem'\npattern='key'\nextension='shape'", r#"
[[references.patterns]]
id='key'
label='Key'
regex='token="([^"]+)"'
extensions=['json']
[zones.work]
paths=['work']
role='experiment'
"#, &[("tokens.json", "token=\"gear\""), ("work/gear.shape", "")]);
    fs::remove_file(temp.path().join("tokens.json")).unwrap();
    let m = estimate(&i, &CatalogFile::default());
    assert_eq!(m.broken_refs_resolved.examples, ["tokens.json"]);
    assert_eq!(m.newly_protected.examples, ["work/gear.shape"]);
}

#[test]
fn changed_patterns_match_the_existing_broken_occurrence_not_every_new_edge() {
    let dir = tempfile::tempdir().unwrap();
    let i = preview(dir.path(), r#"
[[references.patterns]]
id='brush'
label='Brush'
regex='brush="([^"]+)"'
extensions=['json']
try=['/brushes/{path}']
"#, "", &[("scene.json", r#"brush="./pen.png" brush="file""#), ("brushes/pen.png", ""), ("brushes/file", "")]);
    let m = estimate(&i, &CatalogFile::default());
    assert_eq!(m.broken_refs_resolved.count, 1);
    assert_eq!(m.broken_refs_resolved.examples, ["scene.json"]);
}
