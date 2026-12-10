import { clamp } from "@critter/shared";

/** Callbacks invoked by TouchControls on mobile/tablet touch input. */
export interface TouchControlsCallbacks {
  onAimDelta: (deltaYaw: number, deltaPitch: number) => void;
  onJump: () => void;
  onToggleArcMode: () => void;
  onToggleOverviewZoom: () => void;
  onFireChargeStart: () => void;
  onFireChargeRelease: () => void;
  onFireChargeCancel: () => void;
}

/** Per-frame movement snapshot polled from the virtual touch thumbstick. */
export interface TouchMovementSnapshot {
  forward: number;
  right: number;
  glideHeld: boolean;
}

const STICK_MAX_RADIUS_PX = 44;
const TOUCH_AIM_SENSITIVITY = 0.0055;

/**
 * Lightweight multi-touch mobile/tablet control overlay for Critter Siege.
 * Auto-enables on coarse-pointer devices (`(pointer: coarse)`) or first `touchstart`,
 * providing a virtual left movement thumbstick, right-half drag-to-aim surface,
 * and ergonomic tactile buttons for Jump, Flat/Lob Arc, Overview Zoom, and Hold-to-Fire.
 */
export class TouchControls {
  private readonly parent: HTMLElement;
  private readonly callbacks: TouchControlsCallbacks;
  private readonly root: HTMLDivElement;
  private readonly stickZone: HTMLDivElement;
  private readonly stickKnob: HTMLDivElement;
  private readonly aimPad: HTMLDivElement;
  private readonly jumpBtn: HTMLButtonElement;
  private readonly arcBtn: HTMLButtonElement;
  private readonly zoomBtn: HTMLButtonElement;
  private readonly fireBtn: HTMLButtonElement;
  private readonly listenerAbort: AbortController | null =
    typeof AbortController === "function" ? new AbortController() : null;

  private touchDetected = false;
  private gameplayVisible = false;
  private sensitivity = 1.0;
  private invertY = false;

  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;
  private moveForward = 0;
  private moveRight = 0;
  private jumpHeld = false;

  private aimPointerId: number | null = null;
  private aimLastX = 0;
  private aimLastY = 0;

  private firePointerId: number | null = null;
  private fireDragCancelled = false;
  private disposed = false;

  private readonly onWindowTouchStartBound: EventListener;

  public constructor(parent: HTMLElement, callbacks: TouchControlsCallbacks) {
    this.parent = parent;
    this.callbacks = callbacks;

    const doc = parent.ownerDocument ?? document;
    this.root = doc.createElement("div");
    this.root.className = "cs-touch-layer cs-hidden";
    this.root.setAttribute("aria-label", "Touch Controls");
    this.root.innerHTML = `
      <div class="cs-touch-aim-pad" data-ref="touch-aim" aria-hidden="true"></div>
      <div class="cs-touch-stick-zone" data-ref="touch-stick" role="presentation">
        <div class="cs-touch-stick-base">
          <div class="cs-touch-stick-knob" data-ref="touch-knob"></div>
        </div>
      </div>
      <div class="cs-touch-actions">
        <div class="cs-touch-actions-row">
          <button type="button" class="cs-touch-btn cs-touch-btn-sm" data-ref="touch-arc" aria-label="Toggle Flat or High Lob Arc">FLAT / LOB</button>
          <button type="button" class="cs-touch-btn cs-touch-btn-sm" data-ref="touch-zoom" aria-label="Toggle Island Overview Zoom">ZOOM</button>
        </div>
        <div class="cs-touch-actions-row">
          <button type="button" class="cs-touch-btn cs-touch-btn-jump" data-ref="touch-jump" aria-label="Jump">JUMP</button>
          <button type="button" class="cs-touch-btn cs-touch-btn-fire" data-ref="touch-fire" aria-label="Hold to Stretch and Release to Fire">FIRE</button>
        </div>
      </div>
    `;

    this.stickZone = this.root.querySelector('[data-ref="touch-stick"]') as HTMLDivElement;
    this.stickKnob = this.root.querySelector('[data-ref="touch-knob"]') as HTMLDivElement;
    this.aimPad = this.root.querySelector('[data-ref="touch-aim"]') as HTMLDivElement;
    this.jumpBtn = this.root.querySelector('[data-ref="touch-jump"]') as HTMLButtonElement;
    this.arcBtn = this.root.querySelector('[data-ref="touch-arc"]') as HTMLButtonElement;
    this.zoomBtn = this.root.querySelector('[data-ref="touch-zoom"]') as HTMLButtonElement;
    this.fireBtn = this.root.querySelector('[data-ref="touch-fire"]') as HTMLButtonElement;

    this.parent.appendChild(this.root);

    this.touchDetected = this.detectCoarsePointer();

    this.onWindowTouchStartBound = () => {
      if (this.disposed) return;
      if (!this.touchDetected) {
        this.touchDetected = true;
        this.syncVisibility();
      }
    };
    const win = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (win) {
      const opts: AddEventListenerOptions = this.listenerAbort
        ? { passive: true, signal: this.listenerAbort.signal }
        : { passive: true };
      win.addEventListener("touchstart", this.onWindowTouchStartBound, opts);
    }

    this.bindStickEvents();
    this.bindAimEvents();
    this.bindButtonEvents();
    this.syncVisibility();
  }

