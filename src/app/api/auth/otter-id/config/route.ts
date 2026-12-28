import { NextResponse } from "next/server";
import { isOtterIdEnabled } from "@/lib/auth/otter-id";

export async function GET() {
  return NextResponse.json(
    {
      enabled: isOtterIdEnabled(),
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    }
  );
}
