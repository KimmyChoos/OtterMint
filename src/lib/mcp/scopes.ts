export const ALL_AGENT_SCOPES = [
  "net_worth:read",
  "accounts:read",
  "manual_accounts:read",
  "manual_accounts:write",
  "manual_accounts:delete",
  "transactions:read",
  "transactions:categorize",
  "transactions:reset_category",
  "categories:read",
  "categories:write",
  "categories:delete",
  "cashflow:read",
  "cashflow_details:read",
  "recurring:read",
  "investments:read",
  "fire:read",
  "fire:write",
  "plaid:refresh",
  "household:read",
] as const;

export type AgentScope = (typeof ALL_AGENT_SCOPES)[number];

const SCOPE_SET: ReadonlySet<string> = new Set(ALL_AGENT_SCOPES);
const SCOPE_ORDER = new Map<AgentScope, number>(
  ALL_AGENT_SCOPES.map((scope, index) => [scope, index])
);

export const WRITE_AGENT_SCOPES: readonly AgentScope[] = [
  "manual_accounts:write",
  "manual_accounts:delete",
  "transactions:categorize",
  "transactions:reset_category",
  "categories:write",
  "categories:delete",
  "fire:write",
  "plaid:refresh",
];

const WRITE_SCOPE_SET: ReadonlySet<AgentScope> = new Set(WRITE_AGENT_SCOPES);

export type AgentPreset = "read_only" | "write" | "full_access";
export type AgentPresetOrCustom = AgentPreset | "custom";

export const READ_ONLY_SCOPES: readonly AgentScope[] = [
  "net_worth:read",
  "accounts:read",
  "manual_accounts:read",
  "transactions:read",
  "categories:read",
  "cashflow:read",
  "cashflow_details:read",
  "recurring:read",
  "investments:read",
  "fire:read",
];

export const WRITE_PRESET_SCOPES: readonly AgentScope[] = [
  ...READ_ONLY_SCOPES,
  "manual_accounts:write",
  "transactions:categorize",
  "categories:write",
  "fire:write",
];

export const FULL_ACCESS_SCOPES: readonly AgentScope[] = [...ALL_AGENT_SCOPES];

export const AGENT_PRESETS: Record<
  AgentPreset,
  {
    id: AgentPreset;
    label: string;
    description: string;
    scopes: readonly AgentScope[];
  }
> = {
  read_only: {
    id: "read_only",
    label: "Read only",
    description: "All personal financial reads across net worth, accounts, transactions, categories, cash flow, recurring, investments, and FIRE.",
    scopes: READ_ONLY_SCOPES,
  },
  write: {
    id: "write",
    label: "Write",
    description: "Personal reads plus routine writes: create/update manual accounts, categorize posted transactions, manage memories via categorization, and save FIRE plans.",
    scopes: WRITE_PRESET_SCOPES,
  },
  full_access: {
    id: "full_access",
    label: "Full access",
    description: "All personal financial operations including deletes, category resets, Plaid refresh, and household reads (membership rechecked on every call).",
    scopes: FULL_ACCESS_SCOPES,
  },
};

export interface ScopeOptionDefinition {
  scope: AgentScope;
  label: string;
  description: string;
  isWrite: boolean;
  isDestructive?: boolean;
  requires?: readonly AgentScope[];
}

export interface DomainDefinition {
  id: string;
  label: string;
  description: string;
  scopes: readonly ScopeOptionDefinition[];
}

