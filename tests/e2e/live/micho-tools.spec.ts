import { test, expect } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentProfilesClient,
  ConversationClient,
  ProfilesClient,
} from "@openhands/typescript-client/clients";
import type { SaveProfileRequest } from "@openhands/typescript-client";
import {
  buildMichoPersona,
  createMemoryAdminClient,
} from "@openhands/agent-memory";
import { observeRealLlm } from "./utils/real-llm-observer";
import {
  enableLiveE2EFlags,
  guardAgainstPostHogRequests,
} from "./utils/agent-server-conversation";

test("the original Micho chat recovers default tools and creates a real txt file without losing its history", async ({
  page,
}, testInfo) => {
  test.skip(
    !process.env.MICHO_LIVE_PROFILE_FILE,
    "An authorized real model is required.",
  );
  test.setTimeout(240000);
  const model = JSON.parse(
    readFileSync(process.env.MICHO_LIVE_PROFILE_FILE!, "utf8"),
  ) as SaveProfileRequest["llm"];
  const marker = "Micho-tool-QA";
  const observer = await observeRealLlm(model, new Set(), new Set([marker]));
  const options = {
    host: process.env.MICHO_LIVE_BASE_URL!,
    apiKey: process.env.MICHO_LIVE_SESSION_KEY,
    timeout: 30000,
  };
  const conversations = new ConversationClient(options);
  const agents = new AgentProfilesClient(options);
  const profiles = new ProfilesClient(options);
  try {
    await profiles.saveProfile("micho-tools-qa", {
      llm: {
        ...model,
        api_key: observer.clientKey,
        base_url: observer.baseUrl,
        max_output_tokens: 2000,
        temperature: 0,
        num_retries: 1,
        timeout: 120,
      },
    });
    await profiles.activateProfile("micho-tools-qa");
    await agents.listAgentProfiles();
    const { profile: baseline } = await agents.getAgentProfile("default");
    if (baseline.agent_kind !== "openhands")
      throw new Error("Expected an OpenHands default profile.");
    const {
      id: _id,
      name: _name,
      revision: _revision,
      ...defaultInput
    } = baseline;
    const tools = [
      { name: "terminal", params: {} },
      { name: "file_editor", params: {} },
    ];
    await agents.saveAgentProfile("default", {
      ...defaultInput,
      tools,
      public_skills: [],
      disabled_skills: [],
      llm_profile_ref: "micho-tools-qa",
    });
    const persona = buildMichoPersona(
      `${marker}：你是用户设定的搭子，简短自然聊天。用户要求生成文件时，必须实际调用工具执行，不要只描述文件内容。`,
    );
    // Normal opt-in installs the Memory MCP before creating the legacy chat.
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
    await agents.saveAgentProfile("micho", {
      agent_kind: "openhands",
      llm_profile_ref: "micho-tools-qa",
      agent: "CodeActAgent",
      tools: [],
      public_skills: [],
      disabled_skills: [],
      mcp_server_refs: ["agent-memory"],
      secret_refs: [],
      integration_refs: [],
      persona,
      condenser: {
        condenser_kind: "llm_summarizing",
        enabled: true,
        max_size: 80,
        max_tokens: 12000,
        keep_first: 0,
      },
    });
    const micho = (await agents.listAgentProfiles()).profiles.find(
      (profile) => profile.name === "micho",
    )!;
    const workingDir = join(process.env.MICHO_LIVE_RUN_DIR!, "workspace");
    const original = await conversations.createConversation({
      agent_profile_id: micho.id!,
      workspace: { kind: "LocalWorkspace", working_dir: workingDir },
      worktree: false,
      autotitle: false,
      initial_message: {
        role: "user",
        content: [
          {
            type: "text",
            text: "这是一条合成原聊天：请说一句你好，不要调用工具。",
          },
        ],
      },
    });
    await expect
      .poll(
        async () =>
          (await conversations.getConversation(original.id)).execution_status,
        { timeout: 90000, intervals: [2000] },
      )
      .toBe("finished");
    const before = await conversations.getConversation(original.id);
    expect(before.agent.tools).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "file_editor" }),
      ]),
    );
    const history = (
      await conversations.searchEvents(original.id, { limit: 100 })
    ).items;
    const canonical = await Promise.all(
      history.map((event) => conversations.getEvent(original.id, event.id)),
    );
    const memory = createMemoryAdminClient({
      baseUrl: options.host,
      token: (await page.evaluate(() =>
        sessionStorage.getItem("openhands-memory-admin-token"),
      ))!,
    });
    await memory.setMichoIdentity({
      profileId: micho.id!,
      backendId: "default-local",
      updatedAt: new Date().toISOString(),
    });
    const state = await memory.getMichoPersonality();
    await memory.setMichoCloseness({
      binding: state.binding!,
      score: 77,
      expectedRevision: state.state.revision,
    });
    const remembered = await memory.getMichoPersonality();
    await page.reload({ waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: /Micho chats|米粥聊天列表/ })
      .hover();
    await page
      .locator(`#micho-sessions-list a[href*="/conversations/${original.id}"]`)
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/conversations/${original.id}(?:[?]|$)`),
      {
        timeout: 60000,
      },
    );
    await expect
      .poll(
        async () =>
          (await conversations.getConversation(original.id)).agent.tools,
        { timeout: 60000, intervals: [1000] },
      )
      .toEqual(expect.arrayContaining(tools));
    const restored = await conversations.getConversation(original.id);
    const [{ profile: restoredProfile }, { profile: actualDefault }] =
      await Promise.all([
        agents.getAgentProfile("micho"),
        agents.getAgentProfile("default"),
      ]);
    if (
      restoredProfile.agent_kind !== "openhands" ||
      actualDefault.agent_kind !== "openhands"
    )
      throw new Error("Expected OpenHands profiles.");
    expect(restoredProfile.tools).toEqual(actualDefault.tools);
    expect(restoredProfile.public_skills).toEqual(actualDefault.public_skills);
    expect(restored.agent.include_default_tools).toEqual(
      expect.arrayContaining(["SwitchLLMTool"]),
    );
    expect(restored.agent.tools).toEqual(expect.arrayContaining(tools));
    expect((restored.agent as { persona?: string }).persona).toBe(persona);
    expect(restored.agent.llm).toEqual(before.agent.llm);
    expect(restored.leaf_event_id).toBe(before.leaf_event_id);
    expect(
      await Promise.all(
        history.map((event) => conversations.getEvent(original.id, event.id)),
      ),
    ).toEqual(canonical);
    const restoredEvents = (
      await conversations.searchEvents(original.id, { limit: 100 })
    ).items;
    expect(
      restoredEvents.filter((event) => event.kind === "MessageEvent"),
    ).toHaveLength(
      history.filter((event) => event.kind === "MessageEvent").length,
    );
    const after = await memory.getMichoPersonality();
    expect(after.binding).toEqual(remembered.binding);
    expect(after.state.manualCloseness).toEqual(
      remembered.state.manualCloseness,
    );
    expect(after.state.dimensions).toEqual(remembered.state.dimensions);
    // Tool execution is ordinary direct chat, independent of emotional analysis.
    const settings = await memory.getCompanionSettings();
    await memory.setCompanionSettings({ ...settings, analysisEnabled: false });
    const filename = join(workingDir, "micho-tools-qa.txt");
    const contents = "Micho created this txt file with a real tool.";
    await page
      .getByTestId("chat-input")
      .fill(
        `请用 file_editor 实际创建 UTF-8 文本文件 ${filename}，内容必须完全是：${contents}。不要只回复文件内容，创建后简短告诉我成功。`,
      );
    await page.getByTestId("chat-input").press("Enter");
    await expect
      .poll(
        () => (existsSync(filename) ? readFileSync(filename, "utf8") : null),
        { timeout: 90000, intervals: [2000] },
      )
      .toBe(contents);
    await expect
      .poll(
        async () =>
          (await conversations.getConversation(original.id)).execution_status,
        { timeout: 90000, intervals: [2000] },
      )
      .toBe("finished");
    const events = (
      await conversations.searchEvents(original.id, { limit: 100 })
    ).items;
    expect(
      events.some(
        (event) =>
          event.kind === "ActionEvent" &&
          (event as { tool_name?: string }).tool_name === "file_editor",
      ),
    ).toBe(true);
    expect(
      observer.completions.some(
        (request) =>
          request.status === 200 &&
          request.responseId &&
          request.systemPromptMarkers.includes(marker),
      ),
    ).toBe(true);
    analytics.expectNoRequests();
    const image = testInfo.outputPath("micho-tools.png");
    await page.getByTestId("chat-interface").screenshot({ path: image });
    const evidence = testInfo.outputPath("micho-tools-live.json");
    writeFileSync(
      evidence,
      JSON.stringify(
        {
          originalConversationPreserved: true,
          originalHistoryPreserved: true,
          personaAndModelPreserved: true,
          relationshipAndManualBaselinePreserved: true,
          defaultToolNames: tools.map((tool) => tool.name),
          realFileCreated: true,
          fileContentVerified: true,
          workedWithAnalysisDisabled: true,
          telemetryRequests: 0,
          requests: observer.completions,
        },
        null,
        2,
      ),
    );
    await testInfo.attach("micho-tools-evidence", {
      path: evidence,
      contentType: "application/json",
    });
    await testInfo.attach("micho-tools-ui", {
      path: image,
      contentType: "image/png",
    });
  } finally {
    writeFileSync(
      testInfo.outputPath("micho-tools-requests.json"),
      JSON.stringify({ requests: observer.completions }, null, 2),
    );
    conversations.close();
    agents.close();
    profiles.close();
    await observer.close();
  }
});
