import type { CvDraft } from "./page";

export type DiffSection =
  | "contact"
  | "summary"
  | "experience"
  | "education"
  | "skills"
  | "certifications"
  | "projects"
  | "languages"
  | "volunteer";

export const diffSectionLabels: Record<DiffSection, string> = {
  contact: "Contact",
  summary: "Summary",
  experience: "Experience",
  education: "Education",
  skills: "Skills",
  certifications: "Certifications",
  projects: "Projects",
  languages: "Languages",
  volunteer: "Volunteering",
};

export type DiffToken = { type: "same" | "del" | "add"; value: string };
export type DiffLine =
  | { type: "same"; text: string }
  | { type: "del"; text: string }
  | { type: "add"; text: string }
  | { type: "change"; tokens: DiffToken[] };

function lcsDiff(a: string[], b: string[]): DiffToken[] {
  // Guard against huge token arrays (O(n*m) cap)
  if (a.length * b.length > 120_000) {
    return [
      ...(a.length ? [{ type: "del" as const, value: a.join("") }] : []),
      ...(b.length ? [{ type: "add" as const, value: b.join("") }] : []),
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const result: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: "same", value: a[i++] });
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: "del", value: a[i++] });
    } else {
      result.push({ type: "add", value: b[j++] });
    }
  }
  while (i < m) result.push({ type: "del", value: a[i++] });
  while (j < n) result.push({ type: "add", value: b[j++] });

  // Coalesce adjacent tokens of the same type
  const merged: DiffToken[] = [];
  for (const token of result) {
    const prev = merged.at(-1);
    if (prev && prev.type === token.type) prev.value += token.value;
    else merged.push({ ...token });
  }
  return merged;
}

export function diffWords(oldText: string, newText: string): DiffToken[] {
  if (oldText === newText) return oldText ? [{ type: "same", value: oldText }] : [];
  const a = oldText.match(/\S+|\s+/g) ?? [];
  const b = newText.match(/\S+|\s+/g) ?? [];
  return lcsDiff(a, b);
}

export function diffLineLists(oldLines: string[], newLines: string[]): DiffLine[] {
  const out: DiffLine[] = [];
  const m = oldLines.length;
  const n = newLines.length;
  if (m * n > 20_000) {
    return [
      ...oldLines.map((text) => ({ type: "del" as const, text })),
      ...newLines.map((text) => ({ type: "add" as const, text })),
    ];
  }
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const steps: ({ type: "same" | "del" | "add"; text: string })[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      steps.push({ type: "same", text: oldLines[i++] });
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      steps.push({ type: "del", text: oldLines[i++] });
    } else {
      steps.push({ type: "add", text: newLines[j++] });
    }
  }
  while (i < m) steps.push({ type: "del", text: oldLines[i++] });
  while (j < n) steps.push({ type: "add", text: newLines[j++] });

  // Pair adjacent del+add runs into inline word-level changes
  for (let k = 0; k < steps.length; ) {
    if (steps[k].type === "del") {
      const dels: string[] = [];
      while (k < steps.length && steps[k].type === "del") dels.push(steps[k++].text);
      const adds: string[] = [];
      while (k < steps.length && steps[k].type === "add") adds.push(steps[k++].text);
      const paired = Math.min(dels.length, adds.length);
      for (let p = 0; p < paired; p++) {
        out.push({ type: "change", tokens: diffWords(dels[p], adds[p]) });
      }
      for (let p = paired; p < dels.length; p++) out.push({ type: "del", text: dels[p] });
      for (let p = paired; p < adds.length; p++) out.push({ type: "add", text: adds[p] });
    } else {
      out.push(steps[k++]);
    }
  }
  return out;
}

export function changedSections(base: CvDraft, patch: Partial<CvDraft>): DiffSection[] {
  const keys: DiffSection[] = [
    "contact", "summary", "experience", "education", "skills",
    "certifications", "projects", "languages", "volunteer",
  ];
  return keys.filter((key) => {
    if (patch[key] === undefined) return false;
    if (key === "contact") {
      const merged = { ...base.contact, ...(patch.contact ?? {}) };
      return JSON.stringify(base.contact) !== JSON.stringify(merged);
    }
    return JSON.stringify(base[key]) !== JSON.stringify(patch[key]);
  });
}

export function mergeDraftBySections(base: CvDraft, patch: Partial<CvDraft>, enabled: Set<DiffSection>): CvDraft {
  return {
    template: base.template,
    contact: enabled.has("contact") && patch.contact ? { ...base.contact, ...patch.contact } : base.contact,
    summary: enabled.has("summary") && patch.summary !== undefined ? patch.summary : base.summary,
    experience: enabled.has("experience") && patch.experience !== undefined ? patch.experience : base.experience,
    education: enabled.has("education") && patch.education !== undefined ? patch.education : base.education,
    skills: enabled.has("skills") && patch.skills !== undefined ? patch.skills : base.skills,
    certifications: enabled.has("certifications") && patch.certifications !== undefined ? patch.certifications : base.certifications,
    projects: enabled.has("projects") && patch.projects !== undefined ? patch.projects : base.projects,
    languages: enabled.has("languages") && patch.languages !== undefined ? patch.languages : base.languages,
    volunteer: enabled.has("volunteer") && patch.volunteer !== undefined ? patch.volunteer : base.volunteer,
  };
}
