import {
  BOSS_VULNERABLE_DAMAGE_MULT,
  GAUNTLET_MAX_STAGES,
  MUTATION_CATALOG,
  getCampaignMission,
  getGauntletStageSpec,
  getGuildForTheme,
  type BossState,
  type BossTelegraphKind,
  type CritterState,
  type GauntletRunState,
  type HardpointSlot,
  type MatchState,
  type MutationId,
} from "@critter/shared";
import { t } from "../i18n/index.js";
import {
  trapTab,
  type DocumentLike,
  type FocusableElementLike,
  type LayerAndFocusManager,
} from "./focusLayerManager.js";
import {
  getBossSvgIcon,
  getBossTurretSvgIcon,
  getGuildSvgIcon,
  getMutationSvgIcon,
  getShapeMarkerSvg,
  getUiIcon,
} from "./icons.js";

/** Optional summary override passed when showing the between-stage Gauntlet clear card. */
export interface GauntletStageClearedSummary {
  clearedStageIndex: number;
  maxStages: number;
  clearedStageTitle: string;
  nextStageTitle: string;
  mutations: readonly MutationId[];
  coins: number;
}

const TELEGRAPH_LABELS: Readonly<Record<BossTelegraphKind, string>> = {
  mortar_barrage: "MORTAR BARRAGE",
  seismic_slam: "SEISMIC SLAM",
  overdrive_salvo: "OVERDRIVE SALVO",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

interface BossDomRefs {
  bossId: string;
  shapeEl: HTMLElement | null;
  phaseEl: HTMLElement | null;
  exposedEl: HTMLElement | null;
  telegraphEl: HTMLElement | null;
  hpTextEl: HTMLElement | null;
  trackEl: HTMLElement | null;
  trailEl: HTMLElement | null;
  fillEl: HTMLElement | null;
  leftWrapEl: HTMLElement | null;
  leftTrackFillEl: HTMLElement | null;
  leftValEl: HTMLElement | null;
  rightWrapEl: HTMLElement | null;
  rightTrackFillEl: HTMLElement | null;
  rightValEl: HTMLElement | null;
}

/**
 * Archipelago Gauntlet & Stage 4 Ironback Dreadnought Boss HUD Controller.
 * Renders:
 * 1. Clean 1-line top-center Gauntlet Stage Header + visual 4-Island progression strip with persistent mutation pips.
 * 2. Stage 4 Ironback Dreadnought multi-segment carapace HP bar updated IN-PLACE for smooth 150ms->250ms delayed damage trails.
 * 3. Between-stage accessible modal dialog gating `"ADVANCE TO NEXT ISLAND"` strictly to the host with zero pending drafts.
 */
export class GauntletHudController {
  private readonly stageHeaderEl: HTMLDivElement;
  private readonly bossHudEl: HTMLDivElement;
  private readonly clearCardLayerEl: HTMLDivElement;
  private readonly onAdvance: (() => void) | undefined;
  private readonly focusManager: LayerAndFocusManager | undefined;
  private readonly doc: Document;

  private lastHeaderSig = "";
  private lastBossSig = "";
  private lastClearSig = "";
  private lastBossHpPct = 100;
  private bossRefs: BossDomRefs | null = null;
  private explicitStageCleared = false;
  private explicitSummary: GauntletStageClearedSummary | null = null;
  private clearDialogOpen = false;
  private previousFocusEl: HTMLElement | null = null;
  private readonly clearKeyHandler: (ev: KeyboardEvent) => void;
  private disposed = false;

  public constructor(
    topStackParent: HTMLElement,
    gameLayerParent: HTMLElement,
    options: {
      onAdvance?: () => void;
      focusManager?: LayerAndFocusManager;
    } = {},
  ) {
    this.onAdvance = options.onAdvance;
    this.focusManager = options.focusManager;
    const doc = topStackParent.ownerDocument ?? document;
    this.doc = doc;

    this.stageHeaderEl = doc.createElement("div");
    this.stageHeaderEl.className = "cs-gauntlet-header cs-glass cs-hidden";
    this.stageHeaderEl.setAttribute("data-ref", "gauntlet-header");
    topStackParent.appendChild(this.stageHeaderEl);

    this.bossHudEl = doc.createElement("div");
    this.bossHudEl.className = "cs-boss-hud cs-glass cs-hidden";
    this.bossHudEl.setAttribute("data-ref", "boss-hud");
    this.bossHudEl.setAttribute("role", "region");
    this.bossHudEl.setAttribute("aria-label", "Ironback Dreadnought Boss Status");
    topStackParent.appendChild(this.bossHudEl);

    this.clearCardLayerEl = doc.createElement("div");
    this.clearCardLayerEl.className = "cs-gauntlet-clear-layer cs-hidden";
    this.clearCardLayerEl.setAttribute("data-ref", "gauntlet-clear-card");
    this.clearCardLayerEl.setAttribute("role", "dialog");
    this.clearCardLayerEl.setAttribute("aria-modal", "true");
    this.clearCardLayerEl.setAttribute(
      "aria-labelledby",
      "cs-gauntlet-clear-title",
    );
    this.clearCardLayerEl.tabIndex = -1;
    gameLayerParent.appendChild(this.clearCardLayerEl);

    this.clearKeyHandler = (ev: KeyboardEvent) => {
      if (!this.clearDialogOpen) return;
      if (ev.key === "Tab") {
        trapTab(
          ev,
          this.clearCardLayerEl as unknown as FocusableElementLike,
          this.doc as unknown as DocumentLike,
        );
      }
    };
    this.clearCardLayerEl.addEventListener("keydown", this.clearKeyHandler);
  }

  /** Explicitly toggle the between-stage `"ADVANCE TO NEXT ISLAND"` card (e.g. on `GAUNTLET_STAGE_CLEARED` event). */
  public setStageCleared(
    cleared: boolean,
    summary?: GauntletStageClearedSummary | null,
  ): void {
    this.explicitStageCleared = cleared;
    this.explicitSummary = cleared ? (summary ?? null) : null;
    if (!cleared) {
      this.closeClearDialog();
      this.lastClearSig = "";
    }
  }

  /** Return whether the Stage 4 Ironback Dreadnought boss status bar is currently visible. */
  public isBossHudVisible(): boolean {
    return !this.bossHudEl.classList.contains("cs-hidden");
  }

  /** Return whether the top Gauntlet stage progression banner is currently visible. */
  public isStageHeaderVisible(): boolean {
    return !this.stageHeaderEl.classList.contains("cs-hidden");
  }

  /** Reset cached Gauntlet/Boss HUD state when returning to lobby or starting a new match. */
  public reset(): void {
    this.explicitStageCleared = false;
    this.explicitSummary = null;
    this.lastHeaderSig = "";
    this.lastBossSig = "";
    this.lastClearSig = "";
    this.lastBossHpPct = 100;
    this.bossRefs = null;
    this.bossHudEl.innerHTML = "";
    this.stageHeaderEl.classList.add("cs-hidden");
    this.bossHudEl.classList.add("cs-hidden");
    this.closeClearDialog();
  }

  /** Update Stage Header, Boss Carapace/Turret/Telegraph HUD, and Stage Clear card from authoritative MatchState. */
  public update(
    matchState: MatchState,
    localCritter: CritterState | null,
    options: {
      shapeCodedMarkers?: boolean;
      gauntletStageCleared?: boolean;
      shotPlaybackActive?: boolean;
      isHost?: boolean;
    } = {},
  ): void {
    if (this.disposed) return;

    const gauntlet = matchState.gauntlet ?? null;
    const isGauntlet = matchState.mode === "gauntlet" || gauntlet !== null;

    this.syncStageHeader(matchState, gauntlet, localCritter, isGauntlet);
    this.syncBossHud(matchState.boss ?? null, Boolean(options.shapeCodedMarkers));
    this.syncStageClearCard(
      matchState,
      gauntlet,
      localCritter,
      Boolean(options.gauntletStageCleared || this.explicitStageCleared),
      Boolean(options.shotPlaybackActive),
      options.isHost ?? true,
    );
  }

  /** Remove all Gauntlet HUD DOM elements cleanly. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeClearDialog();
    this.clearCardLayerEl.removeEventListener("keydown", this.clearKeyHandler);
    this.stageHeaderEl.remove();
    this.bossHudEl.remove();
    this.clearCardLayerEl.remove();
  }

  private collectPersistentMutations(
    gauntlet: GauntletRunState | null,
    localCritter: CritterState | null,
  ): MutationId[] {
    const out: MutationId[] = [];
    const seen = new Set<MutationId>();
    const addMap = (
      equipped: Partial<Record<HardpointSlot, MutationId>> | undefined,
    ): void => {
      if (!equipped) return;
      for (const mut of Object.values(equipped)) {
        if (mut && MUTATION_CATALOG[mut] && !seen.has(mut)) {
          seen.add(mut);
          out.push(mut);
        }
      }
    };
    addMap(localCritter?.equipped);
    if (localCritter && gauntlet?.persistentMutations[localCritter.id]) {
      addMap(gauntlet.persistentMutations[localCritter.id]);
    }
    return out;
  }

  private syncStageHeader(
    matchState: MatchState,
    gauntlet: GauntletRunState | null,
    localCritter: CritterState | null,
    isGauntlet: boolean,
  ): void {
    if (!isGauntlet || matchState.phase === "MATCH_OVER") {
      this.stageHeaderEl.classList.add("cs-hidden");
      this.lastHeaderSig = "";
      return;
    }

    const campaignMission = matchState.campaignMissionId
      ? getCampaignMission(matchState.campaignMissionId)
      : null;

    if (campaignMission) {
      const guildId = getGuildForTheme(campaignMission.theme);
      const headerTitle = `ACT ${campaignMission.act} · MISSION ${campaignMission.act}.${campaignMission.indexInAct} · ${campaignMission.title.toUpperCase()}`;
      const sig = `camp|${campaignMission.id}|${guildId}`;
      this.stageHeaderEl.classList.remove("cs-hidden");
      if (sig === this.lastHeaderSig) {
        return;
      }
      this.lastHeaderSig = sig;
      this.stageHeaderEl.innerHTML = `
        <span class="cs-gauntlet-guild-crest">${getGuildSvgIcon(guildId, 18)}</span>
        <span class="cs-gauntlet-stage-text" data-ref="gauntlet-stage-text">${escapeHtml(headerTitle)}</span>
      `;
      return;
    }

    const stageIndex = gauntlet?.stageIndex ?? 1;
    const maxStages = gauntlet?.maxStages ?? GAUNTLET_MAX_STAGES;
    const stageSpec = getGauntletStageSpec(stageIndex);
    const stageTitle = (gauntlet?.stageTitle || stageSpec.stageTitle).toUpperCase();
    const guildId = getGuildForTheme(stageSpec.theme);
    const mutations = this.collectPersistentMutations(gauntlet, localCritter);

    const sig = `${stageIndex}/${maxStages}|${stageTitle}|${guildId}|${mutations.join(",")}`;
    this.stageHeaderEl.classList.remove("cs-hidden");
    if (sig === this.lastHeaderSig) {
      return;
    }
    this.lastHeaderSig = sig;

    const archipelagoStripHtml = Array.from({ length: maxStages }, (_, idx) => {
      const stageNum = idx + 1;
      const spec = getGauntletStageSpec(stageNum);
      const nodeGuild = getGuildForTheme(spec.theme);
      const stateCls =
        stageNum < stageIndex
          ? "cs-island-cleared"
          : stageNum === stageIndex
            ? "cs-island-active"
            : "cs-island-upcoming";
      return `
        <span class="cs-arch-island-node ${stateCls}" data-arch-stage="${stageNum}" title="${escapeHtml(spec.stageTitle)} (${escapeHtml(spec.theme)})">
          ${getGuildSvgIcon(nodeGuild, 14)}
          <span class="cs-arch-island-num">${stageNum}</span>
        </span>
      `;
    }).join('<span class="cs-arch-island-link" aria-hidden="true"></span>');

    const mutPipsHtml =
      mutations.length > 0
        ? `<div class="cs-gauntlet-mut-pips" data-ref="gauntlet-mut-pips">${mutations
            .map(
              (m) =>
                `<span class="cs-gauntlet-mut-pip" title="${escapeHtml(MUTATION_CATALOG[m].name)}">${getMutationSvgIcon(m, 14)}</span>`,
            )
            .join("")}</div>`
        : "";

    this.stageHeaderEl.innerHTML = `
      <span class="cs-gauntlet-guild-crest">${getGuildSvgIcon(guildId, 18)}</span>
      <span class="cs-gauntlet-stage-text" data-ref="gauntlet-stage-text">${escapeHtml(
        t("gauntlet.stage_header", {
          stage: stageIndex,
          max: maxStages,
          title: stageTitle,
        }),
      )}</span>
      <div class="cs-arch-strip" data-ref="gauntlet-arch-strip" aria-label="4-Island Archipelago Progress">${archipelagoStripHtml}</div>
      ${mutPipsHtml}
    `;
  }

  private ensureBossDom(boss: BossState): BossDomRefs {
    if (this.bossRefs && this.bossRefs.bossId === boss.id) {
      return this.bossRefs;
    }

    const maxHp = Math.max(1, Math.ceil(boss.maxHp));
    this.bossHudEl.innerHTML = `
      <div class="cs-boss-head">
        <div class="cs-boss-identity">
          <span class="cs-boss-icon">${getBossSvgIcon(20)}</span>
          <span class="cs-shape-marker cs-shape-danger cs-hidden" data-ref="boss-shape-marker">${getShapeMarkerSvg("square", { size: 14, color: "#fb7185", danger: true, title: "Boss Threat Marker" })}</span>
          <span class="cs-boss-name">${escapeHtml(boss.name.toUpperCase())}</span>
          <span class="cs-boss-phase-pill" data-ref="boss-phase-pill" data-phase="1">PHASE 1</span>
          <span class="cs-boss-exposed-badge cs-hidden" data-ref="boss-vulnerable-badge"></span>
        </div>
        <div class="cs-boss-right-meta">
          <span class="cs-boss-telegraph-badge cs-boss-telegraph-idle" data-ref="boss-telegraph-badge"></span>
          <span class="cs-boss-hp-num" data-ref="boss-hp-text"></span>
        </div>
      </div>
      <div class="cs-boss-hp-track" data-ref="boss-hp-track" role="progressbar" aria-label="${escapeHtml(boss.name)} Carapace HP" aria-valuemin="0" aria-valuemax="${maxHp}" aria-valuenow="${maxHp}">
        <div class="cs-boss-hp-trail hp-trail-fill cs-hp-ghost-snap" data-ref="boss-hp-trail" style="width:100.0%"></div>
        <div class="cs-boss-hp-fill" data-ref="boss-hp-fill" data-phase="1" style="width:100.0%"></div>
        <span class="cs-boss-phase-tick" data-phase-marker="66" style="left:66%" aria-hidden="true"></span>
        <span class="cs-boss-phase-tick" data-phase-marker="33" style="left:33%" aria-hidden="true"></span>
      </div>
      <div class="cs-boss-turrets-row">
        <div class="cs-boss-turret" data-ref="boss-turret-left">
          <span class="cs-turret-icon">${getBossTurretSvgIcon(true, 14)}</span>
          <span class="cs-turret-label">${escapeHtml(t("gauntlet.boss.turret_left"))}</span>
          <div class="cs-turret-track"><div class="cs-turret-fill" data-ref="boss-turret-left-fill" style="width:100.0%"></div></div>
          <span class="cs-turret-val" data-ref="boss-turret-left-val"></span>
        </div>
        <div class="cs-boss-turret" data-ref="boss-turret-right">
          <span class="cs-turret-icon">${getBossTurretSvgIcon(true, 14)}</span>
          <span class="cs-turret-label">${escapeHtml(t("gauntlet.boss.turret_right"))}</span>
          <div class="cs-turret-track"><div class="cs-turret-fill" data-ref="boss-turret-right-fill" style="width:100.0%"></div></div>
          <span class="cs-turret-val" data-ref="boss-turret-right-val"></span>
        </div>
      </div>
    `;

    this.bossRefs = {
      bossId: boss.id,
      shapeEl: this.bossHudEl.querySelector('[data-ref="boss-shape-marker"]'),
      phaseEl: this.bossHudEl.querySelector('[data-ref="boss-phase-pill"]'),
      exposedEl: this.bossHudEl.querySelector('[data-ref="boss-vulnerable-badge"]'),
      telegraphEl: this.bossHudEl.querySelector('[data-ref="boss-telegraph-badge"]'),
      hpTextEl: this.bossHudEl.querySelector('[data-ref="boss-hp-text"]'),
      trackEl: this.bossHudEl.querySelector('[data-ref="boss-hp-track"]'),
      trailEl: this.bossHudEl.querySelector('[data-ref="boss-hp-trail"]'),
      fillEl: this.bossHudEl.querySelector('[data-ref="boss-hp-fill"]'),
      leftWrapEl: this.bossHudEl.querySelector('[data-ref="boss-turret-left"]'),
      leftTrackFillEl: this.bossHudEl.querySelector(
        '[data-ref="boss-turret-left-fill"]',
      ),
      leftValEl: this.bossHudEl.querySelector('[data-ref="boss-turret-left-val"]'),
      rightWrapEl: this.bossHudEl.querySelector('[data-ref="boss-turret-right"]'),
      rightTrackFillEl: this.bossHudEl.querySelector(
        '[data-ref="boss-turret-right-fill"]',
      ),
      rightValEl: this.bossHudEl.querySelector('[data-ref="boss-turret-right-val"]'),
    };
    return this.bossRefs;
  }

  private syncBossHud(
    boss: BossState | null,
    shapeCodedMarkers: boolean,
  ): void {
    if (!boss || !boss.alive) {
      this.bossHudEl.classList.add("cs-hidden");
      this.lastBossSig = "";
      return;
    }

    const hp = Math.max(0, Math.ceil(boss.hp));
    const maxHp = Math.max(1, Math.ceil(boss.maxHp));
    const hpPct = Math.max(0, Math.min(100, (boss.hp / maxHp) * 100));
    const leftHp = Math.max(0, Math.ceil(boss.leftTurretHp));
    const leftMax = Math.max(1, Math.ceil(boss.leftTurretMaxHp));
    const leftPct = Math.max(0, Math.min(100, (leftHp / leftMax) * 100));
    const rightHp = Math.max(0, Math.ceil(boss.rightTurretHp));
    const rightMax = Math.max(1, Math.ceil(boss.rightTurretMaxHp));
    const rightPct = Math.max(0, Math.min(100, (rightHp / rightMax) * 100));

    const telegraphs = boss.telegraphs ?? [];
    const nextTelegraph =
      telegraphs.length > 0
        ? telegraphs.reduce((best, cur) =>
            cur.turnsRemaining < best.turnsRemaining ? cur : best,
          )
        : null;
    const minTurns = nextTelegraph
      ? Math.max(0, Math.ceil(nextTelegraph.turnsRemaining))
      : null;
    const telegraphSig = nextTelegraph
      ? `${telegraphs.length}:${nextTelegraph.kind}:${minTurns}`
      : "none";

    const sig = `${boss.id}|${hp}/${maxHp}|p${boss.phase}|l${leftHp}/${leftMax}|r${rightHp}/${rightMax}|v${boss.vulnerable ? 1 : 0}|t:${telegraphSig}|s${shapeCodedMarkers ? 1 : 0}`;
    this.bossHudEl.classList.remove("cs-hidden");
    if (sig === this.lastBossSig) {
      return;
    }
    const prevPct = this.lastBossHpPct;
    this.lastBossHpPct = hpPct;
    this.lastBossSig = sig;

    const refs = this.ensureBossDom(boss);

    if (refs.shapeEl) {
      refs.shapeEl.classList.toggle("cs-hidden", !shapeCodedMarkers);
    }
    if (refs.phaseEl) {
      refs.phaseEl.setAttribute("data-phase", String(boss.phase));
      refs.phaseEl.textContent = `PHASE ${boss.phase}`;
    }
    if (refs.exposedEl) {
      refs.exposedEl.classList.toggle("cs-hidden", !boss.vulnerable);
      if (boss.vulnerable) {
        refs.exposedEl.textContent = t("gauntlet.boss.exposed", {
          mult: BOSS_VULNERABLE_DAMAGE_MULT,
        });
      }
    }
    if (refs.telegraphEl) {
      if (nextTelegraph) {
        refs.telegraphEl.classList.add("cs-shape-danger");
        refs.telegraphEl.classList.remove("cs-boss-telegraph-idle");
        refs.telegraphEl.textContent = `${TELEGRAPH_LABELS[nextTelegraph.kind]} · ${telegraphs.length}× · ${minTurns === 0 ? "IMPACT!" : `${minTurns}T`}`;
      } else {
        refs.telegraphEl.classList.remove("cs-shape-danger");
        refs.telegraphEl.classList.add("cs-boss-telegraph-idle");
        refs.telegraphEl.textContent = t("gauntlet.boss.charging");
      }
    }
    if (refs.hpTextEl) {
      refs.hpTextEl.textContent = `${hp}/${maxHp}`;
    }
    if (refs.trackEl) {
      refs.trackEl.setAttribute("aria-valuemax", String(maxHp));
      refs.trackEl.setAttribute("aria-valuenow", String(hp));
    }
    const widthPctStr = `${hpPct.toFixed(1)}%`;
    if (refs.trailEl) {
      refs.trailEl.classList.toggle("cs-hp-ghost-snap", hpPct >= prevPct);
      refs.trailEl.style.width = widthPctStr;
    }
    if (refs.fillEl) {
      refs.fillEl.setAttribute("data-phase", String(boss.phase));
      refs.fillEl.style.width = widthPctStr;
    }

    const leftBroken = leftHp <= 0;
    const rightBroken = rightHp <= 0;
    if (refs.leftWrapEl) {
      refs.leftWrapEl.classList.toggle("cs-turret-broken", leftBroken);
    }
    if (refs.leftTrackFillEl) {
      refs.leftTrackFillEl.style.width = `${leftPct.toFixed(1)}%`;
    }
    if (refs.leftValEl) {
      refs.leftValEl.textContent = leftBroken
        ? t("gauntlet.boss.turret_broken")
        : String(leftHp);
    }
    if (refs.rightWrapEl) {
      refs.rightWrapEl.classList.toggle("cs-turret-broken", rightBroken);
    }
    if (refs.rightTrackFillEl) {
      refs.rightTrackFillEl.style.width = `${rightPct.toFixed(1)}%`;
    }
    if (refs.rightValEl) {
      refs.rightValEl.textContent = rightBroken
        ? t("gauntlet.boss.turret_broken")
        : String(rightHp);
    }
  }

  private openClearDialog(): void {
    if (this.clearDialogOpen) return;
    this.clearDialogOpen = true;
    const active = this.doc.activeElement;
    this.previousFocusEl =
      active && typeof (active as HTMLElement).focus === "function"
        ? (active as HTMLElement)
        : null;
    this.clearCardLayerEl.classList.remove("cs-hidden");
    if (this.focusManager) {
      this.focusManager.push({
        id: "gauntlet-clear-dialog",
        el: this.clearCardLayerEl as unknown as FocusableElementLike,
        modal: true,
        autofocusSelector: '[data-action="gauntlet-advance"]',
      });
    }
  }

  private closeClearDialog(): void {
    this.clearCardLayerEl.classList.add("cs-hidden");
    if (!this.clearDialogOpen) return;
    this.clearDialogOpen = false;
    if (this.focusManager) {
      this.focusManager.pop("gauntlet-clear-dialog");
    } else if (
      this.previousFocusEl &&
      typeof this.previousFocusEl.focus === "function"
    ) {
      this.previousFocusEl.focus();
    }
    this.previousFocusEl = null;
  }

  private syncStageClearCard(
    matchState: MatchState,
    gauntlet: GauntletRunState | null,
    localCritter: CritterState | null,
    stageClearedFlag: boolean,
    shotPlaybackActive: boolean,
    isHost: boolean,
  ): void {
    const canAdvanceFromState =
      gauntlet !== null &&
      !gauntlet.runComplete &&
      gauntlet.stageIndex < gauntlet.maxStages;

    const noPendingDrafts = matchState.pendingDrafts.length === 0;
    const enemySquadAllDown =
      matchState.mode === "gauntlet" &&
      matchState.critters.some((c) => c.team === "B") &&
      matchState.critters
        .filter((c) => c.team === "B")
        .every((c) => !c.alive || c.hp <= 0);
    const autoStageCleared =
      canAdvanceFromState &&
      matchState.phase === "ROUND_DRAFT" &&
      enemySquadAllDown &&
      noPendingDrafts;

    const showCard =
      !shotPlaybackActive &&
      matchState.phase !== "MATCH_OVER" &&
      (stageClearedFlag || autoStageCleared) &&
      (this.explicitSummary !== null || canAdvanceFromState);

    if (!showCard) {
      this.closeClearDialog();
      this.lastClearSig = "";
      return;
    }

    const clearedIdx =
      this.explicitSummary?.clearedStageIndex ?? gauntlet?.stageIndex ?? 1;
    const maxStages =
      this.explicitSummary?.maxStages ??
      gauntlet?.maxStages ??
      GAUNTLET_MAX_STAGES;
    const clearedTitle =
      this.explicitSummary?.clearedStageTitle ??
      gauntlet?.stageTitle ??
      getGauntletStageSpec(clearedIdx).stageTitle;
    const nextIdx = Math.min(maxStages, clearedIdx + 1);
    const nextSpec = getGauntletStageSpec(nextIdx);
    const nextTitle = this.explicitSummary?.nextStageTitle ?? nextSpec.stageTitle;
    const mutations =
      this.explicitSummary?.mutations ??
      this.collectPersistentMutations(gauntlet, localCritter);
    const coins = Math.floor(
      this.explicitSummary?.coins ??
        (localCritter
          ? (gauntlet?.persistentCoins[localCritter.id] ?? localCritter.coins)
          : 0),
    );
    const canClickAdvance = Boolean(isHost && noPendingDrafts);

    const sig = `${clearedIdx}/${maxStages}|${clearedTitle}|${nextTitle}|${mutations.join(",")}|${coins}|h${isHost ? 1 : 0}|d${noPendingDrafts ? 1 : 0}`;
    this.openClearDialog();
    if (sig === this.lastClearSig) {
      return;
    }
    this.lastClearSig = sig;

    const mutChipsHtml =
      mutations.length > 0
        ? mutations
            .map(
              (m) =>
                `<span class="cs-gauntlet-carry-chip">${getMutationSvgIcon(m, 14)}<span>${escapeHtml(MUTATION_CATALOG[m].name)}</span></span>`,
            )
            .join("")
        : `<span class="cs-gauntlet-carry-empty">Starter Evo Ready</span>`;

    const actionHtml = canClickAdvance
      ? `<button type="button" class="cs-btn cs-btn-primary cs-gauntlet-advance-btn" data-action="gauntlet-advance">${escapeHtml(t("gauntlet.clear.advance"))}</button>`
      : `<div class="cs-gauntlet-wait-banner" data-ref="gauntlet-wait-status">${escapeHtml(
          !noPendingDrafts
            ? t("gauntlet.clear.waiting_draft")
            : t("gauntlet.clear.waiting_host"),
        )}</div>`;

    this.clearCardLayerEl.innerHTML = `
      <div class="cs-gauntlet-clear-card cs-glass">
        <div class="cs-kicker">${escapeHtml(
          t("gauntlet.clear.kicker", {
            stage: clearedIdx,
            max: maxStages,
            title: clearedTitle.toUpperCase(),
          }),
        )}</div>
        <h2 class="cs-gauntlet-clear-title" id="cs-gauntlet-clear-title">${escapeHtml(
          t("gauntlet.clear.next", {
            next: nextIdx,
            max: maxStages,
            title: nextTitle,
          }),
        )}</h2>
        <div class="cs-gauntlet-carry-row">
          <div class="cs-gauntlet-carry-muts">${mutChipsHtml}</div>
          <span class="cs-coin-badge">${getUiIcon("coin", 14)}<strong>${coins}</strong></span>
        </div>
        ${actionHtml}
      </div>
    `;

    const advanceBtn = this.clearCardLayerEl.querySelector<HTMLButtonElement>(
      '[data-action="gauntlet-advance"]',
    );
    if (advanceBtn) {
      advanceBtn.addEventListener("click", () => {
        this.setStageCleared(false);
        this.onAdvance?.();
      });
      if (typeof advanceBtn.focus === "function") {
        advanceBtn.focus();
      }
    }
  }
}
