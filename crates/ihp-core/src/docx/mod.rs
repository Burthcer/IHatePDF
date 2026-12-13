//! Word (.docx) to PDF. Reads the document the way Word does (theme fonts, styles, numbering, sections,
//! headers and footers: model.rs), lays it out with the machine's own fonts when it has them (the same
//! font loading as PowerPoint) and writes the PDF. Checked page by page against Word's own PDF export
//! (scripts/fidelity).

mod model;

use crate::compress::{Error, Result};
use crate::fonts::FontSource;
use crate::images::{embed_image, Embedded};
use crate::pptx::fontsys::FontSys;
use crate::stamp::f;
use lopdf::{Dictionary, Document, Object, Stream};
use model::*;
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;

/// Something to draw, relative to its chunk's top-left corner (y grows downwards).
#[derive(Clone)]
enum Op {
    Text { x: f64, y: f64, font: usize, size: f64, color: Rgb, scale: f64, show: String },
    Fill { x: f64, y: f64, w: f64, h: f64, color: Rgb },
    Line { x1: f64, y1: f64, x2: f64, y2: f64, w: f64, color: Rgb, dotted: bool },
    Image { x: f64, y: f64, w: f64, h: f64, name: usize },
    Link { x: f64, y: f64, w: f64, h: f64, url: String },
}

impl Op {
    fn shifted(&self, dx: f64, dy: f64) -> Op {
        let mut o = self.clone();
        match &mut o {
            Op::Text { x, y, .. } | Op::Fill { x, y, .. } | Op::Image { x, y, .. } | Op::Link { x, y, .. } => {
                *x += dx;
                *y += dy;
            }
            Op::Line { x1, y1, x2, y2, .. } => {
                *x1 += dx;
                *x2 += dx;
                *y1 += dy;
                *y2 += dy;
            }
        }
        o
    }
}

/// A line of a paragraph or a table row: the unit pages are filled with.
#[derive(Clone, Default)]
struct Chunk {
    h: f64,
    before: f64,
    after: f64,
    ops: Vec<Op>,
    /// Drawn under everything else on the page, at page coordinates.
    behind: Vec<Op>,
    keep_next: bool,
    /// Lines of one paragraph share a number (widow and orphan control).
    para: usize,
    line: usize,
    lines: usize,
    widow: bool,
    /// 1 new column, 2 new page.
    breaks_before: u8,
    breaks_after: u8,
    /// Table header rows, repeated after a break inside the table.
    repeat: Vec<Chunk>,
    /// A row too tall for a page can be cut between these heights.
    cuts: Vec<f64>,
}

struct Engine<'a> {
    doc: Document,
    fonts: FontSys<'a>,
    media: HashMap<String, Vec<u8>>,
    images: HashMap<String, Option<usize>>,
    embedded: Vec<Embedded>,
    paras: usize,
}

/// Page number and page count, for headers and footers.
#[derive(Clone, Copy)]
struct PageNo {
    page: usize,
    pages: usize,
}

/// A piece of a line before it has a place.
#[derive(Clone)]
enum Atom {
    Word { text: String, fmt: Fmt, w: f64, shows: Vec<(usize, String, f64)>, space: bool, link: Option<String> },
    Tab(Fmt),
    Picture { name: usize, w: f64, h: f64 },
    Line,
    Break(u8),
}

fn width_of(a: &Atom) -> f64 {
    match a {
        Atom::Word { w, .. } | Atom::Picture { w, .. } => *w,
        _ => 0.0,
    }
}

fn is_wide(c: char) -> bool {
    matches!(c as u32, 0x2E80..=0x9FFF | 0xF900..=0xFAFF | 0xFF00..=0xFF60)
}

