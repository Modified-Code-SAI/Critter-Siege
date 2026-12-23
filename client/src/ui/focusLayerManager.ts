/**
 * AAA UI Focus, Modal Layer Stack, Non-Jumping Panel & Glyph Manager
 * Ported from /design-game recipes/ui-menus/ui_focus_and_layer_manager.mjs
 */

const FOCUSABLE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const TEXT_OR_RANGE_INPUTS = new Set([
  "range",
  "text",
  "search",
  "number",
  "email",
  "password",
  "url",
  "tel",
]);

export type InputKind = "keyboard" | "gamepad" | "pointer";
export type GlyphMode = "kbm" | "xbox" | "dualsense" | "switch" | "touch";
export type GlyphOverride = "auto" | GlyphMode;

export interface FocusableElementLike {
  disabled?: boolean;
  hidden?: boolean;
  tabIndex?: number;
  tagName?: string;
  type?: string;
  style?: { display?: string; visibility?: string };
  focus?: (opts?: { preventScroll?: boolean }) => void;
  blur?: () => void;
  getAttribute?: (name: string) => string | null;
  querySelector?: (sel: string) => FocusableElementLike | null;
  querySelectorAll?: (sel: string) => Iterable<FocusableElementLike>;
  contains?: (other: unknown) => boolean;
  focusableElements?: FocusableElementLike[];
}

export interface DocumentLike {
  activeElement?: FocusableElementLike | null;
  body?: FocusableElementLike | null;
  addEventListener?: (
    type: string,
    fn: (ev: unknown) => void,
    capture?: boolean,
  ) => void;
  removeEventListener?: (
    type: string,
    fn: (ev: unknown) => void,
    capture?: boolean,
  ) => void;
}

export interface WindowLike {
  navigator?: {
    getGamepads?: () => readonly (GamepadLikeLite | null | undefined)[];
  };
  addEventListener?: (
    type: string,
    fn: (ev: unknown) => void,
    capture?: boolean,
  ) => void;
  removeEventListener?: (
    type: string,
    fn: (ev: unknown) => void,
    capture?: boolean,
  ) => void;
}

export interface GamepadLikeLite {
  id?: string;
  buttons?: readonly ({ pressed?: boolean; value?: number } | null | undefined)[];
  axes?: readonly number[];
}

export interface LayerSpec {
  id: string;
  el?: FocusableElementLike | null;
  modal?: boolean;
  opaque?: boolean;
  openedBy?: InputKind;
  initialFocus?: FocusableElementLike | null;
  autofocusSelector?: string;
  onEscape?: (() => void) | null;
  onClose?: ((reason: string) => void) | null;
  transitionMs?: number;
}

export interface LayerEntry {
  readonly id: string;
  readonly el: FocusableElementLike | null;
  readonly modal: boolean;
  readonly opaque: boolean;
  readonly onEscape: (() => void) | null;
  readonly onClose: ((reason: string) => void) | null;
  readonly prevFocus: FocusableElementLike | null;
  readonly openedBy: InputKind;
  readonly hoverGuard: HoverGuardHandle;
}

export interface HoverGuardHandle {
  activate: (atTime?: number) => void;
  settle: () => void;
  progress: (atTime?: number) => number;
  isBlocked: (atTime?: number) => boolean;
  shouldIgnoreHover: (atTime?: number) => boolean;
  getPointerEvents: (atTime?: number) => "none" | "auto";
}

function defaultNow(): number {
  if (
    typeof performance !== "undefined" &&
    typeof performance.now === "function"
  ) {
    return performance.now();
  }
  return Date.now();
}

function isFocusable(el: FocusableElementLike | null | undefined): el is FocusableElementLike {
  if (!el || typeof el.focus !== "function") return false;
  if (el.disabled === true) return false;
  if (el.hidden === true) return false;
  if (typeof el.getAttribute === "function") {
    if (el.getAttribute("aria-hidden") === "true") return false;
    const dis = el.getAttribute("disabled");
    if (dis !== null && dis !== undefined) return false;
    const ti = el.getAttribute("tabindex");
    if (ti !== null && ti !== undefined && Number(ti) < 0) return false;
  } else if (typeof el.tabIndex === "number" && el.tabIndex < 0) {
    return false;
  }
  if (
    el.style &&
    (el.style.display === "none" || el.style.visibility === "hidden")
  ) {
    return false;
  }
  return true;
}

