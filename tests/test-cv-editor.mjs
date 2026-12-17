import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mapDraft } from "../src/ui/pages/cv-editor/import-cv.ts";
import { changedSections, diffLineLists, diffWords, mergeDraftBySections } from "../src/ui/pages/cv-editor/cv-diff.ts";
import { validateCvDraft } from "../src/applications/model.mjs";
import { generateCvEditChat, generateJobMatchChat, generateJobMatchReview, publicAiConfig, validateAiConfig } from "../src/background/cv-review.mjs";

async function loadRedactReviewText() {
  const result = await build({
    entryPoints: ["src/ui/pages/cv-editor/review-cv.ts"],
    bundle: true,
    format: "esm",
    write: false,
    plugins: [{
      name: "stub-data",
      setup(b) {
        b.onResolve({ filter: /^@\/ui\/data$/ }, () => ({ path: "stub", namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const request = () => {};" }));
      },
    }],
  });
  const encoded = Buffer.from(result.outputFiles[0].text).toString("base64");
  const mod = await import("data:text/javascript;base64," + encoded);
  return mod.redactReviewText;
}

test("mapDraft round-trips multi-entry ApplyTrack two-line experience and education format", () => {
  const cv = [
    "Resume",
    "Jose\u0301 Santoso",
    "jose@example.com\tWA: (021) 555-1234\tgithub.com/josesantoso/portfolio\tJakarta, Indonesia",
    "",
    "Experience",
    "Senior Engineer · Acme Corp",
    "Jan 2024 – Present | Jakarta, Indonesia",
    "- Built ATS CV editor using",
    "React, TypeScript, and Tailwind.",
    "Junior Engineer · Beta Inc",
    "01/2022 - 12/2023 | Bandung, Indonesia",
    "- Maintained internal APIs.",
    "",
    "Education",
    "Universitas Indonesia · B.Sc. Computer Science",
    "2018 – 2022 | Depok, Indonesia",
    "GPA: 3.85",
    "Bootcamp Academy · Full-Stack Web",
    "2022 – 2023",
    "",
    "References",
    "Available upon request",
  ].join("\n");

  const draft = mapDraft(cv, "classic");
  assert.equal(draft.contact.fullName, "José Santoso");
  assert.equal(draft.contact.email, "jose@example.com");
  assert.equal(draft.contact.phone, "(021) 555-1234");
  assert.equal(draft.contact.github, "github.com/josesantoso/portfolio");
  assert.equal(draft.contact.location, "Jakarta, Indonesia");

  assert.equal(draft.experience.length, 2);
  assert.equal(draft.experience[0].jobTitle, "Senior Engineer");
  assert.equal(draft.experience[0].company, "Acme Corp");
  assert.equal(draft.experience[0].current, true);
  assert.equal(draft.experience[0].endDate, "");
  assert.equal(draft.experience[0].location, "Jakarta, Indonesia");
  assert.equal(draft.experience[0].description, "• Built ATS CV editor using React, TypeScript, and Tailwind.");

  assert.equal(draft.experience[1].jobTitle, "Junior Engineer");
  assert.equal(draft.experience[1].company, "Beta Inc");
  assert.equal(draft.experience[1].startDate, "01/2022");
  assert.equal(draft.experience[1].endDate, "12/2023");
  assert.equal(draft.experience[1].location, "Bandung, Indonesia");

  assert.equal(draft.education.length, 2);
  assert.equal(draft.education[0].institution, "Universitas Indonesia");
  assert.equal(draft.education[1].institution, "Bootcamp Academy");
  assert.doesNotMatch(draft.education[1].details, /Available upon request/);
});

test("mapDraft strips dangling separators before single-line dates and handles Kini", () => {
  const cv = [
    "Budi Pratama",
    "Experience",
    "Backend Engineer | PT Maju | Jan. 2023 s.d. Kini",
    "- Scaled queue workers.",
  ].join("\n");

  const draft = mapDraft(cv, "compact");
  assert.equal(draft.experience.length, 1);
  assert.equal(draft.experience[0].jobTitle, "Backend Engineer");
  assert.equal(draft.experience[0].company, "PT Maju");
  assert.equal(draft.experience[0].current, true);
});

test("mapDraft handles Unicode bullets, company-above-role, wrapped skills, and PORTFOLIO", () => {
  const cv = [
    "Febrian A",
    "EXPERIENCE",
    "CARV",
    "Community Lead (Jan 2024 – Jul 2025)",
    "● Built simple tools for community.",
    "anitya",
    "Ambassador (August 2025 – September 2025)",
    "● Designed a 3D gamified experience.",
    "● Promote and grow awareness of Anitya through consistent content on X",
    "(Twitter).",
    "SKILLS",
    "Framework dan Platform: Unity, .NET, Next.js, Android",
    "Studio",
    "● Community Moderation",
    "Discord and Telegram management.",
    "LANGUAGE",
    "● Indonesia (Native)",
    "● English (Fluent)",
    "PORTFOLIO",
    "● Twitch (https://twitch.tv/demo) - Gaming Events",
  ].join("\n");

  const draft = mapDraft(cv, "classic");
  assert.equal(draft.experience.length, 2);
  assert.equal(draft.experience[0].jobTitle, "Community Lead");
  assert.equal(draft.experience[0].company, "CARV");
  assert.equal(draft.experience[1].jobTitle, "Ambassador");
  assert.equal(draft.experience[1].company, "anitya");
  assert.equal(draft.experience[1].startDate, "August 2025");
  assert.equal(draft.experience[1].endDate, "September 2025");
  assert.match(draft.experience[1].description, /content on X \(Twitter\)\./);
  assert.doesNotMatch(draft.experience[1].description, /●/);

  assert.match(draft.skills, /Android Studio/);
  assert.match(draft.skills, /• Community Moderation\n {2}Discord and Telegram management\./);
  assert.equal(draft.languages, "• Indonesia (Native)\n• English (Fluent)");
  assert.equal(draft.projects, "• Twitch (https://twitch.tv/demo) - Gaming Events");
});

test("redactReviewText preserves metrics and dates while redacting PII", async () => {
  const redactReviewText = await loadRedactReviewText();
  const contact = {
    fullName: "Budi Santoso",
    email: "budi@example.com",
    phone: "+62 812-3456-7890",
    location: "Remote",
    linkedin: "",
    github: "",
    website: "",
  };
  const input = "Budi managed remote teams with Rp 10.000.000 budget on 01.01.2024. Call (021) 555-1234 or github.com/budidev.";
  const output = redactReviewText(input, contact);

  assert.match(output, /^\[redacted\] managed remote teams/);
  assert.match(output, /Rp 10\.000\.000/);
  assert.match(output, /01\.01\.2024/);
  assert.doesNotMatch(output, /\(021\) 555-1234/);
  assert.doesNotMatch(output, /github\.com\/budidev/);
});

test("validateCvDraft clears endDate when current is true", () => {
  const validated = validateCvDraft({
    template: "classic",
    contact: { fullName: "A", email: "", phone: "", location: "", linkedin: "", github: "", website: "" },
    summary: "",
    experience: [{
      id: "exp-1",
      jobTitle: "Engineer",
      company: "Acme",
      location: "",
      startDate: "2024",
      endDate: "2025",
      current: true,
      description: "",
    }],
    education: [],
    skills: "",
    certifications: "",
    projects: "",
    languages: "",
    volunteer: "",
  });
  assert.equal(validated.experience[0].current, true);
  assert.equal(validated.experience[0].endDate, "");
});

test("mapDraft parses Markdown headings, bold company names, and Markdown contact links", () => {
  const md = [
    "## Budi Santoso",
    "[+62 851-8315-9069](https://wa.me/6285183159069) | [LinkedIn](https://linkedin.com/in/budi) | [GitHub](https://github.com/budi) | Portfolio: [rovuid.my.id](https://rovuid.my.id)",
    "## Experience",
    "**Acme Corp**",
    "Engineer (2023 – Present)",
    "• Shipped [Dashboard](https://example.com/dash)",
  ].join("\n");
  const draft = mapDraft(md, "classic");
  assert.equal(draft.contact.fullName, "Budi Santoso");
  assert.equal(draft.contact.phone, "+62 851-8315-9069");
  assert.equal(draft.contact.linkedin, "https://linkedin.com/in/budi");
  assert.equal(draft.contact.github, "https://github.com/budi");
  assert.equal(draft.contact.website, "https://rovuid.my.id");
  assert.equal(draft.experience[0].company, "Acme Corp");
  assert.equal(draft.experience[0].jobTitle, "Engineer");
  assert.equal(draft.experience[0].description, "• Shipped [Dashboard](https://example.com/dash)");
});

test("validateAiConfig supports OpenAI, Anthropic, and keyless localhost endpoints", () => {
  const anthropic = validateAiConfig({
    provider: "anthropic",
    endpoint: "https://api.anthropic.com/v1/messages",
    model: "claude-sonnet-4-20250514",
    apiKey: "sk-ant-test-key",
    cvEditorPersona: "Strict FAANG resume editor",
    jobReviewPersona: "Brutally honest Indonesian tech recruiter",
  });
  assert.equal(anthropic.provider, "anthropic");
  assert.equal(anthropic.contextTokens, 128_000);
  assert.equal(publicAiConfig(anthropic).configured, true);
  assert.equal(publicAiConfig(anthropic).cvEditorPersona, "Strict FAANG resume editor");
  assert.equal(publicAiConfig(anthropic).jobReviewPersona, "Brutally honest Indonesian tech recruiter");

  const local = validateAiConfig({
    provider: "openai",
    endpoint: "http://localhost:11434/v1",
    model: "llama3.1",
  });
  assert.equal(local.endpoint, "http://localhost:11434/v1/chat/completions");
  assert.equal(local.apiKey, "");
  assert.equal(publicAiConfig(local).configured, true);

  assert.throws(() => validateAiConfig({
    provider: "openai",
    endpoint: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4.1-mini",
  }), /API key/i);
});

test("validateAiConfig reuses a saved key only for the same provider and origin", () => {
  const connection = {
    provider: "openai",
    endpoint: "https://example.com/v1/chat/completions",
    model: "first-model",
  };
  const previous = validateAiConfig({ ...connection, apiKey: "test-key" });
  assert.equal(validateAiConfig({ ...connection, model: "second-model" }, previous).apiKey, "test-key");
  assert.throws(() => validateAiConfig({ ...connection, provider: "anthropic" }, previous), /API key/);
  assert.throws(() => validateAiConfig({ ...connection, endpoint: "https://another.example/v1" }, previous), /API key/);
  assert.equal(validateAiConfig({ ...connection, endpoint: "http://localhost:11434/v1" }, previous).apiKey, "");
});

test("cv-diff computes word/line diffs and selective section merges", () => {
  const tokens = diffWords("Built fast API", "Built scalable API");
  assert.deepEqual(tokens, [
    { type: "same", value: "Built " },
    { type: "del", value: "fast" },
    { type: "add", value: "scalable" },
    { type: "same", value: " API" },
  ]);

  const rows = diffLineLists(["Line 1", "Old bullet"], ["Line 1", "New bullet", "Added bullet"]);
  assert.equal(rows[0].type, "same");
  assert.equal(rows[1].type, "change");
  assert.equal(rows[2].type, "add");

  const base = {
    template: "classic",
    contact: { fullName: "Budi", email: "", phone: "", location: "", linkedin: "", github: "", website: "" },
    summary: "Old summary",
    experience: [],
    education: [],
    skills: "Python",
    certifications: "",
    projects: "",
    languages: "",
    volunteer: "",
  };
  const patch = { summary: "New summary", skills: "Python, TypeScript" };
  assert.deepEqual(changedSections(base, patch), ["summary", "skills"]);

  const merged = mergeDraftBySections(base, patch, new Set(["summary"]));
  assert.equal(merged.summary, "New summary");
  assert.equal(merged.skills, "Python");
});

test("generateJobMatchReview rejects missing CV draft or missing AI config", async () => {
  const signal = new AbortController().signal;
  await assert.rejects(
    () => generateJobMatchReview({ endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4.1-mini" }, null, { jobTitle: "Engineer" }, signal),
    /Save your CV/i,
  );
  await assert.rejects(
    () => generateJobMatchReview(null, { summary: "Dev" }, { jobTitle: "Engineer" }, signal),
    /configure your AI connection in AI Settings/i,
  );
  await assert.rejects(
    () => generateJobMatchChat({ endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4.1-mini" }, { summary: "Dev" }, { message: "   " }, signal),
    /Enter a message first/i,
  );
  await assert.rejects(
    () => generateCvEditChat({ endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4.1-mini" }, { draft: { summary: "Dev" }, message: "   " }, signal),
    /message/i,
  );
});
