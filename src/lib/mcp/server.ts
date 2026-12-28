import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticatedAgent } from "@/lib/mcp/auth";
import { recordAgentTokenEvent } from "@/lib/mcp/activity";
import { ALWAYS_EXCLUDED_SUMMARY } from "@/lib/mcp/scopes";
import { getVisibleTools, isToolAuthorized } from "@/lib/mcp/registry";
import { withUser } from "@/lib/db/with-user";
import { getAgentHouseholdSummary } from "@/lib/services/household";
import { logServerError } from "@/lib/logging";

export function createMcpServerForToken(
  auth: AuthenticatedAgent,
  options: { writesEnabled: boolean; requestId: string }
): McpServer {
  const server = new McpServer(
    {
      name: "ottermint",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
      },
    }
  );

  const visibleTools = getVisibleTools(auth, {
    writesEnabled: options.writesEnabled,
  });

  // Expose ottermint://access summarizing token metadata and effective grants.
  server.registerResource(
    "access",
    "ottermint://access",
    {
      title: "OtterMint Agent Access Summary",
      description:
        "Current token label, prefix, expiry, granted scopes, write flag state, active household status, visible tools, and always-excluded capabilities.",
      mimeType: "application/json",
    },
    async () => {
      const canReadHousehold = auth.scopes.includes("household:read");
      let inHousehold: boolean | null = null;
      if (canReadHousehold) {
        const summary = await withUser(auth.userId, (tx) =>
          getAgentHouseholdSummary(tx, auth.userId)
        );
        inHousehold = summary.inHousehold;
      }

      const payload = {
        token: {
          id: auth.tokenId,
          oauthClientId: auth.oauthClientId ?? null,
          label: auth.label,
          prefix: auth.tokenPrefix,
          expiresAt: auth.expiresAt,
        },
        scopes: auth.scopes,
        writesEnabled: options.writesEnabled,
        inHousehold,
        visibleTools: visibleTools.map((tool) => tool.name),
        alwaysExcluded: ALWAYS_EXCLUDED_SUMMARY,
      };

      await recordAgentTokenEvent(auth.userId, {
        tokenId: auth.tokenId,
        oauthClientId: auth.oauthClientId,
        toolName: "resource:ottermint://access",
        outcome: "allowed",
        requestId: options.requestId,
      });

      return {
        contents: [
          {
            uri: "ottermint://access",
            mimeType: "application/json",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }
  );

  for (const tool of visibleTools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      async (args) => {
        const authCheck = isToolAuthorized(tool, auth, {
          writesEnabled: options.writesEnabled,
          args: (args ?? {}) as Record<string, unknown>,
        });
        if (!authCheck.allowed) {
          await recordAgentTokenEvent(auth.userId, {
            tokenId: auth.tokenId,
            oauthClientId: auth.oauthClientId,
            toolName: tool.name,
            outcome: "denied",
            requestId: options.requestId,
          });
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: authCheck.reason }),
              },
            ],
          };
        }

        try {
          const result = await tool.handler(args, {
            auth,
            requestId: options.requestId,
            writesEnabled: options.writesEnabled,
          });
          await recordAgentTokenEvent(auth.userId, {
            tokenId: auth.tokenId,
            oauthClientId: auth.oauthClientId,
            toolName: tool.name,
            outcome: result.denied
              ? "denied"
              : result.ok
                ? "allowed"
                : "error",
            requestId: options.requestId,
          });
          return {
            isError: !result.ok,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(result.payload),
              },
            ],
          };
        } catch (error) {
          logServerError(`MCP tool ${tool.name} failed`, error);
          await recordAgentTokenEvent(auth.userId, {
            tokenId: auth.tokenId,
            oauthClientId: auth.oauthClientId,
            toolName: tool.name,
            outcome: "error",
            requestId: options.requestId,
          });
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "Tool execution failed" }),
              },
            ],
          };
        }
      }
    );
  }

  return server;
}