export function getFocusableElements(
  container: FocusableElementLike | null | undefined,
): FocusableElementLike[] {
  if (!container) return [];
  if (typeof container.querySelectorAll === "function") {
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      isFocusable,
    );
  }
  if (Array.isArray(container.focusableElements)) {
    return container.focusableElements.filter(isFocusable);
  }
  return [];
}

export function trapTab(
  event: { key?: string; shiftKey?: boolean; preventDefault?: () => void } | null,
  container: FocusableElementLike | null | undefined,
  documentRef: DocumentLike | null = null,
): boolean {
  if (!event || event.key !== "Tab" || !container) return false;
  const items = getFocusableElements(container);
  if (items.length === 0) {
    event.preventDefault?.();
    return true;
  }
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return false;
  const active = documentRef ? documentRef.activeElement ?? null : null;
  const inside = active ? items.indexOf(active) : -1;

  if (event.shiftKey) {
    if (active === first || inside === -1) {
      event.preventDefault?.();
      last.focus?.({ preventScroll: true });
      return true;
    }
  } else if (active === last || inside === -1) {
    event.preventDefault?.();
    first.focus?.({ preventScroll: true });
    return true;
  }
  return false;
}

export function isNativeArrowKeyTarget(
  target: FocusableElementLike | null | undefined,
  key: string,
): boolean {
  if (!target) return false;
  const tag = String(target.tagName || "").toUpperCase();
  const isLR = key === "ArrowLeft" || key === "ArrowRight";
  const isUD = key === "ArrowUp" || key === "ArrowDown";
  if (tag === "TEXTAREA" || tag === "SELECT") return isLR || isUD;
  if (tag === "INPUT") {
    const type = String(target.type || "text").toLowerCase();
    if (TEXT_OR_RANGE_INPUTS.has(type)) return isLR;
  }
  return false;
}

export function slideInHoverGuard(opts?: {
  durationMs?: number;
  settleFraction?: number;
  now?: () => number;
}): HoverGuardHandle {
  const now = opts?.now ?? defaultNow;
  const safeDuration = Math.max(0, Number(opts?.durationMs ?? 220) || 0);
  const threshold = Math.min(
    1,
    Math.max(0, Number(opts?.settleFraction ?? 0.85) || 0.85),
  );
  let startedAt: number | null = null;
  let settled = false;

  const progress = (atTime = now()): number => {
    if (settled || safeDuration === 0) return 1;
    if (startedAt === null) return 1;
    const t = (atTime - startedAt) / safeDuration;
    return Math.min(1, Math.max(0, t));
  };

  const isBlocked = (atTime = now()): boolean => progress(atTime) < threshold;

  return {
    activate(atTime = now()) {
      startedAt = atTime;
      settled = safeDuration === 0;
    },
    settle() {
      settled = true;
    },
    progress,
    isBlocked,
    shouldIgnoreHover: isBlocked,
    getPointerEvents(atTime = now()) {
      return isBlocked(atTime) ? "none" : "auto";
    },
  };
}

export function classifyGamepadId(idString = ""): "dualsense" | "switch" | "xbox" {
  const s = String(idString).toLowerCase();
  if (
    s.includes("054c") ||
    s.includes("dualsense") ||
    s.includes("dualshock") ||
    s.includes("playstation")
  ) {
    return "dualsense";
  }
  if (
    s.includes("057e") ||
    s.includes("switch") ||
    s.includes("joy-con") ||
    s.includes("pro controller")
  ) {
    return "switch";
  }
  return "xbox";
}

