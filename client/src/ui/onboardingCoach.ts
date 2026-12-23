import type { TurnPhase } from "@critter/shared";
import { t } from "../i18n/index.js";

/** Live interactive beat IDs for the 3-beat First-60-Second Onboarding Coach. */
export type OnboardingBeatId = "move" | "fire" | "retreat_or_brace";

/** Definition of one concise 2-4 word onboarding coach beat. */
export interface OnboardingBeatSpec {
  readonly id: OnboardingBeatId;
  readonly index: 0 | 1 | 2;
  readonly label: string;
}

/** Ordered 3-beat Turn-1 interactive coach sequence (zero text walls). */
export const ONBOARDING_BEATS: readonly OnboardingBeatSpec[] = [
  { id: "move", index: 0, label: "1. MOVE (WASD)" },
  { id: "fire", index: 1, label: "2. AIM & HOLD TO FIRE" },
  { id: "retreat_or_brace", index: 2, label: "3. RETREAT OR BRACE (B)" },
] as const;

/** Serializable runtime snapshot of {@link OnboardingCoach}. */
export interface OnboardingCoachState {
  currentBeatIndex: number;
  completedBeats: OnboardingBeatId[];
  completed: boolean;
  dismissed: boolean;
}

/** Frame inputs used to automatically display/hide the 3-beat Onboarding Coach pill. */
export interface OnboardingCoachFrame {
  turnNumber: number;
  phase: TurnPhase;
  isMyTurn: boolean;
  isSpectator: boolean;
  isReplay: boolean;
  isShotCam: boolean;
  legacyWalkthroughVisible: boolean;
  enabled: boolean;
}

/**
 * Compact 3-Beat First-60-Second Interactive Coach.
 * Renders a crisp floating diegetic 2-4 word pill (`aria-live="polite"`) stepping through:
 * `1. MOVE ({key})` -> `2. AIM & HOLD TO FIRE` -> `3. RETREAT OR BRACE ({key})`
 * with a 3-pip progress bar and instant dismiss button.
 */
export class OnboardingCoach {
  private readonly rootEl: HTMLDivElement;
  private readonly textEl: HTMLSpanElement;
  private readonly pipEls: HTMLSpanElement[] = [];
  private readonly dismissBtnEl: HTMLButtonElement;
  private readonly onDismiss: (() => void) | undefined;

  private moveKeyLabel = "WASD";
  private retreatBraceKeyLabel = "B";
  private currentBeatIndex = 0;
  private readonly completedSet = new Set<OnboardingBeatId>();
  private completed = false;
  private dismissed = false;
  private lastRenderSig = "";
  private disposed = false;

