use image::{DynamicImage, ImageBuffer, ImageError, ImageFormat, ImageReader, Rgba, error::{DecodingError, ImageFormatHint}};
use std::{fs::File, io::{self, BufReader, Cursor, Read, Seek, SeekFrom}};

const MAX_AXIS: u32 = 20_000;
const MAX_ALLOC: usize = 512 * 1024 * 1024;
const MAX_EMBEDDED: usize = 16 * 1024 * 1024;

type Result<T, E = io::Error> = std::result::Result<T, E>;

fn invalid() -> io::Error { io::Error::new(io::ErrorKind::InvalidData, "invalid or unsupported Photoshop image") }
fn u16be(r: &mut impl Read) -> Result<u16> { let mut b = [0; 2]; r.read_exact(&mut b)?; Ok(u16::from_be_bytes(b)) }
fn u32be(r: &mut impl Read) -> Result<u32> { let mut b = [0; 4]; r.read_exact(&mut b)?; Ok(u32::from_be_bytes(b)) }
fn u64be(r: &mut impl Read) -> Result<u64> { let mut b = [0; 8]; r.read_exact(&mut b)?; Ok(u64::from_be_bytes(b)) }
fn skip(r: &mut (impl Read + Seek), size: u64, end: u64) -> Result<()> {
    let next = r.stream_position()?.checked_add(size).filter(|&n| n <= end).ok_or_else(invalid)?;
    r.seek(SeekFrom::Start(next))?;
    Ok(())
}

struct Header { version: u16, channels: usize, width: u32, height: u32, depth: u16, mode: u16 }

fn header(r: &mut (impl Read + Seek)) -> Result<Header> {
    r.seek(SeekFrom::Start(0))?;
    let mut sig = [0; 4];
    r.read_exact(&mut sig)?;
    if &sig != b"8BPS" { return Err(invalid()); }
    let version = u16be(r)?;
    let mut reserved = [0; 6];
    r.read_exact(&mut reserved)?;
    let channels = usize::from(u16be(r)?);
    let height = u32be(r)?;
    let width = u32be(r)?;
    let depth = u16be(r)?;
    let mode = u16be(r)?;
    if !matches!(version, 1 | 2) || reserved != [0; 6] || !(1..=56).contains(&channels)
        || width == 0 || height == 0 || width > MAX_AXIS || height > MAX_AXIS { return Err(invalid()); }
    Ok(Header { version, channels, width, height, depth, mode })
}

fn resources(r: &mut (impl Read + Seek), end: u64) -> Result<(Option<(u64, usize)>, u64)> {
    let color_len = u64::from(u32be(r)?);
    skip(r, color_len, end)?;
    let size = u64::from(u32be(r)?);
    let resources_end = r.stream_position()?.checked_add(size).filter(|&n| n <= end).ok_or_else(invalid)?;
    let mut thumbnail = None;
    while r.stream_position()? < resources_end {
        let mut sig = [0; 4];
        r.read_exact(&mut sig)?;
        if &sig != b"8BIM" { return Err(invalid()); }
        let id = u16be(r)?;
        let mut name_len = [0];
        r.read_exact(&mut name_len)?;
        let name_size = u64::from(name_len[0]);
        skip(r, name_size + ((name_size + 1) % 2), resources_end)?;
        let len = u32be(r)? as usize;
        let start = r.stream_position()?;
        skip(r, len as u64 + (len % 2) as u64, resources_end)?;
        if id == 1036 && (28..=MAX_EMBEDDED + 28).contains(&len) { thumbnail = Some((start, len)); }
    }
    Ok((thumbnail, resources_end))
}

fn unpack(r: &mut impl Read, row: &mut [u8], len: u32) -> Result<()> {
    let mut source = r.take(u64::from(len));
    let mut pos = 0;
    while pos < row.len() {
        let mut control = [0];
        source.read_exact(&mut control)?;
        match control[0] as i8 {
            n @ 0..=127 => {
                let count = n as usize + 1;
                let dst = row.get_mut(pos..pos + count).ok_or_else(invalid)?;
                source.read_exact(dst)?;
                pos += count;
            }
            n @ -127..=-1 => {
                let count = (1i16 - i16::from(n)) as usize;
                let mut value = [0];
                source.read_exact(&mut value)?;
                row.get_mut(pos..pos + count).ok_or_else(invalid)?.fill(value[0]);
                pos += count;
            }
            _ => (),
        }
    }
    io::copy(&mut source, &mut io::sink())?;
    if source.limit() != 0 { return Err(invalid()); }
    Ok(())
}

