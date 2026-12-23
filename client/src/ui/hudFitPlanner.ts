/**
 * Pure Deterministic Responsive HUD Fit Planner
 * Ported from /design-game recipes/ui-menus/hud_fit_planner.mjs
 *
 * Priority Order:
 * 1. Preserve the player's chosen uiScale and textScale at fit = 1.000.
 * 2. Collapse secondary detail into tooltips FIRST:
 *    - topCompact: 0..4
 *    - bottomTight: 0..2
 * 3. Only if still overflowing, step global --hud-fit down in 0.025 increments
 *    (hard floor FIT_MIN = 0.500).
 * 4. Flag dropSecondary = fit < DROP_BELOW (0.800). If overflow persists below
 *    0.800, engage emergency shedding (topCompact = 5, bottomTight = 3).
 * 5. Return centered 16:9 ultrawide safe-zone rect (e.g. 5120x1440 ->
 *    [1280, 0, 2560, 1440]) + Steam Deck >=12px font floor verification.
 */

export const FIT_MIN = 0.5;
export const FIT_MAX = 1.0;
export const FIT_STEP = 0.025;
export const DROP_BELOW = 0.8;

export const MAX_TOP_COMPACT = 4;
export const MAX_BOTTOM_TIGHT = 2;
export const EMERGENCY_TOP_COMPACT = 5;
export const EMERGENCY_BOTTOM_TIGHT = 3;

export const DECK_MIN_FONT_PX = 12;
export const DECK_HARD_FLOOR_PX = 9;
export const TV_MIN_FONT_PX = 26;
export const PC_MIN_FONT_PX = 18;
export const ULTRAWIDE_DEFAULT_ASPECT = 16 / 9;

export interface SafeZoneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rect: readonly [number, number, number, number];
  readonly clamped: boolean;
  readonly aspect: number;
}

export interface DeckFontFloorResult {
  readonly effectivePx: number;
  readonly recommendedFloorPx: number;
  readonly hardFloorPx: number;
  readonly passesRecommended: boolean;
  readonly passesHardFloor: boolean;
  readonly minFitForRecommended: number;
}

export interface OverflowStatus {
  readonly topOverflow: boolean;
  readonly bottomOverflow: boolean;
  readonly columnsOverflow: boolean;
  readonly any: boolean;
}

export interface FitProbe {
  readonly fit: number;
  readonly topCompact: number;
  readonly bottomTight: number;
  readonly dropSecondary: boolean;
  readonly viewportW: number;
  readonly viewportH: number;
  readonly uiScale: number;
  readonly textScale: number;
  readonly safeZone: SafeZoneRect;
}

export type OverflowProbeCallback = (
  probe: FitProbe,
) =>
  | boolean
  | {
      topOverflow?: boolean;
      bottomOverflow?: boolean;
      columnsOverflow?: boolean;
      any?: boolean;
    };

export interface PlanFitOptions {
  viewportW?: number;
  viewportH?: number;
  uiScale?: number;
  textScale?: number;
  baseFontPx?: number;
  maxHudAspect?: number;
  topMaxCompact?: number;
  bottomMaxTight?: number;
  measureOverflow?: OverflowProbeCallback | null;
}

export interface PlanFitResult {
  readonly fit: number;
  readonly topCompact: number;
  readonly bottomTight: number;
  readonly dropSecondary: boolean;
  readonly overflowResolved: boolean;
  readonly remainingOverflow: OverflowStatus;
  readonly preservedUserScale: boolean;
  readonly effectiveScale: number;
  readonly uiScale: number;
  readonly textScale: number;
  readonly viewportW: number;
  readonly viewportH: number;
  readonly isUltrawide: boolean;
  readonly isSteamDeck: boolean;
  readonly safeZone: SafeZoneRect;
  readonly fontCheck: DeckFontFloorResult;
  readonly cssVars: Readonly<{
    "--hud-fit": string;
    "--hud-max-aspect": string;
    "--ui-scale": string;
    "--text-scale": string;
  }>;
}

export interface ExclusionRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function quantizeFit(stepIndex: number): number {
  const maxSteps = Math.round((FIT_MAX - FIT_MIN) / FIT_STEP);
  const clamped = Math.max(0, Math.min(maxSteps, stepIndex));
  return Number((FIT_MIN + clamped * FIT_STEP).toFixed(3));
}

/**
 * Computes centered aspect-clamped HUD safe zone (keeps 2D HUD inside 16:9 on
 * 21:9 / 32:9 monitors while world canvas & scrims span edge-to-edge).
 */
