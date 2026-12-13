//! Reads a .docx into paragraphs and tables with their resolved formatting: theme fonts, style
//! inheritance, list numbering, sections with headers and footers, pictures and footnotes.

use crate::compress::{Error, Result};
use roxmltree::Node;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

// ------------------------------------------------------------------ xml helpers

pub fn att<'a>(n: Node<'a, '_>, name: &str) -> Option<&'a str> {
    n.attributes().find(|a| a.name() == name).map(|a| a.value())
}
pub fn child<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.is_element() && c.tag_name().name() == name)
}
fn kids<'a, 'i: 'a>(n: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    n.children().filter(|c| c.is_element())
}
fn name<'a>(n: Node<'a, '_>) -> &'a str {
    n.tag_name().name()
}
fn val<'a>(n: Node<'a, '_>, tag: &str) -> Option<&'a str> {
    child(n, tag).and_then(|c| att(c, "val"))
}
/// Twentieths of a point to points.
fn tw(v: Option<&str>) -> Option<f64> {
    v.and_then(|v| v.parse::<f64>().ok()).map(|v| v / 20.0)
}
/// An on/off element: present without a value means on.
fn onoff(n: Node, tag: &str) -> Option<bool> {
    child(n, tag).map(|c| !matches!(att(c, "val"), Some("0") | Some("false") | Some("off") | Some("none")))
}
pub type Rgb = [u8; 3];
fn rgb(v: Option<&str>) -> Option<Rgb> {
    let v = v?;
    if v.len() != 6 {
        return None;
    }
    let p = |a: usize| u8::from_str_radix(&v[a..a + 2], 16).ok();
    Some([p(0)?, p(2)?, p(4)?])
}

// ------------------------------------------------------------------ properties

#[derive(Clone, Default)]
pub struct RProps {
    pub font: Option<String>,
    pub size: Option<f64>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub color: Option<Option<Rgb>>,
    pub fill: Option<Option<Rgb>>,
    /// 1 raised, -1 lowered.
    pub vert: Option<i8>,
    pub caps: Option<bool>,
    pub hidden: Option<bool>,
}

macro_rules! overlay {
    ($self:ident, $o:ident, $($f:ident),+) => { $( if $o.$f.is_some() { $self.$f = $o.$f.clone(); } )+ };
}

impl RProps {
    pub fn apply(&mut self, o: &RProps) {
        overlay!(self, o, font, size, bold, italic, underline, strike, color, fill, vert, caps, hidden);
    }
}

#[derive(Clone, Copy, PartialEq, Default)]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Clone, Copy)]
pub struct TabStop {
    pub pos: f64,
    /// 0 left, 1 centre, 2 right.
    pub kind: u8,
    pub dots: bool,
}

#[derive(Clone, Copy)]
pub struct Border {
    pub width: f64,
    pub color: Rgb,
    pub space: f64,
}

#[derive(Clone, Default)]
pub struct PProps {
    pub align: Option<Align>,
    pub left: Option<f64>,
    pub right: Option<f64>,
    /// Negative for a hanging indent.
    pub first: Option<f64>,
    pub before: Option<f64>,
    pub after: Option<f64>,
    pub line: Option<f64>,
    /// "auto", "exact" or "atLeast".
    pub line_rule: Option<String>,
    pub contextual: Option<bool>,
    pub keep_next: Option<bool>,
    pub keep_lines: Option<bool>,
    pub widow: Option<bool>,
    pub page_before: Option<bool>,
    pub num: Option<(String, usize)>,
    pub tabs: Vec<TabStop>,
    pub top: Option<Option<Border>>,
    pub bottom: Option<Option<Border>>,
    pub leftb: Option<Option<Border>>,
    pub rightb: Option<Option<Border>>,
    pub fill: Option<Option<Rgb>>,
    pub outline: Option<u8>,
}

impl PProps {
    pub fn apply(&mut self, o: &PProps) {
        overlay!(self, o, align, left, right, first, before, after, line, line_rule, contextual, keep_next, keep_lines, widow, page_before, num, top, bottom, leftb, rightb, fill, outline);
        for t in &o.tabs {
            self.tabs.retain(|s| (s.pos - t.pos).abs() > 0.5);
            if t.kind != 9 {
                self.tabs.push(*t);
            }
        }
        self.tabs.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    }
}

pub struct Theme {
    pub major: String,
    pub minor: String,
}

fn rpr(n: Node, theme: &Theme) -> RProps {
    let mut r = RProps::default();
    if let Some(f) = child(n, "rFonts") {
        let themed = att(f, "asciiTheme").or(att(f, "hAnsiTheme")).map(|t| if t.starts_with("major") { theme.major.clone() } else { theme.minor.clone() });
        r.font = themed.or_else(|| att(f, "ascii").or(att(f, "hAnsi")).or(att(f, "cs")).or(att(f, "eastAsia")).map(String::from));
    }
    r.size = val(n, "sz").and_then(|v| v.parse::<f64>().ok()).map(|v| v / 2.0);
    r.bold = onoff(n, "b");
    r.italic = onoff(n, "i");
    r.strike = onoff(n, "strike").or(onoff(n, "dstrike"));
    r.caps = onoff(n, "caps").or(onoff(n, "smallCaps"));
    r.hidden = onoff(n, "vanish");
    r.underline = child(n, "u").map(|u| att(u, "val").map_or(false, |v| v != "none"));
    r.color = val(n, "color").map(|v| rgb(Some(v)));
    if let Some(h) = val(n, "highlight") {
        r.fill = Some(match h {
            "yellow" => Some([255, 255, 0]),
            "green" => Some([0, 255, 0]),
            "cyan" => Some([0, 255, 255]),
            "magenta" => Some([255, 0, 255]),
            "blue" => Some([0, 0, 255]),
            "red" => Some([255, 0, 0]),
            "lightGray" => Some([211, 211, 211]),
            "darkGray" => Some([169, 169, 169]),
            "darkYellow" => Some([128, 128, 0]),
            _ => None,
        });
    } else if let Some(s) = child(n, "shd") {
        r.fill = Some(rgb(att(s, "fill")));
    }
    r.vert = val(n, "vertAlign").map(|v| match v {
        "superscript" => 1,
        "subscript" => -1,
        _ => 0,
    });
    r
}