fn composite(r: &mut (impl Read + Seek), h: &Header, end: u64) -> Result<DynamicImage> {
    let section = if h.version == 2 { u64be(r)? } else { u64::from(u32be(r)?) };
    skip(r, section, end)?;
    let base = match h.mode { 1 => 1, 3 => 3, 4 => 4, _ => return Err(invalid()) };
    if h.channels < base || !matches!(h.depth, 8 | 16) { return Err(invalid()); }
    let needed = h.channels.min(base + 1);
    let width = h.width as usize;
    let height = h.height as usize;
    let row_size = width.checked_mul(usize::from(h.depth / 8)).ok_or_else(invalid)?;
    let output_size = width.checked_mul(height).and_then(|n| n.checked_mul(4)).ok_or_else(invalid)?;
    let compression = u16be(r)?;
    let lengths_size = if compression == 1 { needed.checked_mul(height).and_then(|n| n.checked_mul(4)).ok_or_else(invalid)? } else { 0 };
    if output_size.checked_add(row_size).and_then(|n| n.checked_add(lengths_size)).is_none_or(|n| n > MAX_ALLOC) { return Err(invalid()); }
    let mut lengths = Vec::new();
    if compression == 1 {
        let count = needed.checked_mul(height).ok_or_else(invalid)?;
        lengths.try_reserve_exact(count).map_err(|_| invalid())?;
        for _ in 0..count { lengths.push(if h.version == 2 { u32be(r)? } else { u32::from(u16be(r)?) }); }
        let remaining = (h.channels - needed).checked_mul(height).and_then(|n| n.checked_mul(if h.version == 2 { 4 } else { 2 })).ok_or_else(invalid)?;
        skip(r, remaining as u64, end)?;
    } else if compression != 0 { return Err(invalid()); }
    let mut pixels = Vec::new();
    pixels.try_reserve_exact(output_size).map_err(|_| invalid())?;
    pixels.resize(output_size, 255);
    let mut row = Vec::new();
    row.try_reserve_exact(row_size).map_err(|_| invalid())?;
    row.resize(row_size, 0);
    for channel in 0..needed {
        for y in 0..height {
            if compression == 0 { r.read_exact(&mut row)?; } else { unpack(r, &mut row, lengths[channel * height + y])?; }
            for x in 0..width {
                let value = row[x * usize::from(h.depth / 8)];
                let p = &mut pixels[(y * width + x) * 4..][..4];
                if h.mode == 1 && channel == 0 { p[..3].fill(value); }
                else if h.mode == 4 && channel == 3 {
                    for component in &mut p[..3] {
                        *component = ((u16::from(*component) * u16::from(value) + 127) / 255) as u8;
                    }
                }
                else if channel == base { p[3] = value; }
                else { p[channel] = value; }
            }
        }
    }
    let image = ImageBuffer::<Rgba<u8>, _>::from_raw(h.width, h.height, pixels).ok_or_else(invalid)?;
    Ok(DynamicImage::ImageRgba8(image))
}

fn embedded(r: &mut (impl Read + Seek), thumb: (u64, usize)) -> Result<DynamicImage> {
    r.seek(SeekFrom::Start(thumb.0))?;
    if u32be(r)? != 1 { return Err(invalid()); }
    let _width = u32be(r)?;
    let _height = u32be(r)?;
    let _row = u32be(r)?;
    let _size = u32be(r)?;
    let compressed = u32be(r)? as usize;
    let _bits = u16be(r)?;
    let _planes = u16be(r)?;
    if compressed == 0 || compressed > thumb.1 - 28 || compressed > MAX_EMBEDDED { return Err(invalid()); }
    let mut data = Vec::new();
    data.try_reserve_exact(compressed).map_err(|_| invalid())?;
    data.resize(compressed, 0);
    r.read_exact(&mut data)?;
    let mut reader = ImageReader::with_format(Cursor::new(data), ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_AXIS);
    limits.max_image_height = Some(MAX_AXIS);
    limits.max_alloc = Some((MAX_ALLOC - compressed) as u64);
    reader.limits(limits);
    reader.decode().map_err(|_| invalid())
}

pub(super) fn decode(input: &File) -> std::result::Result<DynamicImage, ImageError> {
    let result = (|| -> Result<DynamicImage> {
        let end = input.metadata()?.len();
        let mut r = BufReader::new(input);
        let h = header(&mut r)?;
        let (thumbnail, _) = resources(&mut r, end)?;
        match composite(&mut r, &h, end) {
            Ok(image) => Ok(image),
            Err(error) => thumbnail.and_then(|thumb| embedded(&mut r, thumb).ok()).ok_or(error),
        }
    })();
    result.map_err(|error| ImageError::Decoding(DecodingError::new(ImageFormatHint::Unknown, error)))
}
