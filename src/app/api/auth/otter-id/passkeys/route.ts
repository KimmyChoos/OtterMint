import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { users } from "@/lib/db/schema";
import {
  deleteOtterIdPasskey,
  getOtterIdConfig,
  isOtterIdEnabled,
  listOtterIdGrants,
  listOtterIdPasskeys,
} from "@/lib/auth/otter-id";
import { logServerError } from "@/lib/logging";

export async function GET() {
  const config = getOtterIdConfig();
  if (!config || !isOtterIdEnabled()) {
    return NextResponse.json(
      { linked: false, passkeys: [], apps: [] },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
  try {
    const userId = await getUserId();
    const [user] = await withUser(userId, (tx) =>
      tx
        .select({ otterIdSub: users.otterIdSub })
        .from(users)
        .where(eq(users.id, userId))
    );
    if (!user?.otterIdSub) {
      return NextResponse.json(
        { linked: false, passkeys: [], apps: [] },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    const [passkeys, rawApps] = await Promise.all([
      listOtterIdPasskeys(user.otterIdSub),
      listOtterIdGrants(user.otterIdSub),
    ]);
    if (passkeys === null || rawApps === null) {
      return NextResponse.json(
        { error: "Unable to load passkeys and connected apps" },
        { status: 503 }
      );
    }

    const apps = rawApps
      .filter(
        (app) =>
          app.clientId !== config.clientId &&
          app.resources.some((r) => r.identifier === config.mcpResourceUrl)
      )
      .map((app) => {
        const matched = app.resources.filter(
          (r) => r.identifier === config.mcpResourceUrl
        );
        const resourceEnabled = matched[0]?.enabled;
        return {
          ...app,
          resources: matched,
          enabled:
            typeof resourceEnabled === "boolean" ? resourceEnabled : app.enabled,
        };
      });
    return NextResponse.json(
      { linked: true, passkeys, apps },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to fetch Otter ID passkeys", error);
    return NextResponse.json(
      { error: "Failed to load passkeys" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  if (!isOtterIdEnabled()) {
    return NextResponse.json(
      { error: "Otter ID is not configured" },
      { status: 404 }
    );
  }
  try {
    const userId = await getUserId();
    const [user] = await withUser(userId, (tx) =>
      tx
        .select({ otterIdSub: users.otterIdSub })
        .from(users)
        .where(eq(users.id, userId))
    );
    if (!user?.otterIdSub) {
      return NextResponse.json(
        { error: "Google sign-in is not connected" },
        { status: 409 }
      );
    }

    let id = request.nextUrl.searchParams.get("id")?.trim() ?? "";
    if (!id) {
      const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof body?.id === "string") id = body.id.trim();
    }
    if (!id) {
      return NextResponse.json({ error: "Missing passkey id" }, { status: 400 });
    }

    const ok = await deleteOtterIdPasskey(user.otterIdSub, id);
    if (!ok) {
      return NextResponse.json({ error: "Passkey not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to delete Otter ID passkey", error);
    return NextResponse.json(
      { error: "Failed to remove passkey" },
      { status: 500 }
    );
  }
}
