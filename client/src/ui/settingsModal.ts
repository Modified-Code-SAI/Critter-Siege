import {
  BINDABLE_ACTIONS,
  COLORBLIND_MODES,
  formatKeyCodeLabel,
  isColorblindMode,
  type BindableAction,
  type ColorblindMode,
  type SettingsStore,
  type UserSettings,
} from "../profile/settingsStore.js";
import {
  isGraphicsQuality,
  type GraphicsQuality,
} from "../scene/graphicsConfig.js";

/** Supported Settings modal category tabs. */
export type SettingsTabId = "graphics" | "audio" | "controls" | "accessibility";

/** Ordered list of Settings modal category tabs. */
export const SETTINGS_TABS: readonly SettingsTabId[] = [
  "graphics",
  "audio",
  "controls",
  "accessibility",
] as const;

/** Configuration options for {@link SettingsModal}. */
export interface SettingsModalOptions {
  store: SettingsStore;
  onOpenChange?: (open: boolean) => void;
  onPlayUiClick?: () => void;
}

const ACTION_LABELS: Readonly<Record<BindableAction, string>> = {
  moveForward: "Move Forward",
  moveBack: "Move Backward",
  moveLeft: "Move Left",
  moveRight: "Move Right",
  jump: "Jump / Glide",
  fire: "Hold to Stretch & Fire",
  toggleDrone: "Tactical Drone Recon",
  toggleArc: "Toggle Arc Mode",
  retreatBurrow: "Retreat Foxhole Burrow",
  openArmory: "Open Armory",
  pause: "Pause / Match Menu",
};

const COLORBLIND_LABELS: Readonly<Record<ColorblindMode, string>> = {
  none: "Standard (Default)",
  deuteranopia: "Deuteranopia (Red-Green)",
  protanopia: "Protanopia (Red-Weak)",
  tritanopia: "Tritanopia (Blue-Yellow)",
};

const QUALITY_LABELS: Readonly<Record<GraphicsQuality, string>> = {
  low: "Low (Max FPS)",
  medium: "Medium",
  high: "High (Recommended)",
  ultra: "Ultra (Cinematic)",
};

/**
 * Synchronize colorblind palette, high-contrast HUD flag, and HUD UI scale custom property
 * onto `doc.documentElement` safely (no-op in headless environments without a document).
 */
export function applyAccessibilitySettingsToDom(
  settings: Pick<UserSettings, "colorblindMode" | "highContrastHud" | "uiScale">,
  doc?: Document | null,
): void {
  const targetDoc =
    doc !== undefined
      ? doc
      : typeof document !== "undefined"
        ? document
        : null;
  const rootEl = targetDoc?.documentElement;
  if (!rootEl) {
    return;
  }
  rootEl.setAttribute("data-colorblind", settings.colorblindMode);
  rootEl.setAttribute(
    "data-high-contrast",
    settings.highContrastHud ? "1" : "0",
  );
  rootEl.style.setProperty("--cs-ui-scale", settings.uiScale.toFixed(2));
}

function syncSliderCssProps(input: HTMLInputElement, valueText?: string): void {
  input.style.setProperty("--attr-min", input.min || "0");
  input.style.setProperty("--attr-max", input.max || "100");
  input.style.setProperty("--control-value", input.value);
  if (valueText !== undefined) {
    input.setAttribute("aria-valuetext", valueText);
  }
}

function supportsNativeClosedBy(): boolean {
  return (
    typeof HTMLDialogElement !== "undefined" &&
    "closedBy" in HTMLDialogElement.prototype
  );
}

/**
 * Accessible native `<dialog>` tabbed Settings modal (Graphics, Audio, Controls, Accessibility).
 * Follows Modern Web Guidance: native `<dialog closedby="any">` opened with `showModal()`
 * (with Safari pointerdown/pointerup outside-click fallback and headless fallback),
 * WAI-ARIA tabs with keyboard Arrow/Home/End navigation, native labeled range sliders with
 * synced CSS progress custom properties, and interactive keybind remapping.
 */
