import { EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts, rgb } from "pdf-lib";
import { prioritizePdfSkills } from "./inline-skills";
import type { Resume } from "./domain";

const pageLimit = 10;
const black = rgb(0.1, 0.1, 0.1);
const name = (key: string) => PDFName.of(key);

export class ResumeTemplateInputError extends Error {}

function safeLinks(page: ReturnType<PDFDocument["getPage"]>) {
  const annotations = page.node.Annots();
  const links: { url: string; rect: number[] }[] = [];
  if (!annotations) return links;
  for (let index = 0; index < Math.min(annotations.size(), 100); index++) {
    const link = annotations.lookupMaybe(index, PDFDict);
    if (link?.lookupMaybe(name("Subtype"), PDFName)?.asString() !== "/Link") continue;
    const action = link.lookupMaybe(name("A"), PDFDict);
    if (action?.lookupMaybe(name("S"), PDFName)?.asString() !== "/URI") continue;
    const value = action.lookup(name("URI"));
    if (!(value instanceof PDFString || value instanceof PDFHexString)) continue;
    const url = value.decodeText();
    const target = URL.canParse(url) ? new URL(url) : null;
    if (!target || !["https:", "http:", "mailto:"].includes(target.protocol) || target.username || target.password ||
        url.length > 2000 || /[\x00-\x1f\x7f]/.test(url)) continue;
    const rect = link.lookupMaybe(name("Rect"), PDFArray);
    if (!rect || rect.size() !== 4) continue;
    const coordinates = Array.from({ length: 4 }, (_, i) => rect.lookupMaybe(i, PDFNumber)?.asNumber());
    if (coordinates.every((value): value is number => Number.isFinite(value))) links.push({ url, rect: coordinates });
  }
  return links;
}

async function cleanTemplate(bytes: Uint8Array) {
  const original = await PDFDocument.load(bytes).catch(error => {
    throw new ResumeTemplateInputError(error instanceof EncryptedPDFError
      ? "This PDF is password protected. Upload an unlocked copy."
      : "Scout couldn’t open this PDF. Export a fresh copy and upload it again.");
  });
  const pages = original.getPages();
  if (!pages.length || pages.length > pageLimit) {
    throw new ResumeTemplateInputError(`Upload a PDF with between 1 and ${pageLimit} pages.`);
  }
  const links = pages.map(page => {
    const { width, height } = page.getSize();
    if (width < 200 || height < 200 || width > 2000 || height > 2000) {
      throw new ResumeTemplateInputError("This PDF uses an unsupported page size. Export it on Letter or A4 paper.");
    }
    const retained = safeLinks(page);
    page.node.delete(name("Annots"));
    page.node.delete(name("AA"));
    return retained;
  });

  // Copy page content to a fresh catalog and rebuild safe URI links from values only.
  const document = await PDFDocument.create();
  const copies = await document.copyPages(original, original.getPageIndices());
  copies.forEach((page, index) => {
    document.addPage(page);
    for (const link of links[index]) {
      const annotation = document.context.obj({
        Type: "Annot", Subtype: "Link", Rect: link.rect, Border: [0, 0, 0],
        A: { S: "URI", URI: PDFString.of(link.url) },
      });
      page.node.addAnnot(document.context.register(annotation));
    }
  });
  return { document, bytes: await document.save() };
}

async function measurePageInk(png: Uint8Array) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(Buffer.from(png));
  const ctx = createCanvas(image.width, image.height).getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  let bottom = -1;
  let left = image.width;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const offset = (y * image.width + x) * 4;
      if (data[offset + 3] > 32 && Math.min(data[offset], data[offset + 1], data[offset + 2]) < 225) {
        bottom = y;
        left = Math.min(left, x);
      }
    }
  }
  return bottom < 0 ? { blankRatio: 0, leftMargin: 0.08 } :
    { blankRatio: (image.height - bottom - 1) / image.height, leftMargin: Math.min(left / image.width, 0.25) };
}

