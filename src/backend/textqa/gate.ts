// Decides, in plain code, whether a texted question goes to the model.
//
// Everything that can be answered without AI is answered here, for free:
// unknown numbers, clients not on the add-on, clients who have not connected
// Google Analytics yet, and clients over today's cap. The model only runs when
// it is genuinely needed — the texting line's version of the suppression gate.
import type { Client } from "../clients/client_store";

export type GateResult =
  | { kind: "answer" }
  | { kind: "reply"; text: string; reason: "unknown" | "not_on_plan" | "not_connected" | "over_cap" | "empty" };

export interface GateInput {
  client: Client | null;
  question: string;
  /** Present only when the client is known; the signed link to connect GA. */
  connectUrl?: string;
  /** Result of trying to spend one question from today's allowance. */
  takeQuestion: () => boolean;
}

export function gate(input: GateInput): GateResult {
  const { client } = input;
  if (!client) {
    return {
      kind: "reply",
      reason: "unknown",
      text: "This is the HuMun analytics line. We don't recognise this number. If you're a client, ask us to add it to your account.",
    };
  }
  if (input.question.trim().length === 0) {
    return { kind: "reply", reason: "empty", text: "Text me a question about your site, like \"How many visitors did I get yesterday?\"" };
  }
  if (client.plan !== "plus") {
    return {
      kind: "reply",
      reason: "not_on_plan",
      text: "Texting questions to your analyst is part of HuMun Plus. Reply to your account email or visit humundata.com to upgrade.",
    };
  }
  if (!client.googleTokenEnc || !client.gaProperty) {
    return {
      kind: "reply",
      reason: "not_connected",
      text: `Connect your Google Analytics first so I can answer from your real numbers: ${input.connectUrl ?? "ask us for your connect link"}`,
    };
  }
  // Spent last, so a refusal above never uses up a question.
  if (!input.takeQuestion()) {
    return {
      kind: "reply",
      reason: "over_cap",
      text: `You've used today's ${client.textQaDailyCap} questions. Your allowance resets at midnight — ask me again tomorrow.`,
    };
  }
  return { kind: "answer" };
}