export const DOMAIN_DEFINITIONS: readonly DomainDefinition[] = [
  {
    id: "net_worth",
    label: "Net worth",
    description: "Current totals, historical snapshots, adjustments, coverage changes, and trends.",
    scopes: [
      {
        scope: "net_worth:read",
        label: "Read",
        description: "View personal net worth totals and history.",
        isWrite: false,
      },
    ],
  },
  {
    id: "accounts",
    label: "Linked accounts",
    description: "Institutions, account types, balances, credit limits, sanitized refresh status, and balance history.",
    scopes: [
      {
        scope: "accounts:read",
        label: "Read",
        description: "List linked accounts and balance history without masks or raw Plaid IDs.",
        isWrite: false,
      },
    ],
  },
  {
    id: "manual_accounts",
    label: "Manual accounts",
    description: "Assets, liabilities, balances, and notes managed inside OtterMint.",
    scopes: [
      {
        scope: "manual_accounts:read",
        label: "Read",
        description: "List manual assets and liabilities.",
        isWrite: false,
      },
      {
        scope: "manual_accounts:write",
        label: "Write",
        description: "Create and update manual accounts.",
        isWrite: true,
      },
      {
        scope: "manual_accounts:delete",
        label: "Delete",
        description: "Delete manual accounts (destructive).",
        isWrite: true,
        isDestructive: true,
      },
    ],
  },
  {
    id: "transactions",
    label: "Transactions",
    description: "Search transactions, inspect pending status and effective categories, find similar transactions.",
    scopes: [
      {
        scope: "transactions:read",
        label: "Read",
        description: "Search transactions and inspect similar transactions.",
        isWrite: false,
      },
      {
        scope: "transactions:categorize",
        label: "Categorize",
        description: "Set categories on posted transactions (bulk similar requires Categories write).",
        isWrite: true,
      },
      {
        scope: "transactions:reset_category",
        label: "Reset category",
        description: "Clear per-transaction category overrides (destructive).",
        isWrite: true,
        isDestructive: true,
      },
    ],
  },
  {
    id: "categories",
    label: "Categories & memories",
    description: "Available categories, remembered merchant rules, match counts, and uncategorized queue.",
    scopes: [
      {
        scope: "categories:read",
        label: "Read",
        description: "List categories, memories, and uncategorized transactions.",
        isWrite: false,
      },
      {
        scope: "categories:write",
        label: "Write",
        description: "Create or update remembered merchant category rules.",
        isWrite: true,
      },
      {
        scope: "categories:delete",
        label: "Delete",
        description: "Delete remembered merchant category rules (destructive).",
        isWrite: true,
        isDestructive: true,
      },
    ],
  },
  {
    id: "cashflow",
    label: "Cash flow & trends",
    description: "Monthly income, spending, savings, category totals, and comparison periods (no line items).",
    scopes: [
      {
        scope: "cashflow:read",
        label: "Read",
        description: "View monthly cash-flow summaries and trends.",
        isWrite: false,
      },
    ],
  },
  {
    id: "cashflow_details",
    label: "Cash-flow details",
    description: "Individual income, spending, and savings line items behind cash-flow totals.",
    scopes: [
      {
        scope: "cashflow_details:read",
        label: "Read",
        description: "List individual cash-flow items (requires Transactions read).",
        isWrite: false,
        requires: ["transactions:read"],
      },
    ],
  },
  {
    id: "recurring",
    label: "Recurring charges",
    description: "Merchant, cadence, amounts, upcoming dates, price changes, and recurring totals.",
    scopes: [
      {
        scope: "recurring:read",
        label: "Read",
        description: "View detected recurring charges and totals.",
        isWrite: false,
      },
    ],
  },
  {
    id: "investments",
    label: "Investments",
    description: "Portfolio value, performance, gains, holdings, allocation, history, and brokerage activity.",
    scopes: [
      {
        scope: "investments:read",
        label: "Read",
        description: "View portfolio, holdings, history, and investment activity.",
        isWrite: false,
      },
    ],
  },
  {
    id: "fire",
    label: "FIRE plan",
    description: "Saved retirement assumptions, typed accounts, account selections, and live projections.",
    scopes: [
      {
        scope: "fire:read",
        label: "Read",
        description: "Read saved plan (live projection also requires linked accounts, manual accounts, and cash-flow read).",
        isWrite: false,
      },
      {
        scope: "fire:write",
        label: "Write",
        description: "Save validated FIRE plan updates with stale-update protection.",
        isWrite: true,
      },
    ],
  },
  {
    id: "plaid",
    label: "Plaid refresh",
    description: "Trigger account/transaction/investment refreshes respecting the 6/hr budget and 2-hr freshness window.",
    scopes: [
      {
        scope: "plaid:refresh",
        label: "Refresh",
        description: "Refresh stale linked institutions via Plaid.",
        isWrite: true,
      },
    ],
  },
  {
    id: "household",
    label: "Household",
    description: "Group summary, member display names and roles (no emails), household balances, and household net worth.",
    scopes: [
      {
        scope: "household:read",
        label: "Read",
        description: "Read household summary, accounts, and net worth (active membership rechecked per call).",
        isWrite: false,
      },
    ],
  },
];

