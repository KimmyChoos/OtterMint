function b64urlToBuf(input: string): ArrayBuffer {
  const pad = "=".repeat((4 - (input.length % 4)) % 4);
  const bin = atob((input + pad).replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function bufToB64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    Boolean(navigator.credentials)
  );
}

export function defaultDevicePasskeyName(): string {
  if (typeof navigator === "undefined") return "This device";
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return "iPhone Face ID";
  if (/iPad/i.test(ua)) return "iPad Face ID";
  if (/Mac/i.test(ua)) return "Mac Touch ID";
  if (/Android/i.test(ua)) return "Android passkey";
  if (/Windows/i.test(ua)) return "Windows Hello";
  return "This device";
}

export function parseCreationOptions(json: Record<string, unknown>): PublicKeyCredentialCreationOptions {
  const ctor = PublicKeyCredential as unknown as {
    parseCreationOptionsFromJSON?: (o: unknown) => PublicKeyCredentialCreationOptions;
  };
  if (typeof ctor.parseCreationOptionsFromJSON === "function") {
    return ctor.parseCreationOptionsFromJSON(json);
  }
  const user = json.user as Record<string, unknown>;
  const excludeCredentials = Array.isArray(json.excludeCredentials)
    ? json.excludeCredentials.map((c: Record<string, unknown>) => ({
        ...c,
        id: b64urlToBuf(String(c.id)),
      }))
    : undefined;
  return {
    ...(json as unknown as PublicKeyCredentialCreationOptions),
    challenge: b64urlToBuf(String(json.challenge)),
    user: {
      ...(user as unknown as PublicKeyCredentialUserEntity),
      id: b64urlToBuf(String(user.id)),
    },
    ...(excludeCredentials ? { excludeCredentials: excludeCredentials as PublicKeyCredentialDescriptor[] } : {}),
  };
}

export function parseRequestOptions(json: Record<string, unknown>): PublicKeyCredentialRequestOptions {
  const ctor = PublicKeyCredential as unknown as {
    parseRequestOptionsFromJSON?: (o: unknown) => PublicKeyCredentialRequestOptions;
  };
  if (typeof ctor.parseRequestOptionsFromJSON === "function") {
    return ctor.parseRequestOptionsFromJSON(json);
  }
  const allowCredentials = Array.isArray(json.allowCredentials)
    ? json.allowCredentials.map((c: Record<string, unknown>) => ({
        ...c,
        id: b64urlToBuf(String(c.id)),
      }))
    : undefined;
  return {
    ...(json as unknown as PublicKeyCredentialRequestOptions),
    challenge: b64urlToBuf(String(json.challenge)),
    ...(allowCredentials ? { allowCredentials: allowCredentials as PublicKeyCredentialDescriptor[] } : {}),
  };
}

export function serializeCredential(cred: Credential): Record<string, unknown> {
  const pub = cred as PublicKeyCredential & { toJSON?: () => Record<string, unknown> };
  if (typeof pub.toJSON === "function") {
    return pub.toJSON();
  }
  const res = pub.response as AuthenticatorAttestationResponse &
    AuthenticatorAssertionResponse & { getTransports?: () => string[] };
  const response: Record<string, unknown> = {
    clientDataJSON: bufToB64url(res.clientDataJSON),
  };
  if (res.attestationObject) response.attestationObject = bufToB64url(res.attestationObject);
  if (typeof res.getTransports === "function") response.transports = res.getTransports();
  if (res.authenticatorData) response.authenticatorData = bufToB64url(res.authenticatorData);
  if (res.signature) response.signature = bufToB64url(res.signature);
  if (res.userHandle) response.userHandle = bufToB64url(res.userHandle);
  return {
    id: pub.id,
    rawId: bufToB64url(pub.rawId),
    type: pub.type,
    authenticatorAttachment: pub.authenticatorAttachment || undefined,
    response,
    clientExtensionResults: pub.getClientExtensionResults ? pub.getClientExtensionResults() : {},
  };
}

export async function runPlatformPasskeyRegistration(name?: string): Promise<{
  ok: true;
  passkey: { id: string; name: string | null; deviceType: string; backedUp: boolean; createdAt: string };
}> {
  if (!isWebAuthnSupported()) {
    throw new Error("Face ID passkeys aren't supported on this browser.");
  }
  const label = name || defaultDevicePasskeyName();
  const optRes = await fetch("/api/auth/otter-id/passkeys/register/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: label }),
  });
  const optData = (await optRes.json().catch(() => ({}))) as {
    options?: Record<string, unknown>;
    error?: string;
  };
  if (!optRes.ok || !optData.options) {
    throw new Error(optData.error || "Could not start Face ID setup.");
  }
  const cred = await navigator.credentials.create({
    publicKey: parseCreationOptions(optData.options),
  });
  if (!cred) {
    throw new Error("Face ID setup was cancelled.");
  }
  const verifyRes = await fetch("/api/auth/otter-id/passkeys/register/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: label,
      response: serializeCredential(cred),
    }),
  });
  const verifyData = (await verifyRes.json().catch(() => ({}))) as {
    ok?: boolean;
    passkey?: { id: string; name: string | null; deviceType: string; backedUp: boolean; createdAt: string };
    error?: string;
  };
  if (!verifyRes.ok || !verifyData.ok || !verifyData.passkey) {
    throw new Error(verifyData.error || "Could not save that Face ID passkey.");
  }
  return { ok: true, passkey: verifyData.passkey };
}

export async function runPlatformPasskeyAuthentication(input: {
  intent: "login" | "unlock";
  redirect?: string;
}): Promise<{
  ok?: boolean;
  unlocked?: boolean;
  redirect?: string;
  linkRequired?: boolean;
  email?: string;
  mfaRequired?: boolean;
}> {
  if (!isWebAuthnSupported()) {
    throw new Error("Face ID passkeys aren't supported on this browser.");
  }
  const optRes = await fetch("/api/auth/otter-id/passkeys/authenticate/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const optData = (await optRes.json().catch(() => ({}))) as {
    options?: Record<string, unknown>;
    error?: string;
  };
  if (!optRes.ok || !optData.options) {
    throw new Error(optData.error || "Could not start Face ID.");
  }
  const cred = await navigator.credentials.get({
    publicKey: parseRequestOptions(optData.options),
  });
  if (!cred) {
    throw new Error("Face ID was cancelled.");
  }
  const verifyRes = await fetch("/api/auth/otter-id/passkeys/authenticate/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response: serializeCredential(cred) }),
  });
  const verifyData = (await verifyRes.json().catch(() => ({}))) as {
    ok?: boolean;
    unlocked?: boolean;
    redirect?: string;
    linkRequired?: boolean;
    email?: string;
    mfaRequired?: boolean;
    error?: string;
  };
  if (!verifyRes.ok) {
    throw new Error(verifyData.error || "Could not verify Face ID.");
  }
  return verifyData;
}
