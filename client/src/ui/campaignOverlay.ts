import {
  CAMPAIGN_CHARACTERS,
  CAMPAIGN_DIFFICULTY_CONFIG,
  CAMPAIGN_MUTATOR_CATALOG,
  SPECIES_CATALOG,
  STYLE_GRADE_TIERS,
  evaluateCampaignMissionStars,
  getCampaignMission,
  getRelicDefinition,
  resolveStyleGrade,
  type CampaignCharacterId,
  type CampaignDialogueLine,
  type CampaignDifficulty,
  type CampaignMissionSpec,
  type CampaignMissionTelemetry,
  type SpeciesId,
  type WarChestTier,
} from "@critter/shared";

export interface CampaignVictorySummary {
  readonly mission: CampaignMissionSpec;
  readonly won: boolean;
  readonly starsEarned: number;
  readonly objectivesMet: readonly [boolean, boolean, boolean];
  readonly essenceEarned: number;
  readonly alloyEarned: number;
  readonly xpEarned: number;
  readonly chestsGranted: readonly WarChestTier[];
  readonly unlockedRelicId: string | null;
  readonly unlockedSpeciesId: SpeciesId | null;
  readonly actCompleted: number | null;
  readonly levelBefore: number;
  readonly levelAfter: number;
  readonly styleGradeId: string;
  readonly stylePoints: number;
  readonly nextMissionId: string | null;
  readonly commanderTitle?: string;
  readonly commanderXp?: number;
  readonly commanderNextXp?: number;
  readonly commanderProgress?: number;
  readonly speciesId?: SpeciesId;
  readonly speciesMasteryBefore?: number;
  readonly speciesMasteryAfter?: number;
  readonly personalRecords?: readonly string[];
  readonly highlights?: {
    readonly kos?: number;
    readonly perfectLaunches?: number;
    readonly hazardTriggers?: number;
    readonly podsCollected?: number;
    readonly goldenCacheSalvaged?: boolean;
    readonly turnsElapsed?: number;
  };
}

export interface CampaignOverlayCallbacks {
  getSpeciesPortraitUrl: (species: SpeciesId) => string;
  onStartBriefedMission: () => void;
  onNextCampaignMission: (missionId: string) => void;
  onReplayCampaignMission: (missionId: string) => void;
  onOpenWarRoom: (tab?: "campaign" | "relics" | "forge" | "talents") => void;
  onReturnToLobby: () => void;
  onPlayUiClick?: () => void;
  onPlayRadioChirp?: (species: SpeciesId, isEnemy: boolean) => void;
  onStarObjectiveCompleted?: (objectiveLabel: string) => void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderStarRow(stars: number, size = 28): string {
  let html = "";
  for (let i = 1; i <= 3; i++) {
    const lit = i <= stars;
    html += `<span class="cs-vic-star ${lit ? "cs-vic-star-lit" : ""}" style="--star-delay:${(i - 1) * 160}ms">
      <svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">
        <polygon points="12,1.8 15.1,8.3 22.2,9.2 17,14.2 18.3,21.2 12,17.8 5.7,21.2 7,14.2 1.8,9.2 8.9,8.3" fill="${lit ? "#f5c469" : "rgba(255,255,255,0.12)"}" stroke="${lit ? "#9a6b1e" : "rgba(255,255,255,0.28)"}" stroke-width="1.3"/>
      </svg>
    </span>`;
  }
  return html;
}

/**
 * Campaign Story Briefing modal, zero-interruption diegetic Radio Comlink,
 * live Combat Style / Combo Meter badge, and 3-Star Victory Celebration overlay.
 */
export class CampaignOverlayController {
  private readonly parent: HTMLElement;
  private readonly cb: CampaignOverlayCallbacks;
  private readonly rootEl: HTMLDivElement;
  private readonly briefingEl: HTMLDivElement;
  private readonly radioEl: HTMLDivElement;
  private readonly styleMeterEl: HTMLDivElement;
  private readonly objectiveEl: HTMLDivElement;
  private readonly victoryEl: HTMLDivElement;