  public constructor(
    parent: HTMLElement,
    options: { onDismiss?: () => void } = {},
  ) {
    this.onDismiss = options.onDismiss;
    const doc = parent.ownerDocument ?? document;
    this.rootEl = doc.createElement("div");
    this.rootEl.className = "cs-onboarding-coach cs-glass cs-hidden";
    this.rootEl.setAttribute("role", "status");
    this.rootEl.setAttribute("aria-live", "polite");
    this.rootEl.setAttribute("data-ref", "onboarding-coach");

    this.rootEl.innerHTML = `
      <div class="cs-coach-pips" aria-hidden="true">
        <span class="cs-coach-pip" data-coach-pip="0"></span>
        <span class="cs-coach-pip" data-coach-pip="1"></span>
        <span class="cs-coach-pip" data-coach-pip="2"></span>
      </div>
      <span class="cs-coach-label" data-ref="coach-label">${this.formatBeatLabel("move")}</span>
      <button type="button" class="cs-coach-dismiss" data-action="dismiss-onboarding" aria-label="Dismiss Coach">×</button>
    `;
    parent.appendChild(this.rootEl);

    this.textEl = this.rootEl.querySelector(
      '[data-ref="coach-label"]',
    ) as HTMLSpanElement;
    for (let i = 0; i < 3; i++) {
      const pip = this.rootEl.querySelector(
        `[data-coach-pip="${i}"]`,
      ) as HTMLSpanElement | null;
      if (pip) {
        this.pipEls.push(pip);
      }
    }
    this.dismissBtnEl = this.rootEl.querySelector(
      '[data-action="dismiss-onboarding"]',
    ) as HTMLButtonElement;

    this.rootEl.addEventListener("mousedown", (e) => e.stopPropagation());
    this.dismissBtnEl?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.dismiss();
    });

    this.syncVisuals();
  }

  /** Update dynamic keybind labels displayed inside the 3-beat Turn-1 coach. */
  public setKeybinds(labels: {
    moveKeyLabel?: string;
    retreatBraceKeyLabel?: string;
  }): void {
    const nextMove = labels.moveKeyLabel?.trim() || "WASD";
    const nextBrace = labels.retreatBraceKeyLabel?.trim() || "B";
    if (
      nextMove === this.moveKeyLabel &&
      nextBrace === this.retreatBraceKeyLabel
    ) {
      return;
    }
    this.moveKeyLabel = nextMove;
    this.retreatBraceKeyLabel = nextBrace;
    this.lastRenderSig = "";
    this.syncVisuals();
  }

  /** Return the container element for testing or layout queries. */
  public getElement(): HTMLDivElement {
    return this.rootEl;
  }

  /** Return a defensive snapshot of current beat progression. */
  public getState(): OnboardingCoachState {
    return {
      currentBeatIndex: this.currentBeatIndex,
      completedBeats: Array.from(this.completedSet),
      completed: this.completed,
      dismissed: this.dismissed,
    };
  }

  /** Return the active beat spec (with localized/key-bound label), or null once completed/dismissed. */
  public getActiveBeat(): OnboardingBeatSpec | null {
    if (this.completed || this.dismissed) {
      return null;
    }
    const base = ONBOARDING_BEATS[this.currentBeatIndex];
    if (!base) {
      return null;
    }
    return {
      ...base,
      label: this.formatBeatLabel(base.id),
    };
  }

  /** Record a live player action to advance the 3-beat Turn-1 coach. Returns true if state advanced. */
  public recordAction(action: OnboardingBeatId): boolean {
    if (this.disposed || this.completed || this.dismissed) {
      return false;
    }
    const active = ONBOARDING_BEATS[this.currentBeatIndex];
    if (!active) {
      return false;
    }
    const actionBeat = ONBOARDING_BEATS.find((b) => b.id === action);
    if (!actionBeat || actionBeat.index < active.index) {
      return false;
    }
    for (let i = 0; i <= actionBeat.index; i++) {
      const b = ONBOARDING_BEATS[i];
      if (b) {
        this.completedSet.add(b.id);
      }
    }
    const nextIdx = actionBeat.index + 1;
    if (nextIdx >= ONBOARDING_BEATS.length) {
      this.completed = true;
      this.currentBeatIndex = ONBOARDING_BEATS.length;
    } else {
      this.currentBeatIndex = nextIdx;
    }
    this.syncVisuals();
    return true;
  }

  /** Instantly dismiss the 3-beat coach pill. */
  public dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    this.rootEl.classList.add("cs-hidden");
    this.syncVisuals();
    this.onDismiss?.();
  }

  /** Reset coach progression cleanly for a fresh match. */
  public reset(): void {
    this.currentBeatIndex = 0;
    this.completedSet.clear();
    this.completed = false;
    this.dismissed = false;
    this.lastRenderSig = "";
    this.syncVisuals();
  }

  /** Update visibility and active beat label for the current HUD frame. */
  public syncFrame(frame: OnboardingCoachFrame): void {
    if (this.disposed) return;

    // Auto-advance to Beat 3 when the local player enters RETREAT phase on Turn 1
    if (
      frame.phase === "RETREAT" &&
      frame.isMyTurn &&
      !this.completed &&
      !this.dismissed &&
      this.currentBeatIndex < 2
    ) {
      this.completedSet.add("move");
      this.completedSet.add("fire");
      this.currentBeatIndex = 2;
    }

    const active = this.getActiveBeat();
    const shouldShow =
      frame.enabled &&
      active !== null &&
      frame.turnNumber <= 1 &&
      frame.isMyTurn &&
      (frame.phase === "ACTIVE" || frame.phase === "RETREAT") &&
      !frame.isSpectator &&
      !frame.isReplay &&
      !frame.isShotCam &&
      !frame.legacyWalkthroughVisible;

    this.rootEl.classList.toggle("cs-hidden", !shouldShow);
    if (shouldShow) {
      this.syncVisuals();
    }
  }

  /** Remove the coach element cleanly from DOM. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootEl.remove();
  }

  private formatBeatLabel(id: OnboardingBeatId): string {
    const isTouchNarrow =
      typeof window !== "undefined" &&
      (window.innerWidth <= 640 ||
        Boolean(window.matchMedia?.("(pointer: coarse)")?.matches));
    if (isTouchNarrow) {
      if (id === "move") {
        return "1. DRAG STICK TO MOVE";
      }
      if (id === "fire") {
        return t("onboarding.beat.fire");
      }
      return "3. RETREAT OR BRACE";
    }
    if (id === "move") {
      return t("onboarding.beat.move", { key: this.moveKeyLabel });
    }
    if (id === "fire") {
      return t("onboarding.beat.fire");
    }
    return t("onboarding.beat.retreat", { key: this.retreatBraceKeyLabel });
  }

  private syncVisuals(): void {
    const active = this.getActiveBeat();
    const sig = `${this.currentBeatIndex}|${this.completed ? 1 : 0}|${this.dismissed ? 1 : 0}|${this.completedSet.size}|${this.moveKeyLabel}|${this.retreatBraceKeyLabel}`;
    if (sig === this.lastRenderSig) {
      return;
    }
    this.lastRenderSig = sig;
    if (active) {
      this.textEl.textContent = active.label;
      this.rootEl.dataset.beat = active.id;
    } else {
      this.rootEl.classList.add("cs-hidden");
    }
    for (let i = 0; i < this.pipEls.length; i++) {
      const pip = this.pipEls[i];
      const spec = ONBOARDING_BEATS[i];
      if (!pip || !spec) continue;
      pip.classList.toggle("cs-coach-pip-done", this.completedSet.has(spec.id));
      pip.classList.toggle(
        "cs-coach-pip-active",
        !this.completed && !this.dismissed && i === this.currentBeatIndex,
      );
    }
  }
}
