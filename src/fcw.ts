import type { ActiveAlert } from "./alert";

// The page's own forward collision warning (design section 4): time to
// collision (TTC) to the lead vehicle, from the stack's lead distance_m and the
// ego speed. VisionPilot's own FCW is a braking label, not an early warning.

export const FCW_DEFAULT_TTC_S = 3.0;
export const TTC_BAR_MAX_S = 4;

// First values. The desktop traces set them (design section 7).
const WINDOW_S = 1.0; // distance history for the closing speed
const MIN_SAMPLES = 3; // samples before the slope counts
const JUMP_M = 6; // a larger distance step is a different object
const MIN_EGO_MPS = 1.0;
const MIN_CLOSING_MPS = 0.1;
const HYST_S = 0.3; // the warning ends at threshold + HYST_S

export type FcwState = { ttcS: number | null; warn: boolean };

export const FCW_ALERT: ActiveAlert = {
  code: "FCW",
  severity: "critical",
  text: "Brake: vehicle ahead",
  target: "lead",
};

export function nextWarn(prev: boolean, ttcS: number | null, thresholdS: number): boolean {
  if (ttcS === null) return false;
  return prev ? ttcS <= thresholdS + HYST_S : ttcS < thresholdS;
}

// distance_m of the object marked lead in a stack objects message, or null.
export function leadDistance(objectsMsg: Record<string, unknown>): number | null {
  const objs = objectsMsg.objects as { lead?: boolean; distance_m?: unknown }[] | undefined;
  const d = objs?.find((o) => o.lead === true)?.distance_m;
  return typeof d === "number" ? d : null;
}

// One FCW for the page's own warning and for the stack's. The stack's FCW is a
// braking label, so it comes late. But it comes before the stack's AEB, also
// when the stack marks the lead late and the page has no distance for a TTC.
export function withPageFcw(alerts: ActiveAlert[], warn: boolean): ActiveAlert[] {
  const rest = alerts.filter((a) => a.code !== "FCW");
  return warn || rest.length < alerts.length ? [...rest, FCW_ALERT] : rest;
}

export const AEB_ALERT: ActiveAlert = {
  code: "AEB",
  severity: "critical",
  text: "Emergency braking",
  target: "lead",
};

const STOP_MPS = 0.1;
const SLOWED_MPS = 2.0; // less speed lost than this: the car does not react, as with a clip
const RESUME_MPS = 1.0; // faster than the slowest speed by this: the car drives again
const MAX_HOLD_S = 20;

// The stack's AEB is a braking label too: it ends when the brake command gets
// weaker, seconds before the car stands. The page holds it until the stop.
export class AebHold {
  private v0: number | null = null; // speed at the first AEB, null without a hold
  private vMin = 0;
  private lastAebS = 0;

  reset(): void {
    this.v0 = null;
  }

  // tS is the page clock in seconds. Returns true while the AEB shows.
  update(tS: number, stackAeb: boolean, egoMps: number): boolean {
    if (stackAeb) {
      if (this.v0 === null) this.v0 = this.vMin = egoMps;
      this.lastAebS = tS;
    }
    if (this.v0 === null) return false;
    this.vMin = Math.min(this.vMin, egoMps);
    if (stackAeb) return true;
    if (
      egoMps <= STOP_MPS ||
      this.v0 - this.vMin < SLOWED_MPS ||
      egoMps >= this.vMin + RESUME_MPS ||
      tS - this.lastAebS > MAX_HOLD_S
    )
      this.v0 = null;
    return this.v0 !== null;
  }
}

// The AEB first, so the pill shows it over the FCW. A hold adds it when the stack's is gone.
export function withAebHold(alerts: ActiveAlert[], held: boolean): ActiveAlert[] {
  const aeb = alerts.find((a) => a.code === "AEB") ?? (held ? AEB_ALERT : undefined);
  return aeb ? [aeb, ...alerts.filter((a) => a.code !== "AEB")] : alerts;
}

export class Fcw {
  private samples: { t: number; d: number }[] = [];
  private newObject = false;
  private last: FcwState = { ttcS: null, warn: false };

  constructor(public thresholdS = FCW_DEFAULT_TTC_S) {}

  get state(): FcwState {
    return this.last;
  }

  reset(): void {
    this.samples = [];
    this.newObject = false;
    this.last = { ttcS: null, warn: false };
  }

  // tMs is the stack clock. Never pass a vehicle time.
  update(tMs: number, leadDistM: number | null, egoMps: number): FcwState {
    const prev = this.samples.at(-1);
    if (prev && tMs <= prev.t) this.reset();
    if (leadDistM === null) return (this.last = { ttcS: null, warn: false });

    this.samples = this.samples.filter((s) => tMs - s.t <= WINDOW_S * 1000);
    const kept = this.samples.at(-1);
    if (!kept) this.newObject = false;
    else if (Math.abs(leadDistM - kept.d) > JUMP_M) {
      // A different object, for example a stopped car after a cut-out.
      // Until a history builds up, treat it as stopped.
      this.samples = [];
      this.newObject = true;
    }
    this.samples.push({ t: tMs, d: leadDistM });

    let closing: number | null;
    if (this.samples.length >= MIN_SAMPLES) {
      closing = -slope(this.samples);
      this.newObject = false; // the fallback is for the first frames after a jump only
    } else closing = this.newObject ? egoMps : null;

    const ttcS =
      closing === null || egoMps < MIN_EGO_MPS || closing < MIN_CLOSING_MPS
        ? null
        : leadDistM / closing;
    return (this.last = { ttcS, warn: nextWarn(this.last.warn, ttcS, this.thresholdS) });
  }
}

// Least-squares slope of distance over time, in m/s.
function slope(s: { t: number; d: number }[]): number {
  const tm = s.reduce((a, p) => a + p.t, 0) / s.length;
  const dm = s.reduce((a, p) => a + p.d, 0) / s.length;
  let num = 0;
  let den = 0;
  for (const p of s) {
    num += (p.t - tm) * (p.d - dm);
    den += (p.t - tm) ** 2;
  }
  return (num / den) * 1000;
}
