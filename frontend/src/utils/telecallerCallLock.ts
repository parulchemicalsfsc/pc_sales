export const CALL_OVERRUN_LIMIT_SECONDS = 15 * 60; // 900s (15 minutes)
export const CALL_LOCK_EVENT = "telecaller-call-lock-changed";

export interface ActiveTelecallerCall {
  callStartMs: number;
  assignmentId?: number;
  entityId?: number;
  entityType?: string;
  customerName?: string;
  mobile?: string;
  reasonSubmitted?: boolean;
  submittedReason?: string;
  overrunMinutes?: number;
  logId?: number;
  submittedAwaitingReason?: boolean;
}

export function isTelecallerRole(role?: string | null): boolean {
  return (role || "").toLowerCase().replace(/\s+/g, "_").includes("telecaller");
}

function getStorageKey(email: string): string {
  return `telecaller_active_call_${email.trim().toLowerCase()}`;
}

function notifyLockChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CALL_LOCK_EVENT));
  }
}

export function getTrackedCall(email?: string | null): ActiveTelecallerCall | null {
  if (!email) return null;
  try {
    const raw = localStorage.getItem(getStorageKey(email));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.callStartMs !== "number") return null;
    return parsed as ActiveTelecallerCall;
  } catch {
    return null;
  }
}

export function getCallElapsedSeconds(call: ActiveTelecallerCall | null, nowMs = Date.now()): number {
  if (!call) return 0;
  const liveSec = Math.max(Math.floor((nowMs - call.callStartMs) / 1000), 0);
  if (call.overrunMinutes && call.overrunMinutes * 60 > liveSec) {
    return call.overrunMinutes * 60;
  }
  return liveSec;
}

export function isCallOverrunLocked(call: ActiveTelecallerCall | null, nowMs = Date.now()): boolean {
  if (!call) return false;
  if (call.submittedAwaitingReason) return true;
  if (call.reasonSubmitted) return false;
  return getCallElapsedSeconds(call, nowMs) > CALL_OVERRUN_LIMIT_SECONDS;
}

export function startTrackedCall(
  email: string | null | undefined,
  info: Omit<ActiveTelecallerCall, "callStartMs" | "reasonSubmitted" | "submittedAwaitingReason">
) {
  if (!email) return;
  const current = getTrackedCall(email);
  // Prevent bypassing an existing >15m lock by starting another call
  if (isCallOverrunLocked(current)) {
    notifyLockChanged();
    return;
  }
  const next: ActiveTelecallerCall = {
    ...info,
    callStartMs: Date.now(),
    reasonSubmitted: false,
    submittedAwaitingReason: false,
  };
  try {
    localStorage.setItem(getStorageKey(email), JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  notifyLockChanged();
}

export function markCallReasonSubmitted(
  email: string | null | undefined,
  reason: string,
  overrunMinutes: number
) {
  if (!email) return;
  const current = getTrackedCall(email);
  if (!current) return;
  const next: ActiveTelecallerCall = {
    ...current,
    reasonSubmitted: true,
    submittedReason: reason,
    overrunMinutes,
    submittedAwaitingReason: false,
  };
  try {
    localStorage.setItem(getStorageKey(email), JSON.stringify(next));
  } catch {
    // ignore
  }
  notifyLockChanged();
}

export function markSubmittedAwaitingReason(
  email: string | null | undefined,
  info: Partial<ActiveTelecallerCall> & { overrunMinutes: number }
) {
  if (!email) return;
  const current = getTrackedCall(email);
  const next: ActiveTelecallerCall = {
    ...(current || { callStartMs: Date.now() - info.overrunMinutes * 60 * 1000 }),
    ...info,
    reasonSubmitted: false,
    submittedAwaitingReason: true,
  };
  try {
    localStorage.setItem(getStorageKey(email), JSON.stringify(next));
  } catch {
    // ignore
  }
  notifyLockChanged();
}

export function clearTrackedCall(email?: string | null) {
  if (!email) return;
  try {
    localStorage.removeItem(getStorageKey(email));
  } catch {
    // ignore
  }
  notifyLockChanged();
}

export function formatElapsedMinSec(totalSeconds: number): string {
  const sec = Math.max(Math.floor(totalSeconds), 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}
