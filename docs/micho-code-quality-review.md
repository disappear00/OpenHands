# 米粥与本地化扩展代码质量审查

## 审查范围

- 审查目标：当前分支 `custom-ui` 的 `HEAD`（`b135cf62f7`）。
- 上游基线：`upstream/main`（审查时为 `73d5cea9f3`）。由于分支基于较早的共同提交，代码差异以共同祖先 `1e2037a643` 为边界，避免把上游后来新增的代码误判为本分支改动。
- 重点范围：`packages/agent-memory`、Memory HTTP/typed-client 接入、米粥设置/Profile/会话绑定/未读状态、主动关怀展示、启动器和桌面运行时接入。
- 其他大范围差异：本分支还包含米粥品牌、本地化后端、ACP/桌面和 Cloud 移除等产品策略变更。这些不是同一功能的简单重构，应在发布前按产品兼容矩阵单独验收。

## 结论

当前代码已经形成较清晰的模块边界：Memory 负责持久化与策略，Agent Profile 负责固定人设，Canvas 负责设置和展示；Agent Server 调用也通过已发布 typed client。针对本次审查发现的低风险可读性和测试契约问题已完成整理，未改变产品逻辑。

仍不建议把“主动关怀已完整可发布”作为审查结论。以下运行时边界需要在补齐契约或真实环境验证后再关闭：

1. 来源/会话授权仍主要依赖启动器预配置，设置页没有完整的显式选择与撤销流程。
2. `sendEvent` 成功与本地状态落库之间仍缺少下游 ACK/幂等协议；进程在两步之间退出可能导致重复派发。
3. 米粥 Profile 的发现和读取仍以可变名称 `micho` 为入口，稳定 Profile ID 的迁移和重命名路径需要补齐。

这些属于行为、隐私或跨进程可靠性风险，不应通过表面重构掩盖。

## 已完成的代码整理

### 1. 集中 Memory 客户端常量

`MEMORY_ADMIN_TOKEN_KEY` 和 `MEMORY_INSTANCE_ID` 现在由
`src/api/memory-service/memory-service.api.ts` 统一拥有，相关 hook 不再重复写
`"openhands-memory-admin-token"` 和 `"local"`。这样可避免 token key、查询实例名在不同 hook 漂移，且没有改变存储格式或查询 key。

### 2. 补齐协议探测测试夹具

Memory typed client 首次请求会先访问 `/healthz` 验证协议版本。未读红点和侧栏测试原先只 mock 业务 endpoint，导致请求在协议探测阶段失败，测试实际没有覆盖红点逻辑。已在以下两个夹具中补充 `/healthz`：

- `__tests__/hooks/use-micho-unread.test.tsx`
- `__tests__/components/features/sidebar/sidebar.test.tsx`

这属于测试契约修正，不改变生产代码行为。

### 3. 本地化、ACP、启动器和 Electron 复核

- ACP 本地发现/安装使用 typed `BashClient`，固定 provider allow-list，不接受任意 renderer 命令；命令 tokenizer 对 Windows 路径、引号和 URL 查询参数有专门测试。
- Memory launcher 强制 loopback、绝对 entry path、状态目录归属和来源时区显式传递；Electron 开发/打包模式分别选择系统/内置 Node，并通过 `OH_CANVAS_NODE_EXECUTABLE` 避免把 Electron 可执行文件误当 Node。
- Electron URL 策略、bundled runtime 路径、Node/uv 下载器和 Memory launcher 的聚焦回归通过。本轮额外移除了 `electron/main.mjs` 中未使用的 `safeStorage` 导入，并为 best-effort catch/ANSI 清理补充 lint 可读性说明。
- 后端 registry 的 fallback 注释曾因本地化裁剪出现残句，已补成完整说明；未改变 fallback 行为。
- 本地化裁剪删除的 active-store 测试已用 `active-store-local.test.ts` 精简恢复，只覆盖 `NO_BACKEND`、健康 local fallback 和选中 backend 删除后的 fallback，不重新引入 Cloud 产品矩阵。
- backend URL selection helper 已补充 query/hash 保留和未知 backend 拒绝测试；本地 backend 表单去掉了无意义的 `void host` 类型推断，并将 host placeholder 改为 `http://localhost:18000`，与当前本地产品语义一致。
- Ingress、static server、runtime-services、dev-safe 和进程清理聚焦测试通过；本轮只发现 `runtime-services-info.mjs` 一处 Prettier 排版差异，已修复，未改变 JSON 契约。
- 静态构建保持 key-free build，并只在运行时注入 Memory endpoint；路由/root/settings 聚焦测试通过，未发现本地化路由悬挂或应用 shell 状态回归。
- 品牌化、主题、应用标题、root 和设置导航聚焦测试通过；保留翻译目录中的 Cloud/OpenHands 文案作为兼容资源不等同于仍存在 Cloud 路由。
- Cloud 移除后发现并清理了一个无调用的 `LOCKED_CLOUD_SETTINGS_NAV_PATH` 及残缺注释；Cloud integrations URL/native panel 仍被少数通用组件引用，但 native provider registry 当前为空。URL 仍作为 OpenHands Cloud responder 的外部入口保留，并已覆盖 host/组织参数测试；是否保留 native panel 和 built-in integration 入口仍需产品确认。
- Automation service 测试中残留的 deleted Cloud proxy mock 已移除；本地 automation API 回归仍为 **38 passed**。
- 历史 shared-conversation mock endpoint 和其专用 fixture 已移除；root/sidebar/settings 回归仍通过，删除没有影响当前普通会话 mock 流程。
- Cloud-only backend health labels/constants and the unreachable backend-kind selector were removed after the local-only conversion; local health behavior remains unchanged. Responder deployment's explicit OpenHands Cloud target is retained as an external product option, not a Canvas Cloud backend.
- Workspace-mode labels no longer carry the hardcoded `false ? cloud : local` branch or unused `backendKind` prop; the local-only selector and its consumers now use one direct local label path.
- Removed additional local-only dead branches in Bash event search, backend status labels, running-version labels, and responder comments; Bash/settings regressions remain covered by focused tests.
- Removed the unreachable self-hosted secret/provider-notice branch from the automation launcher and its orphaned modal; it was guarded by the hardcoded `isSelfHostedCloud = false` path and had no current caller.
- Removed the now-unused `getTemplateGitProviderIds` helper that only supported that deleted branch; the shared template integration/logo helpers remain in use by catalog and filter components.
- Applied repository Prettier formatting to the Agent Memory companion's 22 source modules, declarations, package manifest, and related tests/fixtures. This is formatting-only: it expands compressed one-line ESM statements into the surrounding project style without changing behavior.

