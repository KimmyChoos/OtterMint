import { NextRequest, NextResponse } from "next/server";
import {
  authErrorStatus,
  getAuthenticatedDeviceSession,
  isAuthError,
} from "@/lib/auth/get-user-id";
import { deleteDeviceSessionRecord } from "@/lib/auth/device-session";
import { logAuthEvent, logServerError } from "@/lib/logging";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const session = await getAuthenticatedDeviceSession();
    const body = (await request.json().catch(() => null)) as {
      id?: unknown;
      self?: unknown;
    } | null;

    const targetId = typeof body?.id === "string" ? body.id.trim() : "";
    if (!UUID_REGEX.test(targetId)) {
      return NextResponse.json(
        { error: "Valid session id is required" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (targetId === session.sessionId && body?.self !== true) {
      return NextResponse.json(
        { error: "Pass self: true to sign out the current device" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const deleted = await deleteDeviceSessionRecord(targetId, session.userId);
    if (!deleted) {
      return NextResponse.json(
        { error: "Session not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    logAuthEvent({
      event: "auth.sign_out",
      outcome: "ok",
      reason: targetId === session.sessionId ? "self" : "remote_device",
      httpStatus: 200,
    });

    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error), headers: NO_STORE_HEADERS }
      );
    }
    logServerError("Failed to sign out device session", error);
    return NextResponse.json(
      { error: "Failed to sign out device" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
