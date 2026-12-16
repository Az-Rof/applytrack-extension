import { unzipSync } from "fflate";
import type { CvDraft, CvTemplate } from "./page";

const maxFileSize = 10 * 1024 * 1024;
const maxPdfPages = 20;
const docxDocument = "word/document.xml";
const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const restoreLinkLabel = (line: string, link: string) =>
  link ? line.replace(/\s*\|?\s*\bLink\s*$/iu, () => " — " + link) : line;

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
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      const links = (await page.getAnnotations()).filter(({ subtype, url }) =>
        subtype === "Link" && typeof url === "string" && /^https?:\/\//i.test(url));
      const lines: string[] = [];
      let line = "";
      let link = "";
      for (const item of items) {
        if (!("str" in item)) continue;
        line += item.str;
        if (/^(?:L|Link)$/i.test(item.str.trim())) {
          const [, , , , x, y] = item.transform;
          const annotation = links.find(({ rect, url }) =>
            url.length <= 300 && x >= rect[0] && x <= rect[2] && y >= rect[1] && y <= rect[3]);
          if (annotation) link = annotation.url;
        }
        if (item.hasEOL) {
          lines.push(restoreLinkLabel(line, link));
          line = "";
          link = "";
        }
      }
      if (line) lines.push(restoreLinkLabel(line, link));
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

async function readDocx(file: File) {
  const contents = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: ({ name, originalSize }) => name === docxDocument && originalSize <= maxFileSize,
  });
  const document = contents[docxDocument];
  if (!document) throw new Error("The DOCX is missing readable document content.");

  const xml = new DOMParser().parseFromString(new TextDecoder().decode(document), "application/xml");
  const body = xml.getElementsByTagNameNS(wordNamespace, "body")[0];
  if (!body || xml.querySelector("parsererror")) throw new Error("The DOCX could not be read.");

  return Array.from(body.getElementsByTagNameNS(wordNamespace, "p"), (paragraph) =>
    Array.from(paragraph.getElementsByTagNameNS(wordNamespace, "*"), (node) => {
      if (node.localName === "t") return node.textContent;
      if (node.localName === "tab") return "\t";
      if (node.localName === "br" || node.localName === "cr") return "\n";
      return "";
    }).join("")).join("\n");
}

type Section = "summary" | "experience" | "education" | "skills" | "certifications" | "projects" | "languages" | "volunteer";
const headings: Record<Section, string[]> = {
  summary: ["professional summary", "career summary", "summary", "objective", "profile", "about me", "ringkasan", "profil", "tentang saya", "deskripsi diri"],
  experience: ["experience", "work experience", "professional experience", "employment history", "pengalaman", "pengalaman kerja", "pengalaman profesional"],
  education: ["education", "academic background", "pendidikan", "riwayat pendidikan"],
  skills: ["skills", "technical skills", "key skills", "core skills", "keahlian", "keterampilan", "kemampuan"],
  certifications: ["certification", "certifications", "certificates", "licenses and certifications", "certifications and training", "sertifikasi", "sertifikat", "sertifikasi dan pelatihan", "pelatihan dan sertifikasi"],
  projects: ["project", "projects", "selected projects", "personal project", "personal projects", "proyek", "proyek pribadi", "proyek mandiri", "portofolio"],
  languages: ["language", "languages", "bahasa", "kemampuan bahasa"],
  volunteer: ["volunteer", "volunteering", "volunteer experience", "activities and volunteering", "student activities", "organizational experience", "relawan", "pengalaman organisasi", "organisasi", "organisasi dan aktivitas kemahasiswaan", "aktivitas kemahasiswaan"],
};
const normalizeHeading = (line: string) => line.normalize("NFKC").toLowerCase()
  .replace(/\s*&\s*|\s+dan\s+/g, " and ").replace(/\s+/g, " ").replace(/:$/, "").trim();
