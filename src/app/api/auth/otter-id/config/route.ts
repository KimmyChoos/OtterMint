import { NextResponse } from "next/server";
import { getOtterIdAccountUrl, isOtterIdEnabled } from "@/lib/auth/otter-id";

export async function GET() {
  return NextResponse.json(
    {
      enabled: isOtterIdEnabled(),
      accountUrl: getOtterIdAccountUrl(),
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    }
  );
}
