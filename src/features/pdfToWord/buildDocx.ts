/** Writes the laid-out document (layout.ts) as a .docx. */
import {
  AlignmentType,
  BorderStyle,
  Column,
  ColumnBreak,
  Document,
  ExternalHyperlink,
  Footer,
  FrameAnchorType,
  FrameWrap,
  Header,
  HeadingLevel,
  HeightRule,
  HorizontalPositionRelativeFrom,
  ImageRun,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  SectionType,
  ShadingType,
  Tab,
  Table,
  TableAnchorType,
  TableCell,
  TableLayoutType,
  TableRow,
  TabStopType,
  TextRun,
  VerticalMergeType,
  VerticalPositionRelativeFrom,
  WidthType,
  type ISectionOptions,
  type ParagraphChild,
} from 'docx';
import { pieces, type Block, type DocModel, type PageModel, type Para, type Piece, type Picture, type TableBlock } from './layout';

const tw = (pt: number) => Math.round(pt * 20);
const px = (pt: number) => Math.max(1, Math.round((pt * 96) / 72));
const emu = (pt: number) => Math.round(pt * 12700);
const BULLET_GLYPHS: Record<string, string> = { '': '•', '': '▪', '': '➢', '': '✓', '*': '•', '-': '–' };
const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED } as const;
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
const font = (name: string) => ({ ascii: name, hAnsi: name, cs: name, eastAsia: name });

function textRun(p: Piece, text: string | typeof PageNumber.CURRENT | Tab): TextRun {
  const r = p.run;
  return new TextRun({
    ...(typeof text === 'string' && text !== PageNumber.CURRENT ? { text } : { children: [text] }),
    font: font(r.font),
    size: Math.round(r.size * 2),
    bold: r.bold,
    italics: r.italic,
    color: r.color,
    underline: r.underline ? {} : undefined,
    strike: r.strike,
    superScript: p.script === 'super',
    subScript: p.script === 'sub',
    shading: r.highlight ? { fill: r.highlight, type: ShadingType.CLEAR, color: 'auto' } : undefined,
  });
}

function children(list: Piece[], pageField?: string): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  let numbered = false;
  for (const p of list) {
    if (p.tab) {
      out.push(textRun(p, new Tab()));
      continue;
    }
    if (!p.text) continue;
    const parts: ParagraphChild[] = [];
    const at = pageField && !numbered ? p.text.search(new RegExp(`(?<!\\d)${pageField}(?!\\d)`)) : -1;
    if (at >= 0) {
      numbered = true;
      parts.push(textRun(p, p.text.slice(0, at)), textRun(p, PageNumber.CURRENT), textRun(p, p.text.slice(at + pageField!.length)));
    } else parts.push(textRun(p, p.text));
    if (p.run.link) out.push(new ExternalHyperlink({ link: p.run.link, children: parts }));
    else out.push(...parts);
  }
  return out;
}

class Writer {
  private bullets = new Map<string, { reference: string; char: string; left: number; hanging: number; font: string; size: number }>();

