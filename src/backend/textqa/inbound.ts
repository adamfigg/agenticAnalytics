// POST /sms/inbound — Twilio's webhook for a text sent to our number.
//
// Replies with an empty TwiML document straight away and sends the real answer
// afterwards through the REST API. Twilio gives a webhook 15 seconds; a GA
// report plus a model call can take longer, and a timed-out webhook is retried,
// which would answer (and bill) the same question twice.
import type { ClientStore } from "../clients/client_store";
import { localDate } from "../clients/client_store";
import { decrypt, signToken } from "../lib/secret";
import { accessToken } from "../connect/google";
import { gate } from "./gate";
import { answerQuestion } from "./answer";
import { sendText, verifyTwilio } from "./twilio";
import { focusFor, focusSentence } from "../dashboard/focus";
import type { Alerts } from "../ops/alerts";
import { errText, log, mask } from "../ops/log";

const EMPTY_TWIML = `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`;

export interface InboundDeps {
  clients: ClientStore;
  /** The public base URL Twilio calls (PUBLIC_BASE_URL). Signatures are over this. */
  publicBaseUrl: string;
  /** Keep the process alive for background work (serverless `waitUntil`). Defaults to fire-and-forget. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Injected for tests. */
  send?: typeof sendText;
  answer?: typeof answerQuestion;
  alerts?: Alerts;
}

export function createInboundSmsHandler(deps: InboundDeps) {
  const send = deps.send ?? sendText;
  const answer = deps.answer ?? answerQuestion;
  const waitUntil = deps.waitUntil ?? ((p: Promise<unknown>) => void p.catch(() => {}));

  return async function handleInboundSms(req: Request): Promise<Response> {
    if (req.method !== "POST") return new Response(null, { status: 405 });

    const form = new URLSearchParams(await req.text());
    const params = Object.fromEntries(form.entries());
    const url = `${deps.publicBaseUrl.replace(/\/$/, "")}${new URL(req.url).pathname}`;
    const authToken = process.env.TWILIO_AUTH_TOKEN?.trim() ?? "";

    if (!authToken || !verifyTwilio(authToken, url, params, req.headers.get("x-twilio-signature"))) {
      log("warn", "sms_bad_signature", {});
      return new Response("forbidden", { status: 403 });
    }

    const from = params.From ?? "";
    const question = (params.Body ?? "").trim();
    const client = deps.clients.byPhone(from);
    const today = client ? localDate(client.timezone) : "";
    const connectUrl = client ? `${deps.publicBaseUrl.replace(/\/$/, "")}/connect/google?t=${signToken(client.id)}` : undefined;

    const decision = gate({
      client,
      question,
      connectUrl,
      takeQuestion: () => deps.clients.takeTextQuestion(client!.id, today, client!.textQaDailyCap),
    });

    waitUntil(
      (async () => {
        if (decision.kind === "reply") {
          log("info", "sms_canned_reply", { from: mask(from), reason: decision.reason });
          const sent = await send(from, decision.text);
          if (!sent.ok) {
            await deps.alerts?.raise({ key: "sms-send", severity: "warning", title: "A text reply failed to send", detail: `Twilio: ${sent.reason}` });
          }
          return;
        }
        try {
          const refresh = decrypt(client!.googleTokenEnc!);
          const result = await answer(question, {
            token: () => accessToken(refresh),
            property: client!.gaProperty!,
            businessName: client!.name,
            today,
            focus: focusSentence(focusFor(client!.profile)),
          });
          log("info", "sms_answered", { client: client!.id, reports: result.reportsRun });
          const sent = await send(from, result.text);
          if (!sent.ok) {
            await deps.alerts?.raise({
              key: `sms-send:${client!.id}`,
              severity: "critical",
              title: `${client!.name} asked a question but the answer didn't send`,
              detail: `Twilio: ${sent.reason}`,
              clientId: client!.id,
            });
          }
        } catch (err) {
          // A failure on our side shouldn't use up one of their questions.
          deps.clients.refundTextQuestion(client!.id, today);
          const reason = errText(err);
          const reconnect = /invalid_grant|refresh token|Google token error/i.test(reason);
          await deps.alerts?.raise(
            reconnect
              ? {
                  key: `google-lost:${client!.id}`,
                  severity: "warning",
                  title: `${client!.name} lost their Google Analytics connection`,
                  detail: "They were texted a reconnect link. If it keeps happening, check they still have access to the property.",
                  clientId: client!.id,
                }
              : {
                  key: `sms-answer:${client!.id}`,
                  severity: "critical",
                  title: `Couldn't answer a question from ${client!.name}`,
                  detail: reason,
                  clientId: client!.id,
                },
          );
          await send(
            from,
            reconnect
              ? `I've lost access to your Google Analytics. Reconnect here and ask again: ${connectUrl}`
              : "Sorry, I hit a snag pulling your numbers. Try again in a few minutes.",
          );
        }
      })(),
    );

    return new Response(EMPTY_TWIML, { status: 200, headers: { "content-type": "text/xml" } });
  };
}
