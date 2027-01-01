// Amazon answers a listing change with HTTP 200 even when it refuses it, so the status must be read.
export function acceptedOrThrow<T>(answer: T): T {
  const a = answer as { status?: string; issues?: Array<{ severity?: string; message?: string }> } | null;
  const status = a?.status;
  if (status && status !== "ACCEPTED" && status !== "VALID") {
    const why = (a?.issues ?? []).filter((i) => i.severity === "ERROR").map((i) => i.message).filter(Boolean).join(" ");
    throw new Error(`Amazon did not accept the change (${status}). ${why}`.trim());
  }
  return answer;
}
