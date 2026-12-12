import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ProfilesClient,
  ConversationClient,
} from "@openhands/typescript-client/clients";
import type { SaveProfileRequest } from "@openhands/typescript-client";
import {
  enableLiveE2EFlags,
  guardAgainstPostHogRequests,
} from "./utils/agent-server-conversation";
import { observeRealLlm } from "./utils/real-llm-observer";

async function readAllEvents(
  client: ConversationClient,
  conversationId: string,
) {
  const events = [];
  let pageId: string | undefined;
  for (let index = 0; index < 5; index++) {
    const page = await client.searchEvents(conversationId, {
      limit: 100,
      page_id: pageId,
    });
    events.push(...page.items);
    if (!page.next_page_id) return events;
    pageId = page.next_page_id;
  }
  throw new Error(
    "Synthetic QA history exceeded the bounded event-read budget.",
  );
}

test("Micho automatically condenses at real event and token thresholds without deleting original history", async ({
  page,
}, testInfo) => {
  test.setTimeout(360000);
  page.setDefaultTimeout(30000);
  test.skip(
    !process.env.MICHO_LIVE_PROFILE_FILE,
    "An authorized private real-LLM profile is required; no scripted LLM responses are used.",
  );
  const config = JSON.parse(
    readFileSync(process.env.MICHO_LIVE_PROFILE_FILE!, "utf8"),
  ) as SaveProfileRequest["llm"];
  const originals = new Set<string>();
  const observer = await observeRealLlm(config, originals);
  const options = {
    host: process.env.MICHO_LIVE_BASE_URL!,
    apiKey: process.env.MICHO_LIVE_SESSION_KEY,
    timeout: 30000,
  };
  const profiles = new ProfilesClient(options);
  const conversations = new ConversationClient(options);
  const evidence: object[] = [];
  try {
    expect(
      (
        await page.request.post(`${observer.baseUrl}/responses`, {
          data: { model: config.model, input: "Unauthorized synthetic probe" },
        })
      ).status(),
    ).toBe(401);
    expect(observer.completions).toHaveLength(0);
    await profiles.saveProfile("micho-condensation-qa", {
      llm: {
        ...config,
        api_key: observer.clientKey,
        base_url: observer.baseUrl,
        stream: false,
        max_output_tokens: 1500,
        temperature: 0,
        num_retries: 1,
        retry_min_wait: 1,
        retry_max_wait: 1,
        timeout: 30,
      },
    });
    await profiles.activateProfile("micho-condensation-qa");
    await enableLiveE2EFlags(page);
    const analytics = await guardAgainstPostHogRequests(page);
    await page.goto("/settings/micho", { waitUntil: "domcontentloaded" });
    const consent = page.getByRole("dialog", { name: /Help improve|帮助改进/ });
    await consent
      .getByRole("checkbox", { name: /Send anonymous usage data|发送匿名/ })
      .uncheck();
    await consent
      .getByRole("button", { name: /Confirm preferences|确认/ })
      .click();
    await expect(consent).not.toBeVisible();
    const analysis = page.getByRole("checkbox", {
      name: /Allow emotional analysis|允许情绪分析/,
    });
    await analysis.click();
    await expect(analysis).toBeChecked();
    await page
      .getByRole("button", { name: /Chat with Micho|和米粥聊聊/ })
      .click();
    await expect(page).toHaveURL(/\/conversations\/(?!task-)[^/]+$/, {
      timeout: 60000,
    });
    const directId = new URL(page.url()).pathname.split("/").at(-1)!;
    const direct = await conversations.getConversation(directId);
    const loadedCondenser = direct.agent.condenser as unknown as {
      max_size: number;
      max_tokens: number;
      keep_first: number;
    };
    const condenser = {
      max_size: loadedCondenser.max_size,
      max_tokens: loadedCondenser.max_tokens,
      keep_first: loadedCondenser.keep_first,
    };
    expect(condenser).toMatchObject({
      max_size: 80,
      max_tokens: 12000,
      keep_first: 0,
    });
    const profileId = direct.launched_agent_profile!.agent_profile_id;
    for (const kind of ["events", "tokens"] as const)
      await test.step(`${kind}: automatic condensation and raw event retention`, async () => {
        originals.clear();
        let verifiedPartialWrites = 0;
        const conversation = await conversations.createConversation({
          agent_profile_id: profileId,
          workspace: {
            kind: "LocalWorkspace",
            working_dir: join(process.env.MICHO_LIVE_RUN_DIR!, "workspace"),
          },
          autotitle: false,
          worktree: false,
          max_iterations: 4,
          max_budget_per_run: 0.25,
        });
        const count = kind === "events" ? condenser.max_size - 1 : 6;
        const records = Array.from({ length: count }, (_, index) => ({
          id: "",
          text: `Synthetic historical record ${kind}-${index}: preference is concise advice. ${kind === "tokens" ? " synthetic".repeat(4000) : ""}`,
        }));
        for (const record of records) {
          originals.add(record.text);
          // Append synthetic user history through the real public API, without paying
          // for 79 separate model turns. No event store or model result is mocked.
          try {
            await conversations.sendEvent(
              conversation.id,
              { role: "user", content: [{ type: "text", text: record.text }] },
              { run: false },
            );
          } catch (error) {
            // SDK 1.66 on Windows can append an event, then fail replacing
            // base_state.json. Do not retry the POST or accept a missing event:
            // verify the exact committed fixture through its canonical GET.
            const failure = error as {
              status?: number;
              response?: { exception?: string };
            };
            if (
              failure.status !== 500 ||
              !failure.response?.exception?.includes("[WinError 5]")
            )
              throw error;
            const page = await conversations.searchEvents(conversation.id, {
              kind: "MessageEvent",
              limit: 1,
              sort_order: "TIMESTAMP_DESC",
            });
            const saved = page.items[0];
            expect(
              (
                saved as unknown as {
                  llm_message: { content: Array<{ text: string }> };
                }
              ).llm_message.content[0].text,
            ).toBe(record.text);
            verifiedPartialWrites++;
          }
          // Pace imported fixture messages like separate user sends. A burst of
          // writes can hit the SDK's Windows atomic-replace sharing violation.
          // Unexpected errors or incomplete writes always fail the test.
          await delay(200);
        }
        const before = await readAllEvents(conversations, conversation.id);
        for (const record of records) {
          const saved = before.find(
            (event) =>
              (
                event as unknown as {
                  llm_message?: { content?: Array<{ text?: string }> };
                }
              ).llm_message?.content?.[0]?.text === record.text,
          );
          expect(
            saved,
            "Every synthetic history message must be stored with its complete content before running the real agent.",
          ).toBeDefined();
          record.id = saved!.id;
        }
        expect(
          before.filter((event) => "forgotten_event_ids" in event),
        ).toHaveLength(0);
        if (kind === "events") {
          expect(
            before.filter(
              (event) => "llm_message" in event || "system_prompt" in event,
            ),
          ).toHaveLength(condenser.max_size);
          await conversations.runConversation(conversation.id);
          await expect
            .poll(
              async () =>
                (await conversations.getConversation(conversation.id))
                  .execution_status,
              { timeout: 120000 },
            )
            .toBe("finished");
          const boundary = await readAllEvents(conversations, conversation.id);
          expect(
            boundary.filter((event) => "forgotten_event_ids" in event),
          ).toHaveLength(0);
          expect(observer.completions.at(-1)!.originalMessages).toBe(
            records.length,
          );
        }
        const start = observer.completions.length;
        await conversations.sendEvent(
          conversation.id,
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Please acknowledge these synthetic QA records in one short sentence. Do not run tools.",
              },
            ],
          },
          { run: true },
        );
        await expect
          .poll(
            async () =>
              (await conversations.getConversation(conversation.id))
                .execution_status,
            { timeout: 120000 },
          )
          .toBe("finished");
        const after = await readAllEvents(conversations, conversation.id);
        const condensations = after.filter(
          (event) => "forgotten_event_ids" in event,
        ) as unknown as Array<{
          id: string;
          forgotten_event_ids: string[];
          summary: string;
          llm_response_id: string;
        }>;
        expect(condensations.length).toBeGreaterThan(0);
        expect(
          after.some((event) =>
            String(event.kind).includes("CondensationRequest"),
          ),
        ).toBe(false);
        const condensation = condensations.at(-1)!;
        expect(condensation.summary.length).toBeGreaterThan(0);
        // LiteLLM wraps Responses IDs in a provider-tagged base64 envelope.
        const decodedId = Buffer.from(
          condensation.llm_response_id.replace(/^resp_/, ""),
          "base64",
        ).toString("utf8");
        const requests = observer.completions.slice(start);
        expect(
          requests.some(
            (request) =>
              (request.responseId === condensation.llm_response_id ||
                (request.responseId !== null &&
                  decodedId.endsWith(`response_id:${request.responseId}`))) &&
              request.status === 200,
          ),
        ).toBe(true);
        const finalInput = requests.at(-1)!;
        expect(finalInput.originalMessages).toBeLessThan(records.length);
        expect(finalInput.inputTokens).toBeGreaterThan(0);
        expect(finalInput.inputTokens).toBeLessThanOrEqual(
          condenser.max_tokens,
        );
        const retained = await conversations.getEvents(
          conversation.id,
          records.map((record) => record.id),
        );
        for (let index = 0; index < records.length; index++) {
          expect(retained[index]).not.toBeNull();
          expect(
            (
              retained[index] as unknown as {
                llm_message: { content: Array<{ text: string }> };
              }
            ).llm_message.content[0].text,
          ).toBe(records[index].text);
        }
        evidence.push({
          threshold: kind,
          verifiedPartialWrites,
          conversationId: conversation.id,
          configuredCondenser: condenser,
          seededOriginalEvents: records.length,
          seededCharacters: records.reduce(
            (sum, record) => sum + record.text.length,
            0,
          ),
          condensationEvents: condensations.length,
          forgottenEvents: condensation.forgotten_event_ids.length,
          retainedOriginalEvents: retained.length,
          finalInput,
          realCompletions: requests,
        });
      });
    analytics.expectNoRequests();
    const evidencePath = testInfo.outputPath("real-condensation-evidence.json");
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    await testInfo.attach("real-condensation-evidence", {
      path: evidencePath,
      contentType: "application/json",
    });
    console.log(JSON.stringify({ type: "micho-real-condensation", evidence }));
  } finally {
    const metricsPath = testInfo.outputPath("real-llm-request-metrics.json");
    writeFileSync(metricsPath, JSON.stringify(observer.completions, null, 2));
    await testInfo.attach("real-llm-request-metrics", {
      path: metricsPath,
      contentType: "application/json",
    });
    console.log(
      JSON.stringify({
        type: "micho-real-llm-request-metrics",
        completions: observer.completions,
      }),
    );
    await observer.close();
  }
});
