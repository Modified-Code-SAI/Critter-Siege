import type { CritterState, GameMode, TurnPhase } from "@critter/shared";
import {
  getBraceSvgIcon,
  getShapeMarkerSvg,
  getUiIcon,
  type ShapeMarkerKind,
} from "./icons.js";

/** Concise 2-word auto-fading contextual gameplay action prompt key. */
export type ContextPromptKind = "fire" | "jump" | "brace" | "lob" | "none";

/** Rendered text & keycap payload for a 2-word contextual gameplay action prompt. */
export interface ContextPromptSpec {
  readonly kind: Exclude<ContextPromptKind, "none">;
  readonly keycap: string;
  readonly verb: string;
}

const CONTEXT_PROMPTS: Readonly<
  Record<Exclude<ContextPromptKind, "none">, ContextPromptSpec>
> = {
  fire: { kind: "fire", keycap: "HOLD LMB", verb: "FIRE" },
  jump: { kind: "jump", keycap: "SPACE", verb: "JUMP" },
  brace: { kind: "brace", keycap: "B", verb: "BRACE" },
  lob: { kind: "lob", keycap: "C", verb: "LOB" },
};

/**
 * Resolve a colorblind-safe geometric shape marker (`circle`, `triangle`, `diamond`, `square`)
 * for a critter based on local ownership, team affiliation, elite archetype, or FFA rival seat.
 */
export function resolveCritterShapeMarker(
  critter: Pick<CritterState, "id" | "team" | "archetype" | "seatIndex">,
  localPlayerId: string | null,
  mode: GameMode,
): { shape: ShapeMarkerKind; danger: boolean; label: string } {
  if (localPlayerId !== null && critter.id === localPlayerId) {
    return { shape: "circle", danger: false, label: "Your Critter" };
  }
  if (critter.archetype === "guild_demolisher") {
    return { shape: "square", danger: true, label: "Demolisher Enemy" };
  }
  if (critter.archetype === "guild_sniper") {
    return { shape: "diamond", danger: false, label: "Sharpshooter Enemy" };
  }
  if (critter.archetype === "guild_sapper") {
    return { shape: "triangle", danger: false, label: "Sapper Enemy" };
  }
  if (mode === "2v2" || mode === "gauntlet") {
    if (critter.team === "A") {
      return { shape: "circle", danger: false, label: "Team A Ally" };
    }
    return { shape: "triangle", danger: false, label: "Team B Enemy" };
  }
  const rivalShapes: readonly ShapeMarkerKind[] = [
    "triangle",
    "diamond",
    "square",
  ];
  const idx = Math.abs(critter.seatIndex ?? 1) % rivalShapes.length;
  const shape = rivalShapes[idx] ?? "triangle";
  return { shape, danger: false, label: "Rival Critter" };
}

/**
 * Render an inline geometric shape-coded marker badge paired with colorblind-safe contrast.
 */
export function renderShapeMarkerBadgeHtml(
  shape: ShapeMarkerKind,
  color: string,
  options: { size?: number; danger?: boolean; title?: string } = {},
): string {
  const dangerClass = options.danger ? " cs-shape-danger" : "";
  return `<span class="cs-shape-marker${dangerClass}" data-shape="${shape}">${getShapeMarkerSvg(shape, { size: options.size ?? 12, color, danger: options.danger, title: options.title })}</span>`;
}

/**
 * Render the compact circular SVG wind compass dial + rotating arrow + numeric speed readout.
 * Keeps `data-ref="wind-widget"`, `data-ref="wind-arrow"`, and `data-ref="wind-speed"` intact.
 */
export function renderWindCompassMarkup(): string {
  return `
    <div class="cs-wind-widget cs-wind-dial" data-ref="wind-widget" data-strength="calm" title="Wind direction (camera-aligned) &amp; speed">
      <svg class="cs-wind-dial-ring" viewBox="0 0 32 32" width="26" height="26" fill="none" aria-hidden="true">
        <circle cx="16" cy="16" r="14.2" fill="rgba(11,15,24,0.72)" stroke="rgba(212,161,78,0.68)" stroke-width="1.5"/>
        <circle cx="16" cy="16" r="11.2" stroke="rgba(244,239,228,0.16)" stroke-width="0.9" stroke-dasharray="2 2.4"/>
        <path d="M16 1.8v3.2M16 27v3.2M1.8 16h3.2M27 16h3.2" stroke="rgba(245,196,105,0.78)" stroke-width="1.35" stroke-linecap="round"/>
      </svg>
      <div class="cs-wind-arrow" data-ref="wind-arrow">
        ${getUiIcon("wind", 14)}
      </div>
      <span class="cs-wind-speed" data-ref="wind-speed">0.0</span>
    </div>
  `;
}

/**
 * Render the Retreat-phase `[B] BRACE` action pill (`-40% KB / -20% SPLASH`).
 */
export function renderRetreatBraceButtonMarkup(): string {
  return `
    <button type="button" tabindex="-1" class="cs-retreat-brace-btn cs-glass cs-hidden" data-ref="retreat-brace-btn" title="Retreat Brace: Anchor position for -40% knockback &amp; -20% splash damage (B)">
      <span class="cs-brace-icon">${getBraceSvgIcon(16)}</span>
      <span class="cs-brace-copy">
        <span class="cs-brace-title">BRACE</span>
        <span class="cs-brace-meta">-40% KB / -20% SPLASH</span>
      </span>
      <kbd data-ref="retreat-brace-kbd">B</kbd>
    </button>
  `;
}

/**
 * Update the delayed white hit-damage trail (`cs-hp-ghost hp-trail-fill`) cleanly:
 * snaps instantly on heal/reset, trails smoothly on damage.
 */