  /** Return true if a touch or coarse-pointer device has been detected. */
  public isTouchDetected(): boolean {
    return this.touchDetected;
  }

  /** Show or hide touch controls based on whether active match gameplay is running. */
  public setVisible(visible: boolean): void {
    this.gameplayVisible = Boolean(visible);
    if (!this.gameplayVisible) {
      this.resetActiveTouches();
    }
    this.syncVisibility();
  }

  /** Update interactive enabled states for movement & firing buttons. */
  public setEnabledForGameplay(
    active: boolean,
    canMove: boolean,
    canFire: boolean,
  ): void {
    this.setVisible(active);
    this.jumpBtn.disabled = !canMove;
    this.fireBtn.disabled = !canFire;
    if (!canMove) {
      this.resetStick();
      this.jumpHeld = false;
    }
    if (!canFire && this.firePointerId !== null) {
      this.firePointerId = null;
      this.fireDragCancelled = false;
      this.fireBtn.classList.remove("cs-touch-pressed", "cs-touch-cancelling");
      this.fireBtn.textContent = "FIRE";
      this.callbacks.onFireChargeCancel();
    }
  }

  /** Sync aim sensitivity multiplier from user settings. */
  public setSensitivity(mult: number): void {
    if (Number.isFinite(mult)) {
      this.sensitivity = clamp(mult, 0.3, 2.5);
    }
  }

  /** Sync vertical Y-axis inversion from user settings. */
  public setInvertY(invert: boolean): void {
    this.invertY = Boolean(invert);
  }

  /** Poll current normalized virtual thumbstick movement and jump-glide hold state. */
  public getMovement(): TouchMovementSnapshot {
    return {
      forward: this.moveForward,
      right: this.moveRight,
      glideHeld: this.jumpHeld,
    };
  }