const sectionsByHeading = new Map(
  (Object.keys(headings) as Section[]).flatMap((section) => headings[section].map((heading) => [normalizeHeading(heading), section] as const)),
);
const emailPattern = /^[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,}$/i;
const phonePattern = /^(?:\+?\d[\d ().-]{6,}\d)$/;
const websitePattern = /^(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/i;
const linkedInPattern = /^(?:https?:\/\/)?(?:[\w-]+\.)?linkedin\.com\/\S+$/i;
const githubPattern = /^(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+\/?$/i;
const locationPattern = /^[\p{L}][\p{L}\p{M} .'-]+,\s*[\p{L}][\p{L}\p{M} .'-]+$/u;

function reflowParagraphs(lines: string[]) {
  return lines.join("\n").split(/\n\s*\n/).map((part) => part.trim().replace(/\n/g, " ")).filter(Boolean).join("\n\n");
}

function reflowList(lines: string[]) {
  const rows: string[] = [];
  let bullet = false;
  for (const line of lines) {
    if (!line) continue;
    if (bullet && /^\p{Ll}/u.test(line) && !/[.!?]$/.test(rows.at(-1) ?? "")) rows[rows.length - 1] += " " + line;
    else {
      rows.push(line);
      bullet = /^[•*–-]\s/u.test(line);
    }
  }
  return rows.join("\n");
}

const month = "jan(?:uary|uari)?|feb(?:ruary|ruari)?|mar(?:ch|et)?|apr(?:il)?|may|mei|jun[ei]?|jul[yi]?|aug(?:ust)?|agu(?:stus)?|sep(?:t(?:ember)?)?|oct(?:ober)?|okt(?:ober)?|nov(?:ember)?|dec(?:ember)?|des(?:ember)?";
const date = `(?:(?:${month})\\s+)?(?:19|20)\\d{2}`;
const currentDate = /^(?:present|current|now|sekarang|saat ini)$/i;
const dateRange = new RegExp(`\\b(${date})\\s*[-–—]\\s*(${date}|present|current|now|sekarang|saat ini)$`, "i");
const entryLocation = /^[\p{L}][\p{L}\p{M} .'-]+,\s*[\p{L}][\p{L}\p{M} .'-]+(?:\s+\([^()]+\))?$/u;
const bulletStart = /^\s*[-•*]\s+/u;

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
    const heading = dates ? line.slice(0, dates.index).trim() : line;
    const [label, metadata] = section === "education"
      ? splitEntryHeading(heading, /\s+\|\s+(?=(?:GPA|IPK)\s*:)/i)
      : [heading, ""];
    const [title, organization] = splitEntryHeading(label, section === "experience" && /\s+[|·]\s+/.test(label)
      ? /\s+[|·]\s+/
      : /\s+[|·–—]\s+/);
    if ((!entry || dates) && title && title.length <= 300 && organization.length <= 300 &&
      (organization || dates || (!entry && line.length <= 120))) {
      entry = create(title, organization, dates?.[1], dates?.[2]);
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

function mapDraft(text: string, template: CvTemplate): CvDraft {
  const lines = text.replace(/\u00a0/g, " ").split(/\r?\n/).map((line) => line.trim());
  const sections: Record<Section, string[]> = {
    summary: [], experience: [], education: [], skills: [], certifications: [], projects: [], languages: [], volunteer: [],
  };
  const introductoryLines: string[] = [];
  let currentSection: Section | undefined;
  for (const line of lines) {
    const section = sectionsByHeading.get(normalizeHeading(line));
    if (section) currentSection = section;
    else if (currentSection) sections[currentSection].push(line);
    else if (line) introductoryLines.push(line);
  }

  const contact = { fullName: "", email: "", phone: "", location: "", linkedin: "", github: "", website: "" };
  const firstLine = introductoryLines[0] ?? "";
  if (firstLine.length <= 100 && /^(?:\p{L}[\p{L}.'’,-]*\s+){0,7}\p{L}[\p{L}.'’,-]*$/u.test(firstLine) &&
    !/^(?:cv|curriculum vitae|resume|résumé)$/i.test(firstLine)) {
    contact.fullName = introductoryLines.shift() ?? "";
  }
  const remaining = introductoryLines.flatMap((line) => line.split(/\s*\|\s*|\s+[·•]\s+/)).filter((part) => {
    const value = part.replace(/^(?:email|e-mail|telepon|phone|mobile|location|lokasi|linkedin|github|website|portfolio):\s*/i, "");
    if (!contact.email && emailPattern.test(value)) contact.email = value;
    else if (!contact.phone && phonePattern.test(value) && value.replace(/\D/g, "").length >= 8) contact.phone = value;
    else if (!contact.linkedin && linkedInPattern.test(value)) contact.linkedin = value;
    else if (!contact.github && githubPattern.test(value)) contact.github = value;
    else if (!contact.website && websitePattern.test(value)) contact.website = value;
    else if (!contact.location && (/^(?:location|lokasi):/i.test(part) || locationPattern.test(value))) contact.location = value;
    else return !/^(?:cv|curriculum vitae|resume|résumé)$/i.test(part);
    return false;
  });

  const result: CvDraft = {
    template,
    contact,
    summary: reflowParagraphs([...remaining, "", ...sections.summary]),
    experience: [],
    education: [],
    skills: sections.skills.join("\n").trim(),
    certifications: reflowList(sections.certifications),
    projects: reflowList(sections.projects),
    languages: sections.languages.join("\n").trim(),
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

export async function importCv(file: File, template: CvTemplate): Promise<CvDraft> {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension !== "pdf" && extension !== "docx" && extension !== "txt") {
    throw new Error("Choose a PDF, DOCX, or TXT file.");
  }
  if (!file.size) throw new Error("The selected file is empty.");
  if (file.size > maxFileSize) throw new Error("Choose a file no larger than 10 MB.");

  let text: string;
  if (extension === "pdf") text = await readPdf(file);
  else if (extension === "docx") text = await readDocx(file);
  else text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());

  if (!/[\p{L}\p{N}]/u.test(text)) {
    throw new Error("No readable text found. For a scanned CV, use a text-based PDF, DOCX, or TXT file.");
  }
  return mapDraft(text, template);
}