## 重点发现与指导

| 优先级 | 位置                                                                                                   | 风险                                                                                                                                                        | 建议                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1     | `packages/agent-memory/src/emotional/dispatcher.mjs`                                                   | `sendEvent` 返回成功后才写入 `dispatched`。若发送成功但进程在状态更新前退出，租约过期后可再次发送；当前 catch 也无法区分“未发送”和“结果未知”。              | 在 Automation/Agent Server 支持后增加稳定的 dispatch attempt/idempotency key 和结果查询；不支持时将该状态标为 `result_unknown`，不要承诺严格一次投递。           |
| P1     | `packages/agent-memory/src/main.mjs`、`buildCollectorSource`                                           | 默认 `approvedSessions: { mode: "all" }`，而 Canvas 没有完整的来源/会话授权选择 UI。仅有“分析/联系”开关不能替代记录授权和分析授权。                         | 让来源、会话和消息范围由唯一的授权 owner 管理；没有显式授权时 fail closed，并在 collector、分析和派发前都重新校验。                                              |
| P1     | `src/utils/micho-profile.ts`、`src/hooks/query/use-micho-profile.ts`                                   | 通过可变显示名称查找 Profile。用户重命名或出现同名 Profile 后，可能找不到原 Profile 或绑定到错误 Profile。                                                  | 将稳定 Profile ID 持久化到 Memory binding/配置中；列表查询按 ID 优先，名称只用于首次创建和展示，并增加重命名、删除、重绑迁移测试。                               |
| P2     | `packages/agent-memory/src/main.mjs`                                                                   | worker 调度循环用空 `catch` 吞掉异常。虽然租约会使任务可重试，但运维无法知道分析或派发为何失败。                                                            | 记录不含正文的结构化错误代码、worker 名称和 intent/change ID；禁止把引用正文、token 或完整异常 message 写入日志。                                                |
| P2     | `src/stores/micho-read-store.ts`                                                                       | 每个会话的已读 intent ID 只增不减，长期运行后 localStorage 会持续增长。                                                                                     | 在不改变“按会话确认已读”语义的前提下，按服务端仍存在的 dispatched intent 集合安全清理失效 ID，并覆盖重启/清理测试。                                              |
| P2     | `src/components/features/mcp-page/native-integration-panel.tsx`、`src/utils/cloud-integrations-url.ts` | Native provider registry 当前为空，通用 integrations 跳转因此没有当前本地流程调用者；误删会同时破坏未来 native provider 或 OpenHands Cloud responder 入口。 | 产品确认 integrations 归属后，选择删除 native UI、改成本地设置页，或恢复跨仓库 provider/config 契约；在此之前保留 URL helper，并避免重新引入 Cloud backend API。 |

## 风格与架构检查清单

