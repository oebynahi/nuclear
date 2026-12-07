import PDFDocument from "pdfkit";
import { sections, type Resume } from "./domain";

export function renderPdf(resume: Resume) {
  const pdf = new PDFDocument({
    size: "LETTER", margins: { top: 45, bottom: 45, left: 54, right: 54 },
    info: { Title: `${resume.identity.full_name} - Resume`, Author: resume.identity.full_name },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    pdf.on("data", chunk => chunks.push(chunk));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  const contact = [resume.identity.email, resume.identity.phone, resume.identity.location, resume.identity.links].filter(Boolean).join("  |  ");
  const bodyWidth = 504;
  const calculateHeight = (fontSize: number) => {
    pdf.font("Helvetica").fontSize(fontSize);
    return 32 + (contact ? pdf.heightOfString(contact, { width: bodyWidth }) + 12 : 0) +
      resume.sections.reduce((height, section) => height + 26 + section.items.reduce((sum, item) =>
        sum + pdf.heightOfString(item.text, { width: bodyWidth - 12, lineGap: 2 }) + 4, 0), 0);
  };
  const fontSize = [11, 10.5, 10, 9.5].find(size => calculateHeight(size) < 685) ?? 9.5;
  pdf.font("Helvetica-Bold").fontSize(23).fillColor("#111111").text(resume.identity.full_name);
  if (contact) pdf.moveDown(0.35).font("Helvetica").fontSize(fontSize).text(contact);
  for (const section of resume.sections) {
    if (pdf.y > 690) pdf.addPage();
    pdf.moveDown(0.65).font("Helvetica-Bold").fontSize(11).text(sections[section.kind].toUpperCase());
    pdf.moveDown(0.3).font("Helvetica").fontSize(fontSize);
    for (const item of section.items) {
      pdf.text(item.text, { width: bodyWidth - 12, indent: 0, lineGap: 2, paragraphGap: 4 });
    }
  }
  pdf.end();
  return result;
}