impl<'a> Engine<'a> {
    fn image(&mut self, id: &str) -> Option<usize> {
        if let Some(r) = self.images.get(id) {
            return *r;
        }
        let made = self.media.get(id).and_then(|bytes| {
            let png = bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]);
            if png || bytes.starts_with(&[0xff, 0xd8]) {
                embed_image(&mut self.doc, bytes, png).ok()
            } else {
                // GIF, BMP, TIFF, WebP: decode and store as PNG. (EMF/WMF drawings can't be read.)
                let decoded = image::load_from_memory(bytes).ok()?;
                let mut out = std::io::Cursor::new(Vec::new());
                decoded.write_to(&mut out, image::ImageFormat::Png).ok()?;
                embed_image(&mut self.doc, &out.into_inner(), true).ok()
            }
        });
        let index = made.map(|e| {
            self.embedded.push(e);
            self.embedded.len() - 1
        });
        self.images.insert(id.to_string(), index);
        index
    }

    /// Calibri isn't on phones: the stand-in is narrowed to Calibri's widths so lines break as in Word.
    fn scale(&mut self, family: &str) -> f64 {
        if family.to_lowercase().starts_with("calibri") && !self.fonts.installed(family) {
            0.9
        } else {
            1.0
        }
    }

    fn size_of(fmt: &Fmt) -> f64 {
        if fmt.vert != 0 {
            fmt.size * 0.65
        } else {
            fmt.size
        }
    }

    fn word(&mut self, text: &str, fmt: &Fmt, link: Option<&str>, space: bool) -> Result<Atom> {
        let size = Self::size_of(fmt);
        let scale = self.scale(&fmt.font);
        let mut shows = Vec::new();
        let mut w = 0.0;
        for (font, seg) in self.fonts.segments(&mut self.doc, &fmt.font, fmt.bold, fmt.italic, text)? {
            let (show, width) = self.fonts.shape(font, &seg, size)?;
            shows.push((font, show, width * scale));
            w += width * scale;
        }
        Ok(Atom::Word { text: text.to_string(), fmt: fmt.clone(), w, shows, space, link: link.map(String::from) })
    }

    fn atoms(&mut self, p: &Para, no: Option<PageNo>) -> Result<Vec<Atom>> {
        let mut out = Vec::new();
        for i in &p.inlines {
            match i {
                Inline::Text { text, fmt, link, field } => {
                    let text = match (field, no) {
                        (Field::Page, Some(n)) => n.page.to_string(),
                        (Field::Pages, Some(n)) => n.pages.to_string(),
                        _ => text.clone(),
                    };
                    let mut word = String::new();
                    let mut spaces = String::new();
                    for c in text.chars() {
                        if c == ' ' {
                            if !word.is_empty() {
                                out.push(self.word(&std::mem::take(&mut word), fmt, link.as_deref(), false)?);
                            }
                            spaces.push(c);
                        } else {
                            if !spaces.is_empty() {
                                out.push(self.word(&std::mem::take(&mut spaces), fmt, link.as_deref(), true)?);
                            }
                            if is_wide(c) {
                                if !word.is_empty() {
                                    out.push(self.word(&std::mem::take(&mut word), fmt, link.as_deref(), false)?);
                                }
                                out.push(self.word(&c.to_string(), fmt, link.as_deref(), false)?);
                            } else {
                                word.push(c);
                            }
                        }
                    }
                    if !word.is_empty() {
                        out.push(self.word(&word, fmt, link.as_deref(), false)?);
                    }
                    if !spaces.is_empty() {
                        out.push(self.word(&spaces, fmt, link.as_deref(), true)?);
                    }
                }
                Inline::Tab(f) => out.push(Atom::Tab(f.clone())),
                Inline::Line => out.push(Atom::Line),
                Inline::PageBreak => out.push(Atom::Break(2)),
                Inline::ColumnBreak => out.push(Atom::Break(1)),
                Inline::Picture { id, w, h } => {
                    if let Some(name) = self.image(id) {
                        let e = &self.embedded[name];
                        let (w, h) = (if *w > 0.5 { *w } else { e.w * 0.75 }, if *h > 0.5 { *h } else { e.h * 0.75 });
                        out.push(Atom::Picture { name, w, h });
                    }
                }
            }
        }
        Ok(out)
    }

    /// (ascent, descent, natural line height) of a format, in points.
    fn metrics(&mut self, fmt: &Fmt) -> Result<(f64, f64, f64)> {
        // Where Office's fonts are missing (phones), lines keep Office's heights so pages break as in Word.
        let family = fmt.font.to_lowercase();
        let office = if family.starts_with("calibri") { Some(1.2207) } else if family.starts_with("cambria") { Some(1.172) } else { None };
        if let Some(natural) = office.filter(|_| !self.fonts.installed(&fmt.font)) {
            return Ok((0.75 * fmt.size, 0.22 * fmt.size, natural * fmt.size));
        }
        let segs = self.fonts.segments(&mut self.doc, &fmt.font, fmt.bold, fmt.italic, "x")?;
        let (a, d, g) = self.fonts.metrics(segs.first().map(|s| s.0).ok_or(Error::NeedsUnicodeFont)?);
        Ok((a * fmt.size, d * fmt.size, (a + d + g) * fmt.size))
    }

    /// Breaks a paragraph into lines of the given width and places everything on them.
    fn paragraph(&mut self, p: &Para, width: f64, no: Option<PageNo>) -> Result<Vec<Chunk>> {
        let pr = &p.props;
        let left = pr.left.unwrap_or(0.0);
        let right = pr.right.unwrap_or(0.0);
        let first = pr.first.unwrap_or(0.0);
        let align = pr.align.unwrap_or_default();
        let atoms = self.atoms(p, no)?;
        let label = match &p.label {
            Some((text, fmt)) if !text.is_empty() => Some(self.word(text, fmt, None, false)?),
            _ => None,
        };
        self.paras += 1;
        let para = self.paras;

        // Lines: the atoms on each, with their x positions; and whether a forced break ends it.
        struct Line {
            items: Vec<(f64, Atom, f64)>,
            end: u8,
            last: bool,
        }
        let mut lines: Vec<Line> = Vec::new();
        let limit = width - right;
        let mut i = 0;
        loop {
            let first_line = lines.is_empty();
            let mut x = left + if first_line { first } else { 0.0 };
            let mut items: Vec<(f64, Atom, f64)> = Vec::new();
            if first_line {
                if let Some(Atom::Word { w, .. }) = &label {
                    let w = *w;
                    items.push((x, label.clone().unwrap(), w));
                    let after = x + w;
                    // The text starts at the indent, or at the next tab stop if the label is longer.
                    x = if after <= left - 1.0 { left } else if first < 0.0 && after < left + 2.0 { after + 3.0 } else { ((after / 36.0).floor() + 1.0) * 36.0 };
                }
            }
            let start_count = items.len();
            let mut end = 0u8;
            // A right or centre tab moves the text that follows it: (stop, kind, index of its first item).
            let mut pending: Option<(f64, u8, usize)> = None;
            let settle = |items: &mut Vec<(f64, Atom, f64)>, x: &mut f64, pending: &mut Option<(f64, u8, usize)>| {
                if let Some((stop, kind, from)) = pending.take() {
                    if from < items.len() {
                        let seg: f64 = items[from..].iter().map(|i| i.2).sum();
                        let begin = items[from].0;
                        let target = if kind == 2 { stop - seg } else { stop - seg / 2.0 };
                        let shift = (target - begin).max(0.0);
                        items[from..].iter_mut().for_each(|i| i.0 += shift);
                        *x += shift;
                    }
                }
            };
            while i < atoms.len() {
                match &atoms[i] {
                    Atom::Line => {
                        i += 1;
                        end = 3;
                        break;
                    }
                    Atom::Break(k) => {
                        i += 1;
                        end = *k;
                        break;
                    }
                    Atom::Tab(fmt) => {
                        settle(&mut items, &mut x, &mut pending);
                        let custom = pr.tabs.iter().find(|t| t.pos > x + 0.5).copied();
                        let mut stop = custom.unwrap_or(TabStop { pos: ((x / 36.0 + 0.001).floor() + 1.0) * 36.0, kind: 0, dots: false });
                        // A hanging indent is a tab stop too.
                        if first < 0.0 && x < left - 0.5 && left < stop.pos {
                            stop = TabStop { pos: left, kind: 0, dots: false };
                        }
                        if stop.pos > limit + 0.5 && custom.is_none() {
                            if items.len() > start_count {
                                break;
                            }
                            stop.pos = limit;
                        }
                        if stop.dots {
                            let dot = self.word(".", fmt, None, false)?;
                            let dw = width_of(&dot).max(1.0);
                            let mut at = x + 2.0;
                            while at + dw < stop.pos - if stop.kind == 2 { 24.0 } else { 2.0 } {
                                items.push((at, dot.clone(), 0.0));
                                at += dw * 1.6;
                            }
                        }
                        let mut marker = atoms[i].clone();
                        if let Atom::Tab(_) = marker {
                            marker = Atom::Tab(fmt.clone());
                        }
                        if stop.kind == 0 {
                            items.push((x, marker, (stop.pos - x).max(0.0)));
                            x = stop.pos;
                        } else {
                            items.push((x, marker, 0.0));
                            pending = Some((stop.pos, stop.kind, items.len()));
                        }
                        i += 1;
                    }
                    a => {
                        let w = width_of(a);
                        let space = matches!(a, Atom::Word { space: true, .. });
                        // Words that touch ("<b>bo</b>ld") move to the next line together.
                        let mut group = w;
                        let mut j = i + 1;
                        if !space {
                            while let Some(Atom::Word { space: false, w, text, .. }) = atoms.get(j) {
                                if text.chars().any(is_wide) {
                                    break;
                                }
                                group += w;
                                j += 1;
                            }
                        }
                        let room = if pending.is_some() { f64::MAX } else { limit + 0.3 };
                        if !space && x + group > room && items.len() > start_count {
                            break;
                        }
                        let fits = !space && x + group <= room;
                        if !fits && !space && x + w > room && matches!(a, Atom::Word { .. }) {
                            // A word wider than the line is cut into pieces that fit.
                            if let Atom::Word { text, fmt, link, .. } = a.clone() {
                                let chars: Vec<char> = text.chars().collect();
                                let take = ((chars.len() as f64 * ((limit - x) / w)).floor() as usize).clamp(1, chars.len());
                                let head: String = chars[..take].iter().collect();
                                let atom = self.word(&head, &fmt, link.as_deref(), false)?;
                                let hw = width_of(&atom);
                                items.push((x, atom, hw));
                                x += hw;
                                if take < chars.len() {
                                    let tail: String = chars[take..].iter().collect();
                                    // The rest goes on the following lines.
                                    let rest = self.word(&tail, &fmt, link.as_deref(), false)?;
                                    lines.push(Line { items: std::mem::take(&mut items), end: 0, last: false });
                                    let rw = width_of(&rest);
                                    x = left;
                                    items.push((x, rest, rw));
                                    x += rw;
                                }
                                i += 1;
                                continue;
                            }
                        }
                        items.push((x, a.clone(), w));
                        x += w;
                        i += 1;
                    }
                }
            }
            settle(&mut items, &mut x, &mut pending);
            let last = i >= atoms.len() && end != 3;
            lines.push(Line { items, end, last });
            if i >= atoms.len() {
                break;
            }
        }
        // A break at the very end leaves no empty line behind it.
        if lines.len() > 1 && lines.last().map_or(false, |l| l.items.is_empty()) && matches!(lines[lines.len() - 2].end, 1 | 2) {
            lines.pop();
        }

        let count = lines.len();
        let (mark_a, mark_d, mark_h) = self.metrics(&p.mark)?;
        let rule = pr.line_rule.as_deref().unwrap_or("auto");
        let border = |b: &Option<Option<Border>>| b.and_then(|b| b);
        let (bt, bb, bl, br) = (border(&pr.top), border(&pr.bottom), border(&pr.leftb), border(&pr.rightb));
        let fill = pr.fill.and_then(|f| f);
        let box_left = left.min(left + first) - bl.map_or(if bt.is_some() || bb.is_some() || fill.is_some() { 0.0 } else { 0.0 }, |b| b.space + b.width);
        let box_right = width - right + br.map_or(0.0, |b| b.space + b.width);

        let mut out = Vec::new();
        let mut next_breaks = if pr.page_before == Some(true) { 2 } else { 0 };
        for (n, line) in lines.into_iter().enumerate() {
            let (mut asc, mut desc, mut natural, mut pic) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
            let mut seen = false;
            for (_, a, _) in &line.items {
                match a {
                    Atom::Word { fmt, .. } => {
                        let (a, d, h) = self.metrics(fmt)?;
                        asc = asc.max(a);
                        desc = desc.max(d);
                        natural = natural.max(h);
                        seen = true;
                    }
                    Atom::Picture { h, .. } => pic = pic.max(*h),
                    _ => {}
                }
            }
            if !seen && pic == 0.0 {
                (asc, desc, natural) = (mark_a, mark_d, mark_h);
            }
            let extra = (natural - asc - desc).max(0.0);
            let mut text_h = natural.max(pic + desc);
            let mut base = if pic > asc + extra { pic } else { asc + extra * 0.9 };
            match (rule, pr.line) {
                ("exact", Some(v)) => {
                    base += (v - text_h) * 0.8;
                    text_h = v;
                }
                ("atLeast", Some(v)) if v > text_h => {
                    base += (v - text_h) * 0.8;
                    text_h = v;
                }
                ("auto", Some(v)) => {
                    // Multiple spacing stretches the text, not the pictures.
                    let grown = natural * v;
                    text_h = grown.max(pic + desc);
                }
                _ => {}
            }
            let top_pad = if n == 0 { bt.map_or(0.0, |b| b.space + b.width) } else { 0.0 };
            let bottom_pad = if n + 1 == count { bb.map_or(0.0, |b| b.space + b.width) } else { 0.0 };
            let h = text_h + top_pad + bottom_pad;
            let base = base + top_pad;

            // Justified and centred lines ignore the spaces that end them.
            let trailing: f64 = line.items.iter().rev().take_while(|(_, a, _)| matches!(a, Atom::Word { space: true, .. })).map(|i| i.2).sum();
            let end_x = line.items.last().map_or(left, |i| i.0 + i.2) - trailing;
            let slack = limit - end_x;
            let spaces = line.items.iter().filter(|(_, a, _)| matches!(a, Atom::Word { space: true, .. })).count();
            let trailing_count = line.items.iter().rev().take_while(|(_, a, _)| matches!(a, Atom::Word { space: true, .. })).count();
            let inner = spaces - trailing_count;
            let has_tab = line.items.iter().any(|(_, a, _)| matches!(a, Atom::Tab(_)));
            let (shift, stretch) = match align {
                Align::Center => (slack / 2.0, 0.0),
                Align::Right => (slack, 0.0),
                Align::Justify if !line.last && line.end != 3 && inner > 0 && !has_tab && slack > 0.0 => (0.0, slack / inner as f64),
                _ => (0.0, 0.0),
            };

            let mut ops = Vec::new();
            if let Some(c) = fill {
                ops.push(Op::Fill { x: box_left, y: 0.0, w: box_right - box_left, h, color: c });
            }
            let mut added = 0.0;
            for (x, a, w) in &line.items {
                let x = x + shift + added;
                match a {
                    Atom::Word { fmt, shows, space, link, text, .. } => {
                        let color = fmt.color.unwrap_or(if link.is_some() { [5, 99, 193] } else { [0, 0, 0] });
                        let size = Self::size_of(fmt);
                        let rise = match fmt.vert {
                            1 => -fmt.size * 0.33,
                            -1 => fmt.size * 0.14,
                            _ => 0.0,
                        };
                        let drawn = w + if *space { stretch } else { 0.0 };
                        if let Some(c) = fmt.fill {
                            ops.push(Op::Fill { x, y: base - asc, w: drawn, h: asc + desc, color: c });
                        }
                        let scale = self.scale(&fmt.font);
                        let mut at = x;
                        if !*space || !text.is_empty() {
                            for (font, show, sw) in shows {
                                ops.push(Op::Text { x: at, y: base + rise, font: *font, size, color, scale, show: show.clone() });
                                at += sw;
                            }
                        }
                        if fmt.underline {
                            ops.push(Op::Line { x1: x, y1: base + size * 0.12, x2: x + drawn, y2: base + size * 0.12, w: (size * 0.05).max(0.5), color, dotted: false });
                        }
                        if fmt.strike {
                            ops.push(Op::Line { x1: x, y1: base - size * 0.28, x2: x + drawn, y2: base - size * 0.28, w: (size * 0.05).max(0.5), color, dotted: false });
                        }
                        if let Some(url) = link {
                            ops.push(Op::Link { x, y: base - asc, w: drawn, h: asc + desc, url: url.clone() });
                        }
                        if *space {
                            added += stretch;
                        }
                    }
                    Atom::Picture { name, w, h: ph } => {
                        let room = (limit - x).max(20.0);
                        let k = (room / w).min(1.0);
                        ops.push(Op::Image { x, y: base - ph * k, w: w * k, h: ph * k, name: *name });
                    }
                    Atom::Tab(fmt) if fmt.underline => {
                        ops.push(Op::Line { x1: x, y1: base + fmt.size * 0.12, x2: x + w, y2: base + fmt.size * 0.12, w: 0.5, color: fmt.color.unwrap_or([0, 0, 0]), dotted: false });
                    }
                    _ => {}
                }
            }
            if n == 0 {
                if let Some(b) = bt {
                    ops.push(Op::Line { x1: box_left, y1: b.width / 2.0, x2: box_right, y2: b.width / 2.0, w: b.width, color: b.color, dotted: false });
                }
            }
            if n + 1 == count {
                if let Some(b) = bb {
                    ops.push(Op::Line { x1: box_left, y1: h - b.width / 2.0, x2: box_right, y2: h - b.width / 2.0, w: b.width, color: b.color, dotted: false });
                }
            }
            if let Some(b) = bl {
                ops.push(Op::Line { x1: box_left, y1: 0.0, x2: box_left, y2: h, w: b.width, color: b.color, dotted: false });
            }
            if let Some(b) = br {
                ops.push(Op::Line { x1: box_right, y1: 0.0, x2: box_right, y2: h, w: b.width, color: b.color, dotted: false });
            }
            out.push(Chunk {
                h,
                ops,
                keep_next: pr.keep_next == Some(true) || (pr.keep_lines == Some(true) && n + 1 < count),
                para,
                line: n,
                lines: count,
                widow: pr.widow != Some(false),
                breaks_before: next_breaks,
                breaks_after: if n + 1 == count && matches!(line.end, 1 | 2) { line.end } else { 0 },
                ..Default::default()
            });
            next_breaks = if matches!(line.end, 1 | 2) && n + 1 < count { line.end } else { 0 };
        }
        if let Some(c) = out.first_mut() {
            c.before = pr.before.unwrap_or(0.0);
        }
        if let Some(c) = out.last_mut() {
            c.after = pr.after.unwrap_or(0.0);
        }
        self.anchors(p, width, &mut out);
        Ok(out)
    }

    /// Floating pictures: drawn where Word puts them, pushing the text down when it can't run over them.
    fn anchors(&mut self, p: &Para, width: f64, lines: &mut [Chunk]) {
        for a in &p.anchors {
            let Some(name) = self.image(&a.id) else { continue };
            let (from_x, off_x, align_x) = &a.x;
            // Positions are kept relative to the column; page-relative ones are marked for the page.
            let x = match align_x.as_deref() {
                Some("center") => (width - a.w) / 2.0,
                Some("right") => width - a.w,
                Some("left") => 0.0,
                _ => *off_x,
            };
            let y = if a.y.0 == "paragraph" || a.y.0 == "line" { a.y.1 } else { 0.0 };
            let op = Op::Image { x, y, w: a.w, h: a.h, name };
            let Some(first) = lines.first_mut() else { return };
            let fixed = a.y.0 == "page" || from_x == "page";
            if a.behind && fixed {
                first.behind.push(Op::Image { x: a.x.1, y: a.y.1, w: a.w, h: a.h, name });
            } else if a.behind || !a.pushes {
                first.ops.insert(0, op);
            } else {
                let shift = (y + a.h).max(0.0);
                first.ops = first.ops.iter().map(|o| o.shifted(0.0, shift)).collect();
                first.ops.push(op);
                first.h += shift;
            }
        }
    }

    /// The blocks of a cell, header or footer stacked into one column.
    fn stack(&mut self, blocks: &[Block], width: f64, no: Option<PageNo>) -> Result<(Vec<(f64, Chunk)>, f64)> {
        let chunks = self.chunks(blocks, width, no)?;
        let mut y = 0.0;
        let mut after = 0.0f64;
        let mut out = Vec::new();
        for c in chunks {
            y += after.max(c.before);
            let h = c.h;
            after = c.after;
            out.push((y, c));
            y += h;
        }
        Ok((out, y + after))
    }

    fn chunks(&mut self, blocks: &[Block], width: f64, no: Option<PageNo>) -> Result<Vec<Chunk>> {
        let mut out: Vec<Chunk> = Vec::new();
        for (i, b) in blocks.iter().enumerate() {
            match b {
                Block::Para(p) => {
                    let mut lines = self.paragraph(p, width, no)?;
                    // No space between paragraphs of the same style that ask for it.
                    if p.props.contextual == Some(true) {
                        let same = |b: Option<&Block>| matches!(b, Some(Block::Para(q)) if q.style == p.style);
                        if i > 0 && same(blocks.get(i - 1)) {
                            if let Some(c) = lines.first_mut() {
                                c.before = 0.0;
                            }
                        }
                        if same(blocks.get(i + 1)) {
                            if let Some(c) = lines.last_mut() {
                                c.after = 0.0;
                            }
                        }
                    }
                    out.append(&mut lines);
                }
                Block::Table(t) => out.append(&mut self.table(t, width, no)?),
            }
        }
        Ok(out)
    }

    fn table(&mut self, t: &Table, width: f64, no: Option<PageNo>) -> Result<Vec<Chunk>> {
        let cols = t.grid.len().max(t.rows.iter().map(|r| r.skip + r.cells.iter().map(|c| c.span).sum::<usize>()).max().unwrap_or(1));
        let mut grid = t.grid.clone();
        grid.resize(cols, width / cols as f64);
        let total: f64 = grid.iter().sum();
        if total > width * 1.15 && total > 0.0 {
            let k = width * 1.15 / total;
            grid.iter_mut().for_each(|w| *w *= k);
        }
        let total: f64 = grid.iter().sum();
        let origin = match t.align {
            Align::Center => (width - total) / 2.0,
            Align::Right => width - total,
            // Word measures the indent to the text of the first cell.
            _ => t.indent - t.rows.first().and_then(|r| r.cells.first()).map_or(5.4, |c| c.margins[1]),
        };
        let x_of = |col: usize| origin + grid.iter().take(col).sum::<f64>();

        struct Placed<'c> {
            cell: &'c Cell,
            col: usize,
            row: usize,
            rows: usize,
            content: Vec<(f64, Chunk)>,
            height: f64,
        }
        let mut placed: Vec<Placed> = Vec::new();
        let mut heights = Vec::new();
        for (ri, row) in t.rows.iter().enumerate() {
            let mut col = row.skip;
            for cell in &row.cells {
                if cell.merge == Some(false) {
                    if let Some(p) = placed.iter_mut().rev().find(|p| p.col == col && p.row + p.rows == ri) {
                        p.rows += 1;
                    }
                } else {
                    let w: f64 = grid.iter().skip(col).take(cell.span).sum();
                    let (content, h) = self.stack(&cell.blocks, (w - cell.margins[1] - cell.margins[3]).max(10.0), no)?;
                    placed.push(Placed { cell, col, row: ri, rows: 1, content, height: h + cell.margins[0] + cell.margins[2] });
                }
                col += cell.span;
            }
            heights.push(row.height);
        }
        for p in placed.iter().filter(|p| p.rows == 1) {
            if !t.rows[p.row].exact {
                heights[p.row] = heights[p.row].max(p.height);
            }
        }
        for p in placed.iter().filter(|p| p.rows > 1) {
            let have: f64 = heights[p.row..p.row + p.rows].iter().sum();
            if p.height > have {
                heights[p.row + p.rows - 1] += p.height - have;
            }
        }

        let last_row = t.rows.len().saturating_sub(1);
        let mut rows: Vec<Chunk> = heights.iter().map(|&h| Chunk { h, ..Default::default() }).collect();
        for p in placed {
            let height: f64 = heights[p.row..p.row + p.rows].iter().sum();
            let x = x_of(p.col);
            let w: f64 = grid.iter().skip(p.col).take(p.cell.span).sum();
            let room = height - p.cell.margins[0] - p.cell.margins[2];
            let used = p.height - p.cell.margins[0] - p.cell.margins[2];
            let offset = p.cell.margins[0]
                + match p.cell.valign {
                    1 => (room - used).max(0.0) / 2.0,
                    2 => (room - used).max(0.0),
                    _ => 0.0,
                };
            let chunk = &mut rows[p.row];
            if let Some(c) = p.cell.fill {
                chunk.ops.insert(0, Op::Fill { x, y: 0.0, w, h: height, color: c });
            }
            for (y, c) in &p.content {
                chunk.ops.extend(c.ops.iter().map(|o| o.shifted(x + p.cell.margins[1], y + offset)));
                chunk.cuts.push(y + offset + c.h);
            }
            // Cell settings win over the table's; the table's inside lines apply between cells.
            let side = |own: usize, edge: bool, outer: usize, inner: usize| p.cell.borders[own].unwrap_or_else(|| t.borders[if edge { outer } else { inner }].unwrap_or(None));
            let edges = [
                (side(0, p.row == 0, 0, 4), x, 0.0, x + w, 0.0),
                (side(1, p.col == 0, 1, 5), x, 0.0, x, height),
                (side(2, p.row + p.rows - 1 == last_row, 2, 4), x, height, x + w, height),
                (side(3, p.col + p.cell.span >= cols, 3, 5), x + w, 0.0, x + w, height),
            ];
            for (b, x1, y1, x2, y2) in edges {
                if let Some(b) = b {
                    chunk.ops.push(Op::Line { x1, y1, x2, y2, w: b.width.max(0.4), color: b.color, dotted: false });
                }
            }
            // Rows joined by a merged cell stay together.
            for r in p.row..p.row + p.rows - 1 {
                rows[r].keep_next = true;
            }
        }
        let header: Vec<Chunk> = rows.iter().zip(&t.rows).take_while(|(_, r)| r.header).map(|(c, _)| c.clone()).collect();
        for (i, c) in rows.iter_mut().enumerate() {
            // Each row's fills go under its lines.
            c.ops.sort_by_key(|o| match o {
                Op::Fill { .. } => 0,
                Op::Line { .. } => 2,
                _ => 1,
            });
            if i >= header.len() {
                c.repeat = header.clone();
            }
        }
        Ok(rows)
    }
}

