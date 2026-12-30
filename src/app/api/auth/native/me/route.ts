import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import {
  authErrorStatus,
  getAuthenticatedDeviceSession,
  isAuthError,
} from "@/lib/auth/get-user-id";
import { getOtterIdConfig, listOtterIdGrants } from "@/lib/auth/otter-id";
import { deviceSessions, users } from "@/lib/db/schema";
import { withUser } from "@/lib/db/with-user";
import { logServerError } from "@/lib/logging";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function GET() {
  try {
    const session = await getAuthenticatedDeviceSession();
    const { user, phones } = await withUser(session.userId, async (tx) => {
      const [userRow] = await tx
        .select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          otterIdSub: users.otterIdSub,
        })
        .from(users)
        .where(eq(users.id, session.userId));

      const phoneRows = await tx
        .select({
          id: deviceSessions.id,
          phoneName: deviceSessions.phoneName,
          createdAt: deviceSessions.createdAt,
          lastSeenAt: deviceSessions.lastSeenAt,
        })
        .from(deviceSessions)
        .where(eq(deviceSessions.userId, session.userId))
        .orderBy(desc(deviceSessions.createdAt));

      return { user: userRow, phones: phoneRows };
    });

    if (!user) {
      return NextResponse.json(
        { error: "User not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const config = getOtterIdConfig();
    let connectedApps: Array<{
      clientId: string;
      name: string;
      enabled: boolean;
      scopes: string[];
    }> = [];

    if (config && user.otterIdSub) {
      const rawApps = await listOtterIdGrants(user.otterIdSub);
      if (rawApps) {
        connectedApps = rawApps
          .filter(
            (app) =>
              app.clientId !== config.clientId &&
              app.clientId !== config.nativeClientId &&
              app.resources.some((r) => r.identifier === config.mcpResourceUrl)
          )
          .map((app) => {
            const matched = app.resources.find(
              (r) => r.identifier === config.mcpResourceUrl
            );
            return {
              clientId: app.clientId,
              name: app.name,
              enabled:
                typeof matched?.enabled === "boolean"
                  ? matched.enabled
                  : app.enabled,
              scopes: app.scopes,
            };
          });
      }
    }

    return NextResponse.json(
      {
        userId: user.id,
        name: user.displayName,
        email: user.email,
        owner: session.member.owner === true,
        googleLinked: true,
        phones: phones.map((p) => ({
          id: p.id,
          name: p.phoneName,
          added: p.createdAt.toISOString(),
          lastSeen: p.lastSeenAt.toISOString(),
          current: p.id === session.sessionId,
        })),
        connectedApps,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error), headers: NO_STORE_HEADERS }
      );
    }
    logServerError("Failed to fetch native session info", error);
    return NextResponse.json(
      { error: "Failed to load account" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
