// Builds an A+ Content document DRAFT from facts the owner supplies. It never invents claims:
// every sentence in the draft comes from the facts passed in. Nothing is sent to Amazon here.
// Submitting to Amazon is a separate step that is not built yet (needs verified API calls).

export type AplusFacts = {
  productName: string;
  brand: string;
  bullets: string[];
  description: string;
};

export type AplusDraftCheck = { ok: boolean; problems: string[]; document: AplusDocumentDraft | null };

export type AplusDocumentDraft = {
  name: string;
  contentType: "EMC";
  locale: "en-US";
  contentModuleList: Array<{
    contentModuleType: "STANDARD_HEADER_IMAGE_TEXT";
    standardHeaderImageText: {
      headline: { value: string; decoratorSet: [] };
      body: { textList: Array<{ value: string; decoratorSet: [] }> };
    };
  }>;
};

const HEADLINE_MAX = 200;
const BODY_LINE_MAX = 500;

function clean(text: unknown): string {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

export function buildAplusDraft(input: AplusFacts): AplusDraftCheck {
  const problems: string[] = [];
  const productName = clean(input.productName);
  const brand = clean(input.brand);
  const bullets = (input.bullets ?? []).map(clean).filter(Boolean);
  const description = clean(input.description);

  if (!productName) problems.push("The product name is needed.");
  if (!brand) problems.push("The brand name is needed.");
  if (bullets.length === 0 && !description) problems.push("At least one bullet or a description is needed, so there is something true to say.");
  for (const line of bullets) {
    if (line.length > BODY_LINE_MAX) problems.push("One bullet is longer than 500 characters. Please shorten it.");
  }
  if (problems.length > 0) return { ok: false, problems, document: null };

  const body = [...bullets, ...(description ? [description] : [])].map((value) => ({ value: value.slice(0, BODY_LINE_MAX), decoratorSet: [] as [] }));

  const document: AplusDocumentDraft = {
    name: `${brand} - ${productName}`.slice(0, 200),
    contentType: "EMC",
    locale: "en-US",
    contentModuleList: [
      {
        contentModuleType: "STANDARD_HEADER_IMAGE_TEXT",
        standardHeaderImageText: {
          headline: { value: productName.slice(0, HEADLINE_MAX), decoratorSet: [] },
          body: { textList: body }
        }
      }
    ]
  };
  return { ok: true, problems: [], document };
}
