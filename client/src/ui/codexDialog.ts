import {
  BOSS_COOP_MAX_HP,
  BOSS_NAME,
  BOSS_SOLO_MAX_HP,
  BOSS_TURRET_BREAK_STAGGER_DAMAGE,
  BOSS_TURRET_MAX_HP,
  BOSS_VULNERABLE_DAMAGE_MULT,
  CAMPAIGN_ACTS,
  CAMPAIGN_CHARACTERS,
  CAMPAIGN_MISSIONS,
  ENEMY_ARCHETYPE_CATALOG,
  ENEMY_ARCHETYPE_IDS,
  GADGET_CATALOG,
  GUILD_IDS,
  GUILD_LORE_CATALOG,
  MUTATION_CATALOG,
  SPECIES_CATALOG,
  SPECIES_IDS,
  SPECIES_MASTERY_PERKS,
  SPECIES_SKILL_CATALOG,
  computeSpeciesMastery,
  type SpeciesId,
  type ThemeId,
} from "@critter/shared";
import type { PlayerProfile } from "../profile/progression.js";
import {
  getArchetypeSvgIcon,
  getBossSvgIcon,
  getGuildSvgIcon,
  getModeSvgIcon,
  getShapeMarkerSvg,
} from "./icons.js";

/** Supported tabs inside the optional Shattered Archipelago Guild Codex `<dialog>`. */
export type CodexTabId = "guilds" | "elites" | "boss";

/** Ordered tabs inside {@link CodexDialog}. */
export const CODEX_TABS: readonly CodexTabId[] = [
  "guilds",
  "elites",
  "boss",
] as const;

/** Configuration options for {@link CodexDialog}. */
export interface CodexDialogOptions {
  onOpenChange?: (open: boolean) => void;
  onPlayUiClick?: () => void;
  getSpeciesPortraitUrl?: (species: SpeciesId) => string;
  getProfile?: () => PlayerProfile;
}