fn border(n: Node, side: &str) -> Option<Option<Border>> {
    let e = child(n, side)?;
    let v = att(e, "val").unwrap_or("single");
    if v == "nil" || v == "none" {
        return Some(None);
    }
    let width = att(e, "sz").and_then(|s| s.parse::<f64>().ok()).unwrap_or(4.0) / 8.0;
    let space = att(e, "space").and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
    Some(Some(Border { width, color: rgb(att(e, "color")).unwrap_or([0, 0, 0]), space }))
}

fn ppr(n: Node) -> PProps {
    let mut p = PProps::default();
    p.align = val(n, "jc").map(|v| match v {
        "center" => Align::Center,
        "right" | "end" => Align::Right,
        "both" | "distribute" => Align::Justify,
        _ => Align::Left,
    });
    if let Some(i) = child(n, "ind") {
        p.left = tw(att(i, "left").or(att(i, "start")));
        p.right = tw(att(i, "right").or(att(i, "end")));
        p.first = tw(att(i, "hanging")).map(|h| -h).or_else(|| tw(att(i, "firstLine")));
    }
    if let Some(s) = child(n, "spacing") {
        p.before = tw(att(s, "before"));
        p.after = tw(att(s, "after"));
        if matches!(att(s, "beforeAutospacing"), Some("1") | Some("true")) {
            p.before = Some(14.0);
        }
        if matches!(att(s, "afterAutospacing"), Some("1") | Some("true")) {
            p.after = Some(14.0);
        }
        if let Some(line) = att(s, "line").and_then(|v| v.parse::<f64>().ok()) {
            let rule = att(s, "lineRule").unwrap_or("auto");
            p.line = Some(if rule == "auto" { line / 240.0 } else { line / 20.0 });
            p.line_rule = Some(rule.to_string());
        }
    }
    p.contextual = onoff(n, "contextualSpacing");
    p.keep_next = onoff(n, "keepNext");
    p.keep_lines = onoff(n, "keepLines");
    p.widow = onoff(n, "widowControl");
    p.page_before = onoff(n, "pageBreakBefore");
    if let Some(num) = child(n, "numPr") {
        if let Some(id) = val(num, "numId") {
            p.num = Some((id.to_string(), val(num, "ilvl").and_then(|v| v.parse().ok()).unwrap_or(0)));
        }
    }
    if let Some(tabs) = child(n, "tabs") {
        for t in kids(tabs) {
            let Some(pos) = tw(att(t, "pos")) else { continue };
            let kind = match att(t, "val").unwrap_or("left") {
                "center" => 1,
                "right" | "end" | "decimal" => 2,
                "clear" => 9,
                _ => 0,
            };
            p.tabs.push(TabStop { pos, kind, dots: att(t, "leader") == Some("dot") });
        }
    }
    if let Some(b) = child(n, "pBdr") {
        p.top = border(b, "top");
        p.bottom = border(b, "bottom");
        p.leftb = border(b, "left").or(border(b, "start"));
        p.rightb = border(b, "right").or(border(b, "end"));
    }
    if let Some(s) = child(n, "shd") {
        p.fill = Some(rgb(att(s, "fill")));
    }
    p.outline = val(n, "outlineLvl").and_then(|v| v.parse().ok());
    p
}

// ------------------------------------------------------------------ styles and numbering

/// Table borders: top, left, bottom, right, inside horizontal, inside vertical.
pub type Borders = [Option<Option<Border>>; 6];

fn borders(n: Node) -> Borders {
    [border(n, "top"), border(n, "left").or(border(n, "start")), border(n, "bottom"), border(n, "right").or(border(n, "end")), border(n, "insideH"), border(n, "insideV")]
}

pub fn overlay_borders(base: &mut Borders, over: &Borders) {
    for (b, o) in base.iter_mut().zip(over) {
        if o.is_some() {
            *b = *o;
        }
    }
}

#[derive(Clone, Default)]
struct TableStyle {
    borders: Borders,
    fill: Option<Rgb>,
    first_fill: Option<Rgb>,
    first_run: RProps,
    band_fill: Option<Rgb>,
    margins: [Option<f64>; 4],
    /// What the table style says about the paragraphs and text in its cells.
    p: PProps,
    r: RProps,
}

#[derive(Default)]
struct Style {
    based_on: Option<String>,
    p: PProps,
    r: RProps,
    t: TableStyle,
}

#[derive(Default)]
struct Styles {
    map: HashMap<String, Style>,
    p: PProps,
    r: RProps,
    default_para: Option<String>,
}

impl Styles {
    /// The style and everything it is based on, oldest first.
    fn chain(&self, id: &str) -> Vec<&Style> {
        let mut out = Vec::new();
        let mut next = Some(id.to_string());
        while let Some(id) = next {
            let Some(s) = self.map.get(&id) else { break };
            out.push(s);
            next = s.based_on.clone();
            if out.len() > 20 {
                break;
            }
        }
        out.reverse();
        out
    }
}

#[derive(Clone)]
struct Level {
    format: String,
    text: String,
    start: i64,
    p: PProps,
    r: RProps,
}

#[derive(Default)]
struct Numbering {
    abs: HashMap<String, HashMap<usize, Level>>,
    num: HashMap<String, (String, HashMap<usize, i64>)>,
    counters: HashMap<(String, usize), i64>,
    started: std::collections::HashSet<String>,
}