export function computeSafeZoneRect(
  viewportW: number,
  viewportH: number,
  maxAspect = ULTRAWIDE_DEFAULT_ASPECT,
): SafeZoneRect {
  const w = Math.max(1, Number(viewportW) || 1920);
  const h = Math.max(1, Number(viewportH) || 1080);
  const aspect = w / h;
  const maxA = Math.max(1, Number(maxAspect) || ULTRAWIDE_DEFAULT_ASPECT);

  if (aspect > maxA + 0.001) {
    const safeW = Math.round(h * maxA);
    const x = Math.round((w - safeW) / 2);
    const intH = Math.round(h);
    return {
      x,
      y: 0,
      width: safeW,
      height: intH,
      rect: [x, 0, safeW, intH],
      clamped: true,
      aspect: Number(aspect.toFixed(4)),
    };
  }
  const intW = Math.round(w);
  const intH = Math.round(h);
  return {
    x: 0,
    y: 0,
    width: intW,
    height: intH,
    rect: [0, 0, intW, intH],
    clamped: false,
    aspect: Number(aspect.toFixed(4)),
  };
}

/** Verifies Steam Deck >=12px recommended font floor (9px Verified hard floor). */
export function checkDeckFontFloor(opts?: {
  baseFontPx?: number;
  uiScale?: number;
  textScale?: number;
  fit?: number;
  minPx?: number;
  hardFloorPx?: number;
}): DeckFontFloorResult {
  const base = Math.max(1, Number(opts?.baseFontPx) || 14);
  const userScale =
    Math.max(0.5, Number(opts?.uiScale) || 1) *
    Math.max(0.5, Number(opts?.textScale) || 1);
  const fit = Number(opts?.fit) || 1;
  const minPx = Number(opts?.minPx) || DECK_MIN_FONT_PX;
  const hardFloorPx = Number(opts?.hardFloorPx) || DECK_HARD_FLOOR_PX;
  const effectivePx = Number((base * userScale * fit).toFixed(2));
  const minFitForRecommended = Number(
    Math.min(1, Math.max(FIT_MIN, minPx / (base * userScale))).toFixed(3),
  );
  return {
    effectivePx,
    recommendedFloorPx: minPx,
    hardFloorPx,
    passesRecommended: effectivePx >= minPx,
    passesHardFloor: effectivePx >= hardFloorPx,
    minFitForRecommended,
  };
}

function normalizeOverflow(raw: unknown): OverflowStatus {
  if (typeof raw === "boolean") {
    return { topOverflow: raw, bottomOverflow: raw, columnsOverflow: false, any: raw };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const topOverflow = Boolean(obj.topOverflow);
    const bottomOverflow = Boolean(obj.bottomOverflow);
    const columnsOverflow = Boolean(obj.columnsOverflow);
    const any =
      typeof obj.any === "boolean"
        ? obj.any
        : topOverflow || bottomOverflow || columnsOverflow;
    return { topOverflow, bottomOverflow, columnsOverflow, any };
  }
  return { topOverflow: false, bottomOverflow: false, columnsOverflow: false, any: false };
}

function defaultMeasureOverflow(probe: FitProbe): OverflowStatus {
  const eff = probe.fit * probe.uiScale * probe.textScale;
  const topWidthNeed = (1140 - probe.topCompact * 145) * eff;
  const bottomWidthNeed = (980 - probe.bottomTight * 130) * eff;
  const verticalNeed = (210 - (probe.topCompact >= 3 ? 28 : 0)) * eff;
  const topOverflow = topWidthNeed > probe.safeZone.width - 24;
  const bottomOverflow = bottomWidthNeed > probe.safeZone.width - 24;
  const columnsOverflow = verticalNeed > probe.safeZone.height * 0.36;
  return {
    topOverflow,
    bottomOverflow,
    columnsOverflow,
    any: topOverflow || bottomOverflow || columnsOverflow,
  };
}