/// A page being filled.
#[derive(Default)]
struct Page {
    setup: Option<Setup>,
    ops: Vec<Op>,
    behind: Vec<Op>,
    section: usize,
}

struct Flow {
    pages: Vec<Page>,
    column: usize,
    y: f64,
    /// Where the columns of this section start on the current page, and the lowest point any reached.
    column_top: f64,
    deepest: f64,
    after: f64,
}

/// The body's top and bottom once the header and footer have their room.
type Bounds = (f64, f64);

impl Flow {
    fn new_page(&mut self, section: usize, setup: Setup, bounds: Bounds) {
        self.pages.push(Page { setup: Some(setup), section, ..Default::default() });
        self.column = 0;
        self.y = bounds.0;
        self.column_top = bounds.0;
        self.deepest = bounds.0;
        self.after = 0.0;
    }
}

/// Splits a row that is taller than the room left: what fits, and the rest.
fn split(chunk: &Chunk, room: f64) -> Option<(Chunk, Chunk)> {
    let at = chunk.cuts.iter().copied().filter(|&c| c <= room - 1.0).fold(0.0, f64::max);
    if at <= 4.0 || at >= chunk.h - 1.0 {
        return None;
    }
    let (mut top, mut rest) = (Chunk { h: at, ..chunk.clone() }, Chunk { h: chunk.h - at, ..chunk.clone() });
    top.ops.clear();
    rest.ops.clear();
    rest.before = 0.0;
    rest.cuts = chunk.cuts.iter().filter(|&&c| c > at).map(|c| c - at).collect();
    for op in &chunk.ops {
        match op {
            Op::Fill { x, y, w, h, color } => {
                if *y < at {
                    top.ops.push(Op::Fill { x: *x, y: *y, w: *w, h: (*y + *h).min(at) - y, color: *color });
                }
                if y + h > at {
                    rest.ops.push(Op::Fill { x: *x, y: (y - at).max(0.0), w: *w, h: y + h - at.max(*y), color: *color });
                }
            }
            Op::Line { x1, y1, x2, y2, w, color, dotted } if (x1 - x2).abs() < 0.01 => {
                top.ops.push(Op::Line { x1: *x1, y1: *y1, x2: *x2, y2: y2.min(at), w: *w, color: *color, dotted: *dotted });
                rest.ops.push(Op::Line { x1: *x1, y1: 0.0, x2: *x2, y2: y2 - at, w: *w, color: *color, dotted: *dotted });
            }
            Op::Line { y1, .. } if *y1 < 0.5 => {
                top.ops.push(op.clone());
                rest.ops.push(op.clone());
            }
            Op::Line { y1, .. } if *y1 >= chunk.h - 0.5 => {
                top.ops.push(op.shifted(0.0, at - chunk.h));
                rest.ops.push(op.shifted(0.0, -at));
            }
            Op::Text { y, .. } | Op::Line { y1: y, .. } => {
                if *y <= at + 0.5 {
                    top.ops.push(op.clone());
                } else {
                    rest.ops.push(op.shifted(0.0, -at));
                }
            }
            Op::Image { y, .. } | Op::Link { y, .. } => {
                if *y < at {
                    top.ops.push(op.clone());
                } else {
                    rest.ops.push(op.shifted(0.0, -at));
                }
            }
        }
    }
    Some((top, rest))
}