  numbering() {
    return {
      config: [...this.bullets.values()].map((b) => ({
        reference: b.reference,
        levels: [
          {
            level: 0,
            format: LevelFormat.BULLET,
            text: b.char,
            alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: b.left, hanging: b.hanging } }, run: { font: b.char === '•' ? 'Calibri' : b.font, size: b.size } },
          },
        ],
      })),
    };
  }

  /** One paragraph. `before` is the space above it in points; frames ignore it. */
  paragraph(p: Para, before: number, frame?: object, lead: ParagraphChild[] = []): Paragraph {
    let list = pieces(p);
    let bullet: { reference: string; level: number } | undefined;
    const left = tw(p.left);
    let indent: Record<string, number> = { left, right: tw(p.right), ...(p.firstLine > 0.5 ? { firstLine: tw(p.firstLine) } : p.firstLine < -0.5 ? { hanging: tw(-p.firstLine) } : {}) };
    if (p.bullet) {
      // Drop the typed marker: Word draws it.
      list = list.map((x) => ({ ...x }));
      const at = list.findIndex((x) => x.text.trim());
      list[at].text = list[at].text.replace(/^\s*\S\s*/, '');
      if (!list[at].text) list.splice(at, 1);
      if (list[0]?.tab) list.shift();
      const run = p.lines[0].segs[0].runs[0];
      const char = BULLET_GLYPHS[p.bullet] ?? p.bullet;
      const hanging = tw(Math.max(6, -p.firstLine));
      const key = `${char}|${left}|${hanging}|${Math.round(run.size)}`;
      if (!this.bullets.has(key)) this.bullets.set(key, { reference: `b${this.bullets.size}`, char, left, hanging, font: run.font, size: Math.round(run.size * 2) });
      bullet = { reference: this.bullets.get(key)!.reference, level: 0 };
      indent = { left, right: tw(p.right), hanging };
    } else if (p.firstLine < -0.5 && p.lines[0].segs.length === 1) {
      // "1." and similar: a tab after the typed number lines the text up with the indent.
      const at = list.findIndex((x) => /^\s*\(?[\dA-Za-z.]{1,6}[.)]\s/.test(x.text));
      if (at >= 0) {
        const [, marker, rest] = list[at].text.match(/^(\s*\S+)\s+(.*)$/s)!;
        list.splice(at, 1, { ...list[at], text: marker }, { ...list[at], text: '', tab: true }, { ...list[at], text: rest });
      }
    }
    const rule = p.rule && { style: BorderStyle.SINGLE, size: Math.max(2, Math.round(p.rule.width * 8)), color: p.rule.color, space: 1 };
    return new Paragraph({
      heading: p.heading ? HEADINGS[p.heading - 1] : undefined,
      alignment: ALIGN[p.align],
      indent: frame ? (bullet ? indent : undefined) : indent,
      numbering: bullet,
      spacing: { before: frame ? 0 : tw(before), after: 0, line: Math.max(20, tw(p.pitch)), lineRule: LineRuleType.EXACT },
      tabStops: p.tabs.map((t) => ({ type: t.right ? TabStopType.RIGHT : TabStopType.LEFT, position: tw(t.pos) })),
      border: rule ? (p.rule!.above ? { top: rule } : { bottom: rule }) : undefined,
      frame: frame as never,
      children: [...lead, ...children(list, p.pageField)],
    });
  }

  table(t: TableBlock, float: boolean): Table {
    const total = t.widths.reduce((a, b) => a + b, 0);
    const side = (color?: string) => (color ? { style: BorderStyle.SINGLE, size: 4, color } : { style: BorderStyle.NIL, size: 0, color: 'auto' });
    let y = t.top;
    const rows = t.rows.map((row) => {
      const top = y;
      y += row.height;
      return new TableRow({
        height: { value: tw(Math.max(1, row.height - 0.5)), rule: HeightRule.ATLEAST },
        children: row.cells.map((cell) => {
          let cursor = top;
          const inner = cell.blocks.map((p) => {
            const before = Math.max(0, p.top - cursor);
            cursor = Math.max(cursor, p.top) + p.pitch * p.lines.length;
            return this.paragraph(p, before);
          });
          return new TableCell({
            columnSpan: cell.span > 1 ? cell.span : undefined,
            verticalMerge: cell.merge === 'start' ? VerticalMergeType.RESTART : cell.merge === 'continue' ? VerticalMergeType.CONTINUE : undefined,
            shading: cell.fill ? { fill: cell.fill, type: ShadingType.CLEAR, color: 'auto' } : undefined,
            borders: { top: side(cell.borders.top), bottom: side(cell.borders.bottom), left: side(cell.borders.left), right: side(cell.borders.right) },
            margins: { top: 0, bottom: 0, left: tw(t.padding), right: tw(Math.max(0, t.padding - 1)), marginUnitType: WidthType.DXA },
            children: inner.length ? inner : [new Paragraph({ spacing: { line: 20, lineRule: LineRuleType.EXACT } })],
          });
        }),
      });
    });
    return new Table({
      rows,
      columnWidths: t.widths.map(tw),
      width: { size: tw(total), type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      indent: float ? undefined : { size: tw(t.x0 - t.origin), type: WidthType.DXA },
      float: float
        ? { horizontalAnchor: TableAnchorType.PAGE, absoluteHorizontalPosition: tw(t.x0), verticalAnchor: TableAnchorType.PAGE, absoluteVerticalPosition: tw(t.top) }
        : undefined,
    });
  }

  floating(p: Picture): ImageRun {
    return new ImageRun({
      type: 'jpg',
      data: p.data!,
      transformation: { width: px(p.box.x1 - p.box.x0), height: px(p.box.y1 - p.box.y0) },
      floating: {
        horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: emu(p.box.x0) },
        verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: emu(p.box.y0) },
        behindDocument: true,
        allowOverlap: true,
      },
    });
  }

  /** Blocks of one column (or a whole page), with the gaps between them as on the PDF page. */
  flow(blocks: Block[], origin: number, start: number): { out: Array<Paragraph | Table>; end: number } {
    const out: Array<Paragraph | Table> = [];
    let cursor = start;
    const spacer = (gap: number) => new Paragraph({ spacing: { before: 0, after: 0, line: Math.max(20, tw(gap)), lineRule: LineRuleType.EXACT }, children: [] });
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.kind === 'para') {
        out.push(this.paragraph(b, Math.max(0, b.top - cursor)));
        cursor = Math.max(cursor, b.top) + b.pitch * b.lines.length;
      } else if (b.kind === 'table') {
        const gap = b.top - cursor;
        if (gap > 1 || out[out.length - 1] instanceof Table) out.push(spacer(gap));
        out.push(this.table(b, false));
        cursor = Math.max(cursor, b.top) + (b.bottom - b.top);
      } else if (b.kind === 'picture' && !b.behind) {
        // Pictures side by side share a line.
        const row = [b];
        while (i + 1 < blocks.length) {
          const next = blocks[i + 1];
          if (next.kind !== 'picture' || next.behind || next.top > b.bottom - (b.bottom - b.top) * 0.4) break;
          row.push(next);
          i++;
        }
        row.sort((a, c) => a.box.x0 - c.box.x0);
        const runs: ParagraphChild[] = [];
        row.forEach((p, k) => {
          if (k > 0 && p.box.x0 - row[k - 1].box.x1 > 3) runs.push(new TextRun({ children: [new Tab()] }));
          if (p.data) runs.push(new ImageRun({ type: 'jpg', data: p.data, transformation: { width: px(p.box.x1 - p.box.x0), height: px(p.box.y1 - p.box.y0) } }));
        });
        out.push(
          new Paragraph({
            indent: { left: tw(Math.max(0, row[0].box.x0 - origin)), right: -720 },
            tabStops: row.slice(1).map((p) => ({ type: TabStopType.LEFT, position: tw(p.box.x0 - origin) })),
            spacing: { before: tw(Math.max(0, b.top - cursor)), after: 0 },
            children: runs,
          }),
        );
        cursor = Math.max(cursor, b.top) + Math.max(...row.map((p) => p.box.y1 - p.box.y0));
      }
    }
    return { out, end: cursor };
  }
}

