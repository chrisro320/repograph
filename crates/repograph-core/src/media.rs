use crate::platform::read_at;
use std::{fs::File, io};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Png,
    Jpeg,
    Webp,
    Gif,
    Bmp,
    Tga,
    Ico,
    Psd,
    Svg,
    Avif,
    Glb,
    Mp4,
    Mov,
    Webm,
    Mkv,
    Wav,
    Ogg,
    Flac,
    Mp3,
    M4a,
}
impl Format {
    pub fn probe(input: &File) -> io::Result<Option<Self>> {
        let mut buf = [0; 512];
        let n = loop {
            match read_at(input, &mut buf, 0) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                r => break r?,
            }
        };
        Ok(Self::detect(&buf[..n]))
    }
    pub(crate) fn detect(b: &[u8]) -> Option<Self> {
        use Format::*;
        if b.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Some(Png);
        }
        if b.starts_with(b"8BPS") {
            return Some(Psd);
        }
        if b.starts_with(b"\0\0\x01\0") {
            return Some(Ico);
        }
        if b.starts_with(b"\xff\xd8\xff") {
            return Some(Jpeg);
        }
        if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
            return Some(Gif);
        }
        if b.starts_with(b"RIFF") {
            return match b.get(8..12) {
                Some(b"WEBP") => Some(Webp),
                Some(b"WAVE") => Some(Wav),
                _ => None,
            };
        }
        if b.starts_with(b"glTF") {
            return Some(Glb);
        }
        if b.starts_with(b"OggS") {
            return Some(Ogg);
        }
        if b.starts_with(b"fLaC") {
            return Some(Flac);
        }
        if b.starts_with(b"BM") && b.len() >= 18 {
            return Some(Bmp);
        }
        if b.starts_with(b"ID3")
            || b.first() == Some(&0xff) && b.get(1).is_some_and(|&x| x & 0xe6 == 0xe2)
        {
            return Some(Mp3);
        }
        if b.starts_with(b"\x1a\x45\xdf\xa3") {
            return Some(if b.windows(4).any(|w| w == b"webm") { Webm } else { Mkv });
        }
        if b.get(4..8) == Some(b"ftyp")
            && let Some(major) = b.get(8..12)
        {
            let len = u32::from_be_bytes(b[..4].try_into().unwrap()) as usize;
            let end = if len == 0 { b.len() } else { len.min(b.len()) };
            let compatible = b.get(16..end).unwrap_or_default();
            let is_avif = |s: &[u8]| matches!(s, b"avif" | b"avis");
            return if is_avif(major) || compatible.chunks_exact(4).any(is_avif) {
                Some(Avif)
            } else {
                match major {
                    b"qt  " => Some(Mov),
                    b"M4A " | b"M4B " => Some(M4a),
                    b"isom" | b"mp41" | b"mp42" | b"M4V " | b"avc1" | b"dash" | b"MSNV" => {
                        Some(Mp4)
                    }
                    _ if major.starts_with(b"iso") => Some(Mp4),
                    _ => None,
                }
            };
        }
        let xml = b
            .strip_prefix(b"\xef\xbb\xbf")
            .unwrap_or(b)
            .trim_ascii_start();
        if xml
            .strip_prefix(b"<svg")
            .and_then(|s| s.first())
            .is_some_and(|b| b.is_ascii_whitespace() || matches!(b, b'/' | b'>'))
        {
            return Some(Svg);
        }
        if xml.starts_with(b"<") {
            let mut reader = quick_xml::Reader::from_reader(xml);
            loop {
                use quick_xml::events::Event;
                match reader.read_event() {
                    Ok(Event::Start(e) | Event::Empty(e)) => {
                        return (e.local_name().as_ref() == "svg").then_some(Svg);
                    }
                    Ok(
                        Event::Decl(_)
                        | Event::Comment(_)
                        | Event::PI(_)
                        | Event::DocType(_)
                        | Event::Text(_),
                    ) => (),
                    _ => break,
                }
            }
        }
        if b.len() >= 18
            && matches!((b[1], b[2]), (0, 2 | 3 | 10 | 11) | (1, 1 | 9))
            && b[12..14] != [0, 0]
            && b[14..16] != [0, 0]
            && matches!(b[16], 8 | 15 | 16 | 24 | 32)
        {
            return Some(Tga);
        }
        None
    }
    pub(crate) fn audited(ext: &str) -> Option<Self> {
        use Format::*;
        [Png, Jpeg, Webp, Gif, Glb, Mp4, Mov, Wav, Ogg]
            .into_iter()
            .find(|f| {
                ext.eq_ignore_ascii_case(f.ext())
                    || *f == Jpeg && ext.eq_ignore_ascii_case("jpeg")
                    || *f == Mp4 && ext.eq_ignore_ascii_case("m4v")
            })
    }
    pub(crate) fn ext(self) -> &'static str {
        use Format::*;
        match self {
            Png => "png",
            Jpeg => "jpg",
            Webp => "webp",
            Gif => "gif",
            Bmp => "bmp",
            Tga => "tga",
            Ico => "ico",
            Psd => "psd",
            Svg => "svg",
            Avif => "avif",
            Glb => "glb",
            Mp4 => "mp4",
            Mov => "mov",
            Webm => "webm",
            Mkv => "mkv",
            Wav => "wav",
            Ogg => "ogg",
            Flac => "flac",
            Mp3 => "mp3",
            M4a => "m4a",
        }
    }
    pub fn mime(self) -> &'static str {
        use Format::*;
        match self {
            Png => "image/png",
            Jpeg => "image/jpeg",
            Webp => "image/webp",
            Gif => "image/gif",
            Bmp => "image/bmp",
            Tga => "image/x-tga",
            Ico => "image/x-icon",
            Psd => "image/vnd.adobe.photoshop",
            Svg => "image/svg+xml",
            Avif => "image/avif",
            Glb => "model/gltf-binary",
            Mp4 => "video/mp4",
            Mov => "video/quicktime",
            Webm => "video/webm",
            Mkv => "video/x-matroska",
            Wav => "audio/wav",
            Ogg => "audio/ogg",
            Flac => "audio/flac",
            Mp3 => "audio/mpeg",
            M4a => "audio/mp4",
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detects_header_families_and_accepts_extension_aliases() {
        use Format::*;
        for (bytes, expected) in [
            (b"\x89PNG\r\n\x1a\n".as_slice(), Png),
            (b"\xff\xd8\xff\xe0", Jpeg),
            (b"GIF89a", Gif),
            (b"8BPS\0\x01", Psd),
            (b"\0\0\x01\0", Ico),
            (b"\x1a\x45\xdf\xa3webm", Webm),
            (b"\x1a\x45\xdf\xa3matroska", Mkv),
            (b"RIFF\0\0\0\0WEBP", Webp),
            (b"glTF\x02\0\0\0", Glb),
            (b"\0\0\0\x18ftypisom", Mp4),
            (b"\0\0\0\x18ftypqt  ", Mov),
            (b"RIFF\0\0\0\0WAVE", Wav),
            (b"OggS", Ogg),
            (b"\0\0\0\x18ftypmif1\0\0\0\0avif", Avif),
            (b"<?xml version='1.0'?><!-- note --><svg/>", Svg),
        ] {
            assert_eq!(Format::detect(bytes), Some(expected));
        }
        assert_eq!(Format::audited("JPEG"), Some(Jpeg));
        assert_eq!(Format::audited("m4v"), Some(Mp4));
        assert_eq!(Format::detect(b"not an image"), None);
        assert_eq!(Psd.mime(), "image/vnd.adobe.photoshop");
        assert_eq!(Mkv.mime(), "video/x-matroska");
    }
}