/// Fills columns and pages with a section's chunks. `floor` caps the column height (to balance columns).
fn place(flow: &mut Flow, chunks: &[Chunk], section: usize, s: &Section, bounds: &dyn Fn(usize) -> Bounds, floor: Option<f64>) {
    let mut queue: std::collections::VecDeque<Chunk> = chunks.iter().cloned().collect();
    let mut i_break_pending = 0u8;
    while let Some(c) = queue.pop_front() {
        let page_bounds = bounds(flow.pages.len());
        let bottom = floor.map_or(page_bounds.1, |f| f.min(page_bounds.1));
        let columns = s.columns.len();
        let at_top = flow.y <= flow.column_top + 0.01;
        // Space before is dropped at the top of a page, except at the very start of the document or a section.
        let before = if at_top && flow.pages.len() > 1 { 0.0 } else { c.before };
        // Word leaves the larger of the two spaces between paragraphs, not their sum.
        let gap = flow.after.max(before);
        let brk = c.breaks_before.max(i_break_pending);
        i_break_pending = 0;
        // How much must fit here: this chunk, plus what may not be separated from it.
        let mut need = gap + c.h;
        let lead = queue.front();
        if c.keep_next {
            let mut used = c.after;
            for (k, n) in queue.iter().enumerate() {
                used += n.before + n.h;
                if !n.keep_next || k >= 20 {
                    break;
                }
                used += n.after;
            }
            need += used;
        } else if c.widow && c.lines > 1 && (c.line == 0 || c.line + 2 == c.lines) {
            need += lead.map_or(0.0, |n| if n.para == c.para { n.h } else { 0.0 });
        }
        let next_column = |flow: &mut Flow, brk: u8| {
            flow.deepest = flow.deepest.max(flow.y);
            if brk != 2 && flow.column + 1 < columns {
                flow.column += 1;
                flow.y = flow.column_top;
                flow.after = 0.0;
            } else {
                let n = flow.pages.len() + 1;
                flow.new_page(section, s.setup, bounds(n));
            }
        };
        if brk > 0 && !(brk == 2 && at_top && flow.column == 0 && flow.pages.last().map_or(false, |p| p.ops.is_empty())) {
            next_column(flow, brk);
            queue.push_front(Chunk { breaks_before: 0, ..c });
            continue;
        }
        if flow.y + need > bottom + 0.5 && !at_top {
            let room = bottom - flow.y - gap;
            if flow.y + gap + c.h > bottom + 0.5 && c.h > (page_bounds.1 - page_bounds.0) * 0.25 {
                if let Some((top, rest)) = split(&c, room) {
                    queue.push_front(rest);
                    queue.push_front(top);
                    continue;
                }
            }
            // A group that can't fit on any page is not worth moving as one.
            if need < page_bounds.1 - page_bounds.0 || flow.y + gap + c.h > bottom + 0.5 {
                next_column(flow, 0);
                if !c.repeat.is_empty() {
                    for r in c.repeat.iter().rev() {
                        queue.push_front(Chunk { repeat: Vec::new(), ..c.clone() });
                        queue.pop_front();
                        let mut header = r.clone();
                        header.repeat = Vec::new();
                        queue.push_front(Chunk { repeat: Vec::new(), ..c.clone() });
                        queue.push_front(header);
                        break;
                    }
                    if c.repeat.len() == 1 {
                        continue;
                    }
                }
                queue.push_front(Chunk { repeat: Vec::new(), ..c });
                continue;
            }
        }
        if at_top && c.h > bottom - flow.y + 0.5 {
            if let Some((top, rest)) = split(&c, bottom - flow.y - gap) {
                queue.push_front(rest);
                queue.push_front(top);
                continue;
            }
        }
        let x = s.setup.left + s.columns[flow.column].0;
        let y = flow.y + gap;
        // The other columns line up with the first line of the first, below its space before.
        if flow.column == 0 && at_top && columns > 1 {
            flow.column_top = y;
        }
        let page = flow.pages.last_mut().unwrap();
        page.ops.extend(c.ops.iter().map(|o| o.shifted(x, y)));
        page.behind.extend(c.behind.iter().cloned());
        flow.y = y + c.h;
        flow.after = c.after;
        flow.deepest = flow.deepest.max(flow.y);
        i_break_pending = c.breaks_after;
    }
    if i_break_pending == 2 {
        let n = flow.pages.len() + 1;
        flow.new_page(section, s.setup, bounds(n));
    }
}

