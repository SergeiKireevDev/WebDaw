//! Small software rasteriser for PNG output: spectrograms, waveforms and arrangement screenshots.

use crate::dsp::*;
use crate::model::*;
use crate::time::*;

pub struct Canvas {
    pub w: usize,
    pub h: usize,
    pub px: Vec<u8>,
}

pub type Rgb = [u8; 3];

const FONT: [(char, [u8; 7]); 42] = [
    ('A', [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11]),
    ('B', [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E]),
    ('C', [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E]),
    ('D', [0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E]),
    ('E', [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F]),
    ('F', [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10]),
    ('G', [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F]),
    ('H', [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11]),
    ('I', [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E]),
    ('J', [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C]),
    ('K', [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11]),
    ('L', [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F]),
    ('M', [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11]),
    ('N', [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11]),
    ('O', [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E]),
    ('P', [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10]),
    ('Q', [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D]),
    ('R', [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11]),
    ('S', [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E]),
    ('T', [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04]),
    ('U', [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E]),
    ('V', [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04]),
    ('W', [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11]),
    ('X', [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11]),
    ('Y', [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04]),
    ('Z', [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F]),
    ('0', [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E]),
    ('1', [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E]),
    ('2', [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F]),
    ('3', [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E]),
    ('4', [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02]),
    ('5', [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E]),
    ('6', [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E]),
    ('7', [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08]),
    ('8', [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E]),
    ('9', [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C]),
    ('-', [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00]),
    ('.', [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C]),
    ('/', [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10]),
    (':', [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00]),
    ('_', [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F]),
    ('#', [0x0A, 0x0A, 0x1F, 0x0A, 0x1F, 0x0A, 0x0A]),
];

impl Canvas {
    pub fn new(w: usize, h: usize, bg: Rgb) -> Canvas {
        let mut px = vec![0; w * h * 3];
        for c in px.chunks_mut(3) {
            c.copy_from_slice(&bg);
        }
        Canvas { w, h, px }
    }

    #[inline]
    pub fn set(&mut self, x: i64, y: i64, c: Rgb) {
        if x >= 0 && y >= 0 && (x as usize) < self.w && (y as usize) < self.h {
            let i = (y as usize * self.w + x as usize) * 3;
            self.px[i..i + 3].copy_from_slice(&c);
        }
    }

    pub fn rect(&mut self, x: i64, y: i64, w: i64, h: i64, c: Rgb) {
        for yy in y.max(0)..(y + h).min(self.h as i64) {
            for xx in x.max(0)..(x + w).min(self.w as i64) {
                let i = (yy as usize * self.w + xx as usize) * 3;
                self.px[i..i + 3].copy_from_slice(&c);
            }
        }
    }

    pub fn text(&mut self, x: i64, y: i64, s: &str, c: Rgb, scale: i64) {
        let mut cx = x;
        for ch in s.chars() {
            let up = ch.to_ascii_uppercase();
            if let Some((_, rows)) = FONT.iter().find(|g| g.0 == up) {
                for (ry, row) in rows.iter().enumerate() {
                    for bit in 0..5 {
                        if row & (0x10 >> bit) != 0 {
                            self.rect(cx + bit * scale, y + ry as i64 * scale, scale, scale, c);
                        }
                    }
                }
            }
            cx += 6 * scale;
        }
    }

    pub fn to_png(&self) -> Vec<u8> {
        let mut out = vec![];
        {
            let mut enc = png::Encoder::new(&mut out, self.w as u32, self.h as u32);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            if let Ok(mut w) = enc.write_header() {
                let _ = w.write_image_data(&self.px);
            }
        }
        out
    }
}

pub fn parse_color(s: &str) -> Rgb {
    let h = s.trim_start_matches('#');
    if h.len() == 6 {
        if let Ok(v) = u32::from_str_radix(h, 16) {
            return [(v >> 16) as u8, (v >> 8) as u8, v as u8];
        }
    }
    [120, 160, 255]
}

fn heat(v: f64) -> Rgb {
    // black -> purple -> magenta -> orange -> yellow -> white
    let stops: [(f64, [f64; 3]); 6] =
        [(0.0, [5.0, 3.0, 20.0]), (0.25, [70.0, 15.0, 120.0]), (0.5, [190.0, 40.0, 130.0]), (0.75, [250.0, 130.0, 50.0]), (0.92, [255.0, 230.0, 110.0]), (1.0, [255.0, 255.0, 255.0])];
    let v = v.clamp(0.0, 1.0);
    for w in stops.windows(2) {
        if v <= w[1].0 {
            let f = (v - w[0].0) / (w[1].0 - w[0].0);
            return [
                (w[0].1[0] + (w[1].1[0] - w[0].1[0]) * f) as u8,
                (w[0].1[1] + (w[1].1[1] - w[0].1[1]) * f) as u8,
                (w[0].1[2] + (w[1].1[2] - w[0].1[2]) * f) as u8,
            ];
        }
    }
    [255, 255, 255]
}

