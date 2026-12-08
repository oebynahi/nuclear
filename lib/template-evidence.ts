import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, type PDFPage } from "pdf-lib";

const key = PDFName.of;
function glyphs(font: PDFDict) {
  const map = new Map<string, number>();
  const unicode = font.lookup(key("ToUnicode"));
  if (!(unicode instanceof PDFRawStream)) return map;
  const data = Buffer.from(decodePDFRawStream(unicode).decode()).toString("latin1");
  for (const block of data.matchAll(/beginbf(char|range)([\s\S]*?)endbf\1/g)) {
    const pattern = block[1] === "range" ? /<(\w{2})>\s*<(\w{2})>\s*<(\w{4})>/g : /<(\w{2})>\s*<(\w{4})>/g;
    for (const [, first, last, base] of block[2].matchAll(pattern)) {
      const start = parseInt(first, 16);
      const end = base ? parseInt(last,16) : start;
      for (let i = start; i <= end; i++) map.set(String.fromCharCode(parseInt(base ?? last,16) + i - start), i);
    }
  }
  return map;
}

// Insert an evidence line between the contact header and first section of a
// supported single-column PDF. Reuse the body font resource and its exact widths.
export function insertEvidence(page: PDFPage, stream: string, facts: string[], room: number) {
  if (!facts.length || page.getRotation().angle !== 0) return stream;
  const heading = /BT\s*\/\w+ [\d.]+ Tf ([\d.]+) ([\d.]+) Td (\[(?:\([^()]*\)|[-\d.]+)+\])TJ/g;
  const first = [...stream.matchAll(heading)].find(m =>
    /^(education|experience|projects|skills)$/i.test([...m[3].matchAll(/\(([^()]*)\)/g)].map(x => x[1]).join("")));
  if (!first) return stream;
  const body = /\/(\w+) ([\d.]+) Tf [\d.]+ [-\d.]+ Td \[\([^)]*\)[-\d.]*\([^)]*\)[^\]]{65,}\]TJ/g;
  const fonts = page.node.Resources()?.lookupMaybe(key("Font"), PDFDict);
  if (!fonts) return stream;
  for (const run of stream.slice(first.index).matchAll(body)) {
    const font = fonts.lookupMaybe(key(run[1]), PDFDict);
    if (!font || /bold|cmb|italic|cmti|cmsy/i.test(font.lookupMaybe(key("BaseFont"), PDFName)?.asString() ?? "")) continue;
    const size = Number(run[2]);
    const widths = font.lookupMaybe(key("Widths"), PDFArray);
    const firstCode = font.lookupMaybe(key("FirstChar"), PDFNumber)?.asNumber();
    if (!widths || firstCode === undefined || size < 8 || size > 13) continue;
    const map = glyphs(font);
    const x = Number(first[1]), y = Number(first[2]), limit = page.getWidth() - 2*x;
    const lines: string[] = [];
    let valid = true;
    for (const fact of facts) {
      let line = "", width = 0;
      for (const word of fact.split(/\s+/)) {
        const codes = [...word].map(c => map.get(c));
        let advance = 0;
        for (const code of codes) {
          const idx = (code ?? -1) - firstCode;
          const w = idx >= 0 && idx < widths.size() ? widths.lookupMaybe(idx, PDFNumber)?.asNumber() : 0;
          if (!w) { valid = false; break; }
          advance += w * size / 1000;
        }
        if (!valid || advance > limit) { valid = false; break; }
        if (width && width + size / 3 + advance > limit) { lines.push(line); line = ""; width = 0; }
        if (line) { line += " -333 "; width += size / 3; }
        line += "<" + codes.map(c => c!.toString(16).padStart(2,"0")).join("") + ">";
        width += advance;
      }
      if (line) lines.push(line);
    }
    const step = size * 1.24;
    const shift = Math.ceil(lines.length * step + 7);
    if (!valid || !lines.length || shift + 24 > room) continue;
    const content = lines.map((line, i) => `BT /${run[1]} ${size} Tf ${x} ${y - i * step} Td [${line}]TJ ET`).join("\n");
    const annotations = page.node.Annots();
    for (let i = 0; annotations && i < annotations.size(); i++) {
      const rect = annotations.lookup(i, PDFDict).lookupMaybe(key("Rect"), PDFArray);
      if (rect?.size() === 4 && rect.lookup(3, PDFNumber).asNumber() < y) {
        for (const index of [1,3]) rect.set(index, PDFNumber.of(rect.lookup(index, PDFNumber).asNumber() - shift));
      }
    }
    return stream.slice(0,first.index) + content + `\nq 1 0 0 1 0 -${shift} cm\n` + stream.slice(first.index) + "\nQ";
  }
  return stream;
}
