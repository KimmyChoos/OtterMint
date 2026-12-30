import { NextResponse } from "next/server";
import { getNativePublicAuthConfig } from "@/lib/auth/otter-id";
import { logAuthEvent } from "@/lib/logging";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function GET() {
  const config = getNativePublicAuthConfig();
  logAuthEvent({
    event: "auth.config",
    outcome: "ok",
    httpStatus: 200,
  });
  return NextResponse.json(config, { headers: NO_STORE_HEADERS });
}