/// Log-frequency spectrogram (20 Hz .. 20 kHz), 90 dB range.
pub fn spectrogram(frames: &[Frame], sr: f64, w: usize, h: usize) -> Vec<u8> {
    let margin_l = 44;
    let margin_b = 14;
    let mut c = Canvas::new(w, h, [5, 3, 20]);
    let pw = w - margin_l;
    let ph = h - margin_b;
    let size = 4096;
    let mut re = vec![0.0; size];
    let mut im = vec![0.0; size];
    let fmin: f64 = 20.0;
    let fmax: f64 = 20000f64.min(sr / 2.0);
    for x in 0..pw {
        let center = (x as f64 + 0.5) / pw as f64 * frames.len() as f64;
        let start = center as isize - (size / 2) as isize;
        for k in 0..size {
            let idx = start + k as isize;
            let s = if idx >= 0 && (idx as usize) < frames.len() { (frames[idx as usize][0] + frames[idx as usize][1]) * 0.5 } else { 0.0 };
            re[k] = s * hann(k, size);
            im[k] = 0.0;
        }
        fft(&mut re, &mut im);
        for y in 0..ph {
            let frac = 1.0 - (y as f64 + 0.5) / ph as f64;
            let f = fmin * (fmax / fmin).powf(frac);
            let f2 = fmin * (fmax / fmin).powf(frac + 1.0 / ph as f64);
            let b0 = (f / sr * size as f64) as usize;
            let b1 = ((f2 / sr * size as f64) as usize).max(b0 + 1).min(size / 2);
            let mut p: f64 = 0.0;
            for b in b0..b1 {
                p = p.max(re[b] * re[b] + im[b] * im[b]);
            }
            let db = 10.0 * (p / (size as f64 * size as f64 / 16.0)).max(1e-12).log10();
            c.set((margin_l + x) as i64, y as i64, heat((db + 90.0) / 90.0));
        }
    }
    for (f, label) in [(50.0, "50"), (100.0, "100"), (200.0, "200"), (500.0, "500"), (1000.0, "1K"), (2000.0, "2K"), (5000.0, "5K"), (10000.0, "10K")] {
        if f < fmax {
            let frac = (f / fmin).ln() / (fmax / fmin).ln();
            let y = ((1.0 - frac) * ph as f64) as i64;
            c.rect(margin_l as i64 - 4, y, 4, 1, [150, 150, 170]);
            c.text(2, y - 3, label, [150, 150, 170], 1);
        }
    }
    let dur = frames.len() as f64 / sr;
    let step = if dur > 120.0 { 30.0 } else if dur > 40.0 { 10.0 } else if dur > 10.0 { 5.0 } else { 1.0 };
    let mut t = 0.0;
    while t < dur {
        let x = margin_l as i64 + (t / dur * pw as f64) as i64;
        c.rect(x, ph as i64, 1, 3, [150, 150, 170]);
        c.text(x + 2, ph as i64 + 4, &format!("{}S", t as i64), [150, 150, 170], 1);
        t += step;
    }
    c.to_png()
}

pub fn waveform(frames: &[Frame], w: usize, h: usize) -> Vec<u8> {
    let mut c = Canvas::new(w, h, [14, 12, 28]);
    let half = h as f64 / 4.0;
    for ch in 0..2 {
        let mid = half * (1.0 + 2.0 * ch as f64);
        c.rect(0, mid as i64, w as i64, 1, [50, 46, 80]);
        for x in 0..w {
            let a = x * frames.len() / w;
            let b = (((x + 1) * frames.len()) / w).max(a + 1).min(frames.len());
            let mut lo: f64 = 0.0;
            let mut hi: f64 = 0.0;
            for f in &frames[a.min(frames.len())..b] {
                lo = lo.min(f[ch]);
                hi = hi.max(f[ch]);
            }
            let y0 = (mid - hi.min(1.0) * half * 0.95) as i64;
            let y1 = (mid - lo.max(-1.0) * half * 0.95) as i64;
            let col = if hi >= 0.999 || lo <= -0.999 { [255, 80, 80] } else { [95, 212, 255] };
            c.rect(x as i64, y0, 1, (y1 - y0).max(1), col);
        }
    }
    c.to_png()
}

