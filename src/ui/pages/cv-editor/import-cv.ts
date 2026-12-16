import { unzipSync } from "fflate";
import type { CvDraft, CvTemplate } from "./page";

const maxFileSize = 10 * 1024 * 1024;
const maxPdfPages = 20;
const docxDocument = "word/document.xml";
const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const bulletGlyph = /^[\s]*([•●○◦▪▫■▸►‣⁃∙\uf0b7]|[-–—*](?=\s))\s*/u;
const normalizeBulletLine = (line: string) =>
  bulletGlyph.test(line) ? line.replace(bulletGlyph, "• ") : line;

function formatPdfLink(text: string, url: string) {
  const trimmed = text.trim();
  if (!trimmed || /https?:\/\/|@/i.test(trimmed)) return text;
  const label = /^L$/i.test(trimmed) ? "Link" : trimmed;
  return `[${label}](${url})`;
}

type PdfToken = { str: string; x: number; y: number; width: number; size: number; bold: boolean };
type PdfLink = { rect: number[]; url: string };

async function readPdf(file: File) {
  const { getDocument, GlobalWorkerOptions, PasswordException, VerbosityLevel } =
    await import("pdfjs-dist/legacy/build/pdf.mjs");
  const assetPath = chrome.runtime.getURL("ui/pdfjs/");
  GlobalWorkerOptions.workerSrc = assetPath + "pdf.worker.min.mjs";
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: assetPath + "cmaps/",
    standardFontDataUrl: assetPath + "standard_fonts/",
    enableXfa: false,
    useWasm: false,
    verbosity: VerbosityLevel.ERRORS,
  });

  try {
    const pdf = await task.promise;
    if (pdf.numPages > maxPdfPages) throw new Error(`Choose a PDF with up to ${maxPdfPages} pages.`);
    const pages: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      const links: PdfLink[] = (await page.getAnnotations()).filter(({ subtype, url }) =>
        subtype === "Link" && typeof url === "string" && /^https?:\/\//i.test(url) && url.length <= 300);

      const tokens: PdfToken[] = [];
      for (const item of items) {
        if (!("str" in item) || !item.str) continue;
        const size = Math.hypot(item.transform[0], item.transform[1]) || 10;
        tokens.push({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          width: item.width || 0,
          size,
          bold: /bold|black|heavy|semibold|demi/i.test(item.fontName || ""),
        });
      }

      const sizes = tokens.filter((t) => t.str.trim()).map((t) => t.size).sort((a, b) => a - b);
      const bodySize = sizes[Math.floor(sizes.length / 2)] || 10;

      // Group tokens into visual lines by y coordinate
      const rows: { y: number; size: number; tokens: PdfToken[] }[] = [];
      for (const token of tokens) {
        const tolerance = Math.max(2.5, token.size * 0.35);
        const row = rows.find((candidate) => Math.abs(candidate.y - token.y) <= tolerance);
        if (row) {
          row.tokens.push(token);
          if (token.size > row.size) row.size = token.size;
        } else {
          rows.push({ y: token.y, size: token.size, tokens: [token] });
        }
      }
      rows.sort((a, b) => b.y - a.y);

      const leftEdges = rows.map((r) => Math.min(...r.tokens.map((t) => t.x))).sort((a, b) => a - b);
      const baseLeft = leftEdges[0] ?? 0;

      const usedLinks = new Set<PdfLink>();
      const lines: string[] = [];
      for (const row of rows) {
        row.tokens.sort((a, b) => a.x - b.x);
        const rowLeft = row.tokens[0]?.x ?? baseLeft;
        const indented = rowLeft > baseLeft + 10;
        let line = "";
        let prevEnd: number | undefined;
        let allBold = true;
        let hasText = false;

        const findAnnotation = (token: PdfToken) => {
          const midX = token.x + token.width / 2;
          const midY = token.y + token.size * 0.35;
          return links.find((entry) =>
            !usedLinks.has(entry) &&
            midX >= entry.rect[0] - 1 && midX <= entry.rect[2] + 1 &&
            midY >= entry.rect[1] && midY <= entry.rect[3]);
        };

        for (let i = 0; i < row.tokens.length; i++) {
          const token = row.tokens[i];
          let text = token.str;
          let endX = token.x + token.width;
          if (text.trim()) {
            hasText = true;
            if (!token.bold) allBold = false;
            const annotation = findAnnotation(token);
            if (annotation) {
              usedLinks.add(annotation);
              while (i + 1 < row.tokens.length) {
                const next = row.tokens[i + 1];
                const nextMidX = next.x + next.width / 2;
                const nextMidY = next.y + next.size * 0.35;
                const inSameBox = nextMidX >= annotation.rect[0] - 1 && nextMidX <= annotation.rect[2] + 1 &&
                  nextMidY >= annotation.rect[1] && nextMidY <= annotation.rect[3];
                if (!inSameBox) break;
                if (next.x > endX + Math.max(1, next.size * 0.15) && text && !/\s$/.test(text) && next.str && !/^\s/.test(next.str)) {
                  text += " ";
                }
                text += next.str;
                endX = next.x + next.width;
                i++;
              }
              text = formatPdfLink(text, annotation.url);
            }
          }
          if (prevEnd !== undefined && token.x > prevEnd + Math.max(1, token.size * 0.15) &&
            line && !/\s$/.test(line) && text && !/^\s/.test(text)) {
            line += " ";
          }
          line += text;
          prevEnd = endX;
        }
        const cleaned = line.trim();
        if (!cleaned || !hasText) continue;
        if (row.size >= bodySize * 1.18 && cleaned.length <= 80 && !bulletGlyph.test(cleaned)) {
          lines.push("## " + cleaned);
        } else if (allBold && cleaned.length <= 80 && !bulletGlyph.test(cleaned) && !/\[.+\]\(https?:\/\//.test(cleaned)) {
          lines.push("**" + cleaned + "**");
        } else if (bulletGlyph.test(cleaned)) {
          lines.push(normalizeBulletLine(cleaned));
        } else {
          lines.push((indented ? "  " : "") + cleaned);
        }
      }
      pages.push(lines.join("\n"));
      page.cleanup();
    }
    return pages.join("\n\n");
  } catch (error) {
    if (error instanceof PasswordException) throw new Error("Remove the PDF password before importing it.");
    throw error;
  } finally {
    await task.destroy();
  }
}

