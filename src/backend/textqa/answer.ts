// Answers one texted question from the client's real GA4 numbers.
//
// A short tool loop: the model may call `ga_report` (a fixed, read-only report
// vocabulary — see connect/ga4.ts) and then writes a two-or-three sentence
// reply. Haiku-class model, hard caps on rounds and tokens, so one question
// costs a fraction of a cent and can never run away.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import { getClient } from "../lib/model";
import { DIMENSIONS, METRICS, ReportRequest, runReport } from "../connect/ga4";

const HERE = dirname(fileURLToPath(import.meta.url));
const SYSTEM = readFileSync(join(HERE, "../prompts/text_answer.md"), "utf8");

const MODEL = "claude-haiku-4-5";
const MAX_ROUNDS = 4;

const TOOL: Anthropic.Tool = {
  name: "ga_report",
  description:
    "Run a read-only report on the owner's Google Analytics 4 property. Returns rows plus totals. " +
    "Dates: YYYY-MM-DD, 'today', 'yesterday', or 'NdaysAgo'. 'yesterday' to 'yesterday' is one full day.",
  input_schema: {
    type: "object",
    properties: {
      start_date: { type: "string" },
      end_date: { type: "string" },
      metrics: { type: "array", items: { type: "string", enum: [...METRICS] }, minItems: 1, maxItems: 6 },
      dimensions: { type: "array", items: { type: "string", enum: [...DIMENSIONS] }, maxItems: 2 },
      limit: { type: "integer", minimum: 1, maximum: 25 },
      page_path_contains: { type: "string", description: "Only include pages whose path contains this text, e.g. 'checkout'." },
    },
    required: ["start_date", "end_date", "metrics"],
  },
};

export interface AnswerDeps {
  /** Fresh GA access token for this client. */
  token: () => Promise<string>;
  property: string;
  businessName: string;
  /** Client-local date, so "yesterday" means their yesterday. */
  today: string;
  /** What the owner said matters most (from the focus questionnaire). */
  focus?: string;
}

export interface AnswerResult {
  text: string;
  reportsRun: number;
}

export async function answerQuestion(question: string, deps: AnswerDeps): Promise<AnswerResult> {
  const anthropic = getClient();
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: `Business: ${deps.businessName}\nToday (their local date): ${deps.today}\n${deps.focus ? `Focus: ${deps.focus}\n` : ""}\nTheir text message:\n<<<\n${question.slice(0, 600)}\n>>>`,
    },
  ];
  let reportsRun = 0;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const last = round === MAX_ROUNDS - 1;
    const res = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 400,
      system: SYSTEM,
      tools: [TOOL],
      // On the final round, force a written answer from what we have.
      tool_choice: last ? { type: "none" } as unknown as Anthropic.MessageCreateParams["tool_choice"] : { type: "auto" },
      messages,
    });

    const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || uses.length === 0) {
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      return { text: text || "Sorry, I couldn't work that one out. Try asking it another way?", reportsRun };
    }

    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const use of uses) {
      try {
        reportsRun++;
        const report = await runReport(await deps.token(), deps.property, use.input as ReportRequest);
        results.push({ type: "tool_result", tool_use_id: use.id, content: JSON.stringify(report) });
      } catch (err) {
        results.push({
          type: "tool_result",
          tool_use_id: use.id,
          is_error: true,
          content: err instanceof Error ? err.message : String(err),
        });
      }
    }
    messages.push({ role: "user", content: results });
  }
  return { text: "Sorry, that question needed more digging than I can do by text. Try a narrower question?", reportsRun };
}