/// Arrangement overview: one lane per track, clips with a miniature of their notes.
pub fn arrangement(p: &Project, w: usize) -> Vec<u8> {
    let m = p.meter();
    let lane = 34usize;
    let header = 110usize;
    let ruler = 16usize;
    let tracks: Vec<&Track> = p.tracks.iter().collect();
    let h = ruler + tracks.len() * lane + 2;
    let mut c = Canvas::new(w, h, [16, 14, 30]);
    let total = p.length.max(p.content_end()).max(m.ticks_per_bar());
    let pw = (w - header) as f64;
    let x_of = |tick: i64| header as i64 + (tick as f64 / total as f64 * pw) as i64;
    let bars = total / m.ticks_per_bar();
    let every = if bars > 64 { 16 } else if bars > 32 { 8 } else if bars > 16 { 4 } else { 1 };
    for b in 0..=bars {
        let x = x_of(b * m.ticks_per_bar());
        let strong = b % every == 0;
        c.rect(x, ruler as i64, 1, (h - ruler) as i64, if strong { [44, 40, 70] } else { [26, 24, 44] });
        if strong {
            c.text(x + 2, 4, &format!("{}", b + 1), [150, 150, 180], 1);
        }
    }
    for (i, t) in tracks.iter().enumerate() {
        let y = (ruler + i * lane) as i64;
        let col = if t.color.is_empty() { [120, 120, 150] } else { parse_color(&t.color) };
        c.rect(0, y, header as i64 - 2, lane as i64 - 2, [30, 27, 52]);
        c.rect(0, y, 3, lane as i64 - 2, col);
        let label: String = t.id.chars().take(16).collect();
        c.text(8, y + 5, &label, if t.mute { [110, 110, 120] } else { [225, 225, 240] }, 1);
        let sub = match t.kind {
            TrackKind::Instrument => t.instrument.as_ref().map(|d| d.kind.clone()).unwrap_or_default(),
            TrackKind::Audio => "audio".into(),
            TrackKind::Bus => "bus".into(),
            TrackKind::Master => "master".into(),
        };
        c.text(8, y + 18, &sub, [130, 130, 160], 1);
        for clip in &t.clips {
            let x0 = x_of(clip.start);
            let x1 = x_of(clip.start + clip.length).max(x0 + 2);
            let dim = [col[0] / 3, col[1] / 3, col[2] / 3];
            c.rect(x0, y + 1, x1 - x0 - 1, lane as i64 - 4, dim);
            c.rect(x0, y + 1, x1 - x0 - 1, 2, col);
            if clip.notes.is_empty() {
                continue;
            }
            let lo = clip.notes.iter().map(|n| n.pitch).min().unwrap() as f64;
            let hi = clip.notes.iter().map(|n| n.pitch).max().unwrap() as f64;
            let span = (hi - lo).max(6.0);
            let loop_len = clip.loop_length.filter(|l| *l > 0).unwrap_or(clip.length);
            let mut base = 0;
            while base < clip.length {
                for n in &clip.notes {
                    if n.start >= loop_len || base + n.start >= clip.length {
                        break;
                    }
                    let nx0 = x_of(clip.start + base + n.start);
                    let nx1 = x_of(clip.start + (base + n.start + n.length).min(clip.length)).max(nx0 + 1);
                    let ny = y + 5 + ((1.0 - (n.pitch as f64 - lo) / span) * (lane as f64 - 12.0)) as i64;
                    c.rect(nx0, ny, (nx1 - nx0).max(1), 2, col);
                }
                base += loop_len;
            }
        }
    }
    c.to_png()
}

/// Piano-roll picture of one clip.
pub fn piano_roll(p: &Project, clip: &Clip, color: &str, w: usize, h: usize) -> Vec<u8> {
    let m = p.meter();
    let mut c = Canvas::new(w, h, [16, 14, 30]);
    let keys = 36i64;
    let lo = clip.notes.iter().map(|n| n.pitch).min().unwrap_or(60) as i64 - 2;
    let hi = (clip.notes.iter().map(|n| n.pitch).max().unwrap_or(72) as i64 + 2).max(lo + 12);
    let rows = hi - lo + 1;
    let rh = ((h as i64 - 14) / rows).max(2);
    let content = clip.loop_length.filter(|l| *l > 0).unwrap_or(clip.length).max(1);
    let pw = (w as i64 - keys) as f64;
    let x_of = |t: i64| keys + (t as f64 / content as f64 * pw) as i64;
    for r in 0..rows {
        let pitch = hi - r;
        let y = 14 + r * rh;
        let black = matches!(pitch.rem_euclid(12), 1 | 3 | 6 | 8 | 10);
        c.rect(keys, y, w as i64 - keys, rh - 1, if black { [22, 20, 40] } else { [28, 26, 50] });
        if pitch.rem_euclid(12) == 0 {
            c.text(2, y.max(14), &pitch_name(pitch as u8), [170, 170, 200], 1);
        }
    }
    let mut t = 0;
    while t <= content {
        let bar = t % m.ticks_per_bar() == 0;
        c.rect(x_of(t), 14, 1, h as i64 - 14, if bar { [70, 64, 110] } else { [38, 35, 62] });
        if bar {
            c.text(x_of(t) + 2, 3, &format!("{}", t / m.ticks_per_bar() + 1), [150, 150, 180], 1);
        }
        t += m.ticks_per_beat();
    }
    let col = parse_color(color);
    for n in &clip.notes {
        if n.start >= content {
            continue;
        }
        let y = 14 + (hi - n.pitch as i64) * rh;
        let x0 = x_of(n.start);
        let x1 = x_of(n.start + n.length).max(x0 + 2);
        let v = n.velocity as f64 / 127.0;
        let shade = [(col[0] as f64 * (0.45 + 0.55 * v)) as u8, (col[1] as f64 * (0.45 + 0.55 * v)) as u8, (col[2] as f64 * (0.45 + 0.55 * v)) as u8];
        c.rect(x0, y, x1 - x0 - 1, rh - 1, shade);
    }
    c.to_png()
}