export function createInputGlyphDetector(opts?: {
  windowRef?: WindowLike | null;
  stickDeadzone?: number;
  debounceMs?: number;
  onChange?: ((glyph: GlyphMode, prev: GlyphMode) => void) | null;
  now?: () => number;
}) {
  const windowRef = opts?.windowRef ?? null;
  const deadzone = Math.max(
    0.05,
    Math.min(0.95, Number(opts?.stickDeadzone ?? 0.25) || 0.25),
  );
  const cooldown = Math.max(0, Number(opts?.debounceMs ?? 180) || 0);
  const onChange = opts?.onChange ?? null;
  const now = opts?.now ?? defaultNow;

  let detected: GlyphMode = "kbm";
  let override: GlyphOverride = "auto";
  let lastSwapMs = -Infinity;

  const getEffectiveGlyph = (): GlyphMode =>
    override === "auto" ? detected : override;

  const commit = (
    next: GlyphMode,
    force = false,
    atTime = now(),
  ): boolean => {
    if (next === detected) return false;
    if (!force && atTime - lastSwapMs < cooldown) return false;
    const prev = getEffectiveGlyph();
    detected = next;
    lastSwapMs = atTime;
    const eff = getEffectiveGlyph();
    if (typeof onChange === "function" && eff !== prev) onChange(eff, prev);
    return true;
  };

  return {
    getGlyphMode: () => detected,
    getOverride: () => override,
    getEffectiveGlyph,
    setOverride(mode: GlyphOverride = "auto") {
      const allowed = new Set<GlyphOverride>([
        "auto",
        "kbm",
        "xbox",
        "dualsense",
        "switch",
        "touch",
      ]);
      const next: GlyphOverride = allowed.has(mode) ? mode : "auto";
      const prev = getEffectiveGlyph();
      override = next;
      const eff = getEffectiveGlyph();
      if (typeof onChange === "function" && eff !== prev) onChange(eff, prev);
    },
    handleKeyEvent(atTime = now()) {
      return commit("kbm", false, atTime);
    },
    handlePointerEvent(
      event: { pointerType?: string } | null = null,
      atTime = now(),
    ) {
      const pType = String(event?.pointerType || "mouse").toLowerCase();
      return commit(pType === "touch" ? "touch" : "kbm", false, atTime);
    },
    pollGamepads(
      padsOverride: readonly (GamepadLikeLite | null | undefined)[] | null = null,
      atTime = now(),
    ) {
      const pads =
        padsOverride ?? windowRef?.navigator?.getGamepads?.() ?? [];
      for (const pad of pads) {
        if (!pad) continue;
        const buttons = Array.isArray(pad.buttons) ? pad.buttons : [];
        const axes = Array.isArray(pad.axes) ? pad.axes : [];
        const pressed = buttons.some(
          (b) => Boolean(b && (b.pressed || (b.value ?? 0) > 0.5)),
        );
        let maxStick = 0;
        for (let i = 0; i < axes.length; i += 2) {
          const ax = Number(axes[i] || 0);
          const ay = Number(axes[i + 1] || 0);
          const mag = Math.hypot(ax, ay);
          if (mag > maxStick) maxStick = mag;
        }
        if (pressed || maxStick >= deadzone) {
          return commit(classifyGamepadId(pad.id), false, atTime);
        }
      }
      return false;
    },
  };
}

export interface LayerManagerOptions {
  documentRef?: DocumentLike | null;
  windowRef?: WindowLike | null;
  onLayerChange?: ((info: LayerSnapshot) => void) | null;
  onGlyphChange?: ((glyph: GlyphMode, prev: GlyphMode) => void) | null;
  stickDeadzone?: number;
  debounceMs?: number;
  hoverGuardMs?: number;
  now?: () => number;
}

export interface LayerSnapshot {
  readonly action: string;
  readonly layer: LayerEntry | null;
  readonly top: LayerEntry | null;
  readonly stack: readonly LayerEntry[];
  readonly size: number;
  readonly modalOpen: boolean;
  readonly opaqueOpen: boolean;
  readonly lastInputKind: InputKind;
}