fn layout(engine: &mut Engine, sections: &[Section]) -> Result<Vec<Page>> {
    // Room taken by each section's header and footer.
    let mut bounds_of: Vec<(Bounds, Bounds)> = Vec::new();
    for s in sections {
        let width = s.setup.w - s.setup.left - s.setup.right;
        let mut measure = |m: &Margin, first: bool| -> Result<f64> {
            let blocks = if first { &m.first } else { &m.default };
            Ok(match blocks {
                Some(b) => engine.stack(b, width, Some(PageNo { page: 1, pages: 1 }))?.1,
                None => 0.0,
            })
        };
        let body = |h: f64, f: f64| (s.setup.top.max(if h > 0.0 { s.setup.header + h } else { 0.0 }), s.setup.h - s.setup.bottom.max(if f > 0.0 { s.setup.footer + f } else { 0.0 }));
        let normal = body(measure(&s.header, false)?, measure(&s.footer, false)?);
        let first = if s.title_page { body(measure(&s.header, true)?, measure(&s.footer, true)?) } else { normal };
        bounds_of.push((first, normal));
    }

    let mut flow = Flow { pages: Vec::new(), column: 0, y: 0.0, column_top: 0.0, deepest: 0.0, after: 0.0 };
    for (si, s) in sections.iter().enumerate() {
        let (first, normal) = bounds_of[si];
        let start_page = if s.continuous && !flow.pages.is_empty() { flow.pages.len() } else { flow.pages.len() + 1 };
        let bounds = move |page: usize| if page <= start_page { first } else { normal };
        if s.continuous && !flow.pages.is_empty() {
            flow.y = flow.deepest.max(flow.y);
            flow.column = 0;
            flow.column_top = flow.y;
        } else {
            flow.new_page(si, s.setup, bounds(start_page));
        }
        let widest = s.columns.first().map_or(0.0, |c| c.1);
        let chunks = engine.chunks(&s.blocks, widest, None)?;
        // A multi-column section that the page continues after is levelled out, as Word does.
        let balance = s.columns.len() > 1 && sections.get(si + 1).map_or(false, |n| n.continuous) && !chunks.iter().any(|c| c.breaks_before > 0 || c.breaks_after > 0);
        let floor = balance.then(|| {
            let total: f64 = chunks.iter().map(|c| c.before + c.h + c.after).sum();
            let room = bounds(flow.pages.len()).1 - flow.y;
            (total / s.columns.len() as f64 <= room).then(|| flow.y + total / s.columns.len() as f64 + chunks.iter().map(|c| c.h).fold(0.0, f64::max) * 0.5)
        });
        place(&mut flow, &chunks, si, s, &bounds, floor.flatten());
    }
    Ok(flow.pages)
}

