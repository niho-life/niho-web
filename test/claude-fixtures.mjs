/** Claude API の返答（SSE）。text は返答の本文。 */
export function claudeReply(text, stopReason = "end_turn") {
  const events = [
    { type: "message_start", message: { id: "msg_test", type: "message", role: "assistant", model: "test", content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" }
  ];
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
}

export const claudeFailure = (status, type, message) => Response.json({ type: "error", error: { type, message } }, { status });

/** Claude API への要求だけを answer(request, init) に渡す。ほかの通信はそのまま。 */
export function mockClaude(t, answer) {
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) =>
    String(input?.url ?? input).startsWith("https://api.anthropic.com/") ? answer(JSON.parse(init.body), init) : original(input, init));
}

/** 区切りごとに translate(text) の訳を返す。要求の区切りは requests に残す。 */
export function claudeTranslations(request, translate) {
  const { segments } = JSON.parse(request.messages.at(-1).content);
  return claudeReply(JSON.stringify({ translations: segments.map(({ id, text }) => ({ id, source: text.slice(0, 8), text: translate(text) })) }));
}
