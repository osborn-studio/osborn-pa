// app/api/lib/knowledge/docparse.js — Parse documents (PDF, DOCX, XLSX, PPTX) to text
// Returns { title, content, source_type }

import { extractText as pdfExtractText } from "unpdf";
import mammoth from "mammoth";
import * as XLSX from "xlsx";

const MIME_MAP = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.ms-powerpoint": "ppt",
};

/**
 * Parse a document buffer into text content.
 * @param {Buffer} buffer - File binary data
 * @param {string} mimeType - MIME type
 * @param {string} filename - Original filename
 * @returns {{ title: string, content: string, source_type: string }}
 */
export async function parseDocument(buffer, mimeType, filename) {
  const docType = MIME_MAP[mimeType];
  const title = filename?.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ") || "Untitled Document";

  if (!docType) {
    throw new Error(`Unsupported document type: ${mimeType}`);
  }

  let content = "";

  switch (docType) {
    case "pdf": {
      const { text } = await pdfExtractText(new Uint8Array(buffer));
      // unpdf returns text as string[] (one per page), join them
      content = Array.isArray(text) ? text.join("\n\n") : String(text || "");
      break;
    }

    case "doc":
    case "docx": {
      const result = await mammoth.extractRawText({ buffer });
      content = result.value || "";
      break;
    }

    case "xls":
    case "xlsx": {
      const workbook = XLSX.read(buffer, { type: "buffer" });
      const parts = [];
      for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name];
        const csv = XLSX.utils.sheet_to_csv(sheet);
        if (csv.trim()) {
          parts.push(`## ${name}\n\n${csv}`);
        }
      }
      content = parts.join("\n\n");
      break;
    }

    case "ppt":
    case "pptx": {
      // PPTX is a ZIP of XML files — extract text from slide XMLs
      try {
        const JSZip = (await import("jszip")).default;
        const zip = await JSZip.loadAsync(buffer);
        const slides = [];
        const slideFiles = Object.keys(zip.files)
          .filter(f => f.match(/^ppt\/slides\/slide\d+\.xml$/))
          .sort((a, b) => {
            const na = parseInt(a.match(/\d+/)?.[0] || "0");
            const nb = parseInt(b.match(/\d+/)?.[0] || "0");
            return na - nb;
          });

        for (const slideFile of slideFiles) {
          const xml = await zip.files[slideFile].async("text");
          // Extract text from <a:t> tags
          const texts = [];
          const regex = /<a:t>([^<]*)<\/a:t>/g;
          let m;
          while ((m = regex.exec(xml)) !== null) {
            if (m[1].trim()) texts.push(m[1].trim());
          }
          if (texts.length > 0) {
            const slideNum = slideFile.match(/\d+/)?.[0] || "?";
            slides.push(`## Slide ${slideNum}\n\n${texts.join("\n")}`);
          }
        }
        content = slides.join("\n\n");
      } catch (e) {
        console.error("[docparse] PPTX parse failed:", e.message);
        content = `[PPTX file: ${filename}] — Text extraction failed. File may need manual review.`;
      }
      break;
    }
  }

  // Clean up text: remove invalid Unicode surrogates, null bytes, and control chars
  content = content
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ") // control chars except \t \n \r
    .replace(/\uFFFD/g, "") // replacement char
    .replace(/[\uD800-\uDFFF]/g, "") // lone surrogates
    .replace(/\s{3,}/g, "\n\n") // collapse excessive whitespace
    .trim();

  // Truncate very long documents (50K chars max)
  if (content.length > 50000) {
    content = content.slice(0, 50000) + "\n\n---\n> ⚠️ 文档内容已截断（超过 50,000 字符）";
  }

  return { title, content, source_type: docType };
}

/**
 * Check if a MIME type is a supported document type.
 */
export function isSupportedDocument(mimeType) {
  return !!MIME_MAP[mimeType];
}

export const SUPPORTED_EXTENSIONS = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx"];