export class SettingsModal {
  private readonly parent: HTMLElement;
  private readonly store: SettingsStore;
  private readonly onOpenChange: ((open: boolean) => void) | undefined;
  private readonly onPlayUiClick: (() => void) | undefined;
  private readonly dialog: HTMLDialogElement;
  private readonly tabButtons = new Map<SettingsTabId, HTMLButtonElement>();
  private readonly tabPanels = new Map<SettingsTabId, HTMLDivElement>();
  private readonly keybindButtons = new Map<BindableAction, HTMLButtonElement>();
  private readonly unsubscribeStore: () => void;
  private readonly listenerAbort: AbortController | null =
    typeof AbortController === "function" ? new AbortController() : null;

  private activeTab: SettingsTabId = "graphics";
  private openState = false;
  private listeningAction: BindableAction | null = null;
  private backdropPointerDownOutside = false;
  private disposed = false;

  // Controls references
  private readonly qualitySelect: HTMLSelectElement;
  private readonly fovSlider: HTMLInputElement;
  private readonly fovValEl: HTMLSpanElement;
  private readonly shakeSlider: HTMLInputElement;
  private readonly shakeValEl: HTMLSpanElement;
  private readonly reducedFxCheck: HTMLInputElement;

  private readonly masterSlider: HTMLInputElement;
  private readonly masterValEl: HTMLSpanElement;
  private readonly sfxSlider: HTMLInputElement;
  private readonly sfxValEl: HTMLSpanElement;
  private readonly musicSlider: HTMLInputElement;
  private readonly musicValEl: HTMLSpanElement;
  private readonly announcerSlider: HTMLInputElement;
  private readonly announcerValEl: HTMLSpanElement;
  private readonly spatialCheck: HTMLInputElement;

  private readonly sensSlider: HTMLInputElement;
  private readonly sensValEl: HTMLSpanElement;
  private readonly invertYCheck: HTMLInputElement;
  private readonly freeLookCheck: HTMLInputElement;
  private readonly deadzoneSlider: HTMLInputElement;
  private readonly deadzoneValEl: HTMLSpanElement;

  private readonly colorblindSelect: HTMLSelectElement;
  private readonly uiScaleSlider: HTMLInputElement;
  private readonly uiScaleValEl: HTMLSpanElement;
  private readonly highContrastCheck: HTMLInputElement;
  private readonly visualCuesCheck: HTMLInputElement;

  private readonly onCaptureKeyDownBound: EventListener;

