import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { SaveProfileRequest } from "@openhands/typescript-client";

type LlmConfig = SaveProfileRequest["llm"];
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(stringsIn);
  return [];
}
export type ObservedCompletion = {
  path: string;
  responseId: string | null;
  status: number;
  inputItems: number;
  originalMessages: number;
  inputTokens: number | null;
  systemPromptMarkers: string[];
  proactiveUserInputs: number;
  proactiveAnswerFields: string[];
};

/** Forward every completion to the real provider; retain only synthetic-QA metrics. */
export async function observeRealLlm(
  config: LlmConfig,
  originals: Set<string>,
  promptMarkers: Set<string> = new Set(),
  options: {
    beforeForward?: (completion: ObservedCompletion) => Promise<void>;
  } = {},
) {
  if (!config.base_url || !config.api_key)
    throw new Error(
      "This live check requires an authorized model with a base URL and key.",
    );
  const apiKey = config.api_key;
  const upstream = new URL(config.base_url);
  if (upstream.protocol !== "https:")
    throw new Error("The real LLM upstream must use HTTPS.");
  const completions: ObservedCompletion[] = [];
  const clientKey = randomBytes(32).toString("hex");
  const server = createServer(async (request, response) => {
    if (
      request.headers.authorization !== `Bearer ${clientKey}` &&
      request.headers["api-key"] !== clientKey
    ) {
      response.writeHead(401).end();
      return;
    }
    let observed: ObservedCompletion | undefined;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const payload = JSON.parse(body.toString("utf8"));
      const items = payload.messages ?? payload.input ?? [];
      // Responses can serialize conversation context into `instructions` as
      // well as `input`; match only our known synthetic records, never log text.
      const texts = stringsIn(payload);
      const systemTexts = stringsIn([
        payload.instructions,
        ...(Array.isArray(items)
          ? items.filter(
              (item) => item?.role === "system" || item?.role === "developer",
            )
          : []),
      ]);
      const proactiveInputs = texts.flatMap((text) => {
        const start = text.indexOf("\n{");
        if (start < 0) return [];
        try {
          const data = JSON.parse(text.slice(start + 1));
          return data.task === "proactive_action" &&
            typeof data.user === "string"
            ? [data]
            : [];
        } catch {
          return [];
        }
      });
      const path = new URL(
        request.url ?? "/",
        "http://localhost",
      ).pathname.replace(/^\/v1(?=\/)/, "");
      observed = {
        path,
        responseId: null,
        status: 0,
        inputItems: Array.isArray(items) ? items.length : 1,
        originalMessages: [...originals].filter((original) =>
          texts.some((text) => text.includes(original.trim())),
        ).length,
        inputTokens: null,
        systemPromptMarkers: [...promptMarkers].filter((marker) =>
          systemTexts.some((text) => text.includes(marker)),
        ),
        proactiveUserInputs: proactiveInputs.length,
        proactiveAnswerFields: [
          ...new Set(
            proactiveInputs.flatMap((input) =>
              ["mainAnswer", "michoAnswer"].filter((field) =>
                Object.hasOwn(input, field),
              ),
            ),
          ),
        ],
      };
      completions.push(observed);
      if (!["/chat/completions", "/responses"].includes(path)) {
        observed.status = 404;
        response.writeHead(404).end();
        return;
      }
      await options.beforeForward?.(observed);
      const result = await fetch(`${upstream.href.replace(/\/$/, "")}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
          "api-key": apiKey,
        },
        body,
        signal: AbortSignal.timeout(30000),
      });
      const output = Buffer.from(await result.arrayBuffer());
      observed.status = result.status;
      // Responses providers may stream regardless of the profile flag. Observe
      // their final event without modifying the real provider's response bytes.
      const contentType =
        result.headers.get("content-type") ?? "application/json";
      const text = output.toString("utf8");
      const data = contentType.includes("event-stream")
        ? (text
            .split(/\r?\n/)
            .filter(
              (line) => line.startsWith("data: ") && line !== "data: [DONE]",
            )
            .map((line) => JSON.parse(line.slice(6)))
            .find((item) =>
              ["response.completed", "response.incomplete"].includes(item.type),
            )?.response ?? {})
        : JSON.parse(text);
      observed.responseId = typeof data.id === "string" ? data.id : null;
      observed.inputTokens =
        data.usage?.input_tokens ?? data.usage?.prompt_tokens ?? null;
      response.writeHead(result.status, {
        "content-type": contentType,
      });
      response.end(output);
    } catch {
      if (observed) observed.status ||= 502;
      // A provider error body can contain secrets; surface only a fixed diagnostic.
      response.writeHead(502, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: "Real LLM forwarding failed" } }),
      );
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    clientKey,
    completions,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      }),
  };
}
