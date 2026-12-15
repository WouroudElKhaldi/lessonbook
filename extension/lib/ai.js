const URL = "https://api.deepseek.com/chat/completions";
const TIMEOUT = 180_000;

export class AiError extends Error {
  constructor(message, { retry = false } = {}) {
    super(message);
    this.retry = retry;
  }
}

const REASONS = {
  401: "DeepSeek didn't accept your key. Check it in Settings.",
  402: "Your DeepSeek account has no balance left. Add credit, then try again.",
  429: "DeepSeek is busy right now. Try again in a minute.",
};

async function ask({ key, model, system, user, signal, fetchImpl }) {
  let res;
  let data;
  try {
    res = await fetchImpl(URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: { type: "json_object" },
        thinking: { type: "disabled" },
        max_tokens: 16_000,
      }),
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]),
    });
    if (res.ok) data = await res.json();
  } catch (e) {
    if (signal?.aborted) throw e;
    if (e.name === "TimeoutError") throw new AiError("DeepSeek took too long to answer. Try again.");
    throw new AiError("Can't reach DeepSeek. Check your internet and try again.", { retry: true });
  }
  if (!res.ok) throw new AiError(REASONS[res.status] || `DeepSeek answered with error ${res.status}. Try again later.`, { retry: res.status === 429 || res.status >= 500 });

  const choice = data.choices?.[0];
  if (choice?.finish_reason === "length") throw new AiError("The answer was too long and got cut. Try a shorter lesson.");
  try {
    const json = JSON.parse(choice.message.content);
    if (json && typeof json === "object" && !Array.isArray(json)) return json;
  } catch {} // DeepSeek sometimes sends an empty answer in JSON mode: asking again fixes it
  throw new AiError("DeepSeek sent an answer I couldn't read. Try again.", { retry: true });
}

/** Asks DeepSeek for JSON. Tries a second time when the problem is likely to pass. */
export async function askJson(options) {
  const request = { fetchImpl: (...args) => fetch(...args), ...options };
  try {
    return await ask(request);
  } catch (e) {
    if (!e.retry) throw e;
    await new Promise((r) => setTimeout(r, options.pause ?? 1500));
    request.signal?.throwIfAborted();
    return ask(request);
  }
}