  public constructor(parent: HTMLElement, options: SettingsModalOptions) {
    this.parent = parent;
    this.store = options.store;
    this.onOpenChange = options.onOpenChange;
    this.onPlayUiClick = options.onPlayUiClick;

    const doc = parent.ownerDocument ?? document;
    this.dialog = doc.createElement("dialog");
    this.dialog.className = "cs-settings-dialog cs-glass";
    this.dialog.setAttribute("closedby", "any");
    this.dialog.setAttribute("aria-labelledby", "cs-settings-title");

    const qualityOptionsHtml = (
      ["low", "medium", "high", "ultra"] as const
    )
      .map((q) => `<option value="${q}">${QUALITY_LABELS[q]}</option>`)
      .join("");

    const colorblindOptionsHtml = COLORBLIND_MODES.map(
      (mode) => `<option value="${mode}">${COLORBLIND_LABELS[mode]}</option>`,
    ).join("");

    const keybindRowsHtml = BINDABLE_ACTIONS.map(
      (action) => `
        <div class="cs-keybind-row">
          <span class="cs-keybind-label">${ACTION_LABELS[action]}</span>
          <button type="button" class="cs-keybind-btn" data-bind-action="${action}" aria-pressed="false"></button>
        </div>
      `,
    ).join("");

    this.dialog.innerHTML = `
      <div class="cs-settings-shell">
        <header class="cs-settings-header">
          <div>
            <div class="cs-kicker">CRITTER SIEGE · PREFERENCES</div>
            <h2 id="cs-settings-title" class="cs-settings-title">Settings</h2>
          </div>
          <button type="button" class="cs-close-btn cs-settings-close" data-ref="settings-close" aria-label="Close Settings">×</button>
        </header>

        <div class="cs-settings-tablist" role="tablist" aria-label="Settings Categories">
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-graphics" data-tab="graphics" aria-selected="true" tabindex="0">Graphics</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-audio" data-tab="audio" aria-selected="false" tabindex="-1">Audio</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-controls" data-tab="controls" aria-selected="false" tabindex="-1">Controls</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-accessibility" data-tab="accessibility" aria-selected="false" tabindex="-1">Accessibility</button>
        </div>

        <div class="cs-settings-body">
          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-graphics" aria-labelledby="cs-tab-graphics" data-panel="graphics">
            <div class="cs-setting-group">
              <div class="cs-setting-row">
                <label class="cs-setting-label" for="cs-set-quality">Graphics Quality</label>
                <select id="cs-set-quality" class="cs-settings-select" data-ref="set-quality">${qualityOptionsHtml}</select>
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-fov">Field of View (FOV)</label>
                  <span class="cs-setting-val" data-ref="val-fov">62°</span>
                </div>
                <input type="range" id="cs-set-fov" class="cs-settings-range" min="50" max="85" step="1" value="62" data-ref="set-fov" />
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-shake">Screen Shake Intensity</label>
                  <span class="cs-setting-val" data-ref="val-shake">100%</span>
                </div>
                <input type="range" id="cs-set-shake" class="cs-settings-range" min="0" max="100" step="5" value="100" data-ref="set-shake" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-reduced-fx">Reduced Particle &amp; Flash Effects</label>
                <input type="checkbox" id="cs-set-reduced-fx" class="cs-settings-check" data-ref="set-reduced-fx" />
              </div>
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-audio" aria-labelledby="cs-tab-audio" data-panel="audio" hidden>
            <div class="cs-setting-group">
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-master-vol">Master Volume</label>
                  <span class="cs-setting-val" data-ref="val-master-vol">85%</span>
                </div>
                <input type="range" id="cs-set-master-vol" class="cs-settings-range" min="0" max="100" step="1" value="85" data-ref="set-master-vol" />
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-sfx-vol">SFX &amp; Foley Volume</label>
                  <span class="cs-setting-val" data-ref="val-sfx-vol">90%</span>
                </div>
                <input type="range" id="cs-set-sfx-vol" class="cs-settings-range" min="0" max="100" step="1" value="90" data-ref="set-sfx-vol" />
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-music-vol">Music &amp; Ambience Volume</label>
                  <span class="cs-setting-val" data-ref="val-music-vol">65%</span>
                </div>
                <input type="range" id="cs-set-music-vol" class="cs-settings-range" min="0" max="100" step="1" value="65" data-ref="set-music-vol" />
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-announcer-vol">Announcer Commentary Volume</label>
                  <span class="cs-setting-val" data-ref="val-announcer-vol">95%</span>
                </div>
                <input type="range" id="cs-set-announcer-vol" class="cs-settings-range" min="0" max="100" step="1" value="95" data-ref="set-announcer-vol" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-spatial">3D Spatial Audio Positioning</label>
                <input type="checkbox" id="cs-set-spatial" class="cs-settings-check" data-ref="set-spatial" />
              </div>
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-controls" aria-labelledby="cs-tab-controls" data-panel="controls" hidden>
            <div class="cs-setting-group">
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-sens">Mouse &amp; Aim Sensitivity</label>
                  <span class="cs-setting-val" data-ref="val-sens">1.00×</span>
                </div>
                <input type="range" id="cs-set-sens" class="cs-settings-range" min="0.3" max="2.5" step="0.05" value="1" data-ref="set-sens" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-invert-y">Invert Vertical Aim (Y-Axis)</label>
                <input type="checkbox" id="cs-set-invert-y" class="cs-settings-check" data-ref="set-invert-y" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-free-look">Free-Look Mouse Lock (FPS Style)</label>
                <input type="checkbox" switch id="cs-set-free-look" class="cs-settings-check" data-ref="set-free-look" />
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-deadzone">Gamepad Stick Deadzone</label>
                  <span class="cs-setting-val" data-ref="val-deadzone">16%</span>
                </div>
                <input type="range" id="cs-set-deadzone" class="cs-settings-range" min="5" max="35" step="1" value="16" data-ref="set-deadzone" />
              </div>
              <div class="cs-keybinds-heading">
                <span>Keyboard Bindings</span>
                <span class="cs-keybinds-hint">Click a binding, then press any key (Esc cancels)</span>
              </div>
              <div class="cs-keybinds-list">
                ${keybindRowsHtml}
              </div>
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-accessibility" aria-labelledby="cs-tab-accessibility" data-panel="accessibility" hidden>
            <div class="cs-setting-group">
              <div class="cs-setting-row">
                <label class="cs-setting-label" for="cs-set-colorblind">Colorblind HUD Palette</label>
                <select id="cs-set-colorblind" class="cs-settings-select" data-ref="set-colorblind">${colorblindOptionsHtml}</select>
              </div>
              <div class="cs-setting-slider-row">
                <div class="cs-setting-slider-head">
                  <label class="cs-setting-label" for="cs-set-ui-scale">HUD UI Scale</label>
                  <span class="cs-setting-val" data-ref="val-ui-scale">100%</span>
                </div>
                <input type="range" id="cs-set-ui-scale" class="cs-settings-range" min="85" max="125" step="5" value="100" data-ref="set-ui-scale" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-high-contrast">High-Contrast HUD Borders &amp; Panels</label>
                <input type="checkbox" id="cs-set-high-contrast" class="cs-settings-check" data-ref="set-high-contrast" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-visual-cues">Visual Sound Cues (Directional Audio Captions)</label>
                <input type="checkbox" id="cs-set-visual-cues" class="cs-settings-check" data-ref="set-visual-cues" />
              </div>
            </div>
          </div>
        </div>

        <footer class="cs-settings-footer">
          <button type="button" class="cs-btn cs-btn-secondary cs-settings-reset" data-ref="settings-reset">Reset All to Defaults</button>
          <button type="button" class="cs-btn cs-btn-primary cs-settings-done" data-ref="settings-done">Done</button>
        </footer>
      </div>
    `;

    this.parent.appendChild(this.dialog);

    for (const tab of SETTINGS_TABS) {
      const btn = this.dialog.querySelector<HTMLButtonElement>(
        `[data-tab="${tab}"]`,
      );
      const panel = this.dialog.querySelector<HTMLDivElement>(
        `[data-panel="${tab}"]`,
      );
      if (btn) this.tabButtons.set(tab, btn);
      if (panel) this.tabPanels.set(tab, panel);
    }

    for (const action of BINDABLE_ACTIONS) {
      const btn = this.dialog.querySelector<HTMLButtonElement>(
        `[data-bind-action="${action}"]`,
      );
      if (btn) this.keybindButtons.set(action, btn);
    }

    this.qualitySelect = this.dialog.querySelector('[data-ref="set-quality"]') as HTMLSelectElement;
    this.fovSlider = this.dialog.querySelector('[data-ref="set-fov"]') as HTMLInputElement;
    this.fovValEl = this.dialog.querySelector('[data-ref="val-fov"]') as HTMLSpanElement;
    this.shakeSlider = this.dialog.querySelector('[data-ref="set-shake"]') as HTMLInputElement;
    this.shakeValEl = this.dialog.querySelector('[data-ref="val-shake"]') as HTMLSpanElement;
    this.reducedFxCheck = this.dialog.querySelector('[data-ref="set-reduced-fx"]') as HTMLInputElement;

    this.masterSlider = this.dialog.querySelector('[data-ref="set-master-vol"]') as HTMLInputElement;
    this.masterValEl = this.dialog.querySelector('[data-ref="val-master-vol"]') as HTMLSpanElement;
    this.sfxSlider = this.dialog.querySelector('[data-ref="set-sfx-vol"]') as HTMLInputElement;
    this.sfxValEl = this.dialog.querySelector('[data-ref="val-sfx-vol"]') as HTMLSpanElement;
    this.musicSlider = this.dialog.querySelector('[data-ref="set-music-vol"]') as HTMLInputElement;
    this.musicValEl = this.dialog.querySelector('[data-ref="val-music-vol"]') as HTMLSpanElement;
    this.announcerSlider = this.dialog.querySelector('[data-ref="set-announcer-vol"]') as HTMLInputElement;
    this.announcerValEl = this.dialog.querySelector('[data-ref="val-announcer-vol"]') as HTMLSpanElement;
    this.spatialCheck = this.dialog.querySelector('[data-ref="set-spatial"]') as HTMLInputElement;

    this.sensSlider = this.dialog.querySelector('[data-ref="set-sens"]') as HTMLInputElement;
    this.sensValEl = this.dialog.querySelector('[data-ref="val-sens"]') as HTMLSpanElement;
    this.invertYCheck = this.dialog.querySelector('[data-ref="set-invert-y"]') as HTMLInputElement;
    this.freeLookCheck = this.dialog.querySelector('[data-ref="set-free-look"]') as HTMLInputElement;
    this.deadzoneSlider = this.dialog.querySelector('[data-ref="set-deadzone"]') as HTMLInputElement;
    this.deadzoneValEl = this.dialog.querySelector('[data-ref="val-deadzone"]') as HTMLSpanElement;

    this.colorblindSelect = this.dialog.querySelector('[data-ref="set-colorblind"]') as HTMLSelectElement;
    this.uiScaleSlider = this.dialog.querySelector('[data-ref="set-ui-scale"]') as HTMLInputElement;
    this.uiScaleValEl = this.dialog.querySelector('[data-ref="val-ui-scale"]') as HTMLSpanElement;
    this.highContrastCheck = this.dialog.querySelector('[data-ref="set-high-contrast"]') as HTMLInputElement;
    this.visualCuesCheck = this.dialog.querySelector('[data-ref="set-visual-cues"]') as HTMLInputElement;

    this.onCaptureKeyDownBound = (event) => this.handleKeybindCapture(event);

    this.bindEvents();
    this.syncFromSettings(this.store.get());
    this.unsubscribeStore = this.store.subscribe((next) => {
      if (!this.disposed) {
        this.syncFromSettings(next);
      }
    });
  }

