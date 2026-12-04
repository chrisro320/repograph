use crate::{
    api::{AssetSet, FileKind, SetRole},
    kinds::extension,
};
use SetRole::*;

const ROLE_WORDS: &[(SetRole, &[&str])] = &[
    (Wireframe, &["wireframe", "wireframes", "wire"]),
    (
        Reference,
        &[
            "compare",
            "comparison",
            "comparisons",
            "ref",
            "refs",
            "reference",
            "references",
            "feedback",
        ],
    ),
    (
        Concept,
        &["concept", "concepts", "sketch", "sketches", "ideation"],
    ),
    (
        Screenshot,
        &[
            "screenshot",
            "screenshots",
            "ingame",
            "gameplay",
            "game",
            "capture",
            "captures",
        ],
    ),
    (
        Texture,
        &[
            "texture",
            "textures",
            "albedo",
            "normal",
            "roughness",
            "metallic",
            "orm",
            "basecolor",
            "atlas",
        ],
    ),
    (
        Render,
        &[
            "render",
            "renders",
            "rendered",
            "turntable",
            "turntables",
            "preview",
            "previews",
            "blockout",
        ],
    ),
];

pub(super) fn words(mut s: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        s = s.trim_start_matches(|c: char| !c.is_alphanumeric());
        if s.is_empty() {
            return None;
        }
        let mut lower = false;
        let end = s
            .char_indices()
            .find_map(|(i, c)| {
                let boundary = !c.is_alphanumeric() || (lower && c.is_uppercase());
                lower = c.is_lowercase();
                boundary.then_some(i)
            })
            .unwrap_or(s.len());
        let (word, tail) = s.split_at(end);
        s = tail;
        Some(word)
    })
}
pub(super) fn role_word(word: &str) -> Option<usize> {
    ROLE_WORDS
        .iter()
        .position(|(_, words)| words.iter().any(|w| word.eq_ignore_ascii_case(w)))
}
pub(crate) fn role(set: &AssetSet, path: &str, kind: FileKind) -> SetRole {
    if let Some(r) = set.roles.get(path) {
        return *r;
    }
    match kind {
        FileKind::Model => Model,
        FileKind::Video => Video,
        FileKind::Audio => Audio,
        _ => {
            let stem = path.rsplit_once('.').map_or(path, |(p, _)| p);
            // Specific descriptions (a wireframe render, for example) beat a generic render token.
            stem.rsplit('/')
                .find_map(|component| words(component).filter_map(role_word).min())
                .map(|i| ROLE_WORDS[i].0)
                .unwrap_or(Image)
        }
    }
}
pub(super) fn rank(path: &str, kind: FileKind, role: SetRole) -> (bool, u8) {
    let raster = kind == FileKind::Image && !extension(path).eq_ignore_ascii_case("svg");
    (
        !raster,
        match role {
            Concept => 0,
            Render => 1,
            Screenshot => 2,
            Image => 3,
            Wireframe => 4,
            Reference => 5,
            Texture => 6,
            Video => 7,
            Audio => 8,
            Model => 9,
        },
    )
}