  private radioHideTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRadioShownMs = 0;
  private styleCalloutTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStyleGradeTier = -1;
  private lastObjectiveSig = "";
  private lastObjectiveMissionId: string | null = null;
  private lastObjectiveBonusMet: [boolean, boolean] = [false, false];
  private lastVictoryMissionId: string | null = null;
  private lastNextMissionId: string | null = null;
  private disposed = false;

  public constructor(
    parent: HTMLElement,
    callbacks: CampaignOverlayCallbacks,
  ) {
    this.parent = parent;
    this.cb = callbacks;
    const doc = parent.ownerDocument ?? document;

    this.rootEl = doc.createElement("div");
    this.rootEl.className = "cs-campaign-overlay-root";

    this.briefingEl = doc.createElement("div");
    this.briefingEl.className = "cs-story-modal-backdrop cs-hidden";
    this.briefingEl.setAttribute("data-ref", "campaign-briefing");
    this.briefingEl.setAttribute("role", "dialog");
    this.briefingEl.setAttribute("aria-modal", "true");

    this.radioEl = doc.createElement("div");
    this.radioEl.className = "cs-radio-comlink cs-glass cs-hidden";
    this.radioEl.setAttribute("data-ref", "campaign-radio");
    this.radioEl.setAttribute("aria-live", "polite");

    this.styleMeterEl = doc.createElement("div");
    this.styleMeterEl.className = "cs-style-meter cs-glass cs-hidden";
    this.styleMeterEl.setAttribute("data-ref", "combat-style-meter");

    this.objectiveEl = doc.createElement("div");
    this.objectiveEl.className = "cs-camp-obj-tracker cs-glass cs-hidden";
    this.objectiveEl.setAttribute("data-ref", "campaign-star-tracker");

    this.victoryEl = doc.createElement("div");
    this.victoryEl.className = "cs-story-modal-backdrop cs-hidden";
    this.victoryEl.setAttribute("data-ref", "campaign-victory");
    this.victoryEl.setAttribute("role", "dialog");
    this.victoryEl.setAttribute("aria-modal", "true");

    this.rootEl.appendChild(this.radioEl);
    this.rootEl.appendChild(this.styleMeterEl);
    this.rootEl.appendChild(this.objectiveEl);
    this.rootEl.appendChild(this.briefingEl);
    this.rootEl.appendChild(this.victoryEl);
    this.parent.appendChild(this.rootEl);

    this.rootEl.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;

      if (target.closest("[data-co-deploy]")) {
        this.cb.onPlayUiClick?.();
        this.hideBriefing();
        this.cb.onStartBriefedMission();
        return;
      }
      if (target.closest("[data-co-next-mission]")) {
        this.cb.onPlayUiClick?.();
        this.hideVictory();
        if (this.lastNextMissionId) {
          this.cb.onNextCampaignMission(this.lastNextMissionId);
        }
        return;
      }
      if (target.closest("[data-co-replay]")) {
        this.cb.onPlayUiClick?.();
        this.hideVictory();
        if (this.lastVictoryMissionId) {
          this.cb.onReplayCampaignMission(this.lastVictoryMissionId);
        }
        return;
      }
      if (target.closest("[data-co-warroom]")) {
        this.cb.onPlayUiClick?.();
        const tab = (target.closest<HTMLElement>("[data-co-warroom]")?.dataset
          .coWarroom ?? "campaign") as "campaign" | "relics" | "forge" | "talents";
        this.hideVictory();
        this.cb.onReturnToLobby();
        this.cb.onOpenWarRoom(tab);
        return;
      }
      if (target.closest("[data-co-lobby]")) {
        this.cb.onPlayUiClick?.();
        this.hideBriefing();
        this.hideVictory();
        this.cb.onReturnToLobby();
      }
    });
  }

  public isModalVisible(): boolean {
    return (
      !this.briefingEl.classList.contains("cs-hidden") ||
      !this.victoryEl.classList.contains("cs-hidden")
    );
  }

  public isObjectivesVisible(): boolean {
    return !this.objectiveEl.classList.contains("cs-hidden");
  }

  public isRadioVisible(): boolean {
    return !this.radioEl.classList.contains("cs-hidden");
  }

  /** Show the crisp skippable 2-beat Pre-Mission Story Briefing before combat starts. */
  public showBriefing(
    mission: CampaignMissionSpec,
    difficulty: CampaignDifficulty = "normal",
  ): void {
    if (this.disposed) return;
    this.hideVictory();
    const linesHtml = mission.briefing
      .map((line) => this.renderDialogueRow(line))
      .join("");
    const diffCfg = CAMPAIGN_DIFFICULTY_CONFIG[difficulty];
    const diffBadgeHtml =
      difficulty !== "normal"
        ? `<span class="cs-briefing-diff-badge cs-diff-${difficulty}">${escapeHtml(diffCfg.label.toUpperCase())} · ${Math.round(diffCfg.rewardMult * 100)}% LOOT</span>`
        : "";
    const mutHtml = mission.mutators
      .map((mid) => {
        const m = CAMPAIGN_MUTATOR_CATALOG[mid];
        return `<span class="cs-wr-mut-chip" style="--mut-color:${m.badgeColor}">${escapeHtml(m.name)}</span>`;
      })
      .join("");
    const tagStripHtml = `${diffBadgeHtml}${mutHtml}`;

    const objTeaserHtml = mission.starObjectives
      .map((obj) => `<span class="cs-briefing-obj-pill">☆ ${escapeHtml(obj.label)}</span>`)
      .join("");

    this.briefingEl.innerHTML = `
      <div class="cs-briefing-card cs-glass">
        <div class="cs-briefing-kicker">ACT ${mission.act} · MISSION ${mission.act}.${mission.indexInAct} · ${escapeHtml(mission.locationName.toUpperCase())}</div>
        <h2 class="cs-briefing-title">${escapeHtml(mission.title)}</h2>
        ${tagStripHtml ? `<div class="cs-briefing-muts">${tagStripHtml}</div>` : ""}
        <div class="cs-briefing-objs" aria-label="Mission Star Objectives">${objTeaserHtml}</div>
        <div class="cs-briefing-dialogue">${linesHtml}</div>
        <div class="cs-briefing-actions">
          <button type="button" class="cs-btn cs-btn-secondary" data-co-lobby>Return to Chart</button>
          <button type="button" class="cs-btn cs-btn-primary" data-co-deploy>DEPLOY TO ISLAND</button>
        </div>
      </div>
    `;
    this.briefingEl.classList.remove("cs-hidden");
  }

  public hideBriefing(): void {
    this.briefingEl.classList.add("cs-hidden");
  }

  /**
   * Show a non-blocking diegetic corner radio transmission during combat (`v01-05` bark throttling:
   * respects >= 2.5s cooldown unless high-priority boss/victory cue).
   */
  public showRadioComm(
    line: CampaignDialogueLine,
    options: { priority?: boolean; durationMs?: number } = {},
  ): void {
    if (this.disposed) return;
    const now = Date.now();
    if (!options.priority && now - this.lastRadioShownMs < 2500) {
      return;
    }
    this.lastRadioShownMs = now;
    const char = CAMPAIGN_CHARACTERS[line.speaker];
    const portrait = this.cb.getSpeciesPortraitUrl(char.species);
    const isEnemy = char.faction === "ironback";
    this.cb.onPlayRadioChirp?.(char.species, isEnemy);
    this.radioEl.classList.toggle("cs-radio-enemy", isEnemy);
    this.radioEl.innerHTML = `
      ${isEnemy ? `<div class="cs-radio-intercept-tag">INTERCEPTED · ENEMY CHANNEL</div>` : ""}
      <div class="cs-radio-inner" style="--radio-accent:${char.accentColor}">
        <img class="cs-radio-portrait" src="${portrait}" alt="${escapeHtml(char.name)}" />
        <div class="cs-radio-copy">
          <div class="cs-radio-head">
            <strong>${escapeHtml(char.name)}</strong>
            <span>${escapeHtml(char.title)}</span>
          </div>
          <p class="cs-radio-text">${escapeHtml(line.text)}</p>
        </div>
      </div>
    `;
    this.radioEl.classList.remove("cs-hidden");
    if (this.radioHideTimer) clearTimeout(this.radioHideTimer);
    this.radioHideTimer = setTimeout(() => {
      this.radioEl.classList.add("cs-hidden");
    }, options.durationMs ?? 5200);
  }

  public hideRadioComm(): void {
    if (this.radioHideTimer) {
      clearTimeout(this.radioHideTimer);
      this.radioHideTimer = null;
    }
    this.radioEl.classList.add("cs-hidden");
  }

  /** Update the live Combat Style & Combo Meter pill during active battles. */
  public updateStyleMeter(params: {
    visible: boolean;
    stylePoints: number;
    comboStreak: number;
    recentCallout?: string | null;
  }): void {
    if (this.disposed) return;
    if (!params.visible || params.stylePoints <= 0) {
      this.styleMeterEl.classList.add("cs-hidden");
      return;
    }
    const grade = resolveStyleGrade(params.stylePoints);
    const rankedUp =
      this.lastStyleGradeTier >= 0 && grade.tier > this.lastStyleGradeTier;
    this.lastStyleGradeTier = grade.tier;
    const nextTier = STYLE_GRADE_TIERS[grade.tier + 1];
    const progressPct = nextTier
      ? Math.max(
          4,
          Math.min(
            100,
            Math.round(
              ((params.stylePoints - grade.minPoints) /
                Math.max(1, nextTier.minPoints - grade.minPoints)) *
                100,
            ),
          ),
        )
      : 100;
    const calloutText = rankedUp
      ? `STYLE UP: ${grade.id} — ${grade.label.toUpperCase()}!`
      : params.recentCallout;
    const calloutHtml = calloutText
      ? `<div class="cs-style-callout">${escapeHtml(calloutText)}</div>`
      : "";
    this.styleMeterEl.innerHTML = `
      <div class="cs-style-badge ${rankedUp ? "cs-style-rankup" : ""}" style="--style-color:${grade.color}">
        <span class="cs-style-grade">${escapeHtml(grade.id)}</span>
        <div class="cs-style-meta">
          <strong>${escapeHtml(grade.label)}</strong>
          <span>${Math.round(params.stylePoints)} PTS${params.comboStreak >= 2 ? ` · ${params.comboStreak}× STREAK` : ""}</span>
          <div class="cs-style-bar"><span style="width:${progressPct}%"></span></div>
        </div>
      </div>
      ${calloutHtml}
    `;
    this.styleMeterEl.classList.remove("cs-hidden");
    if (params.recentCallout) {
      if (this.styleCalloutTimer) clearTimeout(this.styleCalloutTimer);
      this.styleCalloutTimer = setTimeout(() => {
        const el = this.styleMeterEl.querySelector(".cs-style-callout");
        el?.remove();
      }, 2400);
    }
  }

  /** Present the 3-Star Campaign Victory / Defeat celebration screen with loot & epilogue. */
  public showVictorySummary(summary: CampaignVictorySummary): void {
    if (this.disposed) return;
    this.hideBriefing();
    this.hideRadioComm();
    this.lastVictoryMissionId = summary.mission.id;
    this.lastNextMissionId = summary.nextMissionId;

    const epilogueHtml = summary.won
      ? this.renderDialogueRow(summary.mission.epilogue)
      : "";

    const objHtml = summary.mission.starObjectives
      .map((obj, idx) => {
        const met = summary.objectivesMet[idx];
        return `<li class="${met ? "cs-obj-done" : ""}"><span>${met ? "✓" : "○"}</span><span>${escapeHtml(obj.label)}</span></li>`;
      })
      .join("");

    const levelUpHtml =
      summary.levelAfter > summary.levelBefore
        ? `<div class="cs-vic-levelup">LEVEL UP! Commander Lv.${summary.levelBefore} → <strong>Lv.${summary.levelAfter}</strong> (+${summary.levelAfter - summary.levelBefore} Talent Point!)</div>`
        : "";

    const xpBarHtml =
      typeof summary.commanderProgress === "number" &&
      typeof summary.commanderXp === "number" &&
      typeof summary.commanderNextXp === "number"
        ? `<div class="cs-vic-xp-wrap">
            <div class="cs-vic-xp-head">
              <strong>Lv.${summary.levelAfter} ${escapeHtml(summary.commanderTitle ?? "Commander")}</strong>
              <span>${summary.commanderXp} / ${summary.commanderNextXp} XP</span>
            </div>
            <div class="cs-vic-xp-bar"><span style="width:${Math.min(100, Math.max(4, Math.round(summary.commanderProgress * 100)))}%"></span></div>
          </div>`
        : "";

    const specialUnlocks: string[] = [];
    if (
      summary.speciesId &&
      typeof summary.speciesMasteryBefore === "number" &&
      typeof summary.speciesMasteryAfter === "number" &&
      summary.speciesMasteryAfter > summary.speciesMasteryBefore
    ) {
      specialUnlocks.push(
        `SPECIES MASTERY UP! ${SPECIES_CATALOG[summary.speciesId].name} Lv.${summary.speciesMasteryBefore} -> Lv.${summary.speciesMasteryAfter}`,
      );
    }
    if (summary.unlockedSpeciesId) {
      specialUnlocks.push(
        `NEW HERO JOINED: ${SPECIES_CATALOG[summary.unlockedSpeciesId].name}!`,
      );
    }
    if (summary.unlockedRelicId) {
      const r = getRelicDefinition(summary.unlockedRelicId);
      if (r) specialUnlocks.push(`RELIC RECOVERED: ${r.name} (${r.rarity.toUpperCase()})`);
    }
    const actBannerHtml = summary.actCompleted
      ? `<div class="cs-vic-act-crest">ACT ${summary.actCompleted} LIBERATED — CHAPTER COMPLETE BONUS CHEST CLAIMED!</div>`
      : "";
    const unlocksHtml =
      specialUnlocks.length > 0
        ? `<div class="cs-vic-unlocks">${specialUnlocks.map((u) => `<div class="cs-vic-unlock-pill">${escapeHtml(u)}</div>`).join("")}</div>`
        : "";

    const nextMissionSpec = summary.nextMissionId
      ? getCampaignMission(summary.nextMissionId)
      : null;

    const hl = summary.highlights;
    const hlChips: string[] = [];
    if (hl) {
      if ((hl.kos ?? 0) > 0) {
        hlChips.push(`${hl.kos} KO${hl.kos === 1 ? "" : "s"}`);
      }
      if ((hl.perfectLaunches ?? 0) > 0) {
        hlChips.push(`${hl.perfectLaunches} Sweet-Spot${hl.perfectLaunches === 1 ? "" : "s"}`);
      }
      if ((hl.hazardTriggers ?? 0) > 0) {
        hlChips.push(`${hl.hazardTriggers} Hazard Chain${hl.hazardTriggers === 1 ? "" : "s"}`);
      }
      if (hl.goldenCacheSalvaged) {
        hlChips.push("Golden Cache (+12 Alloy)");
      } else if ((hl.podsCollected ?? 0) > 0) {
        hlChips.push(`${hl.podsCollected} Evo Pod${hl.podsCollected === 1 ? "" : "s"}`);
      }
      if ((hl.turnsElapsed ?? 0) > 0) {
        hlChips.push(`${hl.turnsElapsed} Turn${hl.turnsElapsed === 1 ? "" : "s"}`);
      }
    }
    const highlightsHtml =
      hlChips.length > 0
        ? `<div class="cs-vic-highlights">${hlChips.map((chip) => `<span class="cs-vic-hl-chip">${escapeHtml(chip)}</span>`).join("")}</div>`
        : "";
    const personalRecordsHtml =
      summary.personalRecords && summary.personalRecords.length > 0
        ? `<div class="cs-vic-records" aria-label="New Personal Records">${summary.personalRecords.map((rec) => `<span class="cs-vic-record-pill">${escapeHtml(rec)}</span>`).join("")}</div>`
        : "";

    this.victoryEl.innerHTML = `
      <div class="cs-victory-card cs-glass">
        <div class="cs-briefing-kicker">ACT ${summary.mission.act} · MISSION ${summary.mission.act}.${summary.mission.indexInAct}</div>
        <h2 class="cs-victory-title ${summary.won ? "cs-vic-win" : "cs-vic-loss"}">
          ${summary.won ? "ISLAND LIBERATED!" : "RETREAT & REGROUP"}
        </h2>
        <div class="cs-victory-sub">${escapeHtml(summary.mission.title)} · Style Grade <strong>${escapeHtml(summary.styleGradeId)}</strong> (${Math.round(summary.stylePoints)} pts)</div>
        ${highlightsHtml}
        ${personalRecordsHtml}

        ${summary.won ? `<div class="cs-vic-star-row">${renderStarRow(summary.starsEarned, 34)}</div>` : ""}

        ${actBannerHtml}
        ${levelUpHtml}
        ${xpBarHtml}
        ${unlocksHtml}

        <div class="cs-vic-loot-row">
          ${summary.essenceEarned > 0 ? `<span class="cs-rew-chip">+${summary.essenceEarned} Essence</span>` : ""}
          ${summary.alloyEarned > 0 ? `<span class="cs-rew-chip cs-rew-alloy">+${summary.alloyEarned} Forge Alloy</span>` : ""}
          <span class="cs-rew-chip cs-rew-xp">+${summary.xpEarned} XP</span>
          ${summary.chestsGranted.map((c) => `<span class="cs-rew-chip cs-rew-chest">+1 ${escapeHtml(c.toUpperCase())} CHEST</span>`).join("")}
        </div>

        <ul class="cs-vic-objectives">${objHtml}</ul>

        ${epilogueHtml ? `<div class="cs-vic-epilogue">${epilogueHtml}</div>` : ""}

        <div class="cs-vic-actions">
          <button type="button" class="cs-btn cs-btn-secondary" data-co-replay>Replay Mission</button>
          <button type="button" class="cs-btn cs-btn-secondary" data-co-warroom="${summary.chestsGranted.length > 0 ? "relics" : summary.levelAfter > summary.levelBefore ? "talents" : "forge"}">
            ${summary.chestsGranted.length > 0 ? "Open War Chests!" : summary.levelAfter > summary.levelBefore ? "Spend Talent Point!" : "War Room & Forge"}
          </button>
          ${
            summary.won && nextMissionSpec
              ? `<button type="button" class="cs-btn cs-btn-primary" data-co-next-mission>Next: ${escapeHtml(nextMissionSpec.title)}</button>`
              : `<button type="button" class="cs-btn cs-btn-primary" data-co-warroom="campaign">World Chart</button>`
          }
        </div>
      </div>
    `;
    this.victoryEl.classList.remove("cs-hidden");
  }

  public hideVictory(): void {
    this.victoryEl.classList.add("cs-hidden");
  }

  /**
   * Dirty-gated live Campaign 3-Star Objectives Tracker tucked cleanly on the right rail
   * during Story Campaign battles (zero presence in Skirmish/Online PvP).
   */
  public updateCampaignObjectives(
    mission: CampaignMissionSpec | null,
    telemetry: CampaignMissionTelemetry | null,
    visible: boolean,
    goldenCacheState: "none" | "active" | "salvaged" = "none",
  ): void {
    if (this.disposed) return;
    if (!mission || !telemetry || !visible) {
      if (this.lastObjectiveSig !== "") {
        this.lastObjectiveSig = "";
        this.lastObjectiveMissionId = null;
        this.lastObjectiveBonusMet = [false, false];
        this.objectiveEl.classList.add("cs-hidden");
      }
      return;
    }
    const evalLive = evaluateCampaignMissionStars(mission, {
      ...telemetry,
      won: true,
    });
    const bonus1Met = Boolean(evalLive.objectivesMet[1]);
    const bonus2Met = Boolean(evalLive.objectivesMet[2]);
    const isSameMission = this.lastObjectiveMissionId === mission.id;
    const newlyLit: [boolean, boolean] = [
      isSameMission && !this.lastObjectiveBonusMet[0] && bonus1Met,
      isSameMission && !this.lastObjectiveBonusMet[1] && bonus2Met,
    ];
    this.lastObjectiveMissionId = mission.id;
    this.lastObjectiveBonusMet = [bonus1Met, bonus2Met];

    const sig = `${mission.id}|${bonus1Met ? 1 : 0}${bonus2Met ? 1 : 0}|hp${Math.round(telemetry.playerHpPct)}|t${telemetry.turnsElapsed}|c${goldenCacheState}`;
    if (sig === this.lastObjectiveSig) {
      return;
    }
    this.lastObjectiveSig = sig;
    const rowsHtml = mission.starObjectives
      .map((obj, idx) => {
        const met = idx === 0 ? false : evalLive.objectivesMet[idx];
        const justLit =
          (idx === 1 && newlyLit[0]) || (idx === 2 && newlyLit[1]);
        return `<div class="cs-obj-track-row ${met ? "cs-obj-track-done" : ""} ${justLit ? "cs-obj-just-lit" : ""}"><span>${met ? "★" : "☆"}</span><span>${escapeHtml(obj.label)}</span></div>`;
      })
      .join("");
    if (newlyLit[0] && mission.starObjectives[1]) {
      this.cb.onStarObjectiveCompleted?.(mission.starObjectives[1].label);
    }
    if (newlyLit[1] && mission.starObjectives[2]) {
      this.cb.onStarObjectiveCompleted?.(mission.starObjectives[2].label);
    }
    const cacheHtml =
      goldenCacheState === "active"
        ? `<div class="cs-obj-track-cache cs-cache-live"><span>◆</span><span>Golden Cache (+12 Alloy · Grab/Snipe)</span></div>`
        : goldenCacheState === "salvaged"
          ? `<div class="cs-obj-track-cache cs-cache-done"><span>✓</span><span>Golden Cache Salvaged (+12 Alloy)</span></div>`
          : "";
    const mutHtml =
      mission.mutators.length > 0
        ? `<div class="cs-obj-track-muts">${mission.mutators
            .map((mid) => {
              const m = CAMPAIGN_MUTATOR_CATALOG[mid];
              return `<span class="cs-obj-mut-pill" style="--mut-color:${m.badgeColor}">${escapeHtml(m.name)}</span>`;
            })
            .join("")}</div>`
        : "";
    this.objectiveEl.innerHTML = `
      <div class="cs-obj-track-head">ACT ${mission.act}.${mission.indexInAct} · STAR OBJECTIVES</div>
      ${rowsHtml}
      ${cacheHtml}
      ${mutHtml}
    `;
    this.objectiveEl.classList.remove("cs-hidden");
  }

  public resetAll(): void {
    this.hideBriefing();
    this.hideRadioComm();
    this.hideVictory();
    this.lastStyleGradeTier = -1;
    this.lastObjectiveSig = "";
    this.lastObjectiveMissionId = null;
    this.lastObjectiveBonusMet = [false, false];
    this.styleMeterEl.classList.add("cs-hidden");
    this.objectiveEl.classList.add("cs-hidden");
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.radioHideTimer) clearTimeout(this.radioHideTimer);
    if (this.styleCalloutTimer) clearTimeout(this.styleCalloutTimer);
    this.rootEl.remove();
  }

  private renderDialogueRow(line: CampaignDialogueLine): string {
    const char = CAMPAIGN_CHARACTERS[line.speaker as CampaignCharacterId];
    const portrait = this.cb.getSpeciesPortraitUrl(char.species);
    const isEnemy = char.faction === "ironback";
    return `
      <div class="cs-dialogue-row ${isEnemy ? "cs-dialogue-enemy" : ""}" style="--speaker-accent:${char.accentColor}">
        <img class="cs-dialogue-avatar" src="${portrait}" alt="${escapeHtml(char.name)}" />
        <div class="cs-dialogue-body">
          <div class="cs-dialogue-name"><strong>${escapeHtml(char.name)}</strong> <span>${escapeHtml(char.title)}</span>${isEnemy ? `<em class="cs-dialogue-faction-tag">IRONBACK</em>` : ""}</div>
          <p>${escapeHtml(line.text)}</p>
        </div>
      </div>
    `;
  }
}
