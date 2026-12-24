import {
  AIM_CONTROL_MODES,
  AUDIO_DYNAMIC_RANGE_PRESETS,
  BINDABLE_ACTIONS,
  COLORBLIND_MODES,
  SUBTITLE_SIZES,
  formatKeyCodeLabel,
  isAimControlMode,
  isAudioDynamicRangePreset,
  isColorblindMode,
  isSubtitleSize,
  type AimControlMode,
  type AudioDynamicRangePreset,
  type BindableAction,
  type ColorblindMode,
  type SettingsStore,
  type SubtitleSize,
  type UserSettings,
} from "../profile/settingsStore.js";
import { t } from "../i18n/index.js";
import {
  isGraphicsQuality,
  type GraphicsQuality,
} from "../scene/graphicsConfig.js";

/** Supported Settings modal category tabs. */
export type SettingsTabId =
  | "graphics"
  | "audio"
  | "controls"
  | "accessibility"
  | "backup";

/** Ordered list of Settings modal category tabs. */
export const SETTINGS_TABS: readonly SettingsTabId[] = [
  "graphics",
  "audio",
  "controls",
  "accessibility",
  "backup",
] as const;

/** Live audio mix test cues available in the Settings Audio tab. */
export type AudioTestCueKind = "cannon" | "sweetspot" | "fanfare" | "radio" | "boss";

/** Configuration options for {@link SettingsModal}. */
export interface SettingsModalOptions {
  store: SettingsStore;
  onOpenChange?: (open: boolean) => void;
  onPlayUiClick?: () => void;
  onTestAudioCue?: (kind: AudioTestCueKind) => void;
  onExportProfileCode?: () => string;
  onImportProfileCode?: (code: string) => void;
  onShowToast?: (message: string, tone?: "info" | "success" | "error") => void;
}

const ACTION_LABELS: Readonly<Record<BindableAction, string>> = {
  // Movement (6)
  moveForward: "Move Forward",
  moveBack: "Move Backward",
  moveLeft: "Move Left",
  moveRight: "Move Right",
  jump: "Jump / Glide",
  backflip: "Backflip",
  // Aiming & Targeting (8)
  aimLeft: "Aim Left",
  aimRight: "Aim Right",
  aimUp: "Aim Up",
  aimDown: "Aim Down",
  targetLock: "Target Lock / Cycle",
  toggleArc: "Toggle Arc Mode",
  toggleArcAlt: "Toggle Arc (Alt)",
  cancelAim: "Cancel Charge / Aim",
  // Firing & Abilities (14)
  fire: "Fire / Hold to Stretch",
  fireAlt: "Fire / Stretch (Alt)",
  speciesSkill: "Signature Skill",
  useUtility: "Use Utility Gadget",
  retreatBurrow: "Retreat Foxhole / Special",
  retreatBrace: "Retreat Brace (Shield)",
  endRetreat: "End Retreat Early",
  slot1: "Weapon Slot 1",
  slot2: "Weapon Slot 2",
  slot3: "Weapon Slot 3",
  slot4: "Weapon Slot 4",
  slot5: "Weapon Slot 5",
  slot6: "Weapon Slot 6",
  slot7: "Weapon Slot 7",
  // Camera & UI (10)
  orbitCamera: "Orbit Camera (Hold)",
  orbitLeft: "Orbit Camera Left",
  orbitRight: "Orbit Camera Right",
  zoomIn: "Camera Zoom In",
  zoomOut: "Camera Zoom Out",
  overviewZoom: "Overview Zoom Toggle",
  droneNudge: "Drone / Camera Nudge",
  openArmory: "Open Armory",
  toggleTutorial: "Toggle Tactical Tips (F1)",
  pause: "Pause / Match Menu",
};

interface KeybindSectionDef {
  readonly title: string;
  readonly hint?: string;
  readonly actions: readonly BindableAction[];
}

const KEYBIND_SECTIONS: readonly KeybindSectionDef[] = [
  {
    title: "Movement Bindings",
    hint: "Click a binding, then press any key, mouse button, or wheel (Esc cancels)",
    actions: [
      "moveForward",
      "moveBack",
      "moveLeft",
      "moveRight",
      "jump",
      "backflip",
    ],
  },
  {
    title: "Aiming, Targeting &amp; Firing",
    actions: [
      "aimLeft",
      "aimRight",
      "aimUp",
      "aimDown",
      "targetLock",
      "toggleArc",
      "toggleArcAlt",
      "cancelAim",
      "fire",
      "fireAlt",
    ],
  },
  {
    title: "Skills, Gadgets &amp; Slots (1–7)",
    actions: [
      "speciesSkill",
      "useUtility",
      "retreatBurrow",
      "retreatBrace",
      "endRetreat",
      "slot1",
      "slot2",
      "slot3",
      "slot4",
      "slot5",
      "slot6",
      "slot7",
    ],
  },
  {
    title: "Camera &amp; Menu Bindings",
    actions: [
      "orbitCamera",
      "orbitLeft",
      "orbitRight",
      "zoomIn",
      "zoomOut",
      "overviewZoom",
      "droneNudge",
      "openArmory",
      "toggleTutorial",
      "pause",
    ],
  },
];

const AIM_MODE_LABELS: Readonly<Record<AimControlMode, string>> = {
  cursor: "Mouse Cursor",
  drag: "Click &amp; Drag",
  keyboard: "Keyboard",
};

const DYNAMIC_RANGE_LABELS: Readonly<Record<AudioDynamicRangePreset, string>> = {
  home_theater: "Home Theater (Wide Range)",
  tv: "Living Room TV (Balanced)",
  headphones: "Headphones (Detail Focus)",
  night: "Night Mode (Compressed)",
};

const SUBTITLE_SIZE_LABELS: Readonly<Record<SubtitleSize, string>> = {
  sm: "Compact (12px)",
  md: "Standard (14px)",
  lg: "Large TV (18px)",
};