function readWordXml(bytes: Uint8Array, required: boolean) {
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
  if (xml.querySelector("parsererror")) {
    if (required) throw new Error("The DOCX could not be read.");
    return "";
  }
  for (const fallback of Array.from(xml.getElementsByTagNameNS("http://schemas.openxmlformats.org/markup-compatibility/2006", "Fallback"))) {
    fallback.remove();
  }
  const root = required ? xml.getElementsByTagNameNS(wordNamespace, "body")[0] : xml.documentElement;
  if (!root) {
    if (required) throw new Error("The DOCX could not be read.");
    return "";
  }
  const closestParagraph = (node: Element | null) => {
    let cursor = node?.parentElement ?? null;
    while (cursor && !(cursor.localName === "p" && cursor.namespaceURI === wordNamespace)) cursor = cursor.parentElement;
    return cursor;
  };
  return Array.from(root.getElementsByTagNameNS(wordNamespace, "p"), (paragraph) =>
    Array.from(paragraph.getElementsByTagNameNS(wordNamespace, "*"), (node) => {
      if (closestParagraph(node) !== paragraph) return "";
      if (node.localName === "t") return node.textContent;
      if (node.localName === "tab") return "\t";
      if (node.localName === "br" || node.localName === "cr") return "\n";
      return "";
    }).join("")).join("\n");
}