  /** Return the underlying native `<dialog>` element. */
  public getDialogElement(): HTMLDialogElement {
    return this.dialog;
  }

  /** Return true when the Settings dialog is currently open. */
  public isOpen(): boolean {
    return this.openState || Boolean(this.dialog.open);
  }

  /** Return the currently selected Settings category tab. */
  public getActiveTab(): SettingsTabId {
    return this.activeTab;
  }

  /** Open the Settings dialog via native `showModal()` (with headless fallback). */
  public open(initialTab?: SettingsTabId): void {
    if (this.disposed) return;
    if (initialTab) {
      this.selectTab(initialTab, false);
    }
    this.syncFromSettings(this.store.get());
    if (this.isOpen()) {
      return;
    }
    this.openState = true;
    if (typeof this.dialog.showModal === "function") {
      try {
        this.dialog.showModal();
      } catch {
        this.dialog.setAttribute("open", "");
      }
    } else {
      this.dialog.setAttribute("open", "");
    }
    this.onOpenChange?.(true);
  }

  /** Close the Settings dialog cleanly and cancel any active keybind capture. */
  public close(): void {
    if (this.disposed) return;
    this.cancelKeybindListening();
    if (!this.isOpen()) {
      return;
    }
    if (typeof this.dialog.close === "function" && this.dialog.open) {
      try {
        this.dialog.close();
      } catch {
        this.dialog.removeAttribute("open");
      }
    } else {
      this.dialog.removeAttribute("open");
    }
    if (this.openState) {
      this.openState = false;
      this.onOpenChange?.(false);
    }
  }

