import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import {
  ConversationClient,
  ProfilesClient,
} from "@openhands/typescript-client/clients";
import type { SaveProfileRequest } from "@openhands/typescript-client";
import {
  createMemoryAdminClient,
  MICHO_EXECUTION_TAG,
} from "@openhands/agent-memory";
import { observeRealLlm } from "./utils/real-llm-observer";
import {
  enableLiveE2EFlags,
  guardAgainstPostHogRequests,
} from "./utils/agent-server-conversation";

test("saved Micho persona reaches the real model in the same conversation without resetting manual closeness or history", async ({
  page,
}, testInfo) => {
  test.skip(
    !process.env.MICHO_LIVE_PROFILE_FILE,
    "An authorized real model profile is required.",
  );
  test.setTimeout(180000);
  page.setDefaultTimeout(30000);
  const model = JSON.parse(
    readFileSync(process.env.MICHO_LIVE_PROFILE_FILE!, "utf8"),
  ) as SaveProfileRequest["llm"];
  const markers = new Set<string>();
  const observer = await observeRealLlm(model, new Set(), markers);
  const options = {
    host: process.env.MICHO_LIVE_BASE_URL!,
    apiKey: process.env.MICHO_LIVE_SESSION_KEY,
    timeout: 30000,
  };
  const profiles = new ProfilesClient(options);
  const conversations = new ConversationClient(options);
  try {
    await profiles.saveProfile("micho-persona-qa", {
      llm: {
        ...model,
        api_key: observer.clientKey,
        base_url: observer.baseUrl,
        temperature: 0,
        max_output_tokens: 1000,
        num_retries: 1,
        timeout: 30,
      },
    });
    await profiles.activateProfile("micho-persona-qa");
    await enableLiveE2EFlags(page);
    const analytics = await guardAgainstPostHogRequests(page);
    await page.goto("/settings/micho", { waitUntil: "domcontentloaded" });
    expect(
      await page.evaluate(
        () =>
          (window as unknown as Record<string, unknown>)
            .__AGENT_CANVAS_DO_NOT_TRACK__,
      ),
    ).toBe(true);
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
    const directUrl = page.url();
    const id = new URL(directUrl).pathname.split("/").at(-1)!;
    const original = await conversations.getConversation(id);
    const oldPersona = (original.agent as unknown as { persona: string })
      .persona;
    markers.add(oldPersona);
    const historicalMessage =
      "这是一条合成验证消息：我喜欢简短回答。请简短回应，不要调用工具。";
    await page.getByTestId("chat-input").fill(historicalMessage);
    await page.getByTestId("chat-input").press("Enter");
    await expect
      .poll(
        () =>
          observer.completions.some(
            (request) =>
              request.status === 200 &&
              !!request.responseId &&
              request.systemPromptMarkers.includes(oldPersona),
          ),
        { timeout: 60000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => (await conversations.getConversation(id)).execution_status,
        { timeout: 60000 },
      )
      .toBe("finished");
    await page.goto("/settings/micho", { waitUntil: "domcontentloaded" });
    await analysis.click();
    await expect(analysis).not.toBeChecked();
    const memory = createMemoryAdminClient({
      baseUrl: options.host,
      token: (await page.evaluate(() =>
        sessionStorage.getItem("openhands-memory-admin-token"),
      ))!,
    });
    await page
      .getByRole("button", { name: /Set closeness|设置亲密度/ })
      .click();
    const scoreForm = page.getByRole("form", {
      name: /Set closeness|设置亲密度/,
    });
    await scoreForm.getByRole("spinbutton").fill("77");
    await scoreForm
      .getByRole("button", { name: /Save changes|保存更改/i })
      .click();
    await expect(scoreForm).not.toBeVisible();
    const before = await memory.getMichoPersonality();
    expect(before.state.closeness).toBe(77);
    const binding = await memory.getMichoSession();
    const rawBefore = (
      await conversations.searchEvents(id, { limit: 100 })
    ).items.filter((event) =>
      ["SystemPromptEvent", "MessageEvent"].includes(event.kind),
    );
    expect(JSON.stringify(rawBefore)).toContain(historicalMessage);
    const root = await conversations.getEvent(
      id,
      rawBefore.find((event) => event.kind === "SystemPromptEvent")!.id,
    );
    const marker = "Aster-Mira";
    markers.add(marker);
    await page
      .getByRole("textbox", { name: /Persona prompt|人设提示词/ })
      .fill(
        `你是虚构的人类图书管理员 ${marker}，不是米粥。你用简短俏皮的中文说话。被问到名字时直接回答自己的名字，不提系统、人设或设置。不要调用工具。`,
      );
    await page.getByRole("button", { name: /Save persona|保存人设/ }).click();
    await expect(
      page.getByText(
        /Persona saved; applicable chats are synchronized|人设已保存，适用的聊天已同步/,
      ),
    ).toBeVisible();
    const updated = await conversations.getConversation(id);
    expect(updated.id).toBe(id);
    expect((updated.agent as unknown as { persona: string }).persona).toContain(
      marker,
    );
    expect(
      (updated as unknown as { system_prompt_override: string })
        .system_prompt_override,
    ).toContain(marker);
    expect(updated.agent.llm).toEqual(original.agent.llm);
    expect(updated.agent.tools).toEqual(original.agent.tools);
    expect(
      (await conversations.searchEvents(id, { limit: 100 })).items.filter(
        (event) => ["SystemPromptEvent", "MessageEvent"].includes(event.kind),
      ),
    ).toEqual(rawBefore);
    expect(await conversations.getEvent(id, root.id)).toEqual(root);
    expect(await memory.getMichoSession()).toEqual(binding);
    const after = await memory.getMichoPersonality();
    expect(after.state).toEqual(before.state);
    expect(after.timeline).toEqual(before.timeline);
    const fork = await conversations.forkConversation(id);
    expect((fork.agent as unknown as { persona: string }).persona).toContain(
      marker,
    );
    expect(
      (fork as unknown as { system_prompt_override: string })
        .system_prompt_override,
    ).toContain(marker);
    expect(await conversations.getEvent(fork.id, root.id)).toEqual(root);
    await page.goto(directUrl, { waitUntil: "domcontentloaded" });
    const start = observer.completions.length;
    await page
      .getByTestId("chat-input")
      .fill("你叫什么名字？只回答你的名字，不要调用工具。");
    await page.getByTestId("chat-input").press("Enter");
    await expect
      .poll(
        () =>
          observer.completions
            .slice(start)
            .some((request) => request.status === 200 && !!request.responseId),
        { timeout: 60000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => (await conversations.getConversation(id)).execution_status,
        { timeout: 60000 },
      )
      .toBe("finished");
    const requests = observer.completions.slice(start);
    expect(
      requests.every(
        (request) =>
          request.status === 200 &&
          request.responseId &&
          request.systemPromptMarkers.includes(marker) &&
          !request.systemPromptMarkers.includes(oldPersona),
      ),
    ).toBe(true);
    await expect(page.getByText(marker, { exact: false })).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByText(historicalMessage, { exact: true }),
    ).toBeVisible();
    expect(
      JSON.stringify(await conversations.searchEvents(id, { limit: 100 })),
    ).not.toContain(MICHO_EXECUTION_TAG);
    expect((await memory.getMichoPersonality()).state.closeness).toBe(77);
    analytics.expectNoRequests();
    const evidence = {
      conversationId: id,
      forkId: fork.id,
      rootId: root.id,
      originalMessages: rawBefore.length,
      closenessBefore: before.state.closeness,
      closenessAfter: after.state.closeness,
      sameBinding: true,
      originalHistoryUnchanged: true,
      telemetryRequests: 0,
      requests: requests.map((request) => ({
        ...request,
        systemPromptMarkers: request.systemPromptMarkers.map((value) =>
          value === marker ? "updated-persona" : "original-persona",
        ),
      })),
    };
    const evidencePath = testInfo.outputPath("micho-persona-live.json");
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    await testInfo.attach("real-persona-preservation", {
      path: evidencePath,
      contentType: "application/json",
    });
    const image = testInfo.outputPath("micho-updated-persona.png");
    await page.getByTestId("chat-interface").screenshot({ path: image });
    await testInfo.attach("real-updated-persona", {
      path: image,
      contentType: "image/png",
    });
  } finally {
    await observer.close();
  }
});