async function readDocx(file: File) {
  let contents: Record<string, Uint8Array>;
  try {
    contents = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: ({ name, originalSize }) =>
        (name === docxDocument || /^word\/header\d+\.xml$/i.test(name)) && originalSize <= maxFileSize,
    });
  } catch {
    throw new Error("The DOCX file is invalid or corrupted.");
  }
  const document = contents[docxDocument];
  if (!document) throw new Error("The DOCX is missing readable document content.");

  const headers = Object.keys(contents).filter((name) => name !== docxDocument).sort()
    .map((name) => readWordXml(contents[name], false)).filter((part) => part.trim());
  const body = readWordXml(document, true);
  return [...headers, body].join("\n");
}

type Section = "summary" | "experience" | "education" | "skills" | "certifications" | "projects" | "languages" | "volunteer";
const headings: Record<Section, string[]> = {
  summary: ["professional summary", "career summary", "summary", "objective", "profile", "about me", "ringkasan", "profil", "tentang saya", "deskripsi diri"],
  experience: ["experience", "work experience", "professional experience", "employment history", "pengalaman", "pengalaman kerja", "pengalaman profesional"],
  education: ["education", "academic background", "pendidikan", "riwayat pendidikan"],
  skills: ["skills", "technical skills", "professional skills", "key skills", "core skills", "core competencies", "tech stack", "tools and technologies", "keahlian", "keterampilan", "kemampuan"],
  certifications: ["certification", "certifications", "certificates", "licenses and certifications", "certifications and training", "sertifikasi", "sertifikat", "sertifikasi dan pelatihan", "pelatihan dan sertifikasi"],
  projects: ["project", "projects", "selected projects", "personal project", "personal projects", "portfolio", "portofolio", "proyek", "proyek pribadi", "proyek mandiri"],
  languages: ["language", "languages", "bahasa", "kemampuan bahasa"],
  volunteer: ["volunteer", "volunteering", "volunteer experience", "activities and volunteering", "student activities", "organizational experience", "relawan", "pengalaman organisasi", "organisasi", "organisasi dan aktivitas kemahasiswaan", "aktivitas kemahasiswaan"],
};
const ignoredHeadings = new Set([
  "awards", "awards and honors", "honors", "honors and awards", "publications", "references",
  "interests", "hobbies", "referensi", "penghargaan", "publikasi", "minat", "hobi",
]);
const normalizeHeading = (line: string) => line.normalize("NFKC").toLowerCase()
  .replace(/^[\d.–—•*-]+\s*/, "").replace(/[–—-]+$/g, "")
  .replace(/\s*&\s*|\s+dan\s+/g, " and ").replace(/\s+/g, " ").replace(/:$/, "").trim();
