import { test, expect } from "@playwright/test";
import {
  ConversationClient,
  AgentProfilesClient,
  ProfilesClient,
} from "@openhands/typescript-client/clients";
import { join } from "node:path";
import { readFileSync, existsSync, watch } from "node:fs";
import { MICHO_EXECUTION_TAG } from "@openhands/agent-memory";
import type { SaveProfileRequest } from "@openhands/typescript-client";
import {
  enableLiveE2EFlags,
  guardAgainstPostHogRequests,
} from "./utils/agent-server-conversation";

test("Micho resumes direct chat and supplements a real general-agent answer without copying cross-agent history", async ({
  page,
}, testInfo) => {
  const apiKey = process.env.MICHO_LIVE_LLM_KEY ?? process.env.DEEPSEEK_API_KEY;
  const configuredModel = process.env.MICHO_LIVE_PROFILE_FILE
    ? (JSON.parse(
        readFileSync(process.env.MICHO_LIVE_PROFILE_FILE, "utf8"),
      ) as SaveProfileRequest["llm"])
    : null;
  if (configuredModel && typeof configuredModel.model !== "string")
    throw new Error("The private model profile must contain a model name.");
  test.skip(
    !apiKey && !configuredModel,
    "A live LLM credential is required; mocked results are not live evidence.",
  );
  const host = process.env.MICHO_LIVE_BASE_URL!;
  const options = {
    host,
    apiKey: process.env.MICHO_LIVE_SESSION_KEY,
    timeout: 30000,
  };
  const profiles = new ProfilesClient(options);
  const agents = new AgentProfilesClient(options);
  const conversations = new ConversationClient(options);
  await profiles.saveProfile("micho-qa", {
    llm: configuredModel
      ? { ...configuredModel, max_output_tokens: 1500 }
      : {
          model: process.env.MICHO_LIVE_MODEL ?? "deepseek/deepseek-v4-flash",
          base_url:
            process.env.MICHO_LIVE_LLM_URL ?? "https://api.deepseek.com",
          api_key: apiKey,
          temperature: 0,
          max_output_tokens: 1500,
        },
  });
  await profiles.activateProfile("micho-qa");
  await agents.saveAgentProfile("qa-general", {
    agent_kind: "openhands",
    llm_profile_ref: "micho-qa",
    tools: [],
    public_skills: [],
    mcp_server_refs: [],
    secret_refs: [],
    integration_refs: [],
    system_message_suffix:
      "For this QA conversation, give only a short practical checklist. Do not add emotional reassurance, do not run tools, and do not access files.",
  });
  const catalog = await agents.listAgentProfiles();
  const generalId = catalog.profiles.find(
    (profile) => profile.name === "qa-general",
  )!.id!;
  await enableLiveE2EFlags(page);
  const analytics = await guardAgainstPostHogRequests(page);
  page.setDefaultNavigationTimeout(30000);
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
    .uncheck({ timeout: 30000 });
  await consent
    .getByRole("button", { name: /Confirm preferences|确认/ })
    .click();
  await expect(consent).not.toBeVisible();
  await page
    .getByRole("checkbox", { name: /Allow emotional analysis|允许情绪分析/ })
    .click();
  await expect(
    page.getByRole("checkbox", {
      name: /Allow emotional analysis|允许情绪分析/,
    }),
  ).toBeChecked({ timeout: 30000 });
  await page
    .getByRole("checkbox", {
      name: /Contextual emotion analysis|上下文情感分析/,
    })
    .click();
  await expect(
    page.getByRole("checkbox", {
      name: /Contextual emotion analysis|上下文情感分析/,
    }),
  ).toBeChecked();
  await page
    .getByRole("checkbox", { name: /Allow proactive check-ins|允许主动关怀/ })
    .click();
  await expect(
    page.getByRole("checkbox", {
      name: /Allow proactive check-ins|允许主动关怀/,
    }),
  ).toBeChecked();
  await page
    .getByRole("checkbox", { name: /Notes below|在其他智能体回答下补充/ })
    .click();
  await expect(
    page.getByRole("checkbox", { name: /Notes below|在其他智能体回答下补充/ }),
  ).toBeChecked();
  await page.screenshot({
    path: testInfo.outputPath("micho-settings-enabled.png"),
  });
  await testInfo.attach("live-micho-settings", {
    path: testInfo.outputPath("micho-settings-enabled.png"),
    contentType: "image/png",
  });
  await page
    .getByRole("button", { name: /Chat with Micho|和米粥聊聊/ })
    .click();
  await expect(page).toHaveURL(/\/conversations\/(?!task-)[^/]+$/, {
    timeout: 60000,
  });
  const directUrl = page.url();
  const directId = new URL(directUrl).pathname.split("/").at(-1)!;
  const direct = await conversations.getConversation(directId);
  expect((direct.agent as { condenser?: unknown }).condenser).toBeTruthy();
  const directMessage =
    "这是一条用于验证长期聊天的测试消息：我喜欢先听简短的建议。请简短回应，不要调用工具。";
  await page.getByTestId("chat-input").fill(directMessage);
  await page.getByTestId("chat-input").press("Enter");
  await expect
    .poll(
      async () =>
        (await conversations.getConversation(directId)).execution_status,
      { timeout: 60000 },
    )
    .toBe("finished");
  const general = await conversations.createConversation({
    agent_profile_id: generalId,
    workspace: {
      kind: "LocalWorkspace",
      working_dir: join(process.env.MICHO_LIVE_RUN_DIR!, "workspace"),
    },
    autotitle: false,
    worktree: false,
  });
  await page.goto(`/conversations/${general.id}`, {
    waitUntil: "domcontentloaded",
  });
  const input = page.getByTestId("chat-input");
  await input.fill(
    "Give a two-item checklist for preparing an interview. Do not run any tools.",
  );
  await input.press("Enter");
  await expect
    .poll(
      async () =>
        (await conversations.getConversation(general.id)).execution_status,
      { timeout: 60000 },
    )
    .toBe("finished");
  // The collector's initial history is intentionally not live. Wait for its first watermark.
  await expect
    .poll(
      async () => {
        const response = await page.request.post(
          `${host}/api/agent-memory/v1/conversations/search`,
          {
            headers: {
              authorization: `Bearer ${await page.evaluate(() => sessionStorage.getItem("openhands-memory-admin-token"))}`,
            },
            data: {
              query: "Give a two-item",
              sort: "recent",
              sessionId: general.id,
            },
          },
        );
        return response.ok() && (await response.json()).hits.length > 0;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await input.fill(
    "明天面试，我一整晚睡不着，觉得自己怎么准备都不够。帮我列出需要带的材料，我也很希望有人能安慰我一下。",
  );
  await input.press("Enter");
  const note = page.getByRole("complementary", {
    name: /Micho's note|米粥补充/,
  });
  const errorsFile = join(
    process.env.MICHO_LIVE_RUN_DIR!,
    "micho-model-errors.jsonl",
  );
  let closeWatcher = () => {};
  const modelFailure = new Promise<never>((_, reject) => {
    const check = () => {
      if (existsSync(errorsFile))
        reject(
          new Error(
            `Isolated Micho execution failed: ${readFileSync(errorsFile, "utf8")}`,
          ),
        );
    };
    const observer = watch(process.env.MICHO_LIVE_RUN_DIR!, (_, name) => {
      if (name === "micho-model-errors.jsonl") check();
    });
    closeWatcher = () => observer.close();
    check();
  });
  try {
    await Promise.race([
      expect(note).toBeVisible({ timeout: 120000 }),
      modelFailure,
    ]);
  } finally {
    closeWatcher();
  }
  await page.screenshot({ path: testInfo.outputPath("micho-supplement.png") });
  await testInfo.attach("live-micho-supplement", {
    path: testInfo.outputPath("micho-supplement.png"),
    contentType: "image/png",
  });
  await note.getByRole("link", { name: /Chat with Micho|和米粥聊聊/ }).click();
  await expect(page).toHaveURL(directUrl);
  const history = await conversations.searchEvents(directId, { limit: 100 });
  expect(JSON.stringify(history)).toContain(directMessage);
  expect(JSON.stringify(history)).not.toContain("一整晚睡不着");
  expect(JSON.stringify(history)).not.toContain(MICHO_EXECUTION_TAG);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(directUrl);
  await expect(page.getByText(directMessage, { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("micho-direct-chat.png") });
  await testInfo.attach("live-micho-direct-chat", {
    path: testInfo.outputPath("micho-direct-chat.png"),
    contentType: "image/png",
  });
  analytics.expectNoRequests();
});
