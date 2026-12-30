import { handleRevokedWebhook } from "@/lib/auth/revoked-handler";

export async function POST(request: Request): Promise<Response> {
  return handleRevokedWebhook(request);
}