export const ALWAYS_EXCLUDED_SUMMARY: readonly string[] = [
  "Login, registration, logout",
  "Profile and password changes",
  "MFA setup, disablement, and recovery codes",
  "Account deletion",
  "Agent-token administration",
  "Share-link management",
  "Group invitations, creation, disbanding, and member removal",
  "Plaid linking, reauthentication, token exchange, and webhooks",
  "Health administration",
  "Money transfers and trading",
  "Direct edits to imported records",
  "Arbitrary SQL or HTTP requests",
];

export function isAgentScope(value: unknown): value is AgentScope {
  return typeof value === "string" && SCOPE_SET.has(value);
}

export function isWriteScope(scope: AgentScope): boolean {
  return WRITE_SCOPE_SET.has(scope);
}

export function isAgentPreset(value: unknown): value is AgentPreset {
  return value === "read_only" || value === "write" || value === "full_access";
}

export function canonicalizeScopes(scopes: Iterable<AgentScope>): AgentScope[] {
  const unique = new Set<AgentScope>();
  for (const scope of scopes) {
    unique.add(scope);
  }
  return [...unique].sort(
    (a, b) => (SCOPE_ORDER.get(a) ?? 999) - (SCOPE_ORDER.get(b) ?? 999)
  );
}

/**
 * Expands a preset into a fresh, explicit, canonically ordered scope list at
 * token creation time so old tokens never silently inherit future capabilities.
 */
export function expandPresetScopes(preset: AgentPreset): AgentScope[] {
  return canonicalizeScopes(AGENT_PRESETS[preset].scopes);
}

export type ScopeValidationResult =
  | { success: true; scopes: AgentScope[] }
  | { success: false; error: string };

export function validateCustomScopes(input: unknown): ScopeValidationResult {
  if (!Array.isArray(input)) {
    return { success: false, error: "scopes must be an array" };
  }
  if (input.length === 0) {
    return { success: false, error: "Select at least one permission scope" };
  }
  const collected: AgentScope[] = [];
  for (const item of input) {
    if (!isAgentScope(item)) {
      return {
        success: false,
        error: `Unknown scope: ${String(item)}`,
      };
    }
    collected.push(item);
  }
  const scopes = canonicalizeScopes(collected);
  if (
    scopes.includes("cashflow_details:read") &&
    !scopes.includes("transactions:read")
  ) {
    return {
      success: false,
      error: "cashflow_details:read requires transactions:read",
    };
  }
  return { success: true, scopes };
}

export function hasAllScopes(
  granted: readonly string[],
  required: readonly AgentScope[]
): boolean {
  if (required.length === 0) return true;
  const set = new Set(granted);
  return required.every((scope) => set.has(scope));
}

export function inferPresetFromScopes(
  scopes: readonly string[]
): AgentPresetOrCustom {
  const canonical = canonicalizeScopes(scopes.filter(isAgentScope));
  for (const preset of ["read_only", "write", "full_access"] as const) {
    const target = expandPresetScopes(preset);
    if (
      canonical.length === target.length &&
      canonical.every((scope, index) => scope === target[index])
    ) {
      return preset;
    }
  }
  return "custom";
}