export async function prepareResumeTemplate(bytes: Uint8Array) {
  const clean = await cleanTemplate(bytes);
  const { CanvasFactory } = await import("pdf-parse/worker");
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: clean.bytes.slice(), isEvalSupported: false, CanvasFactory });
  try {
    const result = await parser.getText();
    const text = result.pages.map(page => page.text.trim()).filter(Boolean).join("\n").trim().slice(0, 30_000);
    if (text.replace(/\s/g, "").length < 25) {
      throw new ResumeTemplateInputError("This PDF has too little selectable text. Export it from your editor or use OCR on a scanned copy.");
    }
    const last = clean.document.getPage(clean.document.getPageCount() - 1);
    const crop = last.getCropBox();
    const media = last.getMediaBox();
    let layout = { blankRatio: 0, leftMargin: 0.08 };
    if (last.getRotation().angle === 0 && crop.x === 0 && crop.y === 0 &&
        media.x === 0 && media.y === 0 && crop.width === media.width && crop.height === media.height) {
      layout = await parser.getScreenshot({
        partial: [result.total], desiredWidth: 480, imageDataUrl: false,
      }).then(screenshot => {
        const image = screenshot.pages[0]?.data;
        return image?.length ? measurePageInk(image) : layout;
      }).catch(() => layout);
    }
    return { bytes: clean.bytes, text, ...layout };
  } finally {
    await parser.destroy();
  }
}

export async function renderableSupplements<T extends { text: string }>(facts: T[]) {
  if (!facts.length) return facts;
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  return facts.filter(fact => {
    try {
      font.encodeText(fact.text);
      return true;
    } catch {
      return false;
    }
  });
}

type StoredPdf = { bytes: Uint8Array; blankRatio: number; leftMargin: number };
const headings = { experience: "Relevant experience", skills: "Relevant skills" } as const;

export async function renderTemplateResume(resume: Resume, template: StoredPdf) {
  if (resume.template?.priority) return prioritizePdfSkills(template.bytes, resume.template.priority, resume.sections.flatMap(section => section.kind === "skills" ? [`Skills: ${section.items.map(item => item.text).join(", ")}`] : section.items.map(item => item.text)), template.blankRatio);
  if (!resume.sections.length) return template.bytes;
  const document = await PDFDocument.load(template.bytes);
  const lastPage = document.getPage(document.getPageCount() - 1);
  const { width, height } = lastPage.getSize();
  const margin = Math.max(24, width * template.leftMargin);
  const fonts = lastPage.node.Resources()?.lookupMaybe(name("Font"), PDFDict);
  const matchesSerif = fonts?.entries().some(([, value]) => {
    const font = document.context.lookupMaybe(value, PDFDict)?.lookupMaybe(name("BaseFont"), PDFName)?.asString() ?? "";
    return /times|garamond|serif|georgia|palatino|charter|\b(?:cmr|lmr)\d/i.test(font);
  });
  const measure = await document.embedFont(matchesSerif ? StandardFonts.TimesRoman : StandardFonts.Helvetica);
  const bold = await document.embedFont(matchesSerif ? StandardFonts.TimesRomanBold : StandardFonts.HelveticaBold);
  const textSize = 10.5;
  const lineHeight = 15;
  const textWidth = width - margin * 2 - 18;

  const lines = resume.sections.flatMap(section => {
    if (section.kind !== "experience" && section.kind !== "skills") return [];
    return [
      { text: headings[section.kind], font: bold, size: 12, indent: 0, spacingAfter: 2 },
      ...section.items.flatMap(item => {
        const words = item.text.split(/\s+/);
        const wrapped: string[] = [];
        let row = "";
        for (const word of words) {
          const candidate = row ? `${row} ${word}` : word;
          if (measure.widthOfTextAtSize(candidate, textSize) <= textWidth) {
            row = candidate;
            continue;
          }
          if (row) wrapped.push(row);
          row = "";
          for (const char of word) {
            if (measure.widthOfTextAtSize(row + char, textSize) > textWidth) {
              wrapped.push(row);
              row = "";
            }
            row += char;
          }
        }
        if (row) wrapped.push(row);
        return wrapped.map((text, index) => ({ text: index ? text : `• ${text}`, font: measure, size: textSize, indent: index ? 10 : 0, spacingAfter: index === wrapped.length - 1 ? 3 : 0 }));
      }),
    ];
  });
  if (!lines.length) return template.bytes;
  const available = height * template.blankRatio;
  const blockHeight = lines.reduce((total, line) => total + lineHeight + line.spacingAfter, 26);
  const addPage = available < blockHeight + 27;
  const supplementalHeight = Math.max(height, blockHeight + 105);
  const page = addPage ? document.addPage([width, supplementalHeight]) : lastPage;
  let y = addPage ? supplementalHeight - 50 : available - 24;
  if (addPage) {
    page.drawText("Additional qualifications", { x: margin, y, font: bold, size: 15, color: black });
    y -= 26;
  }
  for (const line of lines) {
    page.drawText(line.text, { x: margin + line.indent, y, font: line.font, size: line.size, color: black });
    y -= lineHeight + line.spacingAfter;
  }
  return document.save();
}
