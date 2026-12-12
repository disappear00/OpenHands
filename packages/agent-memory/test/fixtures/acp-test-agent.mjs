import { agent, methods } from "@agentclientprotocol/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/** Artificial, unbranded ACP peer. It uses only standard stdio MCP configuration. */
export function createAcpTestAgent(identity) {
  const sessions = new Map();
  const records = [];
  const peer = agent({ name: identity })
    .onRequest(methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentInfo: { name: identity, version: "1.0.0" },
      agentCapabilities: { loadSession: false, mcpCapabilities: {} },
      authMethods: [],
    }))
    .onRequest(methods.agent.session.new, async ({ params }) => {
      const config = params.mcpServers.find(
        (entry) => entry.name === "agent-memory",
      );
      const mcp = new Client({ name: identity, version: "1.0.0" });
      await mcp.connect(
        new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: Object.fromEntries(
            config.env.map(({ name, value }) => [name, value]),
          ),
          stderr: "pipe",
        }),
      );
      const sessionId = `artificial-${sessions.size}`;
      sessions.set(sessionId, mcp);
      records.push({
        sessionId,
        tools: (await mcp.listTools()).tools.map((tool) => tool.name),
      });
      return { sessionId };
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
      const mcp = sessions.get(params.sessionId);
      const result = await mcp.callTool({
        name: "memory_search_conversations",
        arguments: {
          query: params.prompt.find((item) => item.type === "text")?.text ?? "",
          sort: "recent",
        },
      });
      records.find((record) => record.sessionId === params.sessionId).result =
        result;
      return { stopReason: "end_turn" };
    });
  return {
    peer,
    records,
    close: async () => {
      for (const session of sessions.values()) await session.close();
    },
  };
}
