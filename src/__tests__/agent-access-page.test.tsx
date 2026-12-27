import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import AgentAccessSettingsPage from "@/app/settings/agent-access/page";

const mockFetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = mockFetch as unknown as typeof fetch;
  Object.assign(navigator, {
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

function mockInitialLoad(overrides: Record<string, unknown> = {}) {
  return {
    tokens: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        label: "Existing read token",
        tokenPrefix: "omt_abcd1234",
        scopes: ["net_worth:read", "accounts:read"],
        preset: "custom",
        createdAt: "2026-12-01T10:00:00Z",
        expiresAt: "2027-01-30T10:00:00Z",
        lastUsedAt: "2026-12-26T18:00:00Z",
        revokedAt: null,
      },
    ],
    events: [
      {
        id: 1,
        tokenId: "11111111-1111-4111-8111-111111111111",
        toolName: "get_net_worth",
        outcome: "allowed",
        requestId: "req-1234567890",
        createdAt: "2026-12-26T18:00:00Z",
      },
    ],
    mfaEnabled: true,
    inHousehold: true,
    mcpEnabled: true,
    mcpWritesEnabled: false,
    ...overrides,
  };
}

describe("AgentAccessSettingsPage", () => {
  it("loads status, tokens, activity, creates a token with one-time secret display, and revokes inline", async () => {
    const initial = mockInitialLoad();
    const afterCreate = mockInitialLoad({
      tokens: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          label: "Codex laptop",
          tokenPrefix: "omt_newtok99",
          scopes: ["net_worth:read", "household:read"],
          preset: "custom",
          createdAt: "2026-12-27T10:00:00Z",
          expiresAt: "2027-03-27T10:00:00Z",
          lastUsedAt: null,
          revokedAt: null,
        },
        ...initial.tokens,
      ],
    });
    const afterRevoke = mockInitialLoad({
      tokens: [
        {
          ...afterCreate.tokens[0],
          revokedAt: "2026-12-27T11:00:00Z",
        },
        ...initial.tokens,
      ],
    });

    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => initial })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          token: "omt_newtok99_secret_value_for_one_time_display",
          record: afterCreate.tokens[0],
        }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => afterCreate })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => afterRevoke });

    render(<AgentAccessSettingsPage />);

    await waitFor(() => {
      expect(screen.getByText("Existing read token")).toBeInTheDocument();
    });
    expect(screen.getByText("get_net_worth")).toBeInTheDocument();
    expect(screen.getByLabelText("Authenticator code")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Label"), {
      target: { value: "Codex laptop" },
    });
    fireEvent.change(screen.getByLabelText("Expires in"), {
      target: { value: "90" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    fireEvent.click(screen.getByLabelText("Household: Read"));
    fireEvent.change(screen.getByLabelText("Confirm password"), {
      target: { value: "synthetic-pass" },
    });
    fireEvent.change(screen.getByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await waitFor(() => {
      expect(screen.getByTestId("one-time-token")).toHaveTextContent(
        "omt_newtok99_secret_value_for_one_time_display"
      );
    });
    expect(screen.getAllByText(/OTTERMINT_MCP_TOKEN/).length).toBeGreaterThan(0);

    // Dismiss clears the secret from the DOM
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByTestId("one-time-token")).not.toBeInTheDocument();

    // Inline confirmation revoke
    fireEvent.click(screen.getByRole("button", { name: "Revoke Codex laptop" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm revoke Codex laptop" })
    );

    await waitFor(() => {
      expect(screen.getByText("revoked")).toBeInTheDocument();
    });
  });
});
