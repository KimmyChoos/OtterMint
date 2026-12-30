import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { authErrorStatus, getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { users } from "@/lib/db/schema";
import { getOtterIdConfig, isOtterIdEnabled, setOtterIdGrant } from "@/lib/auth/otter-id";
import { logServerError } from "@/lib/logging";

export async function POST(request: NextRequest) {
  const config = getOtterIdConfig();
  if (!config || !isOtterIdEnabled()) {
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
        { error: "Connect Google sign-in first" },
        { status: 409 }
      );
    }

    const body = (await request.json().catch(() => null)) as {
      clientId?: unknown;
      enabled?: unknown;
    } | null;
    const clientId = typeof body?.clientId === "string" ? body.clientId.trim() : "";
    if (!clientId || typeof body?.enabled !== "boolean") {
      return NextResponse.json(
        { error: "Provide clientId and enabled" },
        { status: 400 }
      );
    }

    const ok = await setOtterIdGrant({
      sub: user.otterIdSub,
      clientId,
      resource: config.mcpResourceUrl,
      enabled: body.enabled,
    });
    if (!ok) {
      return NextResponse.json(
        { error: "Could not update app access" },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, clientId, enabled: body.enabled });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error) }
      );
    }
    logServerError("Failed to update Otter ID grant", error);
    return NextResponse.json(
      { error: "Failed to update app access" },
      { status: 500 }
    );
  }
}