const BIOME_LABELS: Readonly<Record<ThemeId, string>> = {
  emerald_spire: "Emerald Spire",
  canyon_arch: "Canyon Arch",
  twin_pillars: "Twin Pillars",
  mountain_spine: "Mountain Spine",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function supportsNativeClosedBy(): boolean {
  return (
    typeof HTMLDialogElement !== "undefined" &&
    "closedBy" in HTMLDialogElement.prototype
  );
}

/**
 * Optional native `<dialog>` Shattered Archipelago Guild Codex.
 * Opened ONLY on explicit player click (Lobby or Pause Menu) — zero gameplay interruptions.
 * Uses native `<dialog closedby="any">` + `showModal()` (with graceful JSDOM/headless & Safari fallbacks),
 * zero redundant `role="dialog"` / `aria-modal`, WAI-ARIA tabs, and colorblind-safe contrast.
 */
export class CodexDialog {
  private readonly parent: HTMLElement;
  private readonly onOpenChange: ((open: boolean) => void) | undefined;
  private readonly onPlayUiClick: (() => void) | undefined;
  private readonly getProfile: (() => PlayerProfile) | undefined;
  private readonly dialog: HTMLDialogElement;
  private readonly tabButtons = new Map<CodexTabId, HTMLButtonElement>();
  private readonly tabPanels = new Map<CodexTabId, HTMLDivElement>();
  private readonly listenerAbort: AbortController | null =
    typeof AbortController === "function" ? new AbortController() : null;

  private activeTab: CodexTabId = "guilds";
  private openState = false;
  private backdropPointerDownOutside = false;
  private previousFocusEl: HTMLElement | null = null;
  private disposed = false;

  public constructor(parent: HTMLElement, options: CodexDialogOptions = {}) {
    this.parent = parent;
    this.onOpenChange = options.onOpenChange;
    this.onPlayUiClick = options.onPlayUiClick;
    this.getProfile = options.getProfile;

    const doc = parent.ownerDocument ?? document;
    this.dialog = doc.createElement("dialog");
    this.dialog.className = "cs-codex-dialog cs-glass";
    this.dialog.setAttribute("closedby", "any");
    this.dialog.setAttribute("aria-labelledby", "cs-codex-title");

    const resolvePortrait =
      options.getSpeciesPortraitUrl ??
      ((sp: SpeciesId) => `/portraits/${sp}.jpg`);

    const castChronicleHtml = Object.values(CAMPAIGN_CHARACTERS)
      .map((c) => {
        const isVanguard = c.faction === "vanguard";
        return `
          <article class="cs-codex-cast-card" style="--cast-accent:${c.accentColor}">
            <img class="cs-codex-cast-portrait" src="${resolvePortrait(c.species)}" alt="${escapeHtml(c.name)}" loading="lazy" />
            <div class="cs-codex-cast-copy">
              <div class="cs-codex-cast-head">
                <strong>${escapeHtml(c.name)}</strong>
                <em class="cs-codex-cast-faction ${isVanguard ? "cs-fac-vanguard" : "cs-fac-ironback"}">${isVanguard ? "VANGUARD" : "IRONBACK"}</em>
              </div>
              <span>${escapeHtml(c.title)} · ${escapeHtml(SPECIES_CATALOG[c.species].name)}</span>
              <small>${escapeHtml(c.bio)}</small>
            </div>
          </article>
        `;
      })
      .join("");

    const guildsHtml = GUILD_IDS.map((guildId, idx) => {
      const entry = GUILD_LORE_CATALOG[guildId];
      const biomeLabel = BIOME_LABELS[entry.homeBiome];
      return `
        <article class="cs-codex-card" data-guild-id="${guildId}" style="--codex-accent:${entry.emblemColor}">
          <div class="cs-codex-card-head">
            <span class="cs-codex-crest">${getGuildSvgIcon(guildId, 26, `${entry.name} Guild Crest`)}</span>
            <div class="cs-codex-card-titles">
              <span class="cs-codex-kicker">STAGE ${idx + 1}/4 · ${escapeHtml(biomeLabel.toUpperCase())}</span>
              <h3 class="cs-codex-card-name">${escapeHtml(entry.name)}</h3>
            </div>
          </div>
          <p class="cs-codex-stage-line">${escapeHtml(entry.stageHeader)}</p>
          <p class="cs-codex-blurb">${escapeHtml(entry.codexBlurb)}</p>
        </article>
      `;
    }).join("");

    const elitesHtml = ENEMY_ARCHETYPE_IDS.map((archId) => {
      const arch = ENEMY_ARCHETYPE_CATALOG[archId];
      const guild = GUILD_LORE_CATALOG[arch.guild];
      const speciesName = SPECIES_CATALOG[arch.defaultSpecies].name;
      const gearList = arch.preferredLoadout
        .map((gid) => GADGET_CATALOG[gid].name)
        .join(" · ");
      const mutList = arch.preferredMutations
        .map((mid) => MUTATION_CATALOG[mid].name)
        .join(" + ");
      const shape =
        archId === "guild_sniper"
          ? "diamond"
          : archId === "guild_demolisher"
            ? "square"
            : "triangle";
      return `
        <article class="cs-codex-card" data-archetype-id="${archId}" style="--codex-accent:${arch.accentColor}">
          <div class="cs-codex-card-head">
            <span class="cs-codex-crest">${getArchetypeSvgIcon(archId, 24, `${arch.name} Badge`)}</span>
            <div class="cs-codex-card-titles">
              <span class="cs-codex-kicker">${escapeHtml(guild.name.toUpperCase())} · ${escapeHtml(arch.title.toUpperCase())}</span>
              <h3 class="cs-codex-card-name">${escapeHtml(arch.name)}</h3>
            </div>
            <span class="cs-codex-shape-pip">${getShapeMarkerSvg(shape, { size: 14, color: arch.accentColor, title: `${arch.name} Marker` })}</span>
          </div>
          <p class="cs-codex-blurb">${escapeHtml(arch.description)}</p>
          <div class="cs-codex-meta-row">
            <span class="cs-codex-tag">Unit: ${escapeHtml(speciesName)}</span>
            <span class="cs-codex-tag">Arsenal: ${escapeHtml(gearList)}</span>
            <span class="cs-codex-tag">Evo: ${escapeHtml(mutList)}</span>
          </div>
        </article>
      `;
    }).join("");

    const speciesFieldGuideHtml = SPECIES_IDS.map((spId) => {
      const sp = SPECIES_CATALOG[spId];
      const skill = SPECIES_SKILL_CATALOG[sp.skillId];
      const perks = SPECIES_MASTERY_PERKS[spId] ?? [];
      const unlockLabel = sp.starter
        ? "STARTER HERO"
        : spId === "hedgehog"
          ? "ACT II RESCUE"
          : spId === "armadillo"
            ? "ACT III RESCUE"
            : `${sp.unlockCost} ESSENCE`;
      const accent =
        spId === "mole"
          ? "#f59e0b"
          : spId === "norway_rat"
            ? "#38bdf8"
            : spId === "badger"
              ? "#f43f5e"
              : spId === "glider_squirrel"
                ? "#34d399"
                : spId === "hedgehog"
                  ? "#a78bfa"
                  : "#fb923c";
      const perkSummary = perks
        .map((pk) => `Lv.${pk.unlockLevel} ${pk.name}`)
        .join(" · ");
      return `
        <article class="cs-codex-cast-card" data-species-codex="${spId}" style="--cast-accent:${accent}">
          <img class="cs-codex-cast-portrait" src="${resolvePortrait(spId)}" alt="${escapeHtml(sp.name)}" loading="lazy" />
          <div class="cs-codex-cast-copy">
            <div class="cs-codex-cast-head">
              <strong>${escapeHtml(sp.name)}</strong>
              <em class="cs-codex-cast-faction cs-fac-vanguard" data-codex-sp-status="${spId}">${escapeHtml(unlockLabel)}</em>
            </div>
            <span>Skill [V]: ${escapeHtml(skill.name)} · SPD ${sp.moveSpeed.toFixed(1)} · JMP ${sp.jumpImpulse.toFixed(1)}</span>
            <small>${escapeHtml(skill.description)}</small>
            ${perkSummary ? `<small>Mastery: ${escapeHtml(perkSummary)}</small>` : ""}
          </div>
        </article>
      `;
    }).join("");

    const bossHtml = `
      <article class="cs-codex-boss-dossier" data-ref="codex-boss-dossier">
        <div class="cs-codex-boss-hero">
          <span class="cs-codex-boss-crest">${getBossSvgIcon(44, `${BOSS_NAME} Emblem`)}</span>
          <div class="cs-codex-card-titles">
            <span class="cs-codex-kicker">STAGE 4/4 FINALE · IRONBACK CITADEL</span>
            <h3 class="cs-codex-boss-name">${escapeHtml(BOSS_NAME)}</h3>
          </div>
          <span class="cs-codex-slain-pill" data-ref="codex-boss-slain" title="Total Ironback Bosses defeated across Campaign &amp; Gauntlet">0 Slain</span>
          <span class="cs-codex-shape-pip">${getShapeMarkerSvg("square", { size: 18, color: "#fb7185", danger: true, title: "Boss Threat Marker" })}</span>
        </div>
        <p class="cs-codex-blurb">${escapeHtml(GUILD_LORE_CATALOG.ironback_citadel.codexBlurb)} Twin top-shell mortar turrets guard its armored carapace.</p>
        <div class="cs-codex-stats-grid">
          <div class="cs-codex-stat">
            <span>Solo Carapace</span>
            <strong>${BOSS_SOLO_MAX_HP} HP</strong>
          </div>
          <div class="cs-codex-stat">
            <span>2p Co-op Carapace</span>
            <strong>${BOSS_COOP_MAX_HP} HP</strong>
          </div>
          <div class="cs-codex-stat">
            <span>Twin Shell Turrets</span>
            <strong>${BOSS_TURRET_MAX_HP} HP ×2</strong>
          </div>
          <div class="cs-codex-stat">
            <span>Both Turrets Broken</span>
            <strong>EXPOSED ${BOSS_VULNERABLE_DAMAGE_MULT}×</strong>
          </div>
        </div>
        <ol class="cs-codex-phase-list">
          <li><strong>Phase 1 (100–66% HP):</strong> Dual Mortar Barrage rings telegraphed 1 turn ahead. Break either turret for ${BOSS_TURRET_BREAK_STAGGER_DAMAGE} stagger damage.</li>
          <li><strong>Phase 2 (65–33% HP):</strong> Seismic Shell Slam plus Elite Citadel reinforcements join the ridge.</li>
          <li><strong>Phase 3 (≤32% HP):</strong> Citadel Overdrive Salvo — 3 overlapping hazard rings; use Retreat Brace or tunnels to hold footing.</li>
        </ol>
      </article>
      <section class="cs-codex-cast-section">
        <h3 class="cs-codex-cast-title">Story Campaign Act Bosses (Acts I–IV)</h3>
        <div class="cs-codex-cast-grid">
          ${CAMPAIGN_MISSIONS.map((m) => {
            const b = m.boss;
            if (!b) return "";
            const act = CAMPAIGN_ACTS[m.act - 1];
            return `
              <article class="cs-codex-cast-card" data-codex-boss-mission="${m.id}" style="--cast-accent:${b.accentColor}">
                <span class="cs-codex-crest">${getBossSvgIcon(24, b.name)}</span>
                <div class="cs-codex-cast-copy">
                  <div class="cs-codex-cast-head">
                    <strong>Act ${m.act} · ${escapeHtml(b.name)}</strong>
                    <em class="cs-codex-cast-faction cs-fac-ironback" data-codex-boss-status="${m.id}">UNCONQUERED</em>
                  </div>
                  <span>${escapeHtml(m.locationName)} (${escapeHtml(act?.subtitle ?? "")}) · ${b.maxHp} HP / ${b.turretHp}×2 Turrets</span>
                  <small>${escapeHtml(m.synopsis)}</small>
                </div>
              </article>
            `;
          }).join("")}
        </div>
      </section>
    `;

    this.dialog.innerHTML = `
      <div class="cs-codex-shell">
        <header class="cs-codex-header">
          <div class="cs-codex-head-left">
            <span class="cs-codex-head-icon">${getModeSvgIcon("codex", 22)}</span>
            <div>
              <div class="cs-kicker">SHATTERED ARCHIPELAGO · FIELD ARCHIVE</div>
              <h2 id="cs-codex-title" class="cs-codex-title">Guild Codex</h2>
            </div>
          </div>
          <button type="button" class="cs-close-btn cs-settings-close" data-ref="codex-close" aria-label="Close Guild Codex">×</button>
        </header>

        <div class="cs-settings-tablist cs-codex-tablist" role="tablist" aria-label="Codex Sections">
          <button type="button" role="tab" class="cs-settings-tab" id="cs-codex-tab-guilds" data-codex-tab="guilds" aria-selected="true" tabindex="0">Guilds (4)</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-codex-tab-elites" data-codex-tab="elites" aria-selected="false" tabindex="-1">Heroes &amp; Elites</button>
          <button type="button" role="tab" class="cs-settings-tab" id="cs-codex-tab-boss" data-codex-tab="boss" aria-selected="false" tabindex="-1">Ironback Boss</button>
        </div>

        <div class="cs-codex-body">
          <div class="cs-codex-panel" role="tabpanel" id="cs-codex-panel-guilds" aria-labelledby="cs-codex-tab-guilds" data-codex-panel="guilds">
            <div class="cs-codex-grid">${guildsHtml}</div>
            <section class="cs-codex-cast-section">
              <h3 class="cs-codex-cast-title">Story Campaign Cast Chronicle (10 Characters)</h3>
              <div class="cs-codex-cast-grid">${castChronicleHtml}</div>
            </section>
          </div>
          <div class="cs-codex-panel" role="tabpanel" id="cs-codex-panel-elites" aria-labelledby="cs-codex-tab-elites" data-codex-panel="elites" hidden>
            <section class="cs-codex-cast-section cs-codex-cast-top">
              <h3 class="cs-codex-cast-title">Playable Vanguard Heroes (6 Species Field Guide)</h3>
              <div class="cs-codex-cast-grid">${speciesFieldGuideHtml}</div>
            </section>
            <section class="cs-codex-cast-section">
              <h3 class="cs-codex-cast-title">Enemy Guild Elite Archetypes (3 Units)</h3>
              <div class="cs-codex-grid cs-codex-elites-grid">${elitesHtml}</div>
            </section>
          </div>
          <div class="cs-codex-panel" role="tabpanel" id="cs-codex-panel-boss" aria-labelledby="cs-codex-tab-boss" data-codex-panel="boss" hidden>
            ${bossHtml}
          </div>
        </div>

        <footer class="cs-codex-footer">
          <span class="cs-codex-note">Optional Archipelago intel — zero match interruptions.</span>
          <button type="button" class="cs-btn cs-btn-primary" data-ref="codex-done">Close Codex</button>
        </footer>
      </div>
    `;

    this.parent.appendChild(this.dialog);

    for (const tab of CODEX_TABS) {
      const btn = this.dialog.querySelector<HTMLButtonElement>(
        `[data-codex-tab="${tab}"]`,
      );
      const panel = this.dialog.querySelector<HTMLDivElement>(
        `[data-codex-panel="${tab}"]`,
      );
      if (btn) this.tabButtons.set(tab, btn);
      if (panel) this.tabPanels.set(tab, panel);
    }

    this.bindEvents();
    this.syncLiveProgress();
  }

  /** Refresh live Species Mastery & Boss Trophy badges inside the Codex from the current Commander profile. */
  public syncLiveProgress(): void {
    if (this.disposed || !this.getProfile) return;
    if (typeof this.dialog.querySelector !== "function") return;
    const profile = this.getProfile();
    const unlockedSet = new Set(profile.unlockedSpecies ?? []);
    for (const spId of SPECIES_IDS) {
      const badge = this.dialog.querySelector<HTMLElement>(
        `[data-codex-sp-status="${spId}"]`,
      );
      if (!badge) continue;
      const unlocked = unlockedSet.has(spId);
      const isSelected = profile.selectedSpecies === spId;
      const mastery = computeSpeciesMastery(
        spId,
        profile.speciesXp?.[spId] ?? 0,
      );
      badge.classList.remove("cs-fac-vanguard", "cs-fac-ironback", "cs-fac-active");
      if (isSelected) {
        badge.textContent = `ACTIVE · Lv.${mastery.level}`;
        badge.classList.add("cs-fac-active");
      } else if (unlocked) {
        badge.textContent = `UNLOCKED · Lv.${mastery.level}`;
        badge.classList.add("cs-fac-vanguard");
      } else {
        const sp = SPECIES_CATALOG[spId];
        badge.textContent =
          spId === "hedgehog"
            ? "ACT II RESCUE"
            : spId === "armadillo"
              ? "ACT III RESCUE"
              : `${sp.unlockCost} ESSENCE`;
        badge.title = "Rescue in Story Campaign or unlock in Essence Shop";
        badge.classList.add("cs-fac-ironback");
      }
    }

    const slainEl = this.dialog.querySelector<HTMLElement>(
      '[data-ref="codex-boss-slain"]',
    );
    if (slainEl) {
      const slain = profile.careerStats?.bossDefeats ?? 0;
      slainEl.textContent = `${slain} Slain`;
    }

    const completedMap = profile.campaign?.completedMissions ?? {};
    for (const m of CAMPAIGN_MISSIONS) {
      if (!m.boss) continue;
      const bossBadge = this.dialog.querySelector<HTMLElement>(
        `[data-codex-boss-status="${m.id}"]`,
      );
      if (!bossBadge) continue;
      const rec = completedMap[m.id];
      bossBadge.classList.remove("cs-fac-vanguard", "cs-fac-ironback", "cs-fac-active");
      if (rec) {
        const diffTag =
          rec.bestDifficulty === "mythic"
            ? "MYTHIC"
            : rec.bestDifficulty === "veteran"
              ? "VETERAN"
              : "DEFEATED";
        bossBadge.textContent = `${diffTag} · ${rec.stars}/3★`;
        bossBadge.classList.add(
          rec.bestDifficulty === "mythic" ? "cs-fac-active" : "cs-fac-vanguard",
        );
      } else {
        bossBadge.textContent = "UNCONQUERED";
        bossBadge.classList.add("cs-fac-ironback");
      }
    }
  }

  /** Return the underlying native `<dialog>` element. */
  public getDialogElement(): HTMLDialogElement {
    return this.dialog;
  }

  /** Return true when the Guild Codex `<dialog>` is open. */
  public isOpen(): boolean {
    if (this.disposed) return false;
    return this.openState || Boolean(this.dialog.open);
  }

  /** Return the currently selected Codex tab. */
  public getActiveTab(): CodexTabId {
    return this.activeTab;
  }

  /** Open the native `<dialog>` Codex via `showModal()` (with graceful JSDOM fallback). */
  public open(initialTab?: CodexTabId): void {
    if (this.disposed) return;
    this.syncLiveProgress();
    this.backdropPointerDownOutside = false;
    if (initialTab) {
      this.selectTab(initialTab, false);
    }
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

  /** Close the Guild Codex `<dialog>`. */
  public close(): void {
    if (this.disposed) return;
    this.backdropPointerDownOutside = false;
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

  /** Select a Codex section tab and synchronize ARIA tab/panel state. */
  public selectTab(tab: CodexTabId, moveFocus = false): void {
    this.activeTab = tab;
    for (const id of CODEX_TABS) {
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

  /** Clean up listeners and remove `<dialog>` from DOM. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.openState = false;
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
      '[data-ref="codex-close"]',
    );
    const doneBtn = this.dialog.querySelector<HTMLButtonElement>(
      '[data-ref="codex-done"]',
    );

    this.listen(closeBtn, "click", () => {
      this.onPlayUiClick?.();
      this.close();
    });
    this.listen(doneBtn, "click", () => {
      this.onPlayUiClick?.();
      this.close();
    });

    this.listen(this.dialog, "close", () => {
      if (this.dialog.open) return;
      this.backdropPointerDownOutside = false;
      if (this.openState) {
        this.openState = false;
        this.onOpenChange?.(false);
      }
      this.restorePreviousFocus();
    });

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

    const tablist = this.dialog.querySelector<HTMLDivElement>(
      '[role="tablist"]',
    );
    for (const tab of CODEX_TABS) {
      const btn = this.tabButtons.get(tab);
      this.listen(btn, "click", () => {
        this.onPlayUiClick?.();
        this.selectTab(tab, false);
      });
    }
    this.listen(tablist, "keydown", (ev: Event) => {
      const event = ev as KeyboardEvent;
      const idx = CODEX_TABS.indexOf(this.activeTab);
      if (idx < 0) return;
      let nextIdx: number | null = null;
      if (event.key === "ArrowRight") {
        nextIdx = (idx + 1) % CODEX_TABS.length;
      } else if (event.key === "ArrowLeft") {
        nextIdx = (idx - 1 + CODEX_TABS.length) % CODEX_TABS.length;
      } else if (event.key === "Home") {
        nextIdx = 0;
      } else if (event.key === "End") {
        nextIdx = CODEX_TABS.length - 1;
      }
      if (nextIdx !== null) {
        const nextTab = CODEX_TABS[nextIdx];
        if (nextTab) {
          event.preventDefault();
          this.selectTab(nextTab, true);
        }
      }
    });
  }
}