const SUBTITLE_SIZE_PX: Readonly<Record<SubtitleSize, string>> = {
  sm: "12px",
  md: "14px",
  lg: "18px",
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
 * Synchronize colorblind palette, high-contrast HUD flag, reduced-FX flag, comfort flags
 * (diorama blur, fog relief, shape-coded markers), and HUD UI scale custom property onto
 * `doc.documentElement` safely (no-op in headless environments without a document).
 */
export function applyAccessibilitySettingsToDom(
  settings: Pick<UserSettings, "colorblindMode" | "highContrastHud" | "uiScale"> &
    Partial<
      Pick<
        UserSettings,
        | "reducedEffects"
        | "reducedMotion"
        | "dioramaBlurEnabled"
        | "fogReliefEnabled"
        | "shapeCodedMarkers"
        | "subtitleSize"
        | "subtitleOpacity"
      >
    >,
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
  if (settings.reducedEffects !== undefined) {
    rootEl.setAttribute("data-reduced-fx", settings.reducedEffects ? "1" : "0");
  }
  if (settings.reducedMotion !== undefined) {
    rootEl.setAttribute(
      "data-reduce-motion",
      settings.reducedMotion ? "true" : "false",
    );
  }
  if (settings.dioramaBlurEnabled !== undefined) {
    rootEl.setAttribute(
      "data-diorama-blur",
      settings.dioramaBlurEnabled ? "1" : "0",
    );
  }
  if (settings.fogReliefEnabled !== undefined) {
    rootEl.setAttribute(
      "data-fog-relief",
      settings.fogReliefEnabled ? "1" : "0",
    );
  }
  if (settings.shapeCodedMarkers !== undefined) {
    rootEl.setAttribute(
      "data-shape-markers",
      settings.shapeCodedMarkers ? "1" : "0",
    );
  }
  if (settings.subtitleSize !== undefined) {
    rootEl.style.setProperty(
      "--cs-subtitle-size",
      SUBTITLE_SIZE_PX[settings.subtitleSize] ?? "14px",
    );
  }
  if (settings.subtitleOpacity !== undefined) {
    rootEl.style.setProperty(
      "--cs-subtitle-bg-alpha",
      settings.subtitleOpacity.toFixed(2),
    );
  }
  rootEl.style.setProperty("--cs-ui-scale", settings.uiScale.toFixed(2));
  rootEl.style.setProperty("--ui-scale", settings.uiScale.toFixed(2));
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
  private readonly onExportProfileCode: (() => string) | undefined;
  private readonly onImportProfileCode: ((code: string) => void) | undefined;
  private readonly onShowToast:
    | ((message: string, tone?: "info" | "success" | "error") => void)
    | undefined;
  private readonly onTestAudioCue:
    | ((kind: AudioTestCueKind) => void)
    | undefined;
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
  private previousFocusEl: HTMLElement | null = null;
  private disposed = false;
  private suppressDialogCancelUntilMs = 0;
  private closedBySuspended = false;
  private suppressClickActive = false;
  private suppressPointerUpActive = false;
  private suppressAbortActive = false;
  private suppressAuxClickActive = false;
  private suppressContextMenuActive = false;
  private suppressMouseDownActive = false;
  private suppressTimerId: ReturnType<typeof setTimeout> | null = null;

  // Controls references
  private readonly qualitySelect: HTMLSelectElement;
  private readonly fovSlider: HTMLInputElement;
  private readonly fovValEl: HTMLSpanElement;
  private readonly shakeSlider: HTMLInputElement;
  private readonly shakeValEl: HTMLSpanElement;
  private readonly reducedFxCheck: HTMLInputElement;
  private readonly dioramaBlurCheck: HTMLInputElement;
  private readonly fogReliefCheck: HTMLInputElement;

  private readonly masterSlider: HTMLInputElement;
  private readonly masterValEl: HTMLSpanElement;
  private readonly sfxSlider: HTMLInputElement;
  private readonly sfxValEl: HTMLSpanElement;
  private readonly musicSlider: HTMLInputElement;
  private readonly musicValEl: HTMLSpanElement;
  private readonly ambienceSlider: HTMLInputElement;
  private readonly ambienceValEl: HTMLSpanElement;
  private readonly uiVolSlider: HTMLInputElement;
  private readonly uiVolValEl: HTMLSpanElement;
  private readonly announcerSlider: HTMLInputElement;
  private readonly announcerValEl: HTMLSpanElement;
  private readonly dynamicRangeSelect: HTMLSelectElement;
  private readonly spatialCheck: HTMLInputElement;

  private readonly aimModeSelect: HTMLSelectElement;
  private readonly snapAssistCheck: HTMLInputElement;
  private readonly sensSlider: HTMLInputElement;
  private readonly sensValEl: HTMLSpanElement;
  private readonly invertYCheck: HTMLInputElement;
  private readonly deadzoneSlider: HTMLInputElement;
  private readonly deadzoneValEl: HTMLSpanElement;

  private readonly colorblindSelect: HTMLSelectElement;
  private readonly uiScaleSlider: HTMLInputElement;
  private readonly uiScaleValEl: HTMLSpanElement;
  private readonly highContrastCheck: HTMLInputElement;
  private readonly reducedMotionCheck: HTMLInputElement;
  private readonly visualCuesCheck: HTMLInputElement;
  private readonly subtitleSizeSelect: HTMLSelectElement;
  private readonly subtitleOpacitySlider: HTMLInputElement;
  private readonly subtitleOpacityValEl: HTMLSpanElement;
  private readonly shapeMarkersCheck: HTMLInputElement;

  private readonly onCaptureKeyDownBound: EventListener;
  private readonly onCaptureMouseDownBound: EventListener;
  private readonly onCaptureWheelBound: EventListener;
  private readonly onCaptureContextMenuBound: EventListener;
  private readonly onSuppressClickBound: EventListener;
  private readonly onSuppressPointerUpBound: EventListener;
  private readonly onSuppressAbortBound: EventListener;
  private readonly onSuppressAuxClickBound: EventListener;
  private readonly onSuppressContextMenuBound: EventListener;
  private readonly onClearSuppressionMouseDownBound: EventListener;

  public constructor(parent: HTMLElement, options: SettingsModalOptions) {
    this.parent = parent;
    this.store = options.store;
    this.onOpenChange = options.onOpenChange;
    this.onPlayUiClick = options.onPlayUiClick;
    this.onTestAudioCue = options.onTestAudioCue;
    this.onExportProfileCode = options.onExportProfileCode;
    this.onImportProfileCode = options.onImportProfileCode;
    this.onShowToast = options.onShowToast;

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

    const aimModeOptionsHtml = AIM_CONTROL_MODES.map(
      (mode) => `<option value="${mode}">${AIM_MODE_LABELS[mode]}</option>`,
    ).join("");

    const dynamicRangeOptionsHtml = AUDIO_DYNAMIC_RANGE_PRESETS.map(
      (preset) =>
        `<option value="${preset}">${DYNAMIC_RANGE_LABELS[preset]}</option>`,
    ).join("");

    const subtitleSizeOptionsHtml = SUBTITLE_SIZES.map(
      (size) =>
        `<option value="${size}">${SUBTITLE_SIZE_LABELS[size]}</option>`,
    ).join("");

    const keybindSectionsHtml = KEYBIND_SECTIONS.map((section) => {
      const hintHtml = section.hint
        ? `<span class="cs-keybinds-hint">${section.hint}</span>`
        : "";
      const rowsHtml = section.actions
        .map(
          (action) => `
        <div class="cs-keybind-row">
          <span class="cs-keybind-label">${ACTION_LABELS[action]}</span>
          <button type="button" class="cs-keybind-btn" data-bind-action="${action}" aria-pressed="false"></button>
        </div>
      `,
        )
        .join("");
      return `
        <div class="cs-keybinds-heading">
          <span>${section.title}</span>
          ${hintHtml}
        </div>
        <div class="cs-keybinds-list">
          ${rowsHtml}
        </div>
      `;
    }).join("");

    this.dialog.innerHTML = `
      <div class="cs-settings-shell">
        <header class="cs-settings-header">
          <div>
            <div class="cs-kicker">${t("settings.kicker")}</div>
            <h2 id="cs-settings-title" class="cs-settings-title">${t("settings.title")}</h2>
          </div>
          <button type="button" class="cs-close-btn cs-settings-close" data-ref="settings-close" aria-label="Close Settings">×</button>
        </header>

        <div class="cs-settings-tablist" role="tablist" aria-label="Settings Categories">
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-graphics" data-tab="graphics" aria-selected="true" tabindex="0">${t("settings.tab.graphics")}</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-audio" data-tab="audio" aria-selected="false" tabindex="-1">${t("settings.tab.audio")}</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-controls" data-tab="controls" aria-selected="false" tabindex="-1">${t("settings.tab.controls")}</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-accessibility" data-tab="accessibility" aria-selected="false" tabindex="-1">${t("settings.tab.accessibility")}</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-tab-backup" data-tab="backup" aria-selected="false" tabindex="-1">${t("settings.tab.backup")}</button>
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
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-diorama-blur">Diorama Tilt-Shift &amp; Motion Blur</label>
                <input type="checkbox" id="cs-set-diorama-blur" class="cs-settings-check" data-ref="set-diorama-blur" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-fog-relief">Fog &amp; Shadow Relief (Clearer Valley Mist)</label>
                <input type="checkbox" id="cs-set-fog-relief" class="cs-settings-check" data-ref="set-fog-relief" />
              </div>
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-audio" aria-labelledby="cs-tab-audio" data-panel="audio" hidden>
            <div class="cs-setting-group">
              <div class="cs-audio-mixer-grid">
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-master-vol">Master Volume</label>
                    <span class="cs-setting-val" data-ref="val-master-vol">85%</span>
                  </div>
                  <input type="range" id="cs-set-master-vol" class="cs-settings-range" min="0" max="100" step="1" value="85" data-ref="set-master-vol" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-sfx-vol">SFX &amp; Foley</label>
                    <span class="cs-setting-val" data-ref="val-sfx-vol">90%</span>
                  </div>
                  <input type="range" id="cs-set-sfx-vol" class="cs-settings-range" min="0" max="100" step="1" value="90" data-ref="set-sfx-vol" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-music-vol">Music Volume</label>
                    <span class="cs-setting-val" data-ref="val-music-vol">65%</span>
                  </div>
                  <input type="range" id="cs-set-music-vol" class="cs-settings-range" min="0" max="100" step="1" value="65" data-ref="set-music-vol" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-ambience-vol">${t("settings.audio.ambience_vol")}</label>
                    <span class="cs-setting-val" data-ref="val-ambience-vol">75%</span>
                  </div>
                  <input type="range" id="cs-set-ambience-vol" class="cs-settings-range" min="0" max="100" step="1" value="75" data-ref="set-ambience-vol" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-ui-vol">${t("settings.audio.ui_vol")}</label>
                    <span class="cs-setting-val" data-ref="val-ui-vol">85%</span>
                  </div>
                  <input type="range" id="cs-set-ui-vol" class="cs-settings-range" min="0" max="100" step="1" value="85" data-ref="set-ui-vol" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-announcer-vol">Announcer</label>
                    <span class="cs-setting-val" data-ref="val-announcer-vol">95%</span>
                  </div>
                  <input type="range" id="cs-set-announcer-vol" class="cs-settings-range" min="0" max="100" step="1" value="95" data-ref="set-announcer-vol" />
                </div>
              </div>
              <div class="cs-setting-row">
                <label class="cs-setting-label" for="cs-set-dynamic-range">${t("settings.audio.dynamic_range")}</label>
                <select id="cs-set-dynamic-range" class="cs-settings-select" data-ref="set-dynamic-range">${dynamicRangeOptionsHtml}</select>
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-spatial">3D Spatial Audio Positioning</label>
                <input type="checkbox" id="cs-set-spatial" class="cs-settings-check" data-ref="set-spatial" />
              </div>
              ${
                this.onTestAudioCue
                  ? `
                <div class="cs-audio-soundcheck" aria-label="Live Audio Mix Calibration">
                  <span class="cs-setting-label">Audio Mix Soundcheck</span>
                  <div class="cs-soundcheck-row">
                    <button type="button" class="cs-soundcheck-btn" data-test-audio="cannon">Cannon SFX</button>
                    <button type="button" class="cs-soundcheck-btn" data-test-audio="sweetspot">Sweet-Spot</button>
                    <button type="button" class="cs-soundcheck-btn" data-test-audio="fanfare">Fanfare</button>
                    <button type="button" class="cs-soundcheck-btn" data-test-audio="radio">Ally Radio</button>
                    <button type="button" class="cs-soundcheck-btn" data-test-audio="boss">Boss Alert</button>
                  </div>
                </div>
              `
                  : ""
              }
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-controls" aria-labelledby="cs-tab-controls" data-panel="controls" hidden>
            <div class="cs-setting-group">
              <div class="cs-keybinds-heading">
                <span>Aiming &amp; Camera Preferences</span>
              </div>
              <div class="cs-setting-row">
                <label class="cs-setting-label" for="cs-set-aim-mode">Aim Control Mode</label>
                <select id="cs-set-aim-mode" class="cs-settings-select" data-ref="set-aim-mode">${aimModeOptionsHtml}</select>
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-snap-assist">Target Snap-Assist</label>
                <input type="checkbox" id="cs-set-snap-assist" class="cs-settings-check" data-ref="set-snap-assist" />
              </div>
              <div class="cs-audio-mixer-grid">
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-sens">Mouse &amp; Aim Sensitivity</label>
                    <span class="cs-setting-val" data-ref="val-sens">1.00×</span>
                  </div>
                  <input type="range" id="cs-set-sens" class="cs-settings-range" min="0.3" max="2.5" step="0.05" value="1" data-ref="set-sens" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-deadzone">Gamepad Stick Deadzone</label>
                    <span class="cs-setting-val" data-ref="val-deadzone">16%</span>
                  </div>
                  <input type="range" id="cs-set-deadzone" class="cs-settings-range" min="5" max="35" step="1" value="16" data-ref="set-deadzone" />
                </div>
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-invert-y">Invert Vertical Orbit (Y-Axis)</label>
                <input type="checkbox" id="cs-set-invert-y" class="cs-settings-check" data-ref="set-invert-y" />
              </div>
              ${keybindSectionsHtml}
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-accessibility" aria-labelledby="cs-tab-accessibility" data-panel="accessibility" hidden>
            <div class="cs-setting-group">
              <div class="cs-settings-select-grid">
                <div class="cs-settings-select-field">
                  <label class="cs-setting-label" for="cs-set-colorblind">Colorblind HUD Palette</label>
                  <select id="cs-set-colorblind" class="cs-settings-select" data-ref="set-colorblind">${colorblindOptionsHtml}</select>
                </div>
                <div class="cs-settings-select-field">
                  <label class="cs-setting-label" for="cs-set-subtitle-size">${t("settings.a11y.subtitle_size")}</label>
                  <select id="cs-set-subtitle-size" class="cs-settings-select" data-ref="set-subtitle-size">${subtitleSizeOptionsHtml}</select>
                </div>
              </div>
              <div class="cs-audio-mixer-grid">
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-ui-scale">HUD UI Scale</label>
                    <span class="cs-setting-val" data-ref="val-ui-scale">100%</span>
                  </div>
                  <input type="range" id="cs-set-ui-scale" class="cs-settings-range" min="80" max="150" step="5" value="100" data-ref="set-ui-scale" />
                </div>
                <div class="cs-setting-slider-row">
                  <div class="cs-setting-slider-head">
                    <label class="cs-setting-label" for="cs-set-subtitle-opacity">${t("settings.a11y.subtitle_opacity")}</label>
                    <span class="cs-setting-val" data-ref="val-subtitle-opacity">85%</span>
                  </div>
                  <input type="range" id="cs-set-subtitle-opacity" class="cs-settings-range" min="40" max="100" step="5" value="85" data-ref="set-subtitle-opacity" />
                </div>
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-high-contrast">High-Contrast HUD Borders &amp; Panels</label>
                <input type="checkbox" id="cs-set-high-contrast" class="cs-settings-check" data-ref="set-high-contrast" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-reduced-motion">${t("settings.a11y.reduced_motion")}</label>
                <input type="checkbox" id="cs-set-reduced-motion" class="cs-settings-check" data-ref="set-reduced-motion" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-visual-cues">Visual Sound Cues (Directional Audio Captions)</label>
                <input type="checkbox" id="cs-set-visual-cues" class="cs-settings-check" data-ref="set-visual-cues" />
              </div>
              <div class="cs-setting-row cs-setting-toggle-row">
                <label class="cs-setting-label" for="cs-set-shape-markers">Shape-Coded Team, Enemy &amp; Boss Markers</label>
                <input type="checkbox" id="cs-set-shape-markers" class="cs-settings-check" data-ref="set-shape-markers" />
              </div>
            </div>
          </div>

          <div class="cs-settings-panel" role="tabpanel" id="cs-panel-backup" aria-labelledby="cs-tab-backup" data-panel="backup" hidden>
            <div class="cs-setting-group">
              <div class="cs-backup-card">
                <h3 class="cs-backup-title">${t("settings.backup.title")}</h3>
                <p class="cs-backup-note">${t("settings.backup.note")}</p>
                <div class="cs-backup-row">
                  <input type="text" class="cs-input cs-backup-input" data-ref="profile-export-code" readonly value="" placeholder="Click Copy Code to generate CS1.* token" aria-label="Exported Profile Backup Code" />
                  <button type="button" class="cs-btn cs-btn-secondary" data-action="export-profile-code">${t("settings.backup.copy")}</button>
                </div>
                <div class="cs-backup-row">
                  <input type="text" class="cs-input cs-backup-input" data-ref="profile-import-code" placeholder="Paste CS1.* backup code..." aria-label="Import Profile Backup Code" />
                  <button type="button" class="cs-btn cs-btn-primary" data-action="import-profile-code">${t("settings.backup.restore")}</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <footer class="cs-settings-footer">
          <button type="button" class="cs-btn cs-btn-secondary cs-settings-reset" data-ref="settings-reset">${t("settings.reset")}</button>
          <button type="button" class="cs-btn cs-btn-primary cs-settings-done" data-ref="settings-done">${t("settings.done")}</button>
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
    this.dioramaBlurCheck = this.dialog.querySelector('[data-ref="set-diorama-blur"]') as HTMLInputElement;
    this.fogReliefCheck = this.dialog.querySelector('[data-ref="set-fog-relief"]') as HTMLInputElement;

    this.masterSlider = this.dialog.querySelector('[data-ref="set-master-vol"]') as HTMLInputElement;
    this.masterValEl = this.dialog.querySelector('[data-ref="val-master-vol"]') as HTMLSpanElement;
    this.sfxSlider = this.dialog.querySelector('[data-ref="set-sfx-vol"]') as HTMLInputElement;
    this.sfxValEl = this.dialog.querySelector('[data-ref="val-sfx-vol"]') as HTMLSpanElement;
    this.musicSlider = this.dialog.querySelector('[data-ref="set-music-vol"]') as HTMLInputElement;
    this.musicValEl = this.dialog.querySelector('[data-ref="val-music-vol"]') as HTMLSpanElement;
    this.ambienceSlider = this.dialog.querySelector('[data-ref="set-ambience-vol"]') as HTMLInputElement;
    this.ambienceValEl = this.dialog.querySelector('[data-ref="val-ambience-vol"]') as HTMLSpanElement;
    this.uiVolSlider = this.dialog.querySelector('[data-ref="set-ui-vol"]') as HTMLInputElement;
    this.uiVolValEl = this.dialog.querySelector('[data-ref="val-ui-vol"]') as HTMLSpanElement;
    this.announcerSlider = this.dialog.querySelector('[data-ref="set-announcer-vol"]') as HTMLInputElement;
    this.announcerValEl = this.dialog.querySelector('[data-ref="val-announcer-vol"]') as HTMLSpanElement;
    this.dynamicRangeSelect = this.dialog.querySelector('[data-ref="set-dynamic-range"]') as HTMLSelectElement;
    this.spatialCheck = this.dialog.querySelector('[data-ref="set-spatial"]') as HTMLInputElement;

    this.aimModeSelect = this.dialog.querySelector('[data-ref="set-aim-mode"]') as HTMLSelectElement;
    this.snapAssistCheck = this.dialog.querySelector('[data-ref="set-snap-assist"]') as HTMLInputElement;
    this.sensSlider = this.dialog.querySelector('[data-ref="set-sens"]') as HTMLInputElement;
    this.sensValEl = this.dialog.querySelector('[data-ref="val-sens"]') as HTMLSpanElement;
    this.invertYCheck = this.dialog.querySelector('[data-ref="set-invert-y"]') as HTMLInputElement;
    this.deadzoneSlider = this.dialog.querySelector('[data-ref="set-deadzone"]') as HTMLInputElement;
    this.deadzoneValEl = this.dialog.querySelector('[data-ref="val-deadzone"]') as HTMLSpanElement;

    this.colorblindSelect = this.dialog.querySelector('[data-ref="set-colorblind"]') as HTMLSelectElement;
    this.uiScaleSlider = this.dialog.querySelector('[data-ref="set-ui-scale"]') as HTMLInputElement;
    this.uiScaleValEl = this.dialog.querySelector('[data-ref="val-ui-scale"]') as HTMLSpanElement;
    this.highContrastCheck = this.dialog.querySelector('[data-ref="set-high-contrast"]') as HTMLInputElement;
    this.reducedMotionCheck = this.dialog.querySelector('[data-ref="set-reduced-motion"]') as HTMLInputElement;
    this.visualCuesCheck = this.dialog.querySelector('[data-ref="set-visual-cues"]') as HTMLInputElement;
    this.subtitleSizeSelect = this.dialog.querySelector('[data-ref="set-subtitle-size"]') as HTMLSelectElement;
    this.subtitleOpacitySlider = this.dialog.querySelector('[data-ref="set-subtitle-opacity"]') as HTMLInputElement;
    this.subtitleOpacityValEl = this.dialog.querySelector('[data-ref="val-subtitle-opacity"]') as HTMLSpanElement;
    this.shapeMarkersCheck = this.dialog.querySelector('[data-ref="set-shape-markers"]') as HTMLInputElement;

    this.onCaptureKeyDownBound = (event) => this.handleKeybindCapture(event);
    this.onCaptureMouseDownBound = (event) => this.handleMouseBindCapture(event);
    this.onCaptureWheelBound = (event) => this.handleWheelBindCapture(event);
    this.onCaptureContextMenuBound = (event) => this.handleContextMenuCapture(event);
    this.onSuppressClickBound = (event) => this.handleSuppressClick(event);
    this.onSuppressPointerUpBound = () => this.handleSuppressPointerUp();
    this.onSuppressAbortBound = () => this.handleSuppressAbort();
    this.onSuppressAuxClickBound = (event) => this.handleSuppressAuxClick(event);
    this.onSuppressContextMenuBound = (event) => this.handleSuppressContextMenu(event);
    this.onClearSuppressionMouseDownBound = () => this.clearPostCaptureSuppression();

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
    if (this.disposed) return false;
    return this.openState || Boolean(this.dialog.open);
  }

  /** Return the currently selected Settings category tab. */
  public getActiveTab(): SettingsTabId {
    return this.activeTab;
  }

  /** Open the Settings dialog via native `showModal()` (with headless fallback). */
  public open(initialTab?: SettingsTabId): void {
    if (this.disposed) return;
    this.backdropPointerDownOutside = false;
    if (initialTab) {
      this.selectTab(initialTab, false);
    }
    this.syncFromSettings(this.store.get());
    if (this.isOpen()) {
      return;
    }
    const active = this.dialog.ownerDocument?.activeElement;
    this.previousFocusEl =
      active && typeof (active as HTMLElement).focus === "function"
        ? (active as HTMLElement)
        : null;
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
    const activeBtn = this.tabButtons.get(this.activeTab);
    if (activeBtn && typeof activeBtn.focus === "function") {
      activeBtn.focus();
    }
    this.onOpenChange?.(true);
  }

  /** Close the Settings dialog cleanly and cancel any active keybind capture. */
  public close(): void {
    if (this.disposed) return;
    this.backdropPointerDownOutside = false;
    this.cancelKeybindListening();
    this.clearPostCaptureSuppression();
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
    this.restorePreviousFocus();
  }

  private restorePreviousFocus(): void {
    const prev = this.previousFocusEl;
    this.previousFocusEl = null;
    if (prev && typeof prev.focus === "function") {
      prev.focus();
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
    this.dioramaBlurCheck.checked = settings.dioramaBlurEnabled;
    this.fogReliefCheck.checked = settings.fogReliefEnabled;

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

    const ambiencePct = Math.round(settings.ambienceVolume * 100);
    this.ambienceSlider.value = String(ambiencePct);
    this.ambienceValEl.textContent = `${ambiencePct}%`;
    syncSliderCssProps(this.ambienceSlider, `${ambiencePct}%`);

    const uiVolPct = Math.round(settings.uiVolume * 100);
    this.uiVolSlider.value = String(uiVolPct);
    this.uiVolValEl.textContent = `${uiVolPct}%`;
    syncSliderCssProps(this.uiVolSlider, `${uiVolPct}%`);

    const announcerPct = Math.round(settings.announcerVolume * 100);
    this.announcerSlider.value = String(announcerPct);
    this.announcerValEl.textContent = `${announcerPct}%`;
    syncSliderCssProps(this.announcerSlider, `${announcerPct}%`);

    this.dynamicRangeSelect.value = settings.audioDynamicRange;
    this.spatialCheck.checked = settings.spatialAudioEnabled;

    this.aimModeSelect.value = settings.aimControlMode;
    this.snapAssistCheck.checked = settings.targetSnapAssist;

    this.sensSlider.value = settings.mouseSensitivity.toFixed(2);
    const sensText = `${settings.mouseSensitivity.toFixed(2)}×`;
    this.sensValEl.textContent = sensText;
    syncSliderCssProps(this.sensSlider, sensText);

    this.invertYCheck.checked = settings.invertY;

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
    this.reducedMotionCheck.checked = settings.reducedMotion;
    this.visualCuesCheck.checked = settings.visualSoundCues;
    this.subtitleSizeSelect.value = settings.subtitleSize;
    const subOpacityPct = Math.round(settings.subtitleOpacity * 100);
    this.subtitleOpacitySlider.value = String(subOpacityPct);
    this.subtitleOpacityValEl.textContent = `${subOpacityPct}%`;
    syncSliderCssProps(this.subtitleOpacitySlider, `${subOpacityPct}%`);
    this.shapeMarkersCheck.checked = settings.shapeCodedMarkers;

    applyAccessibilitySettingsToDom(settings, this.dialog.ownerDocument);
  }

  /** Tear down subscriptions, abort all DOM listeners, and remove `<dialog>` from DOM. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.openState = false;
    this.backdropPointerDownOutside = false;
    this.cancelKeybindListening();
    this.clearPostCaptureSuppression();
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
        this.dialog.removeAttribute("open");
      }
    } else if (this.dialog.open) {
      this.dialog.removeAttribute("open");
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

    if (this.onTestAudioCue) {
      const testButtons =
        this.dialog.querySelectorAll<HTMLButtonElement>("[data-test-audio]");
      testButtons.forEach((btn) => {
        this.listen(btn, "click", () => {
          const kind = btn.dataset.testAudio as AudioTestCueKind | undefined;
          if (
            kind === "cannon" ||
            kind === "sweetspot" ||
            kind === "fanfare" ||
            kind === "radio" ||
            kind === "boss"
          ) {
            this.onTestAudioCue?.(kind);
          }
        });
      });
    }

    // Native <dialog> close event syncs state whether dismissed via Esc, light-dismiss, or close()
    this.listen(this.dialog, "close", () => {
      if (this.dialog.open) {
        return;
      }
      this.backdropPointerDownOutside = false;
      this.cancelKeybindListening();
      this.clearPostCaptureSuppression();
      if (this.openState) {
        this.openState = false;
        this.onOpenChange?.(false);
      }
      this.restorePreviousFocus();
    });

    // If keybind remapper is actively listening (or completing capture/Esc cancel), prevent dialog dismissal
    this.listen(this.dialog, "cancel", (event: Event) => {
      if (
        this.listeningAction !== null ||
        this.suppressClickActive ||
        this.suppressPointerUpActive ||
        Date.now() < this.suppressDialogCancelUntilMs
      ) {
        event.preventDefault();
        if (this.listeningAction !== null) {
          this.cancelKeybindListening();
        }
      }
    });

    // Safari fallback for closedby="any" light-dismiss using pointerdown+pointerup outside bounding box
    if (!supportsNativeClosedBy()) {
      this.listen(this.dialog, "pointerdown", (ev: Event) => {
        if (this.listeningAction !== null) {
          this.backdropPointerDownOutside = false;
          return;
        }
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
    this.listen(this.dioramaBlurCheck, "change", () => {
      this.store.update({ dioramaBlurEnabled: this.dioramaBlurCheck.checked });
    });
    this.listen(this.fogReliefCheck, "change", () => {
      this.store.update({ fogReliefEnabled: this.fogReliefCheck.checked });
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
    this.listen(this.ambienceSlider, "input", () => {
      const pct = Number(this.ambienceSlider.value);
      syncSliderCssProps(this.ambienceSlider, `${Math.round(pct)}%`);
      this.store.update({ ambienceVolume: pct / 100 });
    });
    this.listen(this.uiVolSlider, "input", () => {
      const pct = Number(this.uiVolSlider.value);
      syncSliderCssProps(this.uiVolSlider, `${Math.round(pct)}%`);
      this.store.update({ uiVolume: pct / 100 });
    });
    this.listen(this.announcerSlider, "input", () => {
      const pct = Number(this.announcerSlider.value);
      syncSliderCssProps(this.announcerSlider, `${Math.round(pct)}%`);
      this.store.update({ announcerVolume: pct / 100 });
    });
    this.listen(this.dynamicRangeSelect, "change", () => {
      if (isAudioDynamicRangePreset(this.dynamicRangeSelect.value)) {
        this.store.update({ audioDynamicRange: this.dynamicRangeSelect.value });
      }
    });
    this.listen(this.spatialCheck, "change", () => {
      this.store.update({ spatialAudioEnabled: this.spatialCheck.checked });
    });

    // Controls tab
    this.listen(this.aimModeSelect, "change", () => {
      if (isAimControlMode(this.aimModeSelect.value)) {
        this.store.update({ aimControlMode: this.aimModeSelect.value });
      }
    });
    this.listen(this.snapAssistCheck, "change", () => {
      this.store.update({ targetSnapAssist: this.snapAssistCheck.checked });
    });
    this.listen(this.sensSlider, "input", () => {
      const val = Number(this.sensSlider.value);
      syncSliderCssProps(this.sensSlider, `${val.toFixed(2)}×`);
      this.store.update({ mouseSensitivity: val });
    });
    this.listen(this.invertYCheck, "change", () => {
      this.store.update({ invertY: this.invertYCheck.checked });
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
    this.listen(this.reducedMotionCheck, "change", () => {
      this.store.update({ reducedMotion: this.reducedMotionCheck.checked });
    });
    this.listen(this.visualCuesCheck, "change", () => {
      this.store.update({ visualSoundCues: this.visualCuesCheck.checked });
    });
    this.listen(this.subtitleSizeSelect, "change", () => {
      if (isSubtitleSize(this.subtitleSizeSelect.value)) {
        this.store.update({ subtitleSize: this.subtitleSizeSelect.value });
      }
    });
    this.listen(this.subtitleOpacitySlider, "input", () => {
      const pct = Number(this.subtitleOpacitySlider.value);
      syncSliderCssProps(this.subtitleOpacitySlider, `${Math.round(pct)}%`);
      this.store.update({ subtitleOpacity: pct / 100 });
    });
    this.listen(this.shapeMarkersCheck, "change", () => {
      this.store.update({ shapeCodedMarkers: this.shapeMarkersCheck.checked });
    });

    // Profile Backup & Transfer actions (moved cleanly from Title Lobby into Settings)
    const exportBtn = this.dialog.querySelector<HTMLButtonElement>(
      '[data-action="export-profile-code"]',
    );
    const importBtn = this.dialog.querySelector<HTMLButtonElement>(
      '[data-action="import-profile-code"]',
    );
    this.listen(exportBtn, "click", () => {
      const code = this.onExportProfileCode?.() ?? "";
      if (!code) return;
      const outInput = this.dialog.querySelector<HTMLInputElement>(
        '[data-ref="profile-export-code"]',
      );
      if (outInput) {
        outInput.value = code;
        outInput.focus();
        outInput.select();
      }
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code).catch(() => {});
      }
      this.onShowToast?.("Backup code copied to clipboard!", "success");
    });
    this.listen(importBtn, "click", () => {
      const inEl = this.dialog.querySelector<HTMLInputElement>(
        '[data-ref="profile-import-code"]',
      );
      const rawCode = inEl?.value.trim() ?? "";
      if (!rawCode) {
        this.onShowToast?.("Paste a CS1.* backup code first.", "error");
        return;
      }
      this.onImportProfileCode?.(rawCode);
      if (this.onExportProfileCode) {
        const nextCode = this.onExportProfileCode();
        const outInput = this.dialog.querySelector<HTMLInputElement>(
          '[data-ref="profile-export-code"]',
        );
        if (outInput) {
          outInput.value = nextCode;
        }
      }
    });
  }

  private getWindowTarget(): Window | null {
    return (
      this.dialog.ownerDocument?.defaultView ??
      (typeof window !== "undefined" ? window : null)
    );
  }

  private detachCaptureListeners(): void {
    const win = this.getWindowTarget();
    if (!win) return;
    win.removeEventListener("keydown", this.onCaptureKeyDownBound, true);
    win.removeEventListener("mousedown", this.onCaptureMouseDownBound, true);
    win.removeEventListener("wheel", this.onCaptureWheelBound, true);
    win.removeEventListener("contextmenu", this.onCaptureContextMenuBound, true);
  }

  private suspendClosedByForCapture(): void {
    if (
      !this.closedBySuspended &&
      this.dialog.getAttribute("closedby") === "any"
    ) {
      this.dialog.setAttribute("closedby", "closerequest");
      this.closedBySuspended = true;
    }
  }

  private restoreClosedByIfSuspended(): void {
    if (!this.closedBySuspended) return;
    this.closedBySuspended = false;
    if (!this.disposed) {
      this.dialog.setAttribute("closedby", "any");
    }
  }

  private clearPostCaptureSuppression(restoreClosedBy = true): void {
    if (this.suppressTimerId !== null) {
      clearTimeout(this.suppressTimerId);
      this.suppressTimerId = null;
    }
    const win = this.getWindowTarget();
    if (win) {
      if (this.suppressClickActive) {
        win.removeEventListener("click", this.onSuppressClickBound, true);
      }
      if (this.suppressPointerUpActive) {
        win.removeEventListener(
          "pointerup",
          this.onSuppressPointerUpBound,
          true,
        );
      }
      if (this.suppressAbortActive) {
        win.removeEventListener("pointercancel", this.onSuppressAbortBound, true);
        win.removeEventListener("blur", this.onSuppressAbortBound, false);
      }
      if (this.suppressAuxClickActive) {
        win.removeEventListener("auxclick", this.onSuppressAuxClickBound, true);
      }
      if (this.suppressContextMenuActive) {
        win.removeEventListener(
          "contextmenu",
          this.onSuppressContextMenuBound,
          true,
        );
      }
      if (this.suppressMouseDownActive) {
        win.removeEventListener(
          "mousedown",
          this.onClearSuppressionMouseDownBound,
          true,
        );
      }
    }
    this.suppressClickActive = false;
    this.suppressPointerUpActive = false;
    this.suppressAbortActive = false;
    this.suppressAuxClickActive = false;
    this.suppressContextMenuActive = false;
    this.suppressMouseDownActive = false;
    if (restoreClosedBy) {
      this.restoreClosedByIfSuspended();
    }
  }

  private armPostCaptureSuppression(button: number): void {
    this.clearPostCaptureSuppression(false);
    const win = this.getWindowTarget();
    if (!win) {
      this.restoreClosedByIfSuspended();
      return;
    }

    if (button === 0) {
      // Suppress the paired `click` event and keep `closedby="closerequest"` across
      // `pointerup` (even on >400ms holds) so native `<dialog closedby="any">`
      // never light-dismisses on outside Mouse0 capture.
      win.addEventListener("click", this.onSuppressClickBound, true);
      this.suppressClickActive = true;
    } else if (button >= 1) {
      win.addEventListener("auxclick", this.onSuppressAuxClickBound, true);
      this.suppressAuxClickActive = true;
      if (button === 2) {
        win.addEventListener(
          "contextmenu",
          this.onSuppressContextMenuBound,
          true,
        );
        this.suppressContextMenuActive = true;
      }
    }

    if (
      this.suppressClickActive ||
      this.suppressAuxClickActive ||
      this.suppressContextMenuActive
    ) {
      // Defer arming the 400ms fallback timer until `pointerup` for ALL buttons
      // (`button === 0` and `button >= 1`) so >400ms holds never leak `click`,
      // `auxclick`, or Windows `contextmenu`, while `pointercancel` and `window`
      // `blur` immediately clean up without leaking listeners or locking `closedby`.
      win.addEventListener("pointerup", this.onSuppressPointerUpBound, true);
      this.suppressPointerUpActive = true;
      win.addEventListener("pointercancel", this.onSuppressAbortBound, true);
      win.addEventListener("blur", this.onSuppressAbortBound, false);
      this.suppressAbortActive = true;
      win.addEventListener(
        "mousedown",
        this.onClearSuppressionMouseDownBound,
        true,
      );
      this.suppressMouseDownActive = true;
    } else {
      this.restoreClosedByIfSuspended();
    }
  }

  private handleSuppressPointerUp(): void {
    const win = this.getWindowTarget();
    if (win) {
      if (this.suppressPointerUpActive) {
        win.removeEventListener(
          "pointerup",
          this.onSuppressPointerUpBound,
          true,
        );
      }
      if (this.suppressAbortActive) {
        win.removeEventListener("pointercancel", this.onSuppressAbortBound, true);
        win.removeEventListener("blur", this.onSuppressAbortBound, false);
      }
    }
    this.suppressPointerUpActive = false;
    this.suppressAbortActive = false;
    if (
      !this.suppressClickActive &&
      !this.suppressAuxClickActive &&
      !this.suppressContextMenuActive
    ) {
      this.clearPostCaptureSuppression();
      return;
    }
    // Defer restoring `closedby="any"` until the paired click/auxclick/contextmenu
    // fires (or the fallback timer expires) so Chromium's `pointerup` default handler
    // still sees `closedby="closerequest"`.
    if (this.suppressTimerId !== null) {
      clearTimeout(this.suppressTimerId);
    }
    this.suppressTimerId = setTimeout(() => {
      this.clearPostCaptureSuppression();
    }, 400);
  }

  private handleSuppressAbort(): void {
    this.clearPostCaptureSuppression();
  }

  private handleSuppressClick(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    this.clearPostCaptureSuppression();
  }

  private handleSuppressAuxClick(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const win = this.getWindowTarget();
    if (win && this.suppressAuxClickActive) {
      win.removeEventListener("auxclick", this.onSuppressAuxClickBound, true);
    }
    this.suppressAuxClickActive = false;
    if (!this.suppressClickActive && !this.suppressContextMenuActive) {
      this.clearPostCaptureSuppression();
    }
  }

  private handleSuppressContextMenu(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const win = this.getWindowTarget();
    if (win && this.suppressContextMenuActive) {
      win.removeEventListener(
        "contextmenu",
        this.onSuppressContextMenuBound,
        true,
      );
    }
    this.suppressContextMenuActive = false;
    if (!this.suppressClickActive && !this.suppressAuxClickActive) {
      this.clearPostCaptureSuppression();
    }
  }

  private startKeybindListening(action: BindableAction): void {
    if (this.disposed) return;
    this.detachCaptureListeners();
    this.clearPostCaptureSuppression();
    this.backdropPointerDownOutside = false;
    this.suspendClosedByForCapture();
    this.listeningAction = action;
    this.syncFromSettings(this.store.get());
    const win = this.getWindowTarget();
    if (!win) return;
    win.addEventListener("keydown", this.onCaptureKeyDownBound, true);
    win.addEventListener("mousedown", this.onCaptureMouseDownBound, true);
    win.addEventListener("wheel", this.onCaptureWheelBound, {
      capture: true,
      passive: false,
    });
    win.addEventListener("contextmenu", this.onCaptureContextMenuBound, true);
  }

  private cancelKeybindListening(): void {
    if (this.listeningAction === null) {
      this.clearPostCaptureSuppression();
      return;
    }
    this.listeningAction = null;
    this.detachCaptureListeners();
    this.clearPostCaptureSuppression();
    if (!this.disposed) {
      this.syncFromSettings(this.store.get());
    }
  }

  private handleKeybindCapture(event: Event): void {
    if (this.disposed || this.listeningAction === null) return;
    const keyEvent = event as KeyboardEvent;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    keyEvent.stopImmediatePropagation?.();

    const code = typeof keyEvent.code === "string" ? keyEvent.code : "";
    if (!code || code === "Escape") {
      this.suppressDialogCancelUntilMs = Date.now() + 200;
      this.cancelKeybindListening();
      return;
    }

    const action = this.listeningAction;
    this.listeningAction = null;
    this.detachCaptureListeners();
    this.restoreClosedByIfSuspended();
    const updated = this.store.setKeybind(action, code);
    if (!this.disposed) {
      this.syncFromSettings(updated);
    }
  }

  private handleMouseBindCapture(event: Event): void {
    if (this.disposed || this.listeningAction === null) return;
    const mouseEvent = event as MouseEvent;
    const btn = mouseEvent.button;
    if (typeof btn !== "number" || !Number.isInteger(btn) || btn < 0 || btn > 4) {
      return;
    }
    mouseEvent.preventDefault();
    mouseEvent.stopPropagation();
    mouseEvent.stopImmediatePropagation?.();

    const code = `Mouse${btn}`;
    const action = this.listeningAction;
    this.listeningAction = null;
    this.backdropPointerDownOutside = false;
    this.detachCaptureListeners();
    this.armPostCaptureSuppression(btn);
    const updated = this.store.setKeybind(action, code);
    if (!this.disposed) {
      this.syncFromSettings(updated);
    }
  }

  private handleWheelBindCapture(event: Event): void {
    if (this.disposed || this.listeningAction === null) return;
    const wheelEvent = event as WheelEvent;
    const deltaY = wheelEvent.deltaY;
    if (typeof deltaY !== "number" || !Number.isFinite(deltaY) || deltaY === 0) {
      return;
    }
    wheelEvent.preventDefault();
    wheelEvent.stopPropagation();
    wheelEvent.stopImmediatePropagation?.();

    const code = deltaY < 0 ? "WheelUp" : "WheelDown";
    const action = this.listeningAction;
    this.listeningAction = null;
    this.detachCaptureListeners();
    this.restoreClosedByIfSuspended();
    const updated = this.store.setKeybind(action, code);
    if (!this.disposed) {
      this.syncFromSettings(updated);
    }
  }

  private handleContextMenuCapture(event: Event): void {
    if (this.disposed || this.listeningAction === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }
}