fn roman(mut n: i64) -> String {
    let mut s = String::new();
    for (v, r) in [(1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")] {
        while n >= v {
            s.push_str(r);
            n -= v;
        }
    }
    s
}

fn format_number(n: i64, format: &str) -> String {
    let letter = |base: u8| {
        let i = (n.max(1) - 1) as u64;
        std::iter::repeat_n((base + (i % 26) as u8) as char, (i / 26 + 1) as usize).collect::<String>()
    };
    match format {
        "lowerLetter" => letter(b'a'),
        "upperLetter" => letter(b'A'),
        "lowerRoman" => roman(n),
        "upperRoman" => roman(n).to_uppercase(),
        "decimalZero" if n < 10 => format!("0{n}"),
        "none" => String::new(),
        _ => n.to_string(),
    }
}

impl Numbering {
    /// The label of the next item of list `id` at `level`, and the level's formatting.
    fn next(&mut self, id: &str, level: usize) -> Option<(String, Level)> {
        let (abs_id, overrides) = self.num.get(id)?.clone();
        let levels = self.abs.get(&abs_id)?.clone();
        let lv = levels.get(&level)?.clone();
        if self.started.insert(id.to_string()) {
            for (l, start) in &overrides {
                self.counters.insert((abs_id.clone(), *l), start - 1);
            }
        }
        let c = self.counters.entry((abs_id.clone(), level)).or_insert(lv.start - 1);
        *c += 1;
        self.counters.retain(|(a, l), _| a != &abs_id || *l <= level);
        if lv.format == "bullet" {
            let glyph = lv.text.chars().next().unwrap_or('•');
            let glyph = match glyph {
                '\u{F0B7}' => '•',
                '\u{F0A7}' => '▪',
                '\u{F0D8}' => '➢',
                '\u{F0FC}' => '✓',
                'o' => '◦',
                c if ('\u{F000}'..='\u{F0FF}').contains(&c) => '•',
                c => c,
            };
            return Some((glyph.to_string(), lv));
        }
        let mut text = lv.text.clone();
        for l in 0..=level {
            if let Some(at) = levels.get(&l) {
                let n = self.counters.get(&(abs_id.clone(), l)).copied().unwrap_or(at.start);
                text = text.replace(&format!("%{}", l + 1), &format_number(n, &at.format));
            }
        }
        Some((text, lv))
    }
}

// ------------------------------------------------------------------ document

/// Resolved character formatting.
#[derive(Clone, PartialEq)]
pub struct Fmt {
    pub font: String,
    pub size: f64,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub color: Option<Rgb>,
    pub fill: Option<Rgb>,
    pub vert: i8,
    pub caps: bool,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Field {
    None,
    Page,
    Pages,
}

pub enum Inline {
    Text { text: String, fmt: Fmt, link: Option<String>, field: Field },
    Tab(Fmt),
    Line,
    PageBreak,
    ColumnBreak,
    Picture { id: String, w: f64, h: f64 },
}

pub struct Anchor {
    pub id: String,
    pub w: f64,
    pub h: f64,
    /// (relative to, offset in points or alignment)
    pub x: (String, f64, Option<String>),
    pub y: (String, f64, Option<String>),
    pub behind: bool,
    /// Text goes above and below it rather than over it.
    pub pushes: bool,
}

pub struct Para {
    pub props: PProps,
    /// Formatting of the paragraph mark: the height of an empty line, and the label's base.
    pub mark: Fmt,
    pub style: String,
    pub inlines: Vec<Inline>,
    pub label: Option<(String, Fmt)>,
    pub anchors: Vec<Anchor>,
}

pub struct Cell {
    pub span: usize,
    /// The width the cell asks for (0 = none).
    pub width: f64,
    /// Some(true) starts a vertical merge, Some(false) continues one.
    pub merge: Option<bool>,
    pub fill: Option<Rgb>,
    pub borders: Borders,
    pub margins: [f64; 4],
    pub valign: u8,
    pub blocks: Vec<Block>,
}

pub struct Row {
    pub cells: Vec<Cell>,
    pub height: f64,
    pub exact: bool,
    pub header: bool,
    pub skip: usize,
}

pub struct Table {
    pub grid: Vec<f64>,
    pub rows: Vec<Row>,
    pub borders: Borders,
    pub indent: f64,
    pub align: Align,
}

pub enum Block {
    Para(Box<Para>),
    Table(Table),
}

#[derive(Clone, Copy)]
pub struct Setup {
    pub w: f64,
    pub h: f64,
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
    pub header: f64,
    pub footer: f64,
}

#[derive(Default)]
pub struct Margin {
    pub default: Option<std::rc::Rc<Vec<Block>>>,
    pub first: Option<std::rc::Rc<Vec<Block>>>,
}

pub struct Section {
    pub setup: Setup,
    pub blocks: Vec<Block>,
    pub columns: Vec<(f64, f64)>,
    pub continuous: bool,
    pub title_page: bool,
    pub header: Margin,
    pub footer: Margin,
}

pub struct Package {
    pub sections: Vec<Section>,
    /// Relationship id (prefixed by the part it belongs to) -> picture bytes.
    pub media: HashMap<String, Vec<u8>>,
    pub theme: Theme,
}

struct Reader {
    theme: Theme,
    styles: Styles,
    numbering: Numbering,
    /// Relationships of the part being read: id -> target.
    rels: HashMap<String, String>,
    part: String,
    footnotes: HashMap<String, String>,
    used_notes: Vec<String>,
}

fn entry(z: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<Vec<u8>> {
    let mut e = z.by_name(name).ok()?;
    let mut v = Vec::with_capacity(e.size().min(1 << 30) as usize);
    e.read_to_end(&mut v).ok()?;
    Some(v)
}
fn text_entry(z: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<String> {
    entry(z, name).map(|b| String::from_utf8_lossy(&b).trim_start_matches('\u{feff}').to_string())
}

impl Reader {
    fn fmt(&self, r: &RProps) -> Fmt {
        Fmt {
            font: r.font.clone().unwrap_or_else(|| "Times New Roman".into()),
            size: r.size.unwrap_or(10.0),
            bold: r.bold.unwrap_or(false),
            italic: r.italic.unwrap_or(false),
            underline: r.underline.unwrap_or(false),
            strike: r.strike.unwrap_or(false),
            color: r.color.unwrap_or(None),
            fill: r.fill.unwrap_or(None),
            vert: r.vert.unwrap_or(0),
            caps: r.caps.unwrap_or(false),
        }
    }

    fn picture(&self, id: &str) -> String {
        format!("{}!{}", self.part, id)
    }

    /// Runs, hyperlinks and fields of a paragraph, in order.
    #[allow(clippy::too_many_arguments)]
    fn runs(&mut self, n: Node, base: &RProps, link: Option<&str>, out: &mut Vec<Inline>, anchors: &mut Vec<Anchor>, boxes: &mut Vec<Block>, field: &mut (u8, String)) {
        for c in kids(n) {
            match name(c) {
                "r" => self.run(c, base, link, out, anchors, boxes, field),
                "hyperlink" => {
                    let url = att(c, "id").and_then(|id| self.rels.get(id).cloned());
                    self.runs(c, base, url.as_deref().or(link), out, anchors, boxes, field);
                }
                "fldSimple" => {
                    let code = att(c, "instr").unwrap_or("").trim().to_string();
                    let kind = field_kind(&code);
                    let start = out.len();
                    self.runs(c, base, link, out, anchors, boxes, field);
                    for i in &mut out[start..] {
                        if let Inline::Text { field: f, .. } = i {
                            *f = kind;
                        }
                    }
                }
                "ins" | "smartTag" | "customXml" | "moveTo" | "dir" | "bdo" => self.runs(c, base, link, out, anchors, boxes, field),
                "sdt" => {
                    if let Some(inner) = child(c, "sdtContent") {
                        self.runs(inner, base, link, out, anchors, boxes, field);
                    }
                }
                "oMath" | "oMathPara" => {
                    let text: String = c.descendants().filter(|d| d.tag_name().name() == "t").filter_map(|d| d.text()).collect();
                    out.push(Inline::Text { text, fmt: self.fmt(base), link: None, field: Field::None });
                }
                _ => {}
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn run(&mut self, r: Node, base: &RProps, link: Option<&str>, out: &mut Vec<Inline>, anchors: &mut Vec<Anchor>, boxes: &mut Vec<Block>, field: &mut (u8, String)) {
        let mut props = base.clone();
        if let Some(p) = child(r, "rPr") {
            if let Some(style) = val(p, "rStyle") {
                for s in self.styles.chain(style) {
                    props.apply(&s.r);
                }
            }
            props.apply(&rpr(p, &self.theme));
        }
        if props.hidden == Some(true) {
            return;
        }
        let fmt = self.fmt(&props);
        let parts: Vec<Node> = kids(r).collect();
        for c in parts {
            match name(c) {
                "t" => {
                    let mut text = c.text().unwrap_or("").to_string();
                    if fmt.caps {
                        text = text.to_uppercase();
                    }
                    if field.0 == 1 {
                        continue;
                    }
                    let kind = if field.0 == 2 { field_kind(&field.1) } else { Field::None };
                    out.push(Inline::Text { text, fmt: fmt.clone(), link: link.map(String::from), field: kind });
                }
                "tab" | "ptab" => out.push(Inline::Tab(fmt.clone())),
                "br" => out.push(match att(c, "type") {
                    Some("page") => Inline::PageBreak,
                    Some("column") => Inline::ColumnBreak,
                    _ => Inline::Line,
                }),
                "cr" => out.push(Inline::Line),
                "noBreakHyphen" => out.push(Inline::Text { text: "-".into(), fmt: fmt.clone(), link: None, field: Field::None }),
                "sym" => {
                    let code = att(c, "char").and_then(|v| u32::from_str_radix(v, 16).ok()).and_then(char::from_u32);
                    let mut f = fmt.clone();
                    f.font = att(c, "font").map(String::from).unwrap_or(f.font);
                    if let Some(ch) = code {
                        out.push(Inline::Text { text: ch.to_string(), fmt: f, link: None, field: Field::None });
                    }
                }
                "fldChar" => match att(c, "fldCharType") {
                    Some("begin") => *field = (1, String::new()),
                    Some("separate") => field.0 = 2,
                    _ => {
                        // A field without a stored result still shows its number.
                        if field.0 == 1 && field_kind(&field.1) != Field::None {
                            out.push(Inline::Text { text: "1".into(), fmt: fmt.clone(), link: None, field: field_kind(&field.1) });
                        }
                        field.0 = 0;
                    }
                },
                "instrText" => field.1.push_str(c.text().unwrap_or("")),
                "footnoteReference" | "endnoteReference" => {
                    if let Some(id) = att(c, "id") {
                        let key = format!("{}{}", if name(c) == "footnoteReference" { "f" } else { "e" }, id);
                        self.used_notes.push(key);
                        let mut f = fmt.clone();
                        f.vert = 1;
                        out.push(Inline::Text { text: self.used_notes.len().to_string(), fmt: f, link: None, field: Field::None });
                    }
                }
                "drawing" => self.drawing(c, out, anchors, boxes),
                "pict" | "object" => {
                    for d in c.descendants().filter(|d| d.is_element()) {
                        match d.tag_name().name() {
                            "imagedata" => {
                                let style = d.parent().and_then(|p| att(p, "style")).unwrap_or("");
                                let dim = |k: &str| style.split(';').find_map(|s| s.trim().strip_prefix(k)).and_then(|v| v.trim_end_matches("pt").parse::<f64>().ok()).unwrap_or(0.0);
                                if let Some(id) = att(d, "id") {
                                    out.push(Inline::Picture { id: self.picture(id), w: dim("width:"), h: dim("height:") });
                                }
                            }
                            "txbxContent" => self.blocks(d, boxes),
                            _ => {}
                        }
                    }
                }
                "AlternateContent" => {
                    if let Some(choice) = child(c, "Choice") {
                        for d in kids(choice) {
                            if name(d) == "drawing" {
                                self.drawing(d, out, anchors, boxes);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn drawing(&mut self, d: Node, out: &mut Vec<Inline>, anchors: &mut Vec<Anchor>, boxes: &mut Vec<Block>) {
        let emu = |v: Option<&str>| v.and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 12700.0;
        for frame in kids(d) {
            let extent = child(frame, "extent");
            let (w, h) = (emu(extent.and_then(|e| att(e, "cx"))), emu(extent.and_then(|e| att(e, "cy"))));
            let blip = frame.descendants().find(|n| n.tag_name().name() == "blip").and_then(|b| att(b, "embed"));
            if let Some(inner) = frame.descendants().find(|n| n.tag_name().name() == "txbxContent") {
                self.blocks(inner, boxes);
            }
            let Some(id) = blip else { continue };
            let id = self.picture(id);
            if name(frame) == "inline" {
                out.push(Inline::Picture { id, w, h });
                continue;
            }
            let pos = |tag: &str| {
                let p = child(frame, tag);
                let from = p.and_then(|p| att(p, "relativeFrom")).unwrap_or("column").to_string();
                let off = emu(p.and_then(|p| child(p, "posOffset")).and_then(|o| o.text()));
                let align = p.and_then(|p| child(p, "align")).and_then(|a| a.text()).map(String::from);
                (from, off, align)
            };
            anchors.push(Anchor {
                id,
                w,
                h,
                x: pos("positionH"),
                y: pos("positionV"),
                behind: matches!(att(frame, "behindDoc"), Some("1") | Some("true")),
                pushes: child(frame, "wrapNone").is_none(),
            });
        }
    }

    /// `table` holds the formatting a table style gives its cells' text.
    fn paragraph(&mut self, p: Node, table: Option<&(PProps, RProps)>, out: &mut Vec<Block>) -> Option<Para> {
        let pnode = child(p, "pPr");
        let style = pnode.and_then(|n| val(n, "pStyle")).map(String::from).or_else(|| self.styles.default_para.clone()).unwrap_or_default();
        let mut props = self.styles.p.clone();
        let mut base = self.styles.r.clone();
        if let Some((tp, tr)) = table {
            props.apply(tp);
            base.apply(tr);
        }
        for s in self.styles.chain(&style) {
            props.apply(&s.p);
            base.apply(&s.r);
        }
        let direct = pnode.map(ppr).unwrap_or_default();
        // A list's own indents sit between the style and the paragraph's direct settings.
        let num = direct.num.clone().or_else(|| props.num.clone());
        let mut label = None;
        let mut level_props = None;
        if let Some((id, level)) = num.filter(|(id, _)| id != "0") {
            if let Some((text, lv)) = self.numbering.next(&id, level) {
                level_props = Some((text, lv));
            }
        }
        if let Some((_, lv)) = &level_props {
            props.apply(&lv.p);
        }
        props.apply(&direct);
        let mut mark = base.clone();
        if let Some(r) = pnode.and_then(|n| child(n, "rPr")) {
            mark.apply(&rpr(r, &self.theme));
        }
        if let Some((text, lv)) = level_props {
            let mut f = base.clone();
            if let Some(r) = pnode.and_then(|n| child(n, "rPr")) {
                let m = rpr(r, &self.theme);
                f.size = m.size.or(f.size);
                f.color = m.color.or(f.color);
            }
            f.apply(&lv.r);
            f.underline = Some(false);
            if lv.format == "bullet" {
                f.font = Some("Calibri".into());
            }
            label = Some((text, self.fmt(&f)));
        }
        let (mut inlines, mut anchors, mut boxes) = (Vec::new(), Vec::new(), Vec::new());
        self.runs(p, &base, None, &mut inlines, &mut anchors, &mut boxes, &mut (0, String::new()));
        out.append(&mut boxes);
        Some(Para { props, mark: self.fmt(&mark), style, inlines, label, anchors })
    }

    fn table(&mut self, t: Node) -> Table {
        let pr = child(t, "tblPr");
        let style_id = pr.and_then(|p| val(p, "tblStyle")).unwrap_or("TableNormal").to_string();
        let mut style = TableStyle::default();
        for s in self.styles.chain(&style_id) {
            overlay_borders(&mut style.borders, &s.t.borders);
            style.fill = s.t.fill.or(style.fill);
            style.first_fill = s.t.first_fill.or(style.first_fill);
            style.band_fill = s.t.band_fill.or(style.band_fill);
            style.first_run.apply(&s.t.first_run);
            style.p.apply(&s.t.p);
            style.r.apply(&s.t.r);
            for (m, o) in style.margins.iter_mut().zip(s.t.margins) {
                *m = o.or(*m);
            }
        }
        let mut table_borders = style.borders;
        if let Some(b) = pr.and_then(|p| child(p, "tblBorders")) {
            overlay_borders(&mut table_borders, &borders(b));
        }
        let look = pr.and_then(|p| child(p, "tblLook"));
        let flag = |k: &str, bit: u32| look.map_or(false, |l| att(l, k) == Some("1") || att(l, "val").and_then(|v| u32::from_str_radix(v, 16).ok()).map_or(false, |v| v & bit != 0));
        let (first_row, banded) = (flag("firstRow", 0x20), !flag("noHBand", 0x200));
        // top, left, bottom, right
        let mut margins = [0.0, 5.4, 0.0, 5.4];
        let read = |n: Node, m: &mut [f64; 4]| {
            for (i, side) in [("top", "top"), ("left", "start"), ("bottom", "bottom"), ("right", "end")].iter().enumerate() {
                if let Some(v) = child(n, side.0).or(child(n, side.1)).and_then(|e| tw(att(e, "w"))) {
                    m[i] = v;
                }
            }
        };
        for (i, m) in style.margins.iter().enumerate() {
            margins[i] = m.unwrap_or(margins[i]);
        }
        if let Some(m) = pr.and_then(|p| child(p, "tblCellMar")) {
            read(m, &mut margins);
        }
        let indent = pr.and_then(|p| child(p, "tblInd")).and_then(|i| tw(att(i, "w"))).unwrap_or(0.0);
        let align = match pr.and_then(|p| val(p, "jc")) {
            Some("center") => Align::Center,
            Some("right") | Some("end") => Align::Right,
            _ => Align::Left,
        };
        let grid: Vec<f64> = child(t, "tblGrid").map(|g| kids(g).filter(|c| name(*c) == "gridCol").map(|c| tw(att(c, "w")).unwrap_or(72.0)).collect()).unwrap_or_default();
        let mut rows = Vec::new();
        let row_nodes: Vec<Node> = kids(t).flat_map(|c| if name(c) == "sdt" { child(c, "sdtContent").map(|s| kids(s).collect()).unwrap_or_default() } else { vec![c] }).filter(|c| name(*c) == "tr").collect();
        for (ri, tr) in row_nodes.into_iter().enumerate() {
            let trpr = child(tr, "trPr");
            let h = trpr.and_then(|p| child(p, "trHeight"));
            let header = first_row && ri == 0;
            let band = banded && !header && (ri - (first_row as usize).min(ri)) % 2 == 0;
            let mut cells = Vec::new();
            let cell_nodes: Vec<Node> = kids(tr).flat_map(|c| if name(c) == "sdt" { child(c, "sdtContent").map(|s| kids(s).collect()).unwrap_or_default() } else { vec![c] }).filter(|c| name(*c) == "tc").collect();
            for tc in cell_nodes {
                let tcpr = child(tc, "tcPr");
                let span = tcpr.and_then(|p| val(p, "gridSpan")).and_then(|v| v.parse().ok()).unwrap_or(1usize).max(1);
                let merge = tcpr.and_then(|p| child(p, "vMerge")).map(|m| att(m, "val") == Some("restart"));
                let fill = match tcpr.and_then(|p| child(p, "shd")) {
                    Some(s) => rgb(att(s, "fill")),
                    None => style.first_fill.filter(|_| header).or(style.band_fill.filter(|_| band)).or(style.fill),
                };
                let cell_borders = tcpr.and_then(|p| child(p, "tcBorders")).map(borders).unwrap_or_default();
                let mut m = margins;
                if let Some(own) = tcpr.and_then(|p| child(p, "tcMar")) {
                    read(own, &mut m);
                }
                let valign = match tcpr.and_then(|p| val(p, "vAlign")) {
                    Some("center") => 1,
                    Some("bottom") => 2,
                    _ => 0,
                };
                let mut blocks = Vec::new();
                let mut inherited = (style.p.clone(), style.r.clone());
                if header {
                    inherited.1.apply(&style.first_run);
                }
                self.content(tc, Some(&inherited), &mut blocks);
                let width = tcpr.and_then(|p| child(p, "tcW")).filter(|w| att(*w, "type").unwrap_or("dxa") == "dxa").and_then(|w| tw(att(w, "w"))).unwrap_or(0.0);
                cells.push(Cell { span, merge, width, fill, borders: cell_borders, margins: m, valign, blocks });
            }
            rows.push(Row {
                cells,
                height: h.and_then(|h| tw(att(h, "val"))).unwrap_or(0.0),
                exact: h.map_or(false, |h| att(h, "hRule") == Some("exact")),
                header: trpr.map_or(false, |p| onoff(p, "tblHeader") == Some(true)),
                skip: trpr.and_then(|p| val(p, "gridBefore")).and_then(|v| v.parse().ok()).unwrap_or(0),
            });
        }
        // Word goes by the cells' own widths when the column grid disagrees with them.
        let mut grid = grid;
        for (col, width) in grid.iter_mut().enumerate() {
            let asked = rows.iter().find_map(|r: &Row| {
                let mut at = r.skip;
                r.cells.iter().find_map(|c| {
                    let found = (at == col && c.span == 1 && c.width > 0.0).then_some(c.width);
                    at += c.span;
                    found
                })
            });
            *width = asked.unwrap_or(*width);
        }
        Table { grid, rows, borders: table_borders, indent, align }
    }

    fn content(&mut self, parent: Node, table: Option<&(PProps, RProps)>, out: &mut Vec<Block>) {
        for c in kids(parent) {
            match name(c) {
                "p" => {
                    let mut extra = Vec::new();
                    if let Some(p) = self.paragraph(c, table, &mut extra) {
                        out.push(Block::Para(Box::new(p)));
                    }
                    out.append(&mut extra);
                }
                "tbl" => out.push(Block::Table(self.table(c))),
                "sdt" => {
                    if let Some(inner) = child(c, "sdtContent") {
                        self.content(inner, table, out);
                    }
                }
                "customXml" | "ins" | "moveTo" => self.content(c, table, out),
                _ => {}
            }
        }
    }

    fn blocks(&mut self, parent: Node, out: &mut Vec<Block>) {
        self.content(parent, None, out);
    }
}

fn field_kind(code: &str) -> Field {
    match code.split_whitespace().next().unwrap_or("").to_uppercase().as_str() {
        "PAGE" => Field::Page,
        "NUMPAGES" | "SECTIONPAGES" => Field::Pages,
        _ => Field::None,
    }
}

fn relationships(xml: Option<String>, dir: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(xml) = xml else { return out };
    let Ok(doc) = roxmltree::Document::parse(&xml) else { return out };
    for r in doc.root_element().children().filter(|c| c.is_element()) {
        let (Some(id), Some(target)) = (att(r, "Id"), att(r, "Target")) else { continue };
        let target = if att(r, "TargetMode") == Some("External") {
            target.to_string()
        } else {
            match target.strip_prefix('/') {
                Some(t) => t.to_string(),
                None => format!("{dir}/{}", target.trim_start_matches("./")),
            }
        };
        out.insert(id.to_string(), target);
    }
    out
}

fn read_styles(xml: &str, theme: &Theme) -> Styles {
    let mut styles = Styles::default();
    let Ok(doc) = roxmltree::Document::parse(xml) else { return styles };
    let root = doc.root_element();
    if let Some(d) = child(root, "docDefaults") {
        if let Some(r) = child(d, "rPrDefault").and_then(|n| child(n, "rPr")) {
            styles.r = rpr(r, theme);
        }
        if let Some(p) = child(d, "pPrDefault").and_then(|n| child(n, "pPr")) {
            styles.p = ppr(p);
        }
    }
    for s in kids(root).filter(|s| name(*s) == "style") {
        let Some(id) = att(s, "styleId") else { continue };
        let mut style = Style { based_on: val(s, "basedOn").map(String::from), ..Default::default() };
        if let Some(p) = child(s, "pPr") {
            style.p = ppr(p);
        }
        if let Some(r) = child(s, "rPr") {
            style.r = rpr(r, theme);
        }
        if att(s, "type") == Some("table") {
            let shade = |n: Node| child(n, "tcPr").and_then(|p| child(p, "shd")).and_then(|sh| rgb(att(sh, "fill")));
            if let Some(tp) = child(s, "tblPr") {
                if let Some(b) = child(tp, "tblBorders") {
                    style.t.borders = borders(b);
                }
                if let Some(m) = child(tp, "tblCellMar") {
                    for (i, side) in ["top", "left", "bottom", "right"].iter().enumerate() {
                        style.t.margins[i] = child(m, side).and_then(|e| tw(att(e, "w")));
                    }
                }
            }
            style.t.fill = shade(s);
            style.t.p = style.p.clone();
            style.t.r = style.r.clone();
            for cond in kids(s).filter(|c| name(*c) == "tblStylePr") {
                match att(cond, "type") {
                    Some("firstRow") => {
                        style.t.first_fill = shade(cond);
                        if let Some(r) = child(cond, "rPr") {
                            style.t.first_run = rpr(r, theme);
                        }
                    }
                    Some("band1Horz") => style.t.band_fill = shade(cond),
                    _ => {}
                }
            }
        }
        if att(s, "type") == Some("paragraph") && matches!(att(s, "default"), Some("1") | Some("true")) {
            styles.default_para = Some(id.to_string());
        }
        styles.map.insert(id.to_string(), style);
    }
    styles
}

fn read_numbering(xml: &str, theme: &Theme) -> Numbering {
    let mut out = Numbering::default();
    let Ok(doc) = roxmltree::Document::parse(xml) else { return out };
    for n in kids(doc.root_element()) {
        match name(n) {
            "abstractNum" => {
                let Some(id) = att(n, "abstractNumId") else { continue };
                let levels = kids(n)
                    .filter(|l| name(*l) == "lvl")
                    .map(|l| {
                        let level = att(l, "ilvl").and_then(|v| v.parse().ok()).unwrap_or(0usize);
                        let lv = Level {
                            format: val(l, "numFmt").unwrap_or("decimal").to_string(),
                            text: val(l, "lvlText").unwrap_or("").to_string(),
                            start: val(l, "start").and_then(|v| v.parse().ok()).unwrap_or(1),
                            p: child(l, "pPr").map(ppr).unwrap_or_default(),
                            r: child(l, "rPr").map(|r| rpr(r, theme)).unwrap_or_default(),
                        };
                        (level, lv)
                    })
                    .collect();
                out.abs.insert(id.to_string(), levels);
            }
            "num" => {
                let (Some(id), Some(abs)) = (att(n, "numId"), val(n, "abstractNumId")) else { continue };
                let overrides = kids(n)
                    .filter(|o| name(*o) == "lvlOverride")
                    .filter_map(|o| Some((att(o, "ilvl")?.parse().ok()?, val(o, "startOverride")?.parse().ok()?)))
                    .collect();
                out.num.insert(id.to_string(), (abs.to_string(), overrides));
            }
            _ => {}
        }
    }
    out
}

pub fn read(input: &Path) -> Result<Package> {
    let mut z = zip::ZipArchive::new(std::fs::File::open(input)?).map_err(|e| Error::Msg(e.to_string()))?;
    let xml = text_entry(&mut z, "word/document.xml").ok_or_else(|| Error::Msg("Invalid Word document: missing word/document.xml in package.".into()))?;
    let doc = roxmltree::Document::parse(&xml).map_err(|e| Error::Msg(format!("This Word document could not be read: {e}")))?;

    let mut theme = Theme { major: "Cambria".into(), minor: "Calibri".into() };
    if let Some(t) = text_entry(&mut z, "word/theme/theme1.xml") {
        if let Ok(t) = roxmltree::Document::parse(&t) {
            let latin = |tag: &str| t.descendants().find(|n| n.tag_name().name() == tag).and_then(|f| child(f, "latin")).and_then(|l| att(l, "typeface")).filter(|v| !v.is_empty()).map(String::from);
            theme.major = latin("majorFont").unwrap_or(theme.major);
            theme.minor = latin("minorFont").unwrap_or(theme.minor);
        }
    }
    let styles = text_entry(&mut z, "word/styles.xml").map(|x| read_styles(&x, &theme)).unwrap_or_default();
    let numbering = text_entry(&mut z, "word/numbering.xml").map(|x| read_numbering(&x, &theme)).unwrap_or_default();
    let doc_rels = relationships(text_entry(&mut z, "word/_rels/document.xml.rels"), "word");

    let mut footnotes = HashMap::new();
    for (kind, part) in [("f", "word/footnotes.xml"), ("e", "word/endnotes.xml")] {
        if let Some(x) = text_entry(&mut z, part) {
            if let Ok(d) = roxmltree::Document::parse(&x) {
                for n in kids(d.root_element()) {
                    let text: String = n.descendants().filter(|d| d.tag_name().name() == "t").filter_map(|d| d.text()).collect();
                    if let Some(id) = att(n, "id") {
                        footnotes.insert(format!("{kind}{id}"), text);
                    }
                }
            }
        }
    }

    // Parts that can hold pictures, each with its own relationships.
    let mut media = HashMap::new();
    let mut part_rels: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut parts = vec!["document".to_string()];
    parts.extend(doc_rels.values().filter(|t| t.starts_with("word/header") || t.starts_with("word/footer")).map(|t| t.trim_start_matches("word/").trim_end_matches(".xml").to_string()));
    for part in &parts {
        let rels = relationships(text_entry(&mut z, &format!("word/_rels/{part}.xml.rels")), "word");
        for (id, target) in &rels {
            if target.starts_with("word/media/") || target.starts_with("media/") {
                if let Some(bytes) = entry(&mut z, target) {
                    media.insert(format!("{part}!{id}"), bytes);
                }
            }
        }
        part_rels.insert(part.clone(), rels);
    }

    let mut reader = Reader { theme, styles, numbering, rels: doc_rels.clone(), part: "document".into(), footnotes, used_notes: Vec::new() };
    let body = child(doc.root_element(), "body").ok_or_else(|| Error::Msg("This Word document has no body.".into()))?;

    let mut sections: Vec<Section> = Vec::new();
    let mut blocks: Vec<Block> = Vec::new();
    // Headers and footers carry over to the next section unless it names its own.
    let mut current: [Margin; 2] = [Margin::default(), Margin::default()];
    let mut finish = |reader: &mut Reader, z: &mut zip::ZipArchive<std::fs::File>, sect: Option<Node>, blocks: Vec<Block>, sections: &mut Vec<Section>| {
        let get = |tag: &str, key: &str| sect.and_then(|s| child(s, tag)).and_then(|e| tw(att(e, key)));
        let setup = Setup {
            w: get("pgSz", "w").unwrap_or(612.0),
            h: get("pgSz", "h").unwrap_or(792.0),
            top: get("pgMar", "top").map(f64::abs).unwrap_or(72.0),
            bottom: get("pgMar", "bottom").map(f64::abs).unwrap_or(72.0),
            left: get("pgMar", "left").unwrap_or(72.0) + get("pgMar", "gutter").unwrap_or(0.0),
            right: get("pgMar", "right").unwrap_or(72.0),
            header: get("pgMar", "header").unwrap_or(36.0),
            footer: get("pgMar", "footer").unwrap_or(36.0),
        };
        if let Some(s) = sect {
            for r in kids(s) {
                let which = match name(r) {
                    "headerReference" => 0,
                    "footerReference" => 1,
                    _ => continue,
                };
                let Some(target) = att(r, "id").and_then(|id| doc_rels.get(id)) else { continue };
                let Some(x) = text_entry(z, target) else { continue };
                let Ok(d) = roxmltree::Document::parse(&x) else { continue };
                let part = target.trim_start_matches("word/").trim_end_matches(".xml").to_string();
                let saved = (std::mem::replace(&mut reader.rels, part_rels.get(&part).cloned().unwrap_or_default()), std::mem::replace(&mut reader.part, part));
                let mut content = Vec::new();
                reader.blocks(d.root_element(), &mut content);
                reader.rels = saved.0;
                reader.part = saved.1;
                match att(r, "type").unwrap_or("default") {
                    "default" => current[which].default = Some(std::rc::Rc::new(content)),
                    "first" => current[which].first = Some(std::rc::Rc::new(content)),
                    _ => {}
                }
            }
        }
        let width = setup.w - setup.left - setup.right;
        let cols = sect.and_then(|s| child(s, "cols"));
        let count = cols.and_then(|c| att(c, "num")).and_then(|v| v.parse::<usize>().ok()).unwrap_or(1).clamp(1, 12);
        let space = cols.and_then(|c| tw(att(c, "space"))).unwrap_or(36.0);
        let mut columns: Vec<(f64, f64)> = Vec::new();
        let custom: Vec<(f64, f64)> = cols.map(|c| kids(c).filter(|k| name(*k) == "col").map(|k| (tw(att(k, "w")).unwrap_or(0.0), tw(att(k, "space")).unwrap_or(0.0))).collect()).unwrap_or_default();
        let unequal = cols.and_then(|c| att(c, "equalWidth")).map_or(false, |v| v == "0" || v == "false");
        if unequal && custom.len() > 1 {
            let mut x = 0.0;
            for (w, gap) in custom {
                columns.push((x, w));
                x += w + gap;
            }
        } else {
            let w = (width - space * (count as f64 - 1.0)) / count as f64;
            for i in 0..count {
                columns.push((i as f64 * (w + space), w));
            }
        }
        sections.push(Section {
            setup,
            blocks,
            columns,
            continuous: sect.and_then(|s| val(s, "type")) == Some("continuous"),
            title_page: sect.map_or(false, |s| onoff(s, "titlePg") == Some(true)),
            header: Margin { default: current[0].default.clone(), first: current[0].first.clone() },
            footer: Margin { default: current[1].default.clone(), first: current[1].first.clone() },
        });
    };

    let top: Vec<Node> = kids(body).collect();
    for node in top {
        match name(node) {
            "sectPr" => {}
            "p" => {
                let mut extra = Vec::new();
                let sect = child(node, "pPr").and_then(|p| child(p, "sectPr"));
                if let Some(p) = reader.paragraph(node, None, &mut extra) {
                    // An empty paragraph that only ends a section takes no room.
                    if sect.is_none() || !p.inlines.is_empty() || p.label.is_some() || !p.anchors.is_empty() {
                        blocks.push(Block::Para(Box::new(p)));
                    }
                }
                blocks.append(&mut extra);
                if let Some(s) = sect {
                    finish(&mut reader, &mut z, Some(s), std::mem::take(&mut blocks), &mut sections);
                }
            }
            "tbl" => blocks.push(Block::Table(reader.table(node))),
            "sdt" => {
                if let Some(inner) = child(node, "sdtContent") {
                    reader.blocks(inner, &mut blocks);
                }
            }
            "customXml" | "ins" | "moveTo" => reader.blocks(node, &mut blocks),
            _ => {}
        }
    }

    // Footnotes and endnotes are listed after the text.
    if !reader.used_notes.is_empty() {
        let mut base = reader.styles.r.clone();
        base.size = Some(base.size.unwrap_or(10.0).min(9.0));
        let fmt = reader.fmt(&base);
        for (i, key) in reader.used_notes.clone().iter().enumerate() {
            let text = format!("{}. {}", i + 1, reader.footnotes.get(key).cloned().unwrap_or_default().trim());
            let mut props = PProps::default();
            if i == 0 {
                props.before = Some(12.0);
                props.top = Some(Some(Border { width: 0.5, color: [128, 128, 128], space: 4.0 }));
            }
            blocks.push(Block::Para(Box::new(Para { props, mark: fmt.clone(), style: "note".into(), inlines: vec![Inline::Text { text, fmt: fmt.clone(), link: None, field: Field::None }], label: None, anchors: Vec::new() })));
        }
    }

    finish(&mut reader, &mut z, child(body, "sectPr"), blocks, &mut sections);
    let theme = reader.theme;
    Ok(Package { sections, media, theme })
}
