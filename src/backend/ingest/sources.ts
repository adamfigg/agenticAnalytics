// Where a visit came from, reduced to a short label like "Google" or
// "instagram.com". The snippet sends only the referring site's domain (never
// the full address, which can carry search terms or personal details), or a
// campaign tag (utm_source), or "direct". Here it becomes a label; the label is
// only ever counted, never stored per visitor.

/** Distinct sources kept per site per day; the rest roll into "Other". */
export const MAX_SOURCES_PER_DAY = 50;

const KNOWN: [RegExp, string][] = [
  [/^gemini\.google\./, "Gemini"],
  [/^(mail\.)?google\.[a-z.]+$|^google\.[a-z.]+$/, "Google"],
  [/^bing\.com$/, "Bing"],
  [/^duckduckgo\.com$/, "DuckDuckGo"],
  [/(^|\.)yahoo\.[a-z.]+$/, "Yahoo"],
  [/^(facebook\.com|fb\.com|fb\.me)$/, "Facebook"],
  [/^instagram\.com$/, "Instagram"],
  [/^(t\.co|twitter\.com|x\.com)$/, "X (Twitter)"],
  [/^(linkedin\.com|lnkd\.in)$/, "LinkedIn"],
  [/^(youtube\.com|youtu\.be)$/, "YouTube"],
  [/(^|\.)pinterest\.[a-z.]+$|^pin\.it$/, "Pinterest"],
  [/^tiktok\.com$/, "TikTok"],
  [/^yelp\.[a-z.]+$/, "Yelp"],
  [/^reddit\.com$/, "Reddit"],
  [/^nextdoor\.com$/, "Nextdoor"],
  [/^(chatgpt\.com|chat\.openai\.com)$/, "ChatGPT"],
  [/^perplexity\.ai$/, "Perplexity"],
];

const UTM: Record<string, string> = {
  google: "Google", facebook: "Facebook", fb: "Facebook", instagram: "Instagram", ig: "Instagram",
  tiktok: "TikTok", linkedin: "LinkedIn", youtube: "YouTube", email: "Email", newsletter: "Email",
  twitter: "X (Twitter)", x: "X (Twitter)", pinterest: "Pinterest", bing: "Bing", yelp: "Yelp",
};

/** Turn what the snippet sent into a display label, or null to ignore it. */
export function normalizeSource(raw: string): string | null {
  const v = raw.trim().toLowerCase().slice(0, 100);
  if (!v) return null;
  if (v === "direct") return "Direct";
  if (v.startsWith("utm:")) {
    const tag = v.slice(4).replace(/[^a-z0-9._-]/g, "").slice(0, 40);
    if (!tag) return null;
    return UTM[tag] ?? tag;
  }
  if (!/^[a-z0-9.-]+$/.test(v) || !v.includes(".")) return null;
  const host = v.replace(/^(www|m|l|lm|mobile)\./, "");
  for (const [re, label] of KNOWN) if (re.test(host)) return label;
  return host.slice(0, 64);
}