fn rgb(c: Rgb) -> String {
    format!("{} {} {}", f(c[0] as f64 / 255.0), f(c[1] as f64 / 255.0), f(c[2] as f64 / 255.0))
}

fn draw(out: &mut String, ops: &[Op], height: f64, fonts: &FontSys, links: &mut Vec<([f64; 4], String)>) {
    for op in ops {
        match op {
            Op::Text { x, y, font, size, color, scale, show } => {
                let tz = if (*scale - 1.0).abs() > 0.001 { format!("{} Tz ", f(scale * 100.0)) } else { String::from("100 Tz ") };
                out.push_str(&format!("BT {}/{} {} Tf {} rg {} {} Td {} ET\n", tz, fonts.name(*font), f(*size), rgb(*color), f(*x), f(height - y), show));
            }
            Op::Fill { x, y, w, h, color } => out.push_str(&format!("q {} rg {} {} {} {} re f Q\n", rgb(*color), f(*x), f(height - y - h), f(*w), f(*h))),
            Op::Line { x1, y1, x2, y2, w, color, dotted } => {
                let dash = if *dotted { "[1 2] 0 d " } else { "" };
                out.push_str(&format!("q {dash}{} RG {} w {} {} m {} {} l S Q\n", rgb(*color), f(*w), f(*x1), f(height - y1), f(*x2), f(height - y2)));
            }
            Op::Image { x, y, w, h, name } => out.push_str(&format!("q {} 0 0 {} {} {} cm /Im{} Do Q\n", f(*w), f(*h), f(*x), f(height - y - h), name)),
            Op::Link { x, y, w, h, url } => links.push(([*x, height - y - h, x + w, height - y], url.clone())),
        }
    }
}

