use super::*;
static GODOT: LazyLock<Regex> = LazyLock::new(|| {
    re(r#""(res://[^"\r\n]*)"|'(res://[^'\r\n]*)'|(res://[^\s"'`<>\[\](){}，。；、｜）]+)"#)
});
pub(super) fn collect(text: &str, hits: &mut Vec<Hit>) {
    capture_hits(text, 0, &GODOT, RefKind::GodotRes, hits);
}