/** A page with everything at its exact place: text in frames, tables floating, drawings behind. */
function positionedPage(w: Writer, page: PageModel): Array<Paragraph | Table> {
  const out: Array<Paragraph | Table> = [];
  const pictures = page.blocks.filter((b): b is Picture => b.kind === 'picture' && !!b.data);
  out.push(new Paragraph({ spacing: { line: 20, lineRule: LineRuleType.EXACT }, children: pictures.map((p) => w.floating(p)) }));
  for (const b of page.blocks) {
    if (b.kind === 'table') out.push(w.table(b, true), new Paragraph({ spacing: { line: 20, lineRule: LineRuleType.EXACT } }));
    else if (b.kind === 'para') {
      const size = b.lines[0].size;
      const slack = Math.max(8, (b.box.x1 - b.box.x0) * 0.06, size);
      const shift = b.align === 'center' ? slack / 2 : b.align === 'right' ? slack : 0;
      out.push(
        w.paragraph(b, 0, {
          type: 'absolute',
          position: { x: tw(Math.max(0, b.box.x0 - shift - (b.bullet ? -b.firstLine + b.left : 0))), y: tw(Math.max(0, b.top)) },
          width: tw(b.box.x1 - b.box.x0 + slack),
          height: tw(b.pitch * b.lines.length),
          rule: HeightRule.ATLEAST,
          anchor: { horizontal: FrameAnchorType.PAGE, vertical: FrameAnchorType.PAGE },
          wrap: FrameWrap.NONE,
        }),
      );
    }
  }
  return out;
}

