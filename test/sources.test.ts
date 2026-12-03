import { describe, expect, test } from "bun:test";
import { chunkText, cleanText, docxXmlToText, extractSource, sourceKind } from "../src/sources/index.ts";

describe("sources", () => {
  test("docx paragraphs, headings and list items", () => {
    const xml = `<w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Overview</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:t>world &amp; more</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>First point</w:t></w:r></w:p>
      <w:p><w:r><w:t>សួស្តី</w:t></w:r><w:r><w:tab/><w:t>tab</w:t></w:r></w:p>
    </w:body></w:document>`;
    expect(docxXmlToText(xml)).toBe("## Overview\nHello world & more\n- First point\nសួស្តី\ttab");
  });

  test("chunking keeps all text and respects size", () => {
    const text = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} ${"word ".repeat(20)}`).join("\n\n");
    const chunks = chunkText(text, 2000);
    expect(chunks.every((c) => c.length <= 2000)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ").length).toBe(text.trim().replace(/\s+/g, " ").length);
  });

  test("cleanText collapses blank lines", () => {
    expect(cleanText("a  \r\n\r\n\r\n\r\nb")).toBe("a\n\nb");
  });

  test("source kinds", () => {
    expect(sourceKind("notes.MD")).toBe("markdown");
    expect(sourceKind("x.docx")).toBe("docx");
    expect(sourceKind("x.key")).toBeNull();
  });

  test("pdf and pptx fixtures", async () => {
    const pdf = await extractSource("fixtures/sample-report.pdf");
    expect(pdf.text).toContain("Hospital Information System");
    const pptx = await extractSource("fixtures/sample-deck.pptx");
    expect(pptx.text).toContain("[Slide 2]");
    expect(pptx.text).toContain("ប្រព័ន្ធគ្រប់គ្រងមន្ទីរពេទ្យ");
  });
});
