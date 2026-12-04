use image::{DynamicImage, GenericImageView, GrayImage, Luma, Rgba, imageops};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) struct Fingerprint(u64, u64);

impl Fingerprint {
    pub(crate) fn distance(self, other: Self) -> u32 {
        (self.0 ^ other.0)
            .count_ones()
            .max((self.1 ^ other.1).count_ones())
    }

    pub(crate) fn distinctive(self) -> bool {
        (4..=60).contains(&self.1.count_ones())
    }

    pub(crate) fn band(self, n: usize) -> u16 {
        (self.0 >> (n * 16)) as u16
    }
}

fn rgb_difference(a: &Rgba<u8>, b: &Rgba<u8>) -> u8 {
    (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap()
}

fn dhash(gray: &GrayImage, x: u32, y: u32, w: u32, h: u32) -> (u64, u8) {
    let grid = imageops::resize(&*gray.view(x, y, w, h), 9, 8, imageops::FilterType::Triangle);
    let mut bits = 0;
    let (mut min, mut max) = (u8::MAX, 0);
    for row in grid.as_raw().chunks_exact(9) {
        for pair in row.windows(2) {
            bits = (bits << 1) | u64::from(pair[1] > pair[0]);
        }
        for &v in row {
            min = min.min(v);
            max = max.max(v);
        }
    }
    (bits, max - min)
}

pub(super) fn fingerprint(img: DynamicImage) -> Option<Fingerprint> {
    let img = if img.width() > 256 || img.height() > 256 {
        img.thumbnail_exact(img.width().min(256), img.height().min(256))
    } else {
        img
    }
    .into_rgba8();
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let corners = [
        img.get_pixel(0, 0),
        img.get_pixel(w - 1, 0),
        img.get_pixel(0, h - 1),
        img.get_pixel(w - 1, h - 1),
    ];
    // Opaque exports often bake in a matte; require agreement at three corners before removing it.
    let matte = corners.iter().copied().find(|p| {
        p[3] >= 240
            && corners
                .iter()
                .filter(|q| q[3] >= 240 && rgb_difference(p, q) <= 12)
                .count()
                >= 3
    });
    let (mut left, mut top, mut right, mut bottom) = (w, h, 0, 0);
    let gray = GrayImage::from_fn(w, h, |x, y| {
        let p = img.get_pixel(x, y);
        if p[3] == 0 || matte.is_some_and(|bg| rgb_difference(bg, p) <= 12) {
            return Luma([0]);
        }
        if p[3] > 32 {
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + 1);
            bottom = bottom.max(y + 1);
        }
        let [r, g, b, a] = p.0.map(u32::from);
        let luma = (77 * r + 150 * g + 29 * b) >> 8;
        // Keep the silhouette of black ink after stripping its background.
        Luma([((32 + luma * 223 / 255) * a / 255) as u8])
    });
    if left >= right || top >= bottom {
        return None;
    }
    let (w, h) = (right - left, bottom - top);
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    let (full, contrast) = dhash(&gray, left, top, w, h);
    // A shared decorative frame must not drown out differences between the subjects inside it.
    let (center, detail) = dhash(&gray, left + (w - cw) / 2, top + (h - ch) / 2, cw, ch);
    (contrast.max(detail) >= 8).then_some(Fingerprint(full, center))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::RgbaImage;

    #[test]
    fn resizing_padding_and_baked_mattes_preserve_the_subject() {
        fn picture(scale: u32, pad: u32, matte: Rgba<u8>) -> DynamicImage {
            DynamicImage::ImageRgba8(RgbaImage::from_fn(40 * scale + 2 * pad, 32 * scale + 2 * pad, |x, y| {
                if x < pad || y < pad {
                    return matte;
                }
                let (x, y) = ((x - pad) / scale, (y - pad) / scale);
                if x >= 40 || y >= 32 || x.abs_diff(19) + y.abs_diff(15) > 18 {
                    matte
                } else if (x + 2 * y) % 13 < 6 {
                    Rgba([210, 90, 50, 255])
                } else {
                    Rgba([37, 58, 35, 255])
                }
            }))
        }
        let a = fingerprint(picture(2, 5, Rgba([255, 0, 0, 0]))).unwrap();
        for matte in [Rgba([3, 3, 3, 255]), Rgba([140, 140, 140, 255])] {
            let b = fingerprint(picture(4, 30, matte)).unwrap();
            assert!(a.distance(b) <= 3, "{a:?} vs {b:?}");
        }
        assert!(fingerprint(DynamicImage::new_rgba8(32, 32)).is_none());
    }
}