  /** Select a Settings category tab, syncing `aria-selected`, roving `tabindex`, and panel `hidden`. */
  public selectTab(tab: SettingsTabId, moveFocus = false): void {
    this.cancelKeybindListening();
    this.activeTab = tab;
    for (const id of SETTINGS_TABS) {
      const selected = id === tab;
      const btn = this.tabButtons.get(id);
      const panel = this.tabPanels.get(id);
      if (btn) {
        btn.setAttribute("aria-selected", selected ? "true" : "false");
        btn.tabIndex = selected ? 0 : -1;
        if (selected && moveFocus && typeof btn.focus === "function") {
          btn.focus();
        }
      }
      if (panel) {
        panel.hidden = !selected;
      }
    }
  }

  /** Synchronize all form controls and keybind keycaps from a UserSettings snapshot. */
  public syncFromSettings(settings: UserSettings): void {
    this.qualitySelect.value = settings.graphicsQuality;

    this.fovSlider.value = String(Math.round(settings.fov));
    const fovText = `${Math.round(settings.fov)}°`;
    this.fovValEl.textContent = fovText;
    syncSliderCssProps(this.fovSlider, fovText);

    const shakePct = Math.round(settings.screenShakeScale * 100);
    this.shakeSlider.value = String(shakePct);
    const shakeText = `${shakePct}%`;
    this.shakeValEl.textContent = shakeText;
    syncSliderCssProps(this.shakeSlider, shakeText);

    this.reducedFxCheck.checked = settings.reducedEffects;

    const masterPct = Math.round(settings.masterVolume * 100);
    this.masterSlider.value = String(masterPct);
    this.masterValEl.textContent = `${masterPct}%`;
    syncSliderCssProps(this.masterSlider, `${masterPct}%`);

    const sfxPct = Math.round(settings.sfxVolume * 100);
    this.sfxSlider.value = String(sfxPct);
    this.sfxValEl.textContent = `${sfxPct}%`;
    syncSliderCssProps(this.sfxSlider, `${sfxPct}%`);

    const musicPct = Math.round(settings.musicVolume * 100);
    this.musicSlider.value = String(musicPct);
    this.musicValEl.textContent = `${musicPct}%`;
    syncSliderCssProps(this.musicSlider, `${musicPct}%`);

    const announcerPct = Math.round(settings.announcerVolume * 100);
    this.announcerSlider.value = String(announcerPct);
    this.announcerValEl.textContent = `${announcerPct}%`;
    syncSliderCssProps(this.announcerSlider, `${announcerPct}%`);

    this.spatialCheck.checked = settings.spatialAudioEnabled;

    this.sensSlider.value = settings.mouseSensitivity.toFixed(2);
    const sensText = `${settings.mouseSensitivity.toFixed(2)}×`;
    this.sensValEl.textContent = sensText;
    syncSliderCssProps(this.sensSlider, sensText);

    this.invertYCheck.checked = settings.invertY;
    this.freeLookCheck.checked = settings.freeLookPointerLock;

    const dzPct = Math.round(settings.gamepadDeadzone * 100);
    this.deadzoneSlider.value = String(dzPct);
    this.deadzoneValEl.textContent = `${dzPct}%`;
    syncSliderCssProps(this.deadzoneSlider, `${dzPct}%`);

    for (const action of BINDABLE_ACTIONS) {
      const btn = this.keybindButtons.get(action);
      if (!btn) continue;
      if (this.listeningAction === action) {
        btn.textContent = "Press key…";
        btn.setAttribute("aria-pressed", "true");
        btn.classList.add("cs-keybind-listening");
      } else {
        btn.textContent = formatKeyCodeLabel(settings.keybinds[action]);
        btn.setAttribute("aria-pressed", "false");
        btn.classList.remove("cs-keybind-listening");
      }
    }

    this.colorblindSelect.value = settings.colorblindMode;

    const uiPct = Math.round(settings.uiScale * 100);
    this.uiScaleSlider.value = String(uiPct);
    this.uiScaleValEl.textContent = `${uiPct}%`;
    syncSliderCssProps(this.uiScaleSlider, `${uiPct}%`);

    this.highContrastCheck.checked = settings.highContrastHud;
    this.visualCuesCheck.checked = settings.visualSoundCues;

    applyAccessibilitySettingsToDom(settings, this.dialog.ownerDocument);
  }

