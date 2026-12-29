export function logServerError(context: string, error: unknown) {
  if (error instanceof Error) {
    console.error(`${context}: ${error.name}: ${error.message}`);
    return;
  }

  console.error(`${context}: ${String(error)}`);
}

export function logAuthEvent(fields: {
  event: string;
  outcome: "ok" | "redirect" | "denied" | "error";
  reason?: string;
  intent?: string;
  silent?: boolean;
  httpStatus?: number;
}) {
  console.info(JSON.stringify({ ts: new Date().toISOString(), service: "ottermint", ...fields }));
}
