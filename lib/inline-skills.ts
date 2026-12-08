// Reorder complete comma-separated skill names inside a TeX PDF text array.
// Keeping the original glyph strings and spacing instructions preserves its embedded font.
import { insertEvidence } from "./template-evidence";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

export function rankSkillRows(stream: string, priority: string[]) {
  const terms = priority.map(term => term.toLowerCase());
  const heading = /\[\(Technical\)[\s\d-]*\(Skills\)\]TJ|\[\(Skills\)\]TJ/.exec(stream);
  if (!heading) return stream;
  const start = heading.index + heading[0].length;
  const suffix = stream.slice(start);
  // Limit changes to colon-prefixed list fields. Narrative bullets are never candidates.
  const result = suffix.replace(/\[\(:\)(-\d+)((?:\((?:\\.|[^()\\])*\)|[-.\d\s]+)+)\]TJ/g,
    (original, gap: string, body: string) => {
      const parts = body.split(/,\)(-\d+)\(/);
      if (parts.length < 3) return original;
      const skills = parts.filter((_, i) => i % 2 === 0).map((part, i, list) => {
        const token = (i ? "(" : "") + part + (i < list.length - 1 ? ")" : "");
        const value = [...token.matchAll(/\(((?:\\.|[^()\\])*)\)|(-\d{3,})/g)]
          .map(m => m[1] === undefined ? " " : m[1].replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))).join("").trim().toLowerCase().replace(/,$/, "");
        const rank = terms.indexOf(value);
        return { token, rank: rank < 0 ? Infinity : rank };
      });
      if (!skills.some(skill => Number.isFinite(skill.rank))) return original;
      // A trailing comma continues onto another line. Keep it at the end of the line.
      const trailing = skills.at(-1)!.token.endsWith(",)");
      if (trailing) skills.at(-1)!.token = skills.at(-1)!.token.replace(/,\)$/, ")");
      skills.sort((a,b) => a.rank - b.rank);
      const joined = skills.map(({ token }, i) => token.replace(/\)$/, i < skills.length - 1 || trailing ? ",)" : ")") +
        (i < skills.length - 1 ? parts[i * 2 + 1] : "")).join("");
      return `[(:)${gap}${joined}]TJ`;
    });
  return stream.slice(0, start) + result;
}

export async function prioritizePdfSkills(bytes: Uint8Array, terms: string[], facts: string[] = [], blankRatio = 0) {
  const doc = await PDFDocument.load(bytes);
  let changed = false;
  let inserted = false;
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    if (!contents) continue;
    const references = contents instanceof PDFArray ? contents.asArray() : [page.node.get(PDFName.of("Contents"))!];
    const updated = references.map(ref => {
      const stream = doc.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) return ref;
      const source = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
      const ranked = rankRoleBullets(rankSkillRows(source, terms), terms);
      const output = doc.getPageCount() === 1 && !inserted ?
        insertEvidence(page, ranked, facts, blankRatio * page.getHeight()) : ranked;
      if (output !== ranked) inserted = true;
      if (output === source) return ref;
      changed = true;
      return doc.context.register(doc.context.flateStream(Buffer.from(output, "latin1")));
    });
    page.node.set(PDFName.of("Contents"), doc.context.obj(updated));
  }
  if (facts.length && !inserted) throw new Error("The selected additions do not fit the source layout");
  return changed ? doc.save() : bytes;
}

export function rankRoleBullets(stream: string, terms: string[]) {
  // Only swap runs of bullets with identical line counts, font, size and indent.
  // A role heading, project label, link, or different geometry ends the run.
  const pattern = /\/([\w]+) [\d.]+ Tf [-\d.]+ [-\d.]+ Td \[\(\\017\)\]TJ\s*0 g 0 G\s*\/(\w+) ([\d.]+) Tf ([\d.]+) [-\d.]+ Td (\[(?:\\.|[^\]])*\]TJ(?: 0 -[\d.]+ Td \[(?:\\.|[^\]])*\]TJ)*)/g;
  const bullets = [...stream.matchAll(pattern)];
  let output = "", cursor = 0;
  for (let i = 0; i < bullets.length;) {
    const group = [bullets[i++]];
    const shape = (m: RegExpExecArray) => [m[1], m[2], m[3], m[4], m[5].split("]TJ").length].join("/");
    while (i < bullets.length) {
      const prev = group.at(-1)!;
      if (shape(prev) !== shape(bullets[i]) ||
        !/^\s*(?:0 g 0 G\s*)*$/.test(stream.slice(prev.index + prev[0].length, bullets[i].index))) break;
      group.push(bullets[i++]);
    }
    const weight = (m: RegExpExecArray) => {
      const words = [...m[5].matchAll(/\(((?:\\.|[^()\\])*)\)|(-\d{3,})/g)].map(v => v[1] ?? " ").join("").toLowerCase();
      return terms.reduce((sum, term, rank) => sum + (words.includes(term.toLowerCase()) ? 1 / (rank + 1) : 0), 0);
    };
    const ranked = [...group].sort((a,b) => weight(b) - weight(a));
    for (const [index, item] of group.entries()) {
      const begin = item.index + item[0].length - item[5].length;
      output += stream.slice(cursor, begin) + ranked[index][5];
      cursor = item.index + item[0].length;
    }
  }
  return output + stream.slice(cursor);
}