  /** Tear down subscriptions, abort all DOM listeners, and remove `<dialog>` from DOM. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelKeybindListening();
    this.unsubscribeStore();
    try {
      this.listenerAbort?.abort();
    } catch {
      // Safe cleanup in restricted environments
    }
    if (typeof this.dialog.close === "function" && this.dialog.open) {
      try {
        this.dialog.close();
      } catch {
        // Safe cleanup in headless environments
      }
    }
    this.dialog.remove();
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

  private bindEvents(): void {
    const closeBtn = this.dialog.querySelector<HTMLButtonElement>(
      '[data-ref="settings-close"]',
    );
    const doneBtn = this.dialog.querySelector<HTMLButtonElement>(
      '[data-ref="settings-done"]',
    );
    const resetBtn = this.dialog.querySelector<HTMLButtonElement>(
      '[data-ref="settings-reset"]',
    );

    this.listen(closeBtn, "click", () => {
      this.onPlayUiClick?.();
      this.close();
    });
    this.listen(doneBtn, "click", () => {
      this.onPlayUiClick?.();
      this.close();
    });
    this.listen(resetBtn, "click", () => {
      this.onPlayUiClick?.();
      this.cancelKeybindListening();
      this.store.resetDefaults();
    });

    // Native <dialog> close event syncs state whether dismissed via Esc, light-dismiss, or close()
    this.listen(this.dialog, "close", () => {
      this.cancelKeybindListening();
      if (this.openState) {
        this.openState = false;
        this.onOpenChange?.(false);
      }
    });

    // If keybind remapper is actively listening, prevent Esc from closing the dialog
    this.listen(this.dialog, "cancel", (event: Event) => {
      if (this.listeningAction !== null) {
        event.preventDefault();
        this.cancelKeybindListening();
      }
    });

    // Safari fallback for closedby="any" light-dismiss using pointerdown+pointerup outside bounding box
    if (!supportsNativeClosedBy()) {
      this.listen(this.dialog, "pointerdown", (ev: Event) => {
        const event = ev as PointerEvent;
        if (event.target !== this.dialog) {
          this.backdropPointerDownOutside = false;
          return;
        }
        const rect = this.dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        this.backdropPointerDownOutside = !inside;
      });
      this.listen(this.dialog, "pointerup", (ev: Event) => {
        const event = ev as PointerEvent;
        if (!this.backdropPointerDownOutside) return;
        this.backdropPointerDownOutside = false;
        if (event.target !== this.dialog) return;
        const rect = this.dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) {
          this.close();
        }
      });
    }

    // Accessible tablist click & keyboard navigation (ArrowLeft / ArrowRight / Home / End)
    const tablist = this.dialog.querySelector<HTMLDivElement>(
      '[role="tablist"]',
    );
    for (const tab of SETTINGS_TABS) {
      const btn = this.tabButtons.get(tab);
      this.listen(btn, "click", () => {
        this.onPlayUiClick?.();
        this.selectTab(tab, false);
      });
    }
    this.listen(tablist, "keydown", (ev: Event) => {
      const event = ev as KeyboardEvent;
      const idx = SETTINGS_TABS.indexOf(this.activeTab);
      if (idx < 0) return;
      let nextIdx: number | null = null;
      if (event.key === "ArrowRight") {
        nextIdx = (idx + 1) % SETTINGS_TABS.length;
      } else if (event.key === "ArrowLeft") {
        nextIdx = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
      } else if (event.key === "Home") {
        nextIdx = 0;
      } else if (event.key === "End") {
        nextIdx = SETTINGS_TABS.length - 1;
      }
      if (nextIdx !== null) {
        const nextTab = SETTINGS_TABS[nextIdx];
        if (nextTab) {
          event.preventDefault();
          this.selectTab(nextTab, true);
        }
      }
    });

    // Graphics controls
    this.listen(this.qualitySelect, "change", () => {
      if (isGraphicsQuality(this.qualitySelect.value)) {
        this.store.update({ graphicsQuality: this.qualitySelect.value });
      }
    });
    this.listen(this.fovSlider, "input", () => {
      const val = Number(this.fovSlider.value);
      syncSliderCssProps(this.fovSlider, `${Math.round(val)}°`);
      this.store.update({ fov: val });
    });
    this.listen(this.shakeSlider, "input", () => {
      const pct = Number(this.shakeSlider.value);
      syncSliderCssProps(this.shakeSlider, `${Math.round(pct)}%`);
      this.store.update({ screenShakeScale: pct / 100 });
    });
    this.listen(this.reducedFxCheck, "change", () => {
      this.store.update({ reducedEffects: this.reducedFxCheck.checked });
    });

    // Audio controls
    this.listen(this.masterSlider, "input", () => {
      const pct = Number(this.masterSlider.value);
      syncSliderCssProps(this.masterSlider, `${Math.round(pct)}%`);
      this.store.update({ masterVolume: pct / 100 });
    });
    this.listen(this.sfxSlider, "input", () => {
      const pct = Number(this.sfxSlider.value);
      syncSliderCssProps(this.sfxSlider, `${Math.round(pct)}%`);
      this.store.update({ sfxVolume: pct / 100 });
    });
    this.listen(this.musicSlider, "input", () => {
      const pct = Number(this.musicSlider.value);
      syncSliderCssProps(this.musicSlider, `${Math.round(pct)}%`);
      this.store.update({ musicVolume: pct / 100 });
    });
    this.listen(this.announcerSlider, "input", () => {
      const pct = Number(this.announcerSlider.value);
      syncSliderCssProps(this.announcerSlider, `${Math.round(pct)}%`);
      this.store.update({ announcerVolume: pct / 100 });
    });
    this.listen(this.spatialCheck, "change", () => {
      this.store.update({ spatialAudioEnabled: this.spatialCheck.checked });
    });

    // Controls tab
    this.listen(this.sensSlider, "input", () => {
      const val = Number(this.sensSlider.value);
      syncSliderCssProps(this.sensSlider, `${val.toFixed(2)}×`);
      this.store.update({ mouseSensitivity: val });
    });
    this.listen(this.invertYCheck, "change", () => {
      this.store.update({ invertY: this.invertYCheck.checked });
    });
    this.listen(this.freeLookCheck, "change", () => {
      this.store.update({ freeLookPointerLock: this.freeLookCheck.checked });
    });
    this.listen(this.deadzoneSlider, "input", () => {
      const pct = Number(this.deadzoneSlider.value);
      syncSliderCssProps(this.deadzoneSlider, `${Math.round(pct)}%`);
      this.store.update({ gamepadDeadzone: pct / 100 });
    });

    for (const action of BINDABLE_ACTIONS) {
      const btn = this.keybindButtons.get(action);
      this.listen(btn, "click", () => {
        this.onPlayUiClick?.();
        if (this.listeningAction === action) {
          this.cancelKeybindListening();
        } else {
          this.startKeybindListening(action);
        }
      });
    }

    // Accessibility controls
    this.listen(this.colorblindSelect, "change", () => {
      if (isColorblindMode(this.colorblindSelect.value)) {
        this.store.update({ colorblindMode: this.colorblindSelect.value });
      }
    });
    this.listen(this.uiScaleSlider, "input", () => {
      const pct = Number(this.uiScaleSlider.value);
      syncSliderCssProps(this.uiScaleSlider, `${Math.round(pct)}%`);
      this.store.update({ uiScale: pct / 100 });
    });
    this.listen(this.highContrastCheck, "change", () => {
      this.store.update({ highContrastHud: this.highContrastCheck.checked });
    });
    this.listen(this.visualCuesCheck, "change", () => {
      this.store.update({ visualSoundCues: this.visualCuesCheck.checked });
    });
  }

  private startKeybindListening(action: BindableAction): void {
    if (this.disposed) return;
    this.listeningAction = action;
    this.syncFromSettings(this.store.get());
    const win = this.dialog.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    win?.addEventListener("keydown", this.onCaptureKeyDownBound, true);
  }

  private cancelKeybindListening(): void {
    if (this.listeningAction === null) return;
    this.listeningAction = null;
    const win = this.dialog.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    win?.removeEventListener("keydown", this.onCaptureKeyDownBound, true);
    if (!this.disposed) {
      this.syncFromSettings(this.store.get());
    }
  }

  private handleKeybindCapture(event: Event): void {
    if (this.disposed || this.listeningAction === null) return;
    const keyEvent = event as KeyboardEvent;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();

    const code = typeof keyEvent.code === "string" ? keyEvent.code : "";
    if (!code || code === "Escape") {
      this.cancelKeybindListening();
      return;
    }

    const action = this.listeningAction;
    this.listeningAction = null;
    const win = this.dialog.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    win?.removeEventListener("keydown", this.onCaptureKeyDownBound, true);
    this.store.setKeybind(action, code);
  }
}