- UI 可见文案通过 `I18nKey` 和 `t()`；新增米粥设置文案已加入完整语言覆盖。
- Agent Server 调用使用 `@openhands/typescript-client`；未新增 Canvas 私有 REST 合同或 raw fetch 绕过层。
- Memory 是情绪观察、关怀意图和绑定的唯一持久化 owner；Profile 人设不写入 localStorage 或 Memory 设置。
- React 查询 key、Memory 实例和授权 token 使用集中常量；后续新增 hook 不应重新声明这些字面量。
- 关怀内部 envelope 仍由 `createMichoCarePrompt` / `isMichoCarePrompt` 统一生成和识别；旧版本兼容逻辑不得在 UI 中复制。
- 共享会话布局只通过 presentation context 改变米粥气泡和头像，不应为米粥复制一套标题栏、工具栏或会话服务。
- 继续遵守 `packages/agent-memory/AGENTS.md`：不在 Memory companion 中扩展 Agent Server 合同，不由 MCP/bridge 静默启动 Memory，不把私人正文写入日志或错误。

## 验证记录

审查期间已执行：

- `npm --workspace packages/agent-memory test`：**142 passed, 0 failed**。
- 米粥/Memory/未读/侧栏/API 相关 Vitest：修复夹具后 **10 files, 99 passed, 0 failed**。
- `npm run typecheck`：通过。
- 相关文件 ESLint：通过。
- 相关文件 Prettier 检查：通过。
- `npm run build:app`：通过。
- `npm run build:lib`：通过（仅有依赖包的 `use client` directive 警告）。
- ACP/启动器/Electron/backend registry 聚焦 Vitest：**7 files, 128 passed, 0 failed**。
- backend registry URL/fallback 新增回归：**2 files, 5 passed, 0 failed**。
- Docker/Ingress/static/runtime 聚焦测试：**5 files, 188 passed, 1 skipped**。
- 路由、root、settings/backend registry 聚焦测试：**5 files, 38 passed**。
- 品牌化、主题、标题和设置导航聚焦测试：**8 files, 71 passed**。
- Automation service Cloud-mock cleanup 回归：**38 passed, 0 failed**。
- 本地 backend form/fallback 回归：**3 passed, 0 failed**，覆盖新增、连接失败、编辑 API key 和 store fallback。
- Workspace mode selector cleanup：**2 files, 5 passed**；`npm run typecheck` 通过。
- Bash/settings/theme cleanup regression：**2 files, 29 passed**。
- Cloud integrations URL/responder regression：**2 files, 5 passed**；覆盖组织参数编码、host 尾斜杠规范化和 OpenHands Cloud responder URL。
- Automation launcher dead-branch cleanup：相关文件 ESLint/Prettier、`npm run typecheck` 和上述 responder/URL 回归通过。
- Agent Memory formatting regression：`npm --workspace packages/agent-memory test` **142 passed, 0 failed**；Prettier check for source/tests/manifest passed，`git diff --check` passed。
- root/sidebar/mock conversation cleanup 聚焦测试：**3 files, 83 passed**。
- `git diff --check`：通过。

补充结果：

- `npm test`：未通过且未能正常收尾。日志显示大量脚本/Docker/Electron 用例失败，包括 Docker entrypoint、Docker secret/log-level、Electron builder；Electron builder 用例长时间运行后清理了本次测试进程树。因此不能把全量测试标记为绿，也不能仅凭相关 99 项通过推断整个仓库无回归。
- `npm run lint`：未通过，报告约 47,772 个问题，主要是仓库现有文件的 CRLF/Prettier 检查和未使用变量；本次改动文件已单独通过 ESLint/Prettier。应在单独的跨平台格式清理中处理全量 lint，不在本功能审查中批量改行尾。

失败归因补充：

- Docker session-key/browser-tools 测试在 Windows Bash 中读取到 `unset`/空参数；KV secret 测试出现 `stat %Lp` 不兼容和 Windows 绝对路径 `d:` 的 ESM URL 错误；log-level 测试的 Bash 片段被 Windows shell 解析为命令。它们属于当前 Windows POSIX-shell/路径兼容层，不能直接归因于 Docker 生产脚本。
- Docker liveness 测试返回 Bash status `2`，并在 SIGTERM/进程组清理用例超时，符合 Windows 下 POSIX signal/process-group 语义不完整的环境限制；应在 Linux CI 或 Docker runner 上复核。
- Electron builder 全文件此前唯一失败是测试中残留的旧品牌常量 `OpenHands Agent Canvas`，已改为当前产品名 `Micho`；该断言聚焦重跑为 **1 passed, 8 skipped**。

仍尚需真实 Agent Canvas + 本地 Agent Server/LLM 的 UI 证据，以及 Automation `continue_conversation` 的 ACK/重复触发验证。此前计划记录的 Windows live runner 符号链接权限问题仍然有效；在这些证据补齐前，不应把 mock/typed-client 测试当作生产链路证明。

## 后续实施顺序

1. 先完成来源/会话显式授权和撤销，再开放默认的主动分析范围。
2. 为派发协议补充幂等键、ACK、超时和结果不确定状态，再扩大后台 worker 的使用范围。
3. 固化 Profile ID 与重命名/删除迁移，再完善米粥会话重绑。
4. 加入结构化 worker 错误日志和已读状态清理，并补充长期运行测试。
5. 最后执行真实 UI、重启恢复、隐藏窗口、后端切换和发布包验证。