export async function buildDocx(model: DocModel, options: { pageBreaks: boolean }): Promise<ArrayBuffer> {
  const w = new Writer();
  const sections: Array<{ properties: NonNullable<ISectionOptions['properties']>; headers?: ISectionOptions['headers']; footers?: ISectionOptions['footers']; children: Array<Paragraph | Table> }> = [];
  let flowing: (typeof sections)[number] | null = null;

  for (const page of model.pages) {
    const m = page.margin;
    const headerTop = page.header.length ? Math.max(0, page.header[0].top) : 18;
    const footerGap = page.footer.length ? Math.max(0, page.height - page.footer[page.footer.length - 1].bottom) : 12;
    const geometry = {
      size: { width: tw(page.width), height: tw(page.height) },
      margin: { top: tw(m.top), bottom: tw(m.bottom), left: tw(m.left), right: tw(m.right), header: tw(headerTop), footer: tw(footerGap) },
    };
    const lines = (paras: Para[]) => {
      let cursor = paras[0]?.top ?? 0;
      return paras.map((p) => {
        const before = Math.max(0, p.top - cursor);
        cursor = Math.max(cursor, p.top) + p.pitch * p.lines.length;
        return w.paragraph(p, before);
      });
    };
    const chrome = {
      headers: page.header.length ? { default: new Header({ children: lines(page.header) }) } : undefined,
      footers: page.footer.length ? { default: new Footer({ children: lines(page.footer) }) } : undefined,
    };
    const open = (type: (typeof SectionType)[keyof typeof SectionType], extra: object = {}) => {
      const section = { properties: { type, page: geometry, ...extra }, ...chrome, children: [] as Array<Paragraph | Table> };
      sections.push(section);
      return section;
    };

    // Without page breaks, flowing pages run into one another.
    const continues: boolean = !options.pageBreaks && !page.positioned && !!flowing;
    let section: (typeof sections)[number] = continues ? flowing! : open(SectionType.NEXT_PAGE);
    if (page.positioned) {
      section.children.push(...positionedPage(w, page));
      flowing = null;
      continue;
    }

    let cursor = m.top;
    const behind = page.blocks.filter((b): b is Picture => b.kind === 'picture' && b.behind && !!b.data);
    if (behind.length) {
      section.children.push(new Paragraph({ spacing: { line: 20, lineRule: LineRuleType.EXACT }, children: behind.map((p) => w.floating(p)) }));
      cursor += 1;
    }
    let pending: Block[] = [];
    const flush = () => {
      const { out, end } = w.flow(pending, m.left, cursor);
      section.children.push(...out);
      cursor = end;
      pending = [];
    };
    for (const block of page.blocks) {
      if (block.kind !== 'columns') {
        pending.push(block);
        continue;
      }
      flush();
      // Word ignores space above a column's first line, so the gap goes before the section break.
      if (block.top - cursor > 2) section.children.push(new Paragraph({ spacing: { line: tw(block.top - cursor), lineRule: LineRuleType.EXACT } }));
      const [a, b] = block.columns;
      const textRight = page.width - m.right;
      const space = Math.max(6, b.x0 - a.x1);
      const first = a.x1 - m.left;
      const columns = open(SectionType.CONTINUOUS, {
        column: { count: 2, equalWidth: false, children: [new Column({ width: tw(first), space: tw(space) }), new Column({ width: tw(textRight - m.left - first - space) })] },
      });
      const left = w.flow(a.blocks, a.x0, block.top);
      const rightBlocks = [...b.blocks];
      const head = rightBlocks[0]?.kind === 'para' ? (rightBlocks.shift() as Para) : null;
      const breaker = head ? w.paragraph(head, 0, undefined, [new ColumnBreak()]) : new Paragraph({ children: [new ColumnBreak()] });
      const right = w.flow(rightBlocks, b.x0, head ? head.top + head.pitch * head.lines.length : block.top);
      columns.children.push(...left.out, breaker, ...right.out);
      cursor = block.bottom;
      section = open(SectionType.CONTINUOUS);
    }
    flush();
    if (!section.children.length) section.children.push(new Paragraph({ children: [] }));
    flowing = section;
  }

  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: font(model.bodyFont), size: Math.round(model.bodySize * 2) }, paragraph: { spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO } } },
      },
    },
    numbering: w.numbering(),
    sections,
  });
  return Packer.toArrayBuffer(doc);
}