/** Pure deterministic HUD fit solver. */
export function planFit(options: PlanFitOptions = {}): PlanFitResult {
  const vpW = Math.max(1, Number(options.viewportW) || 1920);
  const vpH = Math.max(1, Number(options.viewportH) || 1080);
  const uScale = Math.max(0.5, Number(options.uiScale) || 1);
  const tScale = Math.max(0.5, Number(options.textScale) || 1);
  const baseFontPx = Number(options.baseFontPx) || 14;
  const maxHudAspect = Number(options.maxHudAspect) || ULTRAWIDE_DEFAULT_ASPECT;
  const topMaxCompact = options.topMaxCompact ?? MAX_TOP_COMPACT;
  const bottomMaxTight = options.bottomMaxTight ?? MAX_BOTTOM_TIGHT;

  const safeZone = computeSafeZoneRect(vpW, vpH, maxHudAspect);
  const isUltrawide = safeZone.clamped;
  const isSteamDeck = vpW <= 1280 && vpH <= 820 && vpW >= 1024;
  const probeFn =
    typeof options.measureOverflow === "function"
      ? options.measureOverflow
      : defaultMeasureOverflow;

  const check = (
    fit: number,
    topCompact: number,
    bottomTight: number,
  ): OverflowStatus =>
    normalizeOverflow(
      probeFn({
        fit,
        topCompact,
        bottomTight,
        dropSecondary: fit < DROP_BELOW,
        viewportW: vpW,
        viewportH: vpH,
        uiScale: uScale,
        textScale: tScale,
        safeZone,
      }),
    );

  let topCompact = 0;
  let bottomTight = 0;
  let fit = FIT_MAX;
  let status = check(fit, topCompact, bottomTight);

  while (
    status.any &&
    (topCompact < topMaxCompact || bottomTight < bottomMaxTight)
  ) {
    let progressed = false;
    if (status.topOverflow && topCompact < topMaxCompact) {
      topCompact += 1;
      progressed = true;
    }
    if (status.bottomOverflow && bottomTight < bottomMaxTight) {
      bottomTight += 1;
      progressed = true;
    }
    if (!progressed) {
      if (topCompact < topMaxCompact) topCompact += 1;
      else if (bottomTight < bottomMaxTight) bottomTight += 1;
    }
    status = check(fit, topCompact, bottomTight);
  }

  const maxStepIndex = Math.round((FIT_MAX - FIT_MIN) / FIT_STEP);
  if (status.any) {
    for (let idx = maxStepIndex - 1; idx >= 0; idx -= 1) {
      const candidate = quantizeFit(idx);
      const res = check(candidate, topCompact, bottomTight);
      fit = candidate;
      status = res;
      if (!res.any) break;
    }
  }

  const dropSecondary = fit < DROP_BELOW;
  if (status.any && dropSecondary) {
    if (topCompact < EMERGENCY_TOP_COMPACT) topCompact = EMERGENCY_TOP_COMPACT;
    if (bottomTight < EMERGENCY_BOTTOM_TIGHT)
      bottomTight = EMERGENCY_BOTTOM_TIGHT;
    status = check(fit, topCompact, bottomTight);
  }

  const fontCheck = checkDeckFontFloor({
    baseFontPx,
    uiScale: uScale,
    textScale: tScale,
    fit,
  });

  return {
    fit,
    topCompact,
    bottomTight,
    dropSecondary,
    overflowResolved: !status.any,
    remainingOverflow: status,
    preservedUserScale: fit === FIT_MAX,
    effectiveScale: Number((fit * uScale).toFixed(3)),
    uiScale: uScale,
    textScale: tScale,
    viewportW: vpW,
    viewportH: vpH,
    isUltrawide,
    isSteamDeck,
    safeZone,
    fontCheck,
    cssVars: {
      "--hud-fit": String(fit),
      "--hud-max-aspect": String(Number(maxHudAspect.toFixed(4))),
      "--ui-scale": String(uScale),
      "--text-scale": String(tScale),
    },
  };
}

/** Pushes floating 3D-projected world markers outside padded corner/edge HUD exclusion rects. */
export function applyHudExclusion(
  x: number,
  y: number,
  w: number,
  h: number,
  rects: readonly (ExclusionRect | null | undefined)[] = [],
  vpW = 1920,
  vpH = 1080,
  pad = 12,
): { x: number; y: number } {
  let mx = Math.max(pad + w / 2, Math.min(vpW - pad - w / 2, x));
  let my = Math.max(pad + h / 2, Math.min(vpH - pad - h / 2, y));
  for (const r of rects) {
    if (!r) continue;
    const l = r.left - pad;
    const ri = r.right + pad;
    const t = r.top - pad;
    const b = r.bottom + pad;
    if (mx + w / 2 > l && mx - w / 2 < ri && my + h / 2 > t && my - h / 2 < b) {
      const pL = mx + w / 2 - l;
      const pR = ri - (mx - w / 2);
      const pT = my + h / 2 - t;
      const pB = b - (my - h / 2);
      const m = Math.min(pL, pR, pT, pB);
      if (m === pL) mx -= pL;
      else if (m === pR) mx += pR;
      else if (m === pT) my -= pT;
      else my += pB;
    }
  }
  return { x: Math.round(mx), y: Math.round(my) };
}

/** Apply `planFit` CSS variables & compact flags onto `rootEl` (and `[data-aaa-hud-safezone]` if present). */
export function applyPlanFitToRoot(
  rootEl: HTMLElement | null | undefined,
  safeZoneEl: HTMLElement | null | undefined,
  opts: PlanFitOptions = {},
): PlanFitResult {
  const result = planFit(opts);
  if (rootEl?.style && typeof rootEl.style.setProperty === "function") {
    rootEl.style.setProperty("--hud-fit", result.cssVars["--hud-fit"]);
    rootEl.style.setProperty("--hud-max-aspect", result.cssVars["--hud-max-aspect"]);
    rootEl.style.setProperty("--ui-scale", result.cssVars["--ui-scale"]);
    rootEl.style.setProperty("--text-scale", result.cssVars["--text-scale"]);
  }
  if (safeZoneEl && typeof safeZoneEl.setAttribute === "function") {
    safeZoneEl.setAttribute("data-top-compact", String(result.topCompact));
    safeZoneEl.setAttribute("data-bottom-tight", String(result.bottomTight));
    safeZoneEl.setAttribute("data-drop-secondary", result.dropSecondary ? "1" : "0");
    safeZoneEl.setAttribute("data-ultrawide", result.isUltrawide ? "1" : "0");
  }
  return result;
}