  /** Cleanly detach all listeners (via AbortController + fallback removeEventListener) and remove DOM overlay. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.listenerAbort?.abort();
    } catch {
      // Safe cleanup in restricted environments
    }
    const win =
      this.root.ownerDocument?.defaultView ??
      (typeof window !== "undefined" ? window : null);
    win?.removeEventListener("touchstart", this.onWindowTouchStartBound);
    this.resetActiveTouches();
    this.root.remove();
  }

  private listen(
    target: EventTarget | null | undefined,
    type: string,
    handler: (event: Event) => void,
  ): void {
    if (!target) return;
    const wrapped = (event: Event): void => {
      if (this.disposed) return;
      handler(event);
    };
    const opts: AddEventListenerOptions | undefined = this.listenerAbort
      ? { signal: this.listenerAbort.signal }
      : undefined;
    target.addEventListener(type, wrapped, opts);
  }

  private detectCoarsePointer(): boolean {
    try {
      const win =
        this.root.ownerDocument?.defaultView ??
        (typeof window !== "undefined" ? window : null);
      if (win && typeof win.matchMedia === "function") {
        return win.matchMedia("(pointer: coarse)").matches;
      }
    } catch {
      // Safe fallback in headless environments
    }
    return false;
  }

  private syncVisibility(): void {
    const show = this.touchDetected && this.gameplayVisible;
    this.root.classList.toggle("cs-hidden", !show);
  }

  private resetStick(): void {
    this.stickPointerId = null;
    this.moveForward = 0;
    this.moveRight = 0;
    this.stickKnob.style.transform = "translate(0px, 0px)";
  }

  private resetActiveTouches(): void {
    this.resetStick();
    this.aimPointerId = null;
    this.jumpHeld = false;
    if (this.firePointerId !== null) {
      this.firePointerId = null;
      this.fireDragCancelled = false;
      this.fireBtn.classList.remove("cs-touch-pressed", "cs-touch-cancelling");
      this.fireBtn.textContent = "FIRE";
      this.callbacks.onFireChargeCancel();
    }
  }

  private bindStickEvents(): void {
    this.listen(this.stickZone, "pointerdown", (ev: Event) => {
      const e = ev as PointerEvent;
      if (this.stickPointerId !== null) return;
      this.stickPointerId = e.pointerId;
      const rect = this.stickZone.getBoundingClientRect();
      this.stickOriginX = rect.left + rect.width * 0.5;
      this.stickOriginY = rect.top + rect.height * 0.5;
      try {
        this.stickZone.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore in synthetic pointer environments
      }
      this.updateStickFromPoint(e.clientX, e.clientY);
    });

    this.listen(this.stickZone, "pointermove", (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.stickPointerId) return;
      this.updateStickFromPoint(e.clientX, e.clientY);
    });

    const endStick = (ev: Event): void => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.stickPointerId) return;
      this.resetStick();
    };
    this.listen(this.stickZone, "pointerup", endStick);
    this.listen(this.stickZone, "pointercancel", endStick);
  }

  private updateStickFromPoint(clientX: number, clientY: number): void {
    const dx = clientX - this.stickOriginX;
    const dy = clientY - this.stickOriginY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(dist, STICK_MAX_RADIUS_PX);
    const nx = dist > 1e-4 ? (dx / dist) * (clampedDist / STICK_MAX_RADIUS_PX) : 0;
    const ny = dist > 1e-4 ? (dy / dist) * (clampedDist / STICK_MAX_RADIUS_PX) : 0;

    this.moveRight = clamp(nx, -1, 1);
    this.moveForward = clamp(-ny, -1, 1);
    const knobX = nx * STICK_MAX_RADIUS_PX;
    const knobY = ny * STICK_MAX_RADIUS_PX;
    this.stickKnob.style.transform = `translate(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px)`;
  }

  private bindAimEvents(): void {
    this.listen(this.aimPad, "pointerdown", (ev: Event) => {
      const e = ev as PointerEvent;
      if (this.aimPointerId !== null) return;
      this.aimPointerId = e.pointerId;
      this.aimLastX = e.clientX;
      this.aimLastY = e.clientY;
      try {
        this.aimPad.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore in synthetic pointer environments
      }
    });

    this.listen(this.aimPad, "pointermove", (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.aimPointerId) return;
      const dx = e.clientX - this.aimLastX;
      const dy = e.clientY - this.aimLastY;
      this.aimLastX = e.clientX;
      this.aimLastY = e.clientY;
      const sens = TOUCH_AIM_SENSITIVITY * this.sensitivity;
      const deltaYaw = -dx * sens;
      const deltaPitch = (this.invertY ? dy : -dy) * sens;
      if (deltaYaw !== 0 || deltaPitch !== 0) {
        this.callbacks.onAimDelta(deltaYaw, deltaPitch);
      }
    });

    const endAim = (ev: Event): void => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.aimPointerId) return;
      this.aimPointerId = null;
    };
    this.listen(this.aimPad, "pointerup", endAim);
    this.listen(this.aimPad, "pointercancel", endAim);
  }

  private bindButtonEvents(): void {
    this.listen(this.jumpBtn, "pointerdown", (ev: Event) => {
      if (this.jumpBtn.disabled) return;
      ev.preventDefault();
      this.jumpHeld = true;
      this.jumpBtn.classList.add("cs-touch-pressed");
      this.callbacks.onJump();
    });
    const endJump = (): void => {
      this.jumpHeld = false;
      this.jumpBtn.classList.remove("cs-touch-pressed");
    };
    this.listen(this.jumpBtn, "pointerup", endJump);
    this.listen(this.jumpBtn, "pointercancel", endJump);
    this.listen(this.jumpBtn, "pointerleave", endJump);

    this.listen(this.arcBtn, "click", () => {
      this.callbacks.onToggleArcMode();
    });

    this.listen(this.zoomBtn, "click", () => {
      this.callbacks.onToggleOverviewZoom();
    });

    const isOutsideFireCancel = (e: PointerEvent): boolean => {
      if (
        typeof this.fireBtn.getBoundingClientRect !== "function" ||
        typeof e.clientX !== "number" ||
        typeof e.clientY !== "number"
      ) {
        return false;
      }
      const rect = this.fireBtn.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return false;
      }
      const dx =
        e.clientX < rect.left
          ? rect.left - e.clientX
          : e.clientX > rect.right
            ? e.clientX - rect.right
            : 0;
      const dy =
        e.clientY < rect.top
          ? rect.top - e.clientY
          : e.clientY > rect.bottom
            ? e.clientY - rect.bottom
            : 0;
      return Math.hypot(dx, dy) > 64;
    };

    this.listen(this.fireBtn, "pointerdown", (ev: Event) => {
      const e = ev as PointerEvent;
      if (this.fireBtn.disabled || this.firePointerId !== null) {
        return;
      }
      e.preventDefault();
      this.firePointerId = e.pointerId;
      this.fireDragCancelled = false;
      this.fireBtn.classList.add("cs-touch-pressed");
      this.fireBtn.classList.remove("cs-touch-cancelling");
      this.fireBtn.textContent = "FIRE";
      try {
        this.fireBtn.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore in synthetic pointer environments
      }
      this.callbacks.onFireChargeStart();
    });

    this.listen(this.fireBtn, "pointermove", (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.firePointerId) return;
      const outside = isOutsideFireCancel(e);
      if (outside !== this.fireDragCancelled) {
        this.fireDragCancelled = outside;
        this.fireBtn.classList.toggle("cs-touch-cancelling", outside);
        this.fireBtn.textContent = outside ? "CANCEL" : "FIRE";
      }
    });

    this.listen(this.fireBtn, "pointerup", (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.firePointerId) return;
      const cancelled = this.fireDragCancelled || isOutsideFireCancel(e);
      this.firePointerId = null;
      this.fireDragCancelled = false;
      this.fireBtn.classList.remove("cs-touch-pressed", "cs-touch-cancelling");
      this.fireBtn.textContent = "FIRE";
      if (cancelled) {
        this.callbacks.onFireChargeCancel();
      } else {
        this.callbacks.onFireChargeRelease();
      }
    });

    this.listen(this.fireBtn, "pointercancel", (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== this.firePointerId) return;
      this.firePointerId = null;
      this.fireDragCancelled = false;
      this.fireBtn.classList.remove("cs-touch-pressed", "cs-touch-cancelling");
      this.fireBtn.textContent = "FIRE";
      this.callbacks.onFireChargeCancel();
    });
  }
}
