use std::{
    fs,
    io::{self, Read},
    path::Path,
};
pub(super) fn dimensions(path: &Path, ext: &str) -> Option<(usize, usize)> {
    from_file(&fs::File::open(path).ok()?, ext)
}
pub(super) fn from_file(file: &fs::File, ext: &str) -> Option<(usize, usize)> {
    if !ext.eq_ignore_ascii_case("svg") {
        return imagesize::reader_size(io::BufReader::new(file)).ok().map(|s| (s.width, s.height));
    }
    let input = io::BufReader::new(file.take(64 * 1024));
    let mut reader = quick_xml::Reader::from_reader(input);
    let mut buf = Vec::new();
    loop {
        use quick_xml::events::Event;
        match reader.read_event_into(&mut buf).ok()? {
            Event::Start(e) | Event::Empty(e) => {
                if e.local_name().as_ref() != "svg" {
                    return None;
                }
                let (mut w, mut h, mut view) = (None, None, None);
                let positive =
                    |s: &str| s.parse::<f64>().ok().filter(|n| n.is_finite() && *n > 0.0);
                for a in e.attributes() {
                    let a = a.ok()?;
                    let v = a.value.trim();
                    match a.key.as_ref() {
                        "width" => w = positive(v.trim_end_matches("px")),
                        "height" => h = positive(v.trim_end_matches("px")),
                        "viewBox" => {
                            let mut coords = v
                                .split(|c: char| c.is_ascii_whitespace() || c == ',')
                                .filter(|s| !s.is_empty())
                                .skip(2);
                            view = coords
                                .next()
                                .and_then(positive)
                                .zip(coords.next().and_then(positive));
                        }
                        _ => (),
                    }
                }
                let (w, h) = match (w, h, view) {
                    (Some(w), Some(h), _) => (w, h),
                    (Some(w), None, Some((vw, vh))) => (w, w * vh / vw),
                    (None, Some(h), Some((vw, vh))) => (h * vw / vh, h),
                    (None, None, Some(size)) => size,
                    _ => return None,
                };
                return Some((w.round() as usize, h.round() as usize));
            }
            Event::Eof => return None,
            _ => buf.clear(),
        }
    }
}