const sectionsByHeading = new Map(
  (Object.keys(headings) as Section[]).flatMap((section) => headings[section].map((heading) => [normalizeHeading(heading), section] as const)),
);
const emailPattern = /^[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,}$/i;
const phonePattern = /^(?:\+?\d|\(\d)[\d ().–-]{6,}\d$/;
const websitePattern = /^(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/i;
const linkedInPattern = /^(?:https?:\/\/)?(?:[\w-]+\.)?linkedin\.com\/\S+$/i;
const githubPattern = /^(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.-]+(?:\/\S*)?$/i;
const locationPattern = /^[\p{L}][\p{L}\p{M} .'-]+,\s*[\p{L}][\p{L}\p{M} .'-]+$/u;

function reflowParagraphs(lines: string[]) {
  return lines.join("\n").split(/\n\s*\n/).map((part) => part.trim().replace(/\n/g, " ")).filter(Boolean).join("\n\n");
}

function reflowSkills(lines: string[]) {
  const rows: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const isBullet = bulletStart.test(trimmed);
    const line = isBullet ? normalizeBulletLine(trimmed) : trimmed;
    const prev = rows.at(-1) ?? "";
    const isCategory = /^[^:•]{2,45}:\s/.test(line);
    const prevIsCategory = /^[^:•]{2,45}:\s/.test(prev);
    const prevIsBullet = bulletStart.test(prev.trim());
    if (prevIsCategory && !isCategory && !isBullet) {
      rows[rows.length - 1] += " " + line;
    } else if (!isBullet && !isCategory && (prevIsBullet || /^\s{2}/.test(prev))) {
      if (/^\s{2}/.test(prev) && !/[.!?]$/.test(prev)) rows[rows.length - 1] += " " + line;
      else rows.push("  " + line);
    } else {
      rows.push(line);
    }
  }
  return rows.join("\n").trim();
}

function reflowList(lines: string[]) {
  const rows: string[] = [];
  let bullet = false;
  for (const raw of lines) {
    const line = normalizeBulletLine(raw);
    if (!line) continue;
    if (bullet && !bulletStart.test(line) && !/[.!?]$/.test(rows.at(-1) ?? "")) rows[rows.length - 1] += " " + line;
    else {
      rows.push(line);
      bullet = bulletStart.test(line);
    }
  }
  return rows.join("\n");
}

const month = "jan(?:uary|uari)?|feb(?:ruary|ruari)?|mar(?:ch|et)?|apr(?:il)?|may|mei|jun[ei]?|jul[yi]?|aug(?:ust)?|agu(?:stus)?|sep(?:t(?:ember)?)?|oct(?:ober)?|okt(?:ober)?|nov(?:ember)?|dec(?:ember)?|des(?:ember)?";
const date = `(?:(?:${month})[.,]?\\s+(?:19|20)\\d{2}|(?:0?[1-9]|1[0-2])[/.](?:19|20)\\d{2}|(?:19|20)\\d{2}(?:\\.(?:0[1-9]|1[0-2]))?)`;
const currentDate = /^(?:present|current|now|sekarang|saat ini|kini)$/i;
const dateRange = new RegExp(
  `\\(?\\b(${date})\\s*(?:[-–—]|\\b(?:to|until|sampai)\\b|\\bs\\.?d\\.?(?=\\s))\\s*(${date}|present|current|now|sekarang|saat ini|kini)\\)?$`,
  "i",
);
const entryLocation = /^[\p{L}][\p{L}\p{M} .'-]+,\s*[\p{L}][\p{L}\p{M} .'-]+(?:\s+\([^()]+\))?$/u;
const bulletStart = /^\s*(?:[•●○◦▪▫■▸►‣⁃∙\uf0b7]|[-–—*](?=\s))\s*/u;

function parseEntries(lines: string[], section: "experience" | "education") {
  type Entry = { title: string; organization: string; start: string; end: string; location: string; details: string[] };
  const entries: Entry[] = [];
  let entry: Entry | undefined;
  const create = (title = "", organization = "", start = "", end = ""): Entry => {
    const created = { title, organization, start, end, location: "", details: [] };
    entries.push(created);
    return created;
  };

  for (const line of lines) {
    if (!line) continue;
    if (bulletStart.test(line)) {
      entry ??= create();
      entry.details.push(line);
      continue;
    }

    const loneDateOrLocation = line.split(/\s+\|\s+/, 2);
    const loneDate = loneDateOrLocation[0].match(dateRange);
    if (entry && !entry.start && loneDate && loneDate[0] === loneDateOrLocation[0]) {
      entry.start = loneDate[1];
      entry.end = loneDate[2];
      entry.location = loneDateOrLocation[1] ?? "";
      continue;
    }

    const dates = line.match(dateRange);
    const heading = (dates ? line.slice(0, dates.index) : line).replace(/\s*[|·–—-]\s*$/, "").trim();
    const [label, metadata] = section === "education"
      ? splitEntryHeading(heading, /\s+\|\s+(?=(?:GPA|IPK)\s*:)/i)
      : [heading, ""];
    const [title, organization] = splitEntryHeading(label, section === "experience" && /\s+[|·]\s+/.test(label)
      ? /\s+[|·]\s+/
      : /\s+[|·–—]\s+/);
    const looksLikeHeading = Boolean(organization && !/[.!?]$/.test(line) &&
      !/^(?:gpa|ipk)\s*:/i.test(title) && title.length <= 120 && organization.length <= 120);
    if ((!entry || dates || looksLikeHeading) && title && title.length <= 300 && organization.length <= 300 &&
      (organization || dates || (!entry && line.length <= 120))) {
      if (dates && !organization && entry && !entry.organization && !entry.start && !entry.details.length) {
        entry.organization = entry.title;
        entry.title = title;
        entry.start = dates[1];
        entry.end = dates[2];
        if (metadata) entry.details.push(metadata);
        continue;
      }
      let pairedOrg = organization;
      if (dates && !pairedOrg && entry && entry.details.length > 0) {
        const trailing = entry.details.at(-1) ?? "";
        if (!bulletStart.test(trailing) && !/[.!?]$/.test(trailing) && trailing.length <= 80) {
          pairedOrg = entry.details.pop() ?? "";
        }
      }
      entry = create(title, pairedOrg, dates?.[1], dates?.[2]);
      if (metadata) entry.details.push(metadata);
      continue;
    }

    entry ??= create();
    if (!entry.details.length && !entry.location && (entryLocation.test(line) || /^(?:location|lokasi):\s*/i.test(line))) {
      entry.location = line.replace(/^(?:location|lokasi):\s*/i, "");
    } else entry.details.push(line);
  }

  return entries;
}

function splitEntryHeading(text: string, separator: RegExp): [string, string] {
  const match = separator.exec(text);
  if (!match || match.index === undefined) return [text, ""];
  return [text.slice(0, match.index).trim(), text.slice(match.index + match[0].length).trim()];
}

const stripMarkdownLine = (line: string) => {
  const indent = line.match(/^(\s{2,})/)?.[1] ?? "";
  const cleaned = line.trim().replace(/^#{1,6}\s+/, "").replace(/^\*\*(.+)\*\*$/, "$1").trim();
  return cleaned ? indent + cleaned : "";
};

const countryOrMode = /^(?:indonesia|singapore|malaysia|thailand|vietnam|philippines|japan|korea|australia|india|germany|uk|usa|united states|canada|remote|hybrid)$/i;

export function mapDraft(text: string, template: CvTemplate): CvDraft {
  const lines = text.replace(/\u00a0/g, " ").split(/\r?\n/).map((line) => stripMarkdownLine(line));
  const sections: Record<Section, string[]> = {
    summary: [], experience: [], education: [], skills: [], certifications: [], projects: [], languages: [], volunteer: [],
  };
  const introductoryLines: string[] = [];
  let currentSection: Section | "ignored" | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    const normalized = normalizeHeading(trimmed);
    const section = sectionsByHeading.get(normalized);
    if (section) currentSection = section;
    else if (ignoredHeadings.has(normalized)) currentSection = "ignored";
    else if (currentSection === "ignored") continue;
    else if (currentSection) sections[currentSection].push(currentSection === "skills" ? line : trimmed);
    else if (trimmed) introductoryLines.push(trimmed);
  }

  const contact = { fullName: "", email: "", phone: "", location: "", linkedin: "", github: "", website: "" };
  const socialHandles: string[] = [];
  while (introductoryLines.length && /^(?:cv|curriculum vitae|resume|résumé)$/i.test(introductoryLines[0])) {
    introductoryLines.shift();
  }
  const firstLine = (introductoryLines[0] ?? "").normalize("NFKC");
  if (firstLine.length <= 100 && /^(?:\p{L}[\p{L}\p{M}.'’,-]*\s+){0,7}\p{L}[\p{L}\p{M}.'’,-]*$/u.test(firstLine)) {
    contact.fullName = introductoryLines.shift()?.normalize("NFKC") ?? "";
  }
  const remaining = introductoryLines.flatMap((line) => line.split(/\s*\|\s*|\s+[·•]\s+|\t+/)).filter((part) => {
    const stripped = part.replace(/^(?:email|e-mail|telepon|tel|phone|mobile|wa|whatsapp|hp|location|lokasi|alamat|domisili|linkedin|github|website|portfolio):\s*/i, "");
    const mdLink = stripped.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/i);
    const label = mdLink ? mdLink[1].trim() : stripped;
    const value = mdLink ? (phonePattern.test(label) ? label : mdLink[2]) : stripped;
    if (!contact.email && emailPattern.test(value)) contact.email = value;
    else if (!contact.phone && phonePattern.test(value) && value.replace(/\D/g, "").length >= 8) contact.phone = value;
    else if (!contact.linkedin && linkedInPattern.test(value)) contact.linkedin = value;
    else if (!contact.github && githubPattern.test(value)) contact.github = value;
    else if (!contact.website && websitePattern.test(value)) contact.website = value;
    else if (!contact.location && (/^(?:location|lokasi|alamat|domisili):/i.test(part) || locationPattern.test(value) || countryOrMode.test(value))) contact.location = value;
    else if (/^(?:telegram|discord|twitter|x|instagram):\s*\S+/i.test(part)) socialHandles.push(part);
    else return !/^(?:cv|curriculum vitae|resume|résumé)$/i.test(part);
    return false;
  });
  if (socialHandles.length && !contact.website) contact.website = socialHandles.join(" | ");

  const result: CvDraft = {
    template,
    contact,
    summary: reflowParagraphs([...remaining, "", ...sections.summary]),
    experience: [],
    education: [],
    skills: reflowSkills(sections.skills),
    certifications: reflowList(sections.certifications),
    projects: reflowList(sections.projects),
    languages: reflowList(sections.languages),
    volunteer: reflowList(sections.volunteer),
  };

  result.experience = parseEntries(sections.experience, "experience").map((entry) => {
    const current = currentDate.test(entry.end);
    return {
      id: crypto.randomUUID(), jobTitle: entry.title, company: entry.organization, location: entry.location,
      startDate: entry.start, endDate: current ? "" : entry.end, current, description: reflowList(entry.details),
    };
  });
  result.education = parseEntries(sections.education, "education").map((entry) => ({
    id: crypto.randomUUID(), institution: entry.title, degree: entry.organization, location: entry.location,
    startDate: entry.start, endDate: entry.end, details: reflowList(entry.details),
  }));
  for (const value of Object.values(contact)) {
    if (value.length > 300) throw new Error("A contact field is too long to import. Shorten it in the source file.");
  }
  if (result.experience.length > 30 || result.education.length > 30 ||
    [...result.experience, ...result.education].some((entry) => entry.location.length > 300)) {
    throw new Error("This CV has too many entries or an oversized location field.");
  }
  if ([result.summary, result.skills, result.certifications, result.projects, result.languages, result.volunteer,
    ...result.experience.map((entry) => entry.description), ...result.education.map((entry) => entry.details)]
    .some((value) => value.length > 5000)) {
    throw new Error("A CV section exceeds 5,000 characters. Shorten the section in the source file and try again.");
  }
  return result;
}

export async function importCv(file: File, template: CvTemplate): Promise<{ draft: CvDraft; source: string }> {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension !== "pdf" && extension !== "docx" && extension !== "txt") {
    throw new Error("Choose a PDF, DOCX, or TXT file.");
  }
  if (!file.size) throw new Error("The selected file is empty.");
  if (file.size > maxFileSize) throw new Error("Choose a file no larger than 10 MB.");

  let text: string;
  if (extension === "pdf") text = await readPdf(file);
  else if (extension === "docx") text = await readDocx(file);
  else {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes);
    else {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        text = new TextDecoder("windows-1252").decode(bytes);
      }
    }
  }

  if (!/[\p{L}\p{N}]/u.test(text)) {
    throw new Error("No readable text found. For a scanned CV, use a text-based PDF, DOCX, or TXT file.");
  }
  return { draft: mapDraft(text, template), source: text.slice(0, 120_000) };
}
