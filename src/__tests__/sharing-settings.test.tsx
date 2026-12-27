import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SharingSettingsPage from "@/app/settings/sharing/page";
import { validateBoundedInteger } from "@/lib/validate-request";

vi.mock("@/components/settings/SettingsLayout", () => ({
  SettingsLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

type StubResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function stubFetch(
  create: StubResponse | ((callIndex: number) => Promise<StubResponse>),
  getLinks: () => unknown[] = () => []
) {
  let postCount = 0;
  const fn = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const idx = postCount++;
      return typeof create === "function" ? create(idx) : create;
    }
    return { ok: true, status: 200, json: async () => ({ shareLinks: getLinks() }) };
  });
  vi.stubGlobal("fetch", fn);
  return () =>
    fn.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Sharing settings", () => {
  it("sends the default 30-day expiry accepted by the server", async () => {
    const posted = stubFetch({ ok: true, status: 201, json: async () => ({}) });
    render(<SharingSettingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Create link" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toEqual({
      label: null,
      includeNetWorth: true,
      includeBalances: false,
      includeTransactions: false,
      expiresInDays: 30,
    });
  });

  it("offers only expiries the server accepts including 1 year, sends the chosen one, resets the form, and shows the new link", async () => {
    let links: unknown[] = [];
    const posted = stubFetch(async () => {
      links = [
        {
          id: "link-1",
          token: "sample-token",
          label: "For accountant",
          includeNetWorth: true,
          includeBalances: true,
          includeTransactions: false,
          expiresAt: "2027-12-26T12:00:00.000Z",
          createdAt: "2026-12-26T12:00:00.000Z",
        },
      ];
      return { ok: true, status: 201, json: async () => ({ shareLink: links[0] }) };
    }, () => links);

    render(<SharingSettingsPage />);
    const expiry = await screen.findByLabelText<HTMLSelectElement>("Expires after");
    const optionValues = Array.from(expiry.options).map((option) => option.value);
    for (const option of expiry.options) {
      expect(validateBoundedInteger(Number(option.value), "expiresInDays", 1, 365).success).toBe(true);
    }
    expect(optionValues).toContain("365");
    expect(Array.from(expiry.options).find((o) => o.value === "365")?.text).toBe("1 year");

    const labelInput = screen.getByLabelText<HTMLInputElement>("Label (optional)");
    fireEvent.change(labelInput, { target: { value: "For accountant" } });
    fireEvent.click(screen.getByLabelText("Account balances"));
    fireEvent.change(expiry, { target: { value: "365" } });
    fireEvent.click(screen.getByRole("button", { name: "Create link" }));

    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toEqual({
      label: "For accountant",
      includeNetWorth: true,
      includeBalances: true,
      includeTransactions: false,
      expiresInDays: 365,
    });

    expect(await screen.findByText("For accountant")).toBeInTheDocument();
    expect(labelInput.value).toBe("");
    expect(expiry.value).toBe("30");
  });

  it("shows an alert and preserves form inputs when the server rejects creating a link", async () => {
    stubFetch({ ok: false, status: 400, json: async () => ({ error: "bad request" }) });
    render(<SharingSettingsPage />);

    const labelInput = await screen.findByLabelText<HTMLInputElement>("Label (optional)");
    const expiry = screen.getByLabelText<HTMLSelectElement>("Expires after");
    fireEvent.change(labelInput, { target: { value: "Advisor" } });
    fireEvent.change(expiry, { target: { value: "365" } });
    fireEvent.click(screen.getByRole("button", { name: "Create link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't create the link. Try again.");
    expect(labelInput.value).toBe("Advisor");
    expect(expiry.value).toBe("365");
  });

  it("shows an alert on network failure and clears it when retrying succeeds", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const posted = stubFetch(async (idx) => {
        if (idx === 0) throw new Error("network down");
        return { ok: true, status: 201, json: async () => ({}) };
      });
      render(<SharingSettingsPage />);

      const button = await screen.findByRole("button", { name: "Create link" });
      fireEvent.click(button);
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't create the link. Try again.");

      fireEvent.click(button);
      await waitFor(() => expect(posted()).toHaveLength(2));
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
