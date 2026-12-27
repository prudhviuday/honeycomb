import type { TaskVerifier } from "../task-types.ts";

export const recordedQrScanVerifier: TaskVerifier = async ({ admin, userId, task, scanId }) => {
  if (!scanId) return { verified: false, status: 400, message: "An accepted scan ID is required." };

  const { data: scan, error } = await admin.from("scans")
    .select("id,qr_id,scanned_at")
    .eq("id", scanId).eq("campaign_id", task.campaign_id)
    .eq("user_id", userId).eq("status", "accepted").eq("accepted_by_scan_rpc", true).maybeSingle();
  if (error) throw new Error("Could not verify recorded QR scan evidence.");
  if (!scan || typeof scan.qr_id !== "string") {
    return { verified: false, status: 409, message: "This scan is not accepted for your campaign account." };
  }

  const config = task.verification_config ?? {};
  const configuredWindow = Number(config.scan_lookback_seconds ?? 120);
  const lookback = Number.isFinite(configuredWindow) ? Math.max(15, Math.min(600, Math.floor(configuredWindow))) : 120;
  const now = Date.now();
  const time = Date.parse(String(scan.scanned_at ?? ""));
  if (!Number.isFinite(time) || time < now - lookback * 1000 || time > now + 5000
      || (task.starts_at && time < Date.parse(task.starts_at))) {
    return { verified: false, status: 409, message: "This scan was recorded outside the task's verification window." };
  }

  const { data: qr, error: qrError } = await admin.from("qr_codes")
    .select("id,purpose,venue_id,hunt_id,qr_type")
    .eq("id", scan.qr_id).eq("campaign_id", task.campaign_id).maybeSingle();
  if (qrError) throw new Error("Could not verify the QR code associated with this scan.");
  if (!qr
      || (typeof config.qr_id === "string" && config.qr_id !== qr.id)
      || (typeof config.purpose === "string" && config.purpose !== qr.purpose)
      || (typeof config.venue_id === "string" && config.venue_id !== qr.venue_id)
      || (typeof config.hunt_id === "string" && config.hunt_id !== qr.hunt_id)) {
    return { verified: false, status: 409, message: "This scan does not match the task's configured QR or venue rules." };
  }

  return {
    verified: true,
    message: "The accepted QR scan was verified.",
    evidence: {
      entityType: "qr_scan",
      entityId: scan.id,
      idempotencyKey: scan.id,
      metadata: {
        scan_id: scan.id, qr_id: qr.id, qr_purpose: qr.purpose ?? null, venue_id: qr.venue_id ?? null,
        hunt_id: qr.hunt_id ?? null, qr_type: qr.qr_type ?? null, verified_by: "recorded_qr_scan",
      },
    },
  };
};