pub fn docx_to_pdf(input: &Path, out: &Path, fonts: Option<FontSource>, progress: &mut dyn FnMut(u32, &str)) -> Result<usize> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| convert(input, out, fonts, progress))).unwrap_or_else(|_| Err(Error::Msg("The document could not be converted by the fast engine.".into())))
}

fn convert(input: &Path, out: &Path, fonts: Option<FontSource>, progress: &mut dyn FnMut(u32, &str)) -> Result<usize> {
    progress(15, "Parsing Word OOXML package...");
    let mut package = model::read(input)?;
    progress(40, "Initializing PDF layout engine...");
    let mut engine = Engine {
        doc: Document::with_version("1.7"),
        fonts: FontSys::new(fonts),
        media: std::mem::take(&mut package.media),
        images: HashMap::new(),
        embedded: Vec::new(),
        paras: 0,
    };
    engine.fonts.default_family = package.theme.minor.clone();
    progress(60, "Laying out document content...");
    let mut pages = layout(&mut engine, &package.sections)?;

    // Headers and footers, now that the page count is known.
    let total = pages.len();
    let mut section_started = vec![false; package.sections.len()];
    for (i, page) in pages.iter_mut().enumerate() {
        let s = &package.sections[page.section];
        let first = s.title_page && !std::mem::replace(&mut section_started[page.section], true);
        let width = s.setup.w - s.setup.left - s.setup.right;
        let no = PageNo { page: i + 1, pages: total };
        for (margin, footer) in [(&s.header, false), (&s.footer, true)] {
            let blocks = if first { &margin.first } else { &margin.default };
            let Some(blocks) = blocks else { continue };
            let (content, h) = engine.stack(blocks, width, Some(no))?;
            let top = if footer { s.setup.h - s.setup.footer - h } else { s.setup.header };
            for (y, c) in content {
                page.ops.extend(c.ops.iter().map(|o| o.shifted(s.setup.left, top + y)));
                page.behind.extend(c.behind);
            }
        }
    }

    progress(90, "Serializing high-fidelity PDF output...");
    let Engine { mut doc, fonts, embedded, .. } = engine;
    let pages_id = doc.new_object_id();
    let res_id = doc.new_object_id();
    let mut kids = Vec::new();
    for page in &pages {
        let setup = page.setup.unwrap();
        let mut content = String::new();
        let mut links = Vec::new();
        draw(&mut content, &page.behind, setup.h, &fonts, &mut links);
        draw(&mut content, &page.ops, setup.h, &fonts, &mut links);
        let mut cs = Stream::new(Dictionary::new(), content.into_bytes());
        cs.allows_compression = true;
        let cid = doc.add_object(Object::Stream(cs));
        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"Page".to_vec()));
        dict.set("Parent", Object::Reference(pages_id));
        dict.set("MediaBox", Object::Array(vec![0.into(), 0.into(), Object::Real(setup.w as f32), Object::Real(setup.h as f32)]));
        dict.set("Resources", Object::Reference(res_id));
        dict.set("Contents", Object::Reference(cid));
        if !links.is_empty() {
            let annots: Vec<Object> = links
                .into_iter()
                .map(|(r, url)| {
                    let mut action = Dictionary::new();
                    action.set("S", Object::Name(b"URI".to_vec()));
                    action.set("URI", Object::string_literal(url));
                    let mut a = Dictionary::new();
                    a.set("Type", Object::Name(b"Annot".to_vec()));
                    a.set("Subtype", Object::Name(b"Link".to_vec()));
                    a.set("Rect", Object::Array(r.iter().map(|&v| Object::Real(v as f32)).collect()));
                    a.set("Border", Object::Array(vec![0.into(), 0.into(), 0.into()]));
                    a.set("A", Object::Dictionary(action));
                    Object::Reference(doc.add_object(Object::Dictionary(a)))
                })
                .collect();
            dict.set("Annots", Object::Array(annots));
        }
        kids.push(Object::Reference(doc.add_object(Object::Dictionary(dict))));
    }
    let mut xo = Dictionary::new();
    for (i, e) in embedded.iter().enumerate() {
        xo.set(format!("Im{i}"), Object::Reference(e.id));
    }
    let mut res = Dictionary::new();
    res.set("Font", Object::Dictionary(fonts.finish(&mut doc)?));
    res.set("XObject", Object::Dictionary(xo));
    doc.objects.insert(res_id, Object::Dictionary(res));
    let n = kids.len();
    let mut root = Dictionary::new();
    root.set("Type", Object::Name(b"Pages".to_vec()));
    root.set("Kids", Object::Array(kids));
    root.set("Count", n as i64);
    doc.objects.insert(pages_id, Object::Dictionary(root));
    let mut cat = Dictionary::new();
    cat.set("Type", Object::Name(b"Catalog".to_vec()));
    cat.set("Pages", Object::Reference(pages_id));
    let cat_id = doc.add_object(Object::Dictionary(cat));
    doc.trailer.set("Root", Object::Reference(cat_id));
    doc.compress();
    let mut w = std::io::BufWriter::new(std::fs::File::create(out)?);
    doc.save_modern(&mut w)?;
    w.flush()?;
    progress(100, "Word to PDF conversion complete.");
    Ok(n)
}