export function createLayerAndFocusManager(options: LayerManagerOptions = {}) {
  const documentRef = options.documentRef ?? null;
  const windowRef = options.windowRef ?? null;
  const onLayerChange = options.onLayerChange ?? null;
  const hoverGuardMs = options.hoverGuardMs ?? 220;
  const now = options.now ?? defaultNow;

  const stack: LayerEntry[] = [];
  let lastInputKind: InputKind = "keyboard";

  const glyphDetector = createInputGlyphDetector({
    windowRef,
    stickDeadzone: options.stickDeadzone ?? 0.25,
    debounceMs: options.debounceMs ?? 180,
    onChange: options.onGlyphChange ?? null,
    now,
  });

  const snapshot = (action: string, layer: LayerEntry | null = null): LayerSnapshot => ({
    action,
    layer,
    top: stack[stack.length - 1] ?? null,
    stack: stack.slice(),
    size: stack.length,
    modalOpen: stack.some((item) => item.modal),
    opaqueOpen: stack.some((item) => item.opaque),
    lastInputKind,
  });

  const emit = (action: string, layer: LayerEntry | null = null): void => {
    onLayerChange?.(snapshot(action, layer));
  };

  const containsElement = (
    container: FocusableElementLike | null,
    target: FocusableElementLike | null,
  ): boolean => {
    if (!container || !target) return false;
    if (container === target) return true;
    if (typeof container.contains === "function") return container.contains(target);
    if (Array.isArray(container.focusableElements)) {
      return container.focusableElements.includes(target);
    }
    return false;
  };

  const recordInput = (
    kind: InputKind,
    event: { pointerType?: string } | null = null,
  ): void => {
    if (kind === "pointer") {
      lastInputKind = "pointer";
      glyphDetector.handlePointerEvent(event);
    } else if (kind === "gamepad") {
      lastInputKind = "gamepad";
    } else {
      lastInputKind = "keyboard";
      glyphDetector.handleKeyEvent();
    }
  };

  const restoreFocusAfterPop = (entry: LayerEntry): string => {
    const remainingTop = stack[stack.length - 1] ?? null;
    const hasMenuUnderneath = stack.some((item) => item.modal || item.opaque);
    const openedByPointer = entry.openedBy === "pointer";

    if (openedByPointer) {
      if (hasMenuUnderneath && remainingTop) {
        if (
          entry.prevFocus &&
          containsElement(remainingTop.el, entry.prevFocus) &&
          isFocusable(entry.prevFocus)
        ) {
          entry.prevFocus.focus?.({ preventScroll: true });
          return "restored-underneath";
        }
        const fallback = getFocusableElements(remainingTop.el)[0];
        if (fallback) {
          fallback.focus?.({ preventScroll: true });
          return "focused-top-fallback";
        }
      }
      documentRef?.activeElement?.blur?.();
      documentRef?.body?.focus?.({ preventScroll: true });
      return "blurred-to-world";
    }

    if (entry.prevFocus && isFocusable(entry.prevFocus)) {
      const targetOk =
        !remainingTop ||
        !remainingTop.modal ||
        containsElement(remainingTop.el, entry.prevFocus);
      if (targetOk) {
        entry.prevFocus.focus?.({ preventScroll: true });
        return "restored-opener";
      }
    }
    if (remainingTop) {
      const fallback = getFocusableElements(remainingTop.el)[0];
      if (fallback) {
        fallback.focus?.({ preventScroll: true });
        return "focused-top-fallback";
      }
    }
    return "none";
  };

  const push = (layer: LayerSpec): LayerEntry => {
    if (!layer || !layer.id) {
      throw new Error("Layer requires a non-empty string id");
    }
    const existingIdx = stack.findIndex((item) => item.id === layer.id);
    if (existingIdx !== -1) {
      stack.splice(existingIdx, 1);
    }
    const openedBy = layer.openedBy ?? lastInputKind;
    const prevFocus = documentRef ? (documentRef.activeElement ?? null) : null;
    const hoverGuard = slideInHoverGuard({
      durationMs: layer.transitionMs ?? hoverGuardMs,
      settleFraction: 0.85,
      now,
    });
    hoverGuard.activate();

    const entry: LayerEntry = {
      id: layer.id,
      el: layer.el ?? null,
      modal: layer.modal !== false,
      opaque: Boolean(layer.opaque),
      onEscape: layer.onEscape ?? null,
      onClose: layer.onClose ?? null,
      prevFocus,
      openedBy,
      hoverGuard,
    };

    stack.push(entry);

    const autofocusTarget =
      layer.initialFocus ||
      entry.el?.querySelector?.(layer.autofocusSelector || "[data-autofocus]") ||
      getFocusableElements(entry.el)[0] ||
      null;
    autofocusTarget?.focus?.({ preventScroll: true });

    emit("push", entry);
    return entry;
  };

  const pop = (
    idOrReason?: string,
    reason = "close",
  ): { entry: LayerEntry; focusOutcome: string } | null => {
    if (stack.length === 0) return null;
    let index = stack.length - 1;
    let closeReason = reason;

    if (typeof idOrReason === "string") {
      const match = stack.findIndex((item) => item.id === idOrReason);
      if (match !== -1) {
        index = match;
      } else {
        closeReason = idOrReason;
      }
    }

    const [entry] = stack.splice(index, 1);
    if (!entry) return null;
    entry.onClose?.(closeReason);
    const focusOutcome =
      index === stack.length ? restoreFocusAfterPop(entry) : "background-removed";
    emit("pop", entry);
    return { entry, focusOutcome };
  };

  const popAll = (reason = "reset"): LayerEntry[] => {
    const removed: LayerEntry[] = [];
    while (stack.length > 0) {
      const res = pop(reason);
      if (res) removed.push(res.entry);
    }
    return removed;
  };

  const handleKeyDown = (event: {
    key?: string;
    shiftKey?: boolean;
    target?: FocusableElementLike | null;
    preventDefault?: () => void;
  }): { handled: boolean; action: string } => {
    if (!event) return { handled: false, action: "noop" };
    recordInput("keyboard");

    const top = stack[stack.length - 1] ?? null;
    if (!top) return { handled: false, action: "passthrough" };

    if (event.key === "Escape" || event.key === "BrowserBack") {
      event.preventDefault?.();
      if (typeof top.onEscape === "function") {
        top.onEscape();
        return { handled: true, action: "escape-callback" };
      }
      pop(top.id, "escape");
      return { handled: true, action: "escape-pop" };
    }

    if (event.key === "Tab" && top.modal) {
      const trapped = trapTab(event, top.el, documentRef);
      return { handled: trapped, action: trapped ? "tab-trap" : "tab-passthrough" };
    }

    if (isNativeArrowKeyTarget(event.target, event.key ?? "")) {
      return { handled: false, action: "native-control" };
    }

    return { handled: false, action: "passthrough" };
  };

  const handleBackButton = (): boolean => {
    recordInput("gamepad");
    const top = stack[stack.length - 1] ?? null;
    if (!top) return false;
    if (typeof top.onEscape === "function") {
      top.onEscape();
      return true;
    }
    pop(top.id, "gamepad-back");
    return true;
  };

  const attach = (): (() => void) => {
    const onPointerDown = (e: unknown) =>
      recordInput("pointer", e as { pointerType?: string });
    const onKeyDown = (e: unknown) =>
      handleKeyDown(
        e as {
          key?: string;
          shiftKey?: boolean;
          target?: FocusableElementLike | null;
          preventDefault?: () => void;
        },
      );

    if (windowRef?.addEventListener) {
      windowRef.addEventListener("pointerdown", onPointerDown, true);
      windowRef.addEventListener("keydown", onKeyDown, true);
    } else if (documentRef?.addEventListener) {
      documentRef.addEventListener("pointerdown", onPointerDown, true);
      documentRef.addEventListener("keydown", onKeyDown, true);
    }

    return () => {
      if (windowRef?.removeEventListener) {
        windowRef.removeEventListener("pointerdown", onPointerDown, true);
        windowRef.removeEventListener("keydown", onKeyDown, true);
      } else if (documentRef?.removeEventListener) {
        documentRef.removeEventListener("pointerdown", onPointerDown, true);
        documentRef.removeEventListener("keydown", onKeyDown, true);
      }
    };
  };

  return {
    push,
    pop,
    popAll,
    clear: popAll,
    top: () => stack[stack.length - 1] ?? null,
    has: (id: string) => stack.some((item) => item.id === id),
    size: () => stack.length,
    list: () => stack.slice(),
    isModalOpen: () => stack.some((item) => item.modal),
    isOpaqueOpen: () => stack.some((item) => item.opaque),
    getLastInputKind: () => lastInputKind,
    recordInput,
    handleKeyDown,
    handleBackButton,
    trapTab: (
      event: { key?: string; shiftKey?: boolean; preventDefault?: () => void },
      container: FocusableElementLike | null = null,
    ) => trapTab(event, container ?? stack[stack.length - 1]?.el, documentRef),
    glyphDetector,
    slideInHoverGuard,
    attach,
  };
}

export type LayerAndFocusManager = ReturnType<typeof createLayerAndFocusManager>;
