import { headers } from "next/headers";
import {
  authenticateDeviceKey,
  extractBearerToken,
  type AuthenticatedDeviceSession,
} from "@/lib/auth/device-session";

export class AuthError extends Error {
  readonly status: number;

  constructor(message: string, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

/**
 * Authenticates the current request strictly from the `Authorization: Bearer`
 * 64-hex Keychain DeviceKey header (Archetype 2 native iOS session).
 * Cookies are never accepted.
 */
export async function getAuthenticatedDeviceSession(): Promise<AuthenticatedDeviceSession> {
  const headerStore = await headers();
  const token = extractBearerToken(headerStore.get("authorization"));
  if (!token) {
    throw new AuthError("Missing authorization header", 401);
  }
  try {
    return await authenticateDeviceKey(token);
  } catch (error) {
    if (isAuthError(error)) {
      throw error;
    }
    throw new AuthError("Authentication failed", 401);
  }
}

export async function getUserId(): Promise<string> {
  const session = await getAuthenticatedDeviceSession();
  return session.userId;
}

/** Returns true if the error is an AuthError / DeviceSessionError. */
export function isAuthError(
  error: unknown
): error is AuthError | { name: "AuthError"; status?: number; message: string } {
  return (
    error instanceof AuthError ||
    (error instanceof Error && error.name === "AuthError")
  );
}

/** Returns the HTTP status for an AuthError (503 on Otter ID outage, else 401). */
export function authErrorStatus(error: unknown): number {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status: unknown }).status === "number"
  ) {
    return (error as { status: number }).status;
  }
  return 401;
}
