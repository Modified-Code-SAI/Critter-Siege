import {
  BOSS_VULNERABLE_DAMAGE_MULT,
  GAUNTLET_MAX_STAGES,
  MUTATION_CATALOG,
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

/**
 * Archipelago Gauntlet & Stage 4 Ironback Dreadnought Boss HUD Controller.
 * Renders:
 * 1. Clean 1-line top-center Gauntlet Stage Header (`STAGE 1/4 · BURROW VANGUARD` .. `STAGE 4/4 · IRONBACK CITADEL`) with persistent mutation pips.
 * 2. Stage 4 Ironback Dreadnought multi-segment carapace HP bar (66%/33% phase markers), twin Left/Right Shell Turret mini-bars (`EXPOSED 1.35x` when both shattered), and incoming telegraph turn counter badge.
 * 3. Between-stage non-bloated `"ADVANCE TO NEXT ISLAND"` card summarizing carried mutations & coins.
 */
export class GauntletHudController {
  private readonly stageHeaderEl: HTMLDivElement;
  private readonly bossHudEl: HTMLDivElement;
  private readonly clearCardLayerEl: HTMLDivElement;
  private readonly onAdvance: (() => void) | undefined;

  private lastHeaderSig = "";
  private lastBossSig = "";
  private lastClearSig = "";
  private lastBossHpPct = 100;
  private explicitStageCleared = false;
  private explicitSummary: GauntletStageClearedSummary | null = null;
  private disposed = false;

  public constructor(
    topStackParent: HTMLElement,
    gameLayerParent: HTMLElement,
    options: { onAdvance?: () => void } = {},
  ) {
    this.onAdvance = options.onAdvance;
    const doc = topStackParent.ownerDocument ?? document;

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
    gameLayerParent.appendChild(this.clearCardLayerEl);
  }

  /** Explicitly toggle the between-stage `"ADVANCE TO NEXT ISLAND"` card (e.g. on `GAUNTLET_STAGE_CLEARED` event). */
  public setStageCleared(
    cleared: boolean,
    summary?: GauntletStageClearedSummary | null,
  ): void {
    this.explicitStageCleared = cleared;
    this.explicitSummary = cleared ? (summary ?? null) : null;
    if (!cleared) {
      this.clearCardLayerEl.classList.add("cs-hidden");
      this.lastClearSig = "";
    }
  }

  /** Reset cached Gauntlet/Boss HUD state when returning to lobby or starting a new match. */
  public reset(): void {
    this.explicitStageCleared = false;
    this.explicitSummary = null;
    this.lastHeaderSig = "";
    this.lastBossSig = "";
    this.lastClearSig = "";
    this.lastBossHpPct = 100;
    this.stageHeaderEl.classList.add("cs-hidden");
    this.bossHudEl.classList.add("cs-hidden");
    this.clearCardLayerEl.classList.add("cs-hidden");
  }

  /** Update Stage Header, Boss Carapace/Turret/Telegraph HUD, and Stage Clear card from authoritative MatchState. */
  public update(
    matchState: MatchState,
    localCritter: CritterState | null,
    options: {
      shapeCodedMarkers?: boolean;
      gauntletStageCleared?: boolean;
      shotPlaybackActive?: boolean;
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
    );
  }

  /** Remove all Gauntlet HUD DOM elements cleanly. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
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
      <span class="cs-gauntlet-stage-text" data-ref="gauntlet-stage-text">STAGE ${stageIndex}/${maxStages} · ${escapeHtml(stageTitle)}</span>
      ${mutPipsHtml}
    `;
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

    const shapeBadgeHtml = shapeCodedMarkers
      ? `<span class="cs-shape-marker cs-shape-danger" data-ref="boss-shape-marker">${getShapeMarkerSvg("square", { size: 14, color: "#fb7185", danger: true, title: "Boss Threat Marker" })}</span>`
      : "";

    const exposedBadgeHtml = boss.vulnerable
      ? `<span class="cs-boss-exposed-badge" data-ref="boss-vulnerable-badge">EXPOSED ${BOSS_VULNERABLE_DAMAGE_MULT}x</span>`
      : "";

    const telegraphBadgeHtml = nextTelegraph
      ? `<span class="cs-boss-telegraph-badge cs-shape-danger" data-ref="boss-telegraph-badge">
           ${escapeHtml(TELEGRAPH_LABELS[nextTelegraph.kind])} · ${telegraphs.length}× · ${minTurns === 0 ? "IMPACT!" : `${minTurns}T`}
         </span>`
      : `<span class="cs-boss-telegraph-badge cs-boss-telegraph-idle" data-ref="boss-telegraph-badge">CHARGING VOLLEY</span>`;

    const leftBroken = leftHp <= 0;
    const rightBroken = rightHp <= 0;

    this.bossHudEl.innerHTML = `
      <div class="cs-boss-head">
        <div class="cs-boss-identity">
          <span class="cs-boss-icon">${getBossSvgIcon(20)}</span>
          ${shapeBadgeHtml}
          <span class="cs-boss-name">${escapeHtml(boss.name.toUpperCase())}</span>
          <span class="cs-boss-phase-pill" data-phase="${boss.phase}">PHASE ${boss.phase}</span>
          ${exposedBadgeHtml}
        </div>
        <div class="cs-boss-right-meta">
          ${telegraphBadgeHtml}
          <span class="cs-boss-hp-num" data-ref="boss-hp-text">${hp}/${maxHp}</span>
        </div>
      </div>
      <div class="cs-boss-hp-track" role="progressbar" aria-label="${escapeHtml(boss.name)} Carapace HP" aria-valuemin="0" aria-valuemax="${maxHp}" aria-valuenow="${hp}">
        <div class="cs-boss-hp-trail hp-trail-fill ${hpPct >= prevPct ? "cs-hp-ghost-snap" : ""}" data-ref="boss-hp-trail" style="width:${hpPct.toFixed(1)}%"></div>
        <div class="cs-boss-hp-fill" data-ref="boss-hp-fill" data-phase="${boss.phase}" style="width:${hpPct.toFixed(1)}%"></div>
        <span class="cs-boss-phase-tick" data-phase-marker="66" style="left:66%" aria-hidden="true"></span>
        <span class="cs-boss-phase-tick" data-phase-marker="33" style="left:33%" aria-hidden="true"></span>
      </div>
      <div class="cs-boss-turrets-row">
        <div class="cs-boss-turret ${leftBroken ? "cs-turret-broken" : ""}" data-ref="boss-turret-left">
          <span class="cs-turret-icon">${getBossTurretSvgIcon(!leftBroken, 14)}</span>
          <span class="cs-turret-label">L TURRET</span>
          <div class="cs-turret-track"><div class="cs-turret-fill" style="width:${leftPct.toFixed(1)}%"></div></div>
          <span class="cs-turret-val">${leftBroken ? "BROKEN" : `${leftHp}`}</span>
        </div>
        <div class="cs-boss-turret ${rightBroken ? "cs-turret-broken" : ""}" data-ref="boss-turret-right">
          <span class="cs-turret-icon">${getBossTurretSvgIcon(!rightBroken, 14)}</span>
          <span class="cs-turret-label">R TURRET</span>
          <div class="cs-turret-track"><div class="cs-turret-fill" style="width:${rightPct.toFixed(1)}%"></div></div>
          <span class="cs-turret-val">${rightBroken ? "BROKEN" : `${rightHp}`}</span>
        </div>
      </div>
    `;
  }

  private syncStageClearCard(
    matchState: MatchState,
    gauntlet: GauntletRunState | null,
    localCritter: CritterState | null,
    stageClearedFlag: boolean,
    shotPlaybackActive: boolean,
  ): void {
    const canAdvanceFromState =
      gauntlet !== null &&
      !gauntlet.runComplete &&
      gauntlet.stageIndex < gauntlet.maxStages;

    // Auto-detect between-stage clear when all Team B enemies are down during ROUND_DRAFT with no local draft pending
    const hasPendingLocalDraft =
      localCritter !== null &&
      matchState.pendingDrafts.some((d) => d.playerId === localCritter.id);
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
      !hasPendingLocalDraft;

    const showCard =
      !shotPlaybackActive &&
      matchState.phase !== "MATCH_OVER" &&
      (stageClearedFlag || autoStageCleared) &&
      (this.explicitSummary !== null || canAdvanceFromState);

    if (!showCard) {
      this.clearCardLayerEl.classList.add("cs-hidden");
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

    const sig = `${clearedIdx}/${maxStages}|${clearedTitle}|${nextTitle}|${mutations.join(",")}|${coins}`;
    this.clearCardLayerEl.classList.remove("cs-hidden");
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

    this.clearCardLayerEl.innerHTML = `
      <div class="cs-gauntlet-clear-card cs-glass">
        <div class="cs-kicker">STAGE ${clearedIdx}/${maxStages} CLEARED · ${escapeHtml(clearedTitle.toUpperCase())}</div>
        <h2 class="cs-gauntlet-clear-title">NEXT: STAGE ${nextIdx}/${maxStages} · ${escapeHtml(nextTitle)}</h2>
        <div class="cs-gauntlet-carry-row">
          <div class="cs-gauntlet-carry-muts">${mutChipsHtml}</div>
          <span class="cs-coin-badge">${getUiIcon("coin", 14)}<strong>${coins}</strong></span>
        </div>
        <button type="button" class="cs-btn cs-btn-primary cs-gauntlet-advance-btn" data-action="gauntlet-advance">
          ADVANCE TO NEXT ISLAND
        </button>
      </div>
    `;

    const advanceBtn = this.clearCardLayerEl.querySelector<HTMLButtonElement>(
      '[data-action="gauntlet-advance"]',
    );
    advanceBtn?.addEventListener("click", () => {
      this.setStageCleared(false);
      this.onAdvance?.();
    });
  }
}
