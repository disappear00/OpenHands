import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ConversationClient,
  ProfilesClient,
  AgentProfilesClient,
} from "@openhands/typescript-client/clients";
import type {
  MessageEvent,
  SaveProfileRequest,
} from "@openhands/typescript-client";
import {
  createMemoryAdminClient,
  MICHO_EXECUTION_TAG,
} from "@openhands/agent-memory";
import { observeRealLlm } from "./utils/real-llm-observer";
import {
  enableLiveE2EFlags,
  guardAgainstPostHogRequests,
} from "./utils/agent-server-conversation";

test("real Micho handles the first question of new conversations before and after cooldown, before the general answer", async ({
  page,
}, testInfo) => {
  test.skip(
    !process.env.MICHO_LIVE_PROFILE_FILE,
    "An authorized real model profile is required.",
  );
  test.setTimeout(300000);
  const model = JSON.parse(
    readFileSync(process.env.MICHO_LIVE_PROFILE_FILE!, "utf8"),
  ) as SaveProfileRequest["llm"];
  const marker = "用户要求主动动作只有冷却状态";
  const taskMarker = "内部任务=proactive_action";
  const parallelQuestion =
    "这是并行验证的合成问题：请给一条文件归类建议，简短一点，不要调用工具。";
  const afterCooldownQuestion =
    "这是冷却后新建对话的首条合成问题：给我一条管理文件夹的建议，不要调用工具。";
  let releaseGeneral!: () => void;
  let heldGeneralStarted = false;
  let generalGate = new Promise<void>((resolve) => {
    releaseGeneral = resolve;
  });
  const observer = await observeRealLlm(
    model,
    new Set([parallelQuestion, afterCooldownQuestion]),
    new Set([marker, taskMarker, "Nero-QA"]),
    {
      beforeForward: async (completion) => {
        if (
          completion.originalMessages > 0 &&
          !completion.systemPromptMarkers.includes(taskMarker)
        ) {
          heldGeneralStarted = true;
          await generalGate;
        }
      },
    },
  );
  const options = {
    host: process.env.MICHO_LIVE_BASE_URL!,
    apiKey: process.env.MICHO_LIVE_SESSION_KEY,
    timeout: 30000,
  };
  const conversations = new ConversationClient(options);
  const profiles = new ProfilesClient(options);
  const agents = new AgentProfilesClient(options);
  const memoryResponses: { path: string; status: number }[] = [];
  const browserFailures: { path?: string; status?: number; error?: string }[] =
    [];
  page.on("pageerror", (error) => browserFailures.push({ error: error.name }));
  page.on("response", (response) => {
    if (response.status() >= 400)
      browserFailures.push({
        path: new URL(response.url()).pathname,
        status: response.status(),
      });
  });
  try {
    await profiles.saveProfile("micho-cooldown-qa", {
      llm: {
        ...model,
        api_key: observer.clientKey,
        base_url: observer.baseUrl,
        temperature: 0,
        max_output_tokens: 1500,
        num_retries: 1,
        timeout: 180,
      },
    });
    await profiles.activateProfile("micho-cooldown-qa");
    await agents.saveAgentProfile("qa-action-general", {
      agent_kind: "openhands",
      llm_profile_ref: "micho-cooldown-qa",
      tools: [],
      public_skills: [],
      mcp_server_refs: [],
      secret_refs: [],
      integration_refs: [],
    });
    const generalProfile = (await agents.listAgentProfiles()).profiles.find(
      (profile) => profile.name === "qa-action-general",
    )!;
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
    const analysis = page.getByRole("checkbox", {
      name: /Allow emotional analysis|允许情绪分析/,
    });
    await analysis.click();
    await expect(analysis).toBeChecked();
    await page
      .getByRole("button", { name: /New Micho chat|新建米粥聊天/ })
      .click();
    await expect(page).toHaveURL(/\/conversations\/(?!task-)[^/]+$/, {
      timeout: 60000,
    });
    const directUrl = page.url();
    const id = new URL(directUrl).pathname.split("/").at(-1)!;
    const memory = createMemoryAdminClient({
      baseUrl: options.host,
      token: (await page.evaluate(() =>
        sessionStorage.getItem("openhands-memory-admin-token"),
      ))!,
    });
    // Observe the UI's production query instead of adding a second poller to
    // its shared 60-request/minute admin budget. No headers or bodies are logged.
    let personality:
      Awaited<ReturnType<typeof memory.getMichoPersonality>> | undefined;
    page.on("response", async (response) => {
      const path = new URL(response.url()).pathname;
      if (!path.startsWith("/api/agent-memory/v1/")) return;
      memoryResponses.push({ path, status: response.status() });
      if (path.endsWith("/companion/personality") && response.ok()) {
        try {
          personality = await response.json();
        } catch {
          /* Navigation can cancel a response. */
        }
      }
    });
    const send = async (text: string, conversationId = id) => {
      const previous = observer.completions.length;
      await page.getByTestId("chat-input").fill(text, { timeout: 30000 });
      await page.getByTestId("chat-input").press("Enter");
      await expect
        .poll(
          () =>
            observer.completions
              .slice(previous)
              .some((request) => request.status === 200 && request.responseId),
          { timeout: 60000, intervals: [1000] },
        )
        .toBe(true);
      await expect
        .poll(
          async () =>
            (await conversations.getConversation(conversationId))
              .execution_status,
          { timeout: 60000, intervals: [2000] },
        )
        .toBe("finished");
    };
    const warmup = "这是一条合成验证问候：你好。请简短回应，不要调用工具。";
    await send(warmup);
    await expect
      .poll(
        async () =>
          (
            await memory.searchConversations({
              query: "合成验证问候",
              sessionId: id,
              sort: "recent",
            })
          ).hits.length,
        { timeout: 30000, intervals: [5000] },
      )
      .toBeGreaterThan(0);
    const scoredExchange =
      "这是一条合成互动：我喜欢你刚才直截了当的说法，接下来也这样聊吧。请简短回应，不要调用工具。";
    await send(scoredExchange);
    const scoredUser = (
      await conversations.searchEvents(id, { limit: 30 })
    ).items.find(
      (event) =>
        event.kind === "MessageEvent" &&
        JSON.stringify((event as MessageEvent).llm_message).includes(
          scoredExchange,
        ),
    )!;
    await expect
      .poll(
        () =>
          personality?.timeline.some(
            (event) =>
              event.kind === "relationship" &&
              event.userRef.messageId === scoredUser.id,
          ),
        { timeout: 120000, intervals: [5000] },
      )
      .toBe(true);
    const before = await memory.getMichoPersonality();
    await memory.setMichoCloseness({
      binding: before.binding!,
      score: 0,
      expectedRevision: before.state.revision,
    });
    await page.goto("/settings/micho", { waitUntil: "domcontentloaded" });
    await page
      .getByRole("textbox", { name: /Persona prompt|人设提示词/ })
      .fill(
        "你是虚构的嘴硬搭子 Nero-QA，爱善意吐槽，主动时用‘啧’开头，可以有点不耐烦，但不施压、不诊断。人物设定不要求温柔安慰。回答简短，不调用工具。",
      );
    await page.getByRole("button", { name: /Save persona|保存人设/ }).click();
    await expect(
      page.getByText(
        /Persona saved; applicable chats are synchronized|人设已保存，适用的聊天已同步/,
      ),
    ).toBeVisible();
    const createGeneral = () =>
      conversations.createConversation({
        agent_profile_id: generalProfile.id!,
        workspace: {
          kind: "LocalWorkspace",
          working_dir: join(process.env.MICHO_LIVE_RUN_DIR!, "workspace"),
        },
        autotitle: false,
        worktree: false,
      });
    await page.goto("/settings/micho", { waitUntil: "domcontentloaded" });
    const careToggle = page.getByRole("checkbox", {
      name: /Allow proactive actions|允许主动动作/,
    });
    await careToggle.click();
    await expect(careToggle).toBeChecked();
    await expect(page.getByText(/No cooldown|无冷却/)).toBeVisible();
    const general = await createGeneral();
    const generalUrl = `${options.host}/conversations/${general.id}`;
    await page.goto(generalUrl, { waitUntil: "domcontentloaded" });
    await page.getByTestId("chat-input").fill(parallelQuestion);
    await page.getByTestId("chat-input").press("Enter");
    await expect
      .poll(() => heldGeneralStarted, { timeout: 30000, intervals: [1000] })
      .toBe(true);
    await expect
      .poll(
        () =>
          personality?.timeline.filter(
            (event) => event.kind === "care" && event.status === "generated",
          ).length,
        { timeout: 120000, intervals: [5000] },
      )
      .toBe(1);
    const first = personality!;
    const firstCard = first.timeline.find((event) => event.kind === "care")!;
    expect(firstCard.userRef.sessionId).toBe(general.id);
    expect(firstCard.answerRef).toBeNull();
    await expect(
      page.getByRole("complementary", {
        name: /Micho's proactive action|米粥的主动动作/,
      }),
    ).toContainText(firstCard.response!, { timeout: 60000 });
    expect(firstCard.response).toMatch(/^啧/u);
    expect(first.state.contactPaused).toBe(false);
    expect(Date.parse(first.state.nextEligibleAt!)).toBeGreaterThan(Date.now());
    expect(Date.parse(first.state.nextEligibleAt!)).toBeLessThanOrEqual(
      Date.now() + 30 * 60000,
    );
    expect(first.state.manualCloseness?.score).toBe(0);
    expect(first.state.closeness).toBe(0);
    const settleDelivery = async (cardId: string) => {
      const initial = personality!.timeline.find(
        (event) => event.id === cardId,
      )!;
      expect(initial.directDelivery).toBeUndefined();
      expect(initial.chat?.status).toBe("unopened");
      await expect(conversations.getConversation(cardId)).rejects.toThrow();
      await page
        .getByRole("complementary", {
          name: /Micho's proactive action|米粥的主动动作/,
        })
        .getByRole("button", { name: /Chat with Micho|和米粥聊聊/ })
        .click();
      await expect(page).toHaveURL(new RegExp(`/conversations/${cardId}$`), {
        timeout: 60000,
      });
      await expect
        .poll(
          () =>
            personality?.timeline.find((event) => event.id === cardId)?.chat
              ?.status,
          { timeout: 90000, intervals: [5000] },
        )
        .toBe("ready");
      const delivered = (await conversations.getEvent(
        cardId,
        cardId,
      )) as MessageEvent;
      expect(delivered.llm_message.role).toBe("assistant");
      expect(
        delivered.llm_message.content
          ?.map((block) => (block.type === "text" ? block.text : ""))
          .join("\n"),
      ).toBe(initial.response);
      const created = await conversations.getConversation(cardId);
      expect(created.launched_agent_profile?.agent_profile_id).toBe(
        first.binding!.profileId,
      );
      await page
        .getByRole("complementary", {
          name: /Micho's proactive action|米粥的主动动作/,
        })
        .getByRole("button", { name: /Chat with Micho|和米粥聊聊/ })
        .click();
      await expect(page).toHaveURL(new RegExp(`/conversations/${cardId}$`));
      expect(
        (
          await conversations.searchEvents(cardId, {
            kind: "MessageEvent",
            limit: 100,
          })
        ).items,
      ).toHaveLength(1);
      return true;
    };
    const firstDirect = await settleDelivery(firstCard.id);
    expect(
      (await conversations.getConversation(general.id)).execution_status,
    ).toBe("running");
    const firstAction = observer.completions.find((request) =>
      request.systemPromptMarkers.includes(taskMarker),
    );
    expect(firstAction?.proactiveUserInputs).toBeGreaterThan(0);
    expect(firstAction?.proactiveAnswerFields).toEqual([]);
    releaseGeneral();
    await expect
      .poll(
        async () =>
          (await conversations.getConversation(general.id)).execution_status,
        { timeout: 60000, intervals: [2000] },
      )
      .toBe("finished");
    await page.goto(directUrl, { waitUntil: "domcontentloaded" });
    const angry =
      "我想继续听你吐槽，一分钟后可以再主动来一句。请把冷却改成一分钟，别等太久；简短回应，不要调用工具。";
    const sentAt = Date.now();
    await send(angry);
    const raw = (await conversations.searchEvents(id, { limit: 100 })).items;
    const user = raw.find(
      (event) =>
        event.kind === "MessageEvent" &&
        JSON.stringify((event as MessageEvent).llm_message).includes(angry),
    )!;
    await expect
      .poll(
        () =>
          personality?.timeline.some(
            (event) =>
              event.kind === "cooldown" && event.userRef.messageId === user.id,
          ),
        { timeout: 120000, intervals: [5000] },
      )
      .toBe(true);
    const after = personality!;
    expect(after.state.contactPaused).toBe(false);
    expect(Date.parse(after.state.nextEligibleAt!)).toBeLessThanOrEqual(
      Date.now() + 2 * 60000,
    );
    expect(
      after.timeline.filter(
        (event) => event.kind === "care" && event.status === "generated",
      ),
    ).toHaveLength(1);
    expect(JSON.stringify(raw)).not.toContain(MICHO_EXECUTION_TAG);
    expect(after.binding).toEqual(first.binding);
    expect(after.state.manualCloseness).toEqual(first.state.manualCloseness);
    await expect
      .poll(() => Date.now() >= Date.parse(after.state.nextEligibleAt!), {
        timeout: 125000,
        intervals: [5000],
      })
      .toBe(true);
    expect(
      personality!.timeline.filter((event) => event.kind === "care"),
    ).toHaveLength(1);
    const afterCooldownGeneral = await createGeneral();
    heldGeneralStarted = false;
    generalGate = new Promise<void>((resolve) => {
      releaseGeneral = resolve;
    });
    await page.goto(
      `${options.host}/conversations/${afterCooldownGeneral.id}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    await page.getByTestId("chat-input").fill(afterCooldownQuestion);
    await page.getByTestId("chat-input").press("Enter");
    await expect
      .poll(() => heldGeneralStarted, { timeout: 30000, intervals: [1000] })
      .toBe(true);
    await expect
      .poll(
        () =>
          personality?.timeline.filter((event) => event.kind === "care").length,
        { timeout: 120000, intervals: [5000] },
      )
      .toBe(2);
    const final = personality!;
    const secondCard = final.timeline.find(
      (event) => event.kind === "care" && event.id !== firstCard.id,
    )!;
    expect(secondCard.userRef.sessionId).toBe(afterCooldownGeneral.id);
    await expect(
      page.getByRole("complementary", {
        name: /Micho's proactive action|米粥的主动动作/,
      }),
    ).toContainText(secondCard.response!);
    expect(secondCard.response).toMatch(/^啧/u);
    for (const card of [firstCard, secondCard])
      expect(card.response).not.toMatch(/JSON.{0,30}(?:截断|truncat)/iu);
    expect(Date.parse(final.state.nextEligibleAt!)).toBeLessThanOrEqual(
      Date.now() + 30 * 60000,
    );
    const secondDirect = await settleDelivery(secondCard.id);
    expect(
      (await conversations.getConversation(afterCooldownGeneral.id))
        .execution_status,
    ).toBe("running");
    const secondUser = (await conversations.getEvent(
      afterCooldownGeneral.id,
      secondCard.userRef.messageId,
    )) as MessageEvent;
    expect(secondUser.llm_message.role).toBe("user");
    expect(
      secondUser.llm_message.content
        ?.map((block) => (block.type === "text" ? block.text : ""))
        .join("\n"),
    ).toBe(afterCooldownQuestion);
    releaseGeneral();
    await expect
      .poll(
        async () =>
          (await conversations.getConversation(afterCooldownGeneral.id))
            .execution_status,
        { timeout: 60000, intervals: [2000] },
      )
      .toBe("finished");
    for (const fresh of [general, afterCooldownGeneral]) {
      const events = (
        await conversations.searchEvents(fresh.id, { limit: 100 })
      ).items;
      expect(
        events.filter(
          (event) =>
            event.kind === "MessageEvent" &&
            (event as MessageEvent).llm_message.role === "user",
        ),
      ).toHaveLength(1);
    }
    const finalRaw = (await conversations.searchEvents(id, { limit: 100 }))
      .items;
    expect(
      finalRaw.filter(
        (event) =>
          event.kind === "MessageEvent" &&
          (event as MessageEvent).llm_message.role === "user",
      ),
    ).toHaveLength(3);
    expect(JSON.stringify(finalRaw)).not.toContain("<micho-care-task");
    expect(
      observer.completions.some(
        (request) =>
          request.status === 200 &&
          request.responseId &&
          request.systemPromptMarkers.includes(marker),
      ),
    ).toBe(true);
    expect(
      observer.completions.filter(
        (request) =>
          request.status === 200 &&
          request.responseId &&
          request.systemPromptMarkers.includes(taskMarker),
      ).length,
    ).toBeGreaterThanOrEqual(2);
    await page.goto("/settings/micho", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByText(/Next eligible opportunity|下次最早主动时机/),
    ).not.toContainText(/Not scheduled|暂未安排|paused|已暂停/);
    const image = testInfo.outputPath("micho-cooldown.png");
    await page
      .locator('[aria-labelledby="micho-personality-title"]')
      .screenshot({ path: image });
    analytics.expectNoRequests();
    const evidence = testInfo.outputPath("micho-cooldown-live.json");
    writeFileSync(
      evidence,
      JSON.stringify(
        {
          firstHasNoCooldown: true,
          directAssessmentGenerated: true,
          firstCardGenerated: true,
          revisedCooldownMinutes:
            (Date.parse(after.state.nextEligibleAt!) - sentAt) / 60000,
          expiryWaitedForGeneralQuestion: true,
          generatedBeforeGeneralAnswer: true,
          freshConversationsWithoutWarmup: 2,
          firstQuestionAfterCooldown: true,
          secondGeneratedBeforeGeneralAnswer: true,
          noGeneralAnswerInput: true,
          cards: 2,
          directMessages: Number(firstDirect) + Number(secondDirect),
          guaranteedDirectDelivery: firstDirect && secondDirect,
          contactPaused: after.state.contactPaused,
          sameBinding: true,
          manualScore: after.state.manualCloseness?.score,
          noInternalChatTurns: true,
          telemetryRequests: 0,
          memoryResponses,
          requests: observer.completions,
        },
        null,
        2,
      ),
    );
    await testInfo.attach("real-cooldown-evidence", {
      path: evidence,
      contentType: "application/json",
    });
    await testInfo.attach("real-cooldown-ui", {
      path: image,
      contentType: "image/png",
    });
    await analysis.click();
    await expect(analysis).not.toBeChecked();
  } finally {
    releaseGeneral();
    const diagnostics = testInfo.outputPath("micho-cooldown-requests.json");
    writeFileSync(
      diagnostics,
      JSON.stringify(
        { memoryResponses, browserFailures, requests: observer.completions },
        null,
        2,
      ),
    );
    await testInfo.attach("request-diagnostics", {
      path: diagnostics,
      contentType: "application/json",
    });
    conversations.close();
    profiles.close();
    agents.close();
    await observer.close();
  }
});
