import { describe, expect, it } from "vitest";
import {
  ALL_AGENT_SCOPES,
  expandPresetScopes,
  hasAllScopes,
  inferPresetFromScopes,
  validateCustomScopes,
} from "@/lib/mcp/scopes";

describe("MCP scopes and presets", () => {
  it("expands presets into explicit, deduplicated, canonical arrays", () => {
    const readOnly = expandPresetScopes("read_only");
    const write = expandPresetScopes("write");
    const full = expandPresetScopes("full_access");

    expect(readOnly).toHaveLength(10);
    expect(readOnly).not.toContain("household:read");
    expect(readOnly).not.toContain("plaid:refresh");

    expect(write).toHaveLength(14);
    expect(write).toContain("manual_accounts:write");
    expect(write).toContain("transactions:categorize");
    expect(write).toContain("categories:write");
    expect(write).toContain("fire:write");
    expect(write).not.toContain("manual_accounts:delete");
    expect(write).not.toContain("transactions:reset_category");
    expect(write).not.toContain("categories:delete");
    expect(write).not.toContain("plaid:refresh");
    expect(write).not.toContain("household:read");

    expect(full).toHaveLength(ALL_AGENT_SCOPES.length);
    expect(full).toContain("household:read");
    expect(full).toContain("plaid:refresh");
    expect(full).toContain("manual_accounts:delete");
    expect(full).toContain("transactions:reset_category");
    expect(full).toContain("categories:delete");
  });

  it("returns fresh arrays so mutating a preset expansion does not affect future tokens", () => {
    const first = expandPresetScopes("read_only");
    first.push("household:read");
    const second = expandPresetScopes("read_only");
    expect(second).not.toContain("household:read");
  });

  it("validates custom scopes and enforces cashflow_details:read -> transactions:read", () => {
    expect(validateCustomScopes([])).toEqual({
      success: false,
      error: "Select at least one permission scope",
    });
    expect(validateCustomScopes(["not_a_scope"])).toEqual({
      success: false,
      error: "Unknown scope: not_a_scope",
    });
    expect(validateCustomScopes(["cashflow_details:read"])).toEqual({
      success: false,
      error: "cashflow_details:read requires transactions:read",
    });
    expect(
      validateCustomScopes(["household:read", "cashflow_details:read", "transactions:read", "household:read"])
    ).toEqual({
      success: true,
      scopes: ["transactions:read", "cashflow_details:read", "household:read"],
    });
  });

  it("infers presets accurately and checks required scopes", () => {
    expect(inferPresetFromScopes(expandPresetScopes("read_only"))).toBe("read_only");
    expect(inferPresetFromScopes(expandPresetScopes("write"))).toBe("write");
    expect(inferPresetFromScopes(expandPresetScopes("full_access"))).toBe("full_access");
    expect(inferPresetFromScopes(["net_worth:read", "household:read"])).toBe("custom");
    expect(hasAllScopes(["transactions:read"], ["transactions:read", "cashflow_details:read"])).toBe(false);
    expect(hasAllScopes(["transactions:read", "cashflow_details:read"], ["transactions:read", "cashflow_details:read"])).toBe(true);
  });
});