export function syncDelayedHpTrail(
  trailEl: HTMLElement | null,
  hpPct: number,
  prevHpPct: number,
): void {
  if (!trailEl) return;
  const clamped = Math.max(0, Math.min(100, hpPct));
  trailEl.classList.toggle("cs-hp-ghost-snap", clamped >= prevHpPct);
  trailEl.style.width = `${clamped.toFixed(1)}%`;
}

/**
 * Auto-fading 2-word contextual action prompt pill (`[HOLD LMB] FIRE`, `[SPACE] JUMP`, `[B] BRACE`, `[C] LOB`).
 * Prevents persistent multi-sentence keybind walls during active gameplay.
 */
export class ContextPromptController {
  private readonly el: HTMLDivElement;
  private lastKind: ContextPromptKind = "none";
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;
  private fadedOut = false;
  private disposed = false;

  public constructor(parent: HTMLElement) {
    const doc = parent.ownerDocument ?? document;
    this.el = doc.createElement("div");
    this.el.className = "cs-context-prompt cs-glass cs-hidden";
    this.el.setAttribute("data-ref", "context-prompt");
    this.el.setAttribute("aria-live", "polite");
    parent.appendChild(this.el);
  }

  /** Return the underlying prompt element. */
  public getElement(): HTMLDivElement {
    return this.el;
  }

  /** Evaluate and display the most relevant 2-word prompt for the current turn state, auto-fading after 3.5s. */
  public sync(input: {
    phase: TurnPhase;
    isMyTurn: boolean;
    canFireNow: boolean;
    canRetreatBrace: boolean;
    charging: boolean;
    aimLandsInWater: boolean;
    isShotCam: boolean;
    isSpectator: boolean;
    isReplay: boolean;
    armoryOpen: boolean;
    turnNumber: number;
  }): void {
    if (this.disposed) return;

    let nextKind: ContextPromptKind = "none";
    if (
      !input.isShotCam &&
      !input.isSpectator &&
      !input.isReplay &&
      !input.armoryOpen &&
      input.isMyTurn
    ) {
      if (input.phase === "RETREAT" && input.canRetreatBrace) {
        nextKind = "brace";
      } else if (input.phase === "ACTIVE" && input.canFireNow) {
        if (input.aimLandsInWater && input.charging) {
          nextKind = "lob";
        } else if (!input.charging && input.turnNumber <= 1) {
          nextKind = "fire";
        }
      }
    }

    if (nextKind === "none") {
      this.clearFadeTimer();
      this.lastKind = "none";
      this.fadedOut = false;
      this.el.classList.add("cs-hidden");
      return;
    }

    if (nextKind !== this.lastKind) {
      this.lastKind = nextKind;
      this.fadedOut = false;
      const spec = CONTEXT_PROMPTS[nextKind];
      this.el.dataset.promptKind = spec.kind;
      this.el.innerHTML = `<kbd>${spec.keycap}</kbd><span>${spec.verb}</span>`;
      this.el.classList.remove("cs-hidden", "cs-context-faded");
      this.clearFadeTimer();
      this.fadeTimer = setTimeout(() => {
        this.fadeTimer = null;
        this.fadedOut = true;
        this.el.classList.add("cs-context-faded", "cs-hidden");
      }, 3500);
    } else if (this.fadedOut) {
      this.el.classList.add("cs-hidden");
    }
  }

  /** Show a specific 2-word prompt explicitly (e.g., `[SPACE] JUMP` near a chasm). */
  public triggerPrompt(kind: Exclude<ContextPromptKind, "none">): void {
    if (this.disposed) return;
    this.lastKind = kind;
    this.fadedOut = false;
    const spec = CONTEXT_PROMPTS[kind];
    this.el.dataset.promptKind = spec.kind;
    this.el.innerHTML = `<kbd>${spec.keycap}</kbd><span>${spec.verb}</span>`;
    this.el.classList.remove("cs-hidden", "cs-context-faded");
    this.clearFadeTimer();
    this.fadeTimer = setTimeout(() => {
      this.fadeTimer = null;
      this.fadedOut = true;
      this.el.classList.add("cs-context-faded", "cs-hidden");
    }, 3500);
  }

  /** Reset prompt state cleanly between matches. */
  public reset(): void {
    this.clearFadeTimer();
    this.lastKind = "none";
    this.fadedOut = false;
    this.el.classList.add("cs-hidden");
    this.el.classList.remove("cs-context-faded");
  }

  /** Tear down timer and DOM node. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearFadeTimer();
    this.el.remove();
  }

  private clearFadeTimer(): void {
    if (this.fadeTimer !== null) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
  }
}

/** Count whitespace-separated human-readable words in a UI text string (excluding pure punctuation). */
export function countWordsInText(text: string): number {
  const tokens = text
    .replace(/<[^>]*>/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ""))
    .filter((t) => /[A-Za-z]/.test(t));
  return tokens.length;
}

/**
 * Count visible human-readable words inside the active gameplay HUD chrome
 * (ignoring hidden elements `.cs-hidden`, SVG `<title>`/`<svg>` internals, and closed popovers).
 */
export function countVisibleGameplayHudWords(gameLayer: HTMLElement): number {
  let total = 0;
  const walk = (node: HTMLElement): void => {
    if (
      node.classList?.contains("cs-hidden") ||
      node.getAttribute?.("hidden") !== null ||
      node.getAttribute?.("aria-hidden") === "true" ||
      node.tagName?.toUpperCase() === "SVG"
    ) {
      return;
    }
    const children = Array.from(node.children ?? []) as HTMLElement[];
    if (children.length === 0) {
      total += countWordsInText(node.textContent ?? "");
      return;
    }
    for (const child of children) {
      walk(child);
    }
  };
  walk(gameLayer);
  return total;
}
