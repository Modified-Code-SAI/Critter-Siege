import {
  CAMPAIGN_ACTS,
  CAMPAIGN_CHARACTERS,
  CAMPAIGN_DIFFICULTY_CONFIG,
  CAMPAIGN_MISSIONS,
  CAMPAIGN_MUTATOR_CATALOG,
  CAMPAIGN_STAR_MILESTONES,
  DAILY_SUPPLY_SCHEDULE,
  GADGET_CATALOG,
  MAX_EQUIPPED_RELICS,
  MAX_FORGE_TIER,
  RELIC_CATALOG,
  SPECIES_CATALOG,
  SPECIES_IDS,
  SPECIES_MASTERY_PERKS,
  STANDARD_GADGET_IDS,
  TALENT_TREE_CATALOG,
  canInvestTalent,
  computeCommanderLevel,
  computeCommanderPowerRating,
  computePlayerCombatBonuses,
  computeSpeciesMastery,
  countSpentTalentPoints,
  getBountyDefinition,
  getCampaignMission,
  getCampaignMissionsByAct,
  getForgeBonusForTier,
  getLevelUpMilestoneChest,
  getNextForgeUpgradeCost,
  getNextRecommendedCampaignMissionId,
  getRelicDefinition,
  getRelicSetId,
  isCampaignMissionUnlocked,
  resolveActiveRelicSynergies,
  resolveStyleGrade,
  type CampaignDifficulty,
  type CampaignMissionSpec,
  type RelicRarity,
  type RelicSetId,
  type SpeciesId,
  type StandardGadgetId,
  type TalentBranchId,
  type TalentNodeId,
  type WarChestRollResult,
  type WarChestTier,
} from "@critter/shared";
import type { PlayerProfile } from "../profile/progression.js";
import { getGadgetSvgIcon, getUiIcon } from "./icons.js";

/** Supported tabs inside the AAA Campaign & War Room `<dialog>`. */
export type WarRoomTabId =
  | "campaign"
  | "talents"
  | "forge"
  | "relics"
  | "bounties";

export const WAR_ROOM_TABS: readonly WarRoomTabId[] = [
  "campaign",
  "talents",
  "forge",
  "relics",
  "bounties",
] as const;

export interface WarRoomDialogCallbacks {
  getProfile: () => PlayerProfile;
  getSpeciesPortraitUrl: (species: string) => string;
  onDeployCampaignMission: (
    missionId: string,
    difficulty: CampaignDifficulty,
  ) => void;
  onSetCampaignDifficulty: (difficulty: CampaignDifficulty) => void;
  onInvestTalent: (nodeId: TalentNodeId) => { ok: boolean; reason?: string };
  onRespecTalents: () => void;
  onUpgradeForge: (
    gadgetId: StandardGadgetId,
  ) => { ok: boolean; reason?: string; newTier?: number };
  onToggleRelic: (
    relicId: string,
  ) => { ok: boolean; equipped?: boolean; reason?: string };
  onAutoEquipRelics?: () => {
    ok: boolean;
    equippedIds: string[];
    reason?: string;
  };
  onOpenWarChest: (
    tier: WarChestTier,
  ) => { ok: boolean; reason?: string; result?: WarChestRollResult };
  onClaimBounty: (
    bountyId: string,
  ) => { ok: boolean; reason?: string; rewardChest?: WarChestTier | null };
  onRerollBounties?: () => {
    ok: boolean;
    rerolledCount: number;
    reason?: string;
  };
  onClaimStarMilestone?: (
    starsRequired: number,
  ) => { ok: boolean; reason?: string; rewardChest?: WarChestTier | null };
  onClaimDailySupply?: () => {
    ok: boolean;
    reason?: string;
    day: number;
    essenceEarned: number;
    alloyEarned: number;
    rewardChest?: WarChestTier | null;
  };
  onClaimAllRewards?: () => {
    ok: boolean;
    claimedCount: number;
    totalEssence: number;
    totalAlloy: number;
    totalXp: number;
    chestsGranted: WarChestTier[];
  };
  onSelectSpecies?: (species: SpeciesId) => void;
  onExportProfileCode?: () => string;
  onImportProfileCode?: (code: string) => void;
  onPlayUiClick?: () => void;
  onPlayFanfare?: (
    kind: "forge" | "chest" | "talent" | "bounty",
    tier?: number,
  ) => void;
  onOpenChange?: (open: boolean) => void;
}

const MOOD_LABELS: Readonly<Record<string, string>> = {
  sunlit_morning: "Sunlit Morning",
  golden_hour: "Golden Hour",
  dawn_mist: "Dawn Mist",
  stormfront: "Stormfront",
  twilight_dusk: "Starlit Twilight",
  aurora_summit: "Aurora Summit",
};

const WEATHER_LABELS: Readonly<Record<string, string>> = {
  clear: "Clear Skies",
  breeze_pollen: "Coastal Pollen",
  heat_embers: "Canyon Embers",
  rain_squall: "Rain Squall",
  alpine_snow: "Alpine Snow",
  aurora_mist: "Aurora Mist",
};

const BRANCH_META: Readonly<
  Record<TalentBranchId, { title: string; accent: string; sub: string }>
> = {
  ballistics: {
    title: "Ballistics & Artillery",
    accent: "#f97316",
    sub: "Damage, Carve & Overdrive",
  },
  fortification: {
    title: "Fortification & Survival",
    accent: "#22c55e",
    sub: "Vitality, Shield & Brace Heal",
  },
  tactics: {
    title: "Tactics & Fortune",
    accent: "#38bdf8",
    sub: "Coins, Wind & Bounty Loot",
  },
};

const RELIC_SET_META: Readonly<Record<RelicSetId, { label: string; color: string }>> = {
  vanguard: { label: "VANGUARD", color: "#f97316" },
  citadel: { label: "CITADEL", color: "#22c55e" },
  fortune: { label: "FORTUNE", color: "#38bdf8" },
};

const CHEST_META: Readonly<
  Record<WarChestTier, { label: string; color: string; sub: string }>
> = {
  bronze: {
    label: "Bronze Chest",
    color: "#cd7f32",
    sub: "Essence · Alloy · Common/Rare Relic",
  },
  silver: {
    label: "Silver Chest",
    color: "#94a3b8",
    sub: "Rich Loot · High Rare/Epic Odds",
  },
  gold: {
    label: "Gold Chest",
    color: "#f59e0b",
    sub: "Major Jackpot · High Epic/Legendary",
  },
  mythic: {
    label: "Mythic Chest",
    color: "#c084fc",
    sub: "Guaranteed Epic+ · Huge Legendary Odds",
  },
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderStarsSvg(earned: number, max = 3, size = 14): string {
  let out = "";
  for (let i = 1; i <= max; i++) {
    const filled = i <= earned;
    out += `<svg class="cs-star-svg ${filled ? "cs-star-filled" : "cs-star-empty"}" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true"><polygon points="10,1.5 12.6,6.9 18.5,7.7 14.2,11.8 15.2,17.7 10,14.9 4.8,17.7 5.8,11.8 1.5,7.7 7.4,6.9" fill="${filled ? "#f5c469" : "rgba(255,255,255,0.16)"}" stroke="${filled ? "#9a6b1e" : "rgba(255,255,255,0.28)"}" stroke-width="1.2"/></svg>`;
  }
  return out;
}

/**
 * AAA Native `<dialog>` Campaign World Map & War Room Hub:
 * - Tab 1: Shattered Archipelago 24-Mission Interactive Sea Chart (4 Acts, 72 Stars)
 * - Tab 2: 18-Node Commander Talent Tree + Species Mastery Lv.1–10 Showcase
 * - Tab 3: Siege Forge (Mk.I -> Mk.V Arsenal Upgrades with Stat Deltas)
 * - Tab 4: Relic Vault (24 Relics, 3 Active Slots) & Interactive War Chest Opener
 * - Tab 5: Rolling Bounty Contracts with instant Claim & Reward rotation
 */
export class WarRoomDialog {
  private readonly parent: HTMLElement;
  private readonly cb: WarRoomDialogCallbacks;
  private readonly dialog: HTMLDialogElement;
  private readonly listenerAbort: AbortController | null =
    typeof AbortController === "function" ? new AbortController() : null;

  private activeTab: WarRoomTabId = "campaign";
  private selectedMissionId: string = "m1_1";
  private selectedActFilter: 0 | 1 | 2 | 3 | 4 = 0;
  private relicFilter: "all" | "owned" | RelicRarity = "all";
  private chronicleOpen = false;
  private exportedCode: string | null = null;
  private feedbackMsg: { text: string; tone: "ok" | "err" | "info" } | null = null;
  private lastForgedGadgetId: StandardGadgetId | null = null;
  private activeChestReveal: WarChestRollResult | null = null;
  private chestRevealStage: "shaking" | "revealed" = "revealed";
  private openState = false;
  private previousFocusEl: HTMLElement | null = null;
  private disposed = false;

  public constructor(parent: HTMLElement, callbacks: WarRoomDialogCallbacks) {
    this.parent = parent;
    this.cb = callbacks;
    const doc = parent.ownerDocument ?? document;
    this.dialog = doc.createElement("dialog");
    this.dialog.className = "cs-warroom-dialog cs-glass";
    this.dialog.setAttribute("closedby", "any");
    this.dialog.setAttribute("aria-labelledby", "cs-warroom-title");
    this.dialog.setAttribute("data-ref", "warroom-dialog");
    this.parent.appendChild(this.dialog);

    this.bindRootEvents();
  }

  public getDialogElement(): HTMLDialogElement {
    return this.dialog;
  }

  public isOpen(): boolean {
    if (this.disposed) return false;
    return this.openState || Boolean(this.dialog.open);
  }

  public getActiveTab(): WarRoomTabId {
    return this.activeTab;
  }

  public open(initialTab: WarRoomTabId = "campaign", missionId?: string): void {
    if (this.disposed) return;
    this.activeTab = initialTab;
    this.feedbackMsg = null;
    this.activeChestReveal = null;

    const profile = this.cb.getProfile();
    const completed = Object.keys(profile.campaign?.completedMissions ?? {});
    this.selectedMissionId =
      missionId && getCampaignMission(missionId)
        ? missionId
        : getNextRecommendedCampaignMissionId(completed);

    this.render();
    if (!this.isOpen()) {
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
      this.cb.onOpenChange?.(true);
    }
  }

  public close(): void {
    if (this.disposed || !this.isOpen()) return;
    this.openState = false;
    this.activeChestReveal = null;
    if (typeof this.dialog.close === "function" && this.dialog.open) {
      try {
        this.dialog.close();
      } catch {
        this.dialog.removeAttribute("open");
      }
    } else {
      this.dialog.removeAttribute("open");
    }
    this.cb.onOpenChange?.(false);
    const prev = this.previousFocusEl;
    this.previousFocusEl = null;
    if (prev && prev.isConnected) {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration error
      }
    }
  }

  public refresh(): void {
    if (this.isOpen()) {
      this.render();
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    this.listenerAbort?.abort();
    this.dialog.remove();
  }

  private bindRootEvents(): void {
    const opts = this.listenerAbort
      ? { signal: this.listenerAbort.signal }
      : undefined;

    this.dialog.addEventListener(
      "cancel",
      (ev) => {
        ev.preventDefault();
        this.close();
      },
      opts,
    );

    this.dialog.addEventListener(
      "keydown",
      (ev) => {
        if (!this.isOpen()) return;
        const target = ev.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)
        ) {
          return;
        }
        if (this.activeChestReveal) {
          if (ev.key === "Escape" || ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            this.cb.onPlayUiClick?.();
            this.activeChestReveal = null;
            this.render();
          }
          return;
        }
        if (ev.key === "[" || ev.key === "]") {
          const curIdx = WAR_ROOM_TABS.indexOf(this.activeTab);
          if (curIdx >= 0) {
            const delta = ev.key === "]" ? 1 : -1;
            const nextTab =
              WAR_ROOM_TABS[
                (curIdx + delta + WAR_ROOM_TABS.length) % WAR_ROOM_TABS.length
              ];
            if (nextTab && nextTab !== this.activeTab) {
              ev.preventDefault();
              this.cb.onPlayUiClick?.();
              this.activeTab = nextTab;
              this.feedbackMsg = null;
              this.render();
            }
          }
          return;
        }
        const digitIdx = Number(ev.key) - 1;
        if (
          ev.key.length === 1 &&
          digitIdx >= 0 &&
          digitIdx < WAR_ROOM_TABS.length
        ) {
          const nextTab = WAR_ROOM_TABS[digitIdx];
          if (nextTab && nextTab !== this.activeTab) {
            ev.preventDefault();
            this.cb.onPlayUiClick?.();
            this.activeTab = nextTab;
            this.feedbackMsg = null;
            this.render();
          }
          return;
        }
        if (this.activeTab === "campaign" && ev.key === "Home") {
          const profile = this.cb.getProfile();
          const completedIds = Object.keys(
            profile.campaign?.completedMissions ?? {},
          );
          const recId = getNextRecommendedCampaignMissionId(completedIds);
          if (recId !== this.selectedMissionId || this.selectedActFilter !== 0) {
            ev.preventDefault();
            this.cb.onPlayUiClick?.();
            this.selectedActFilter = 0;
            this.selectedMissionId = recId;
            this.render();
          }
          return;
        }
        if (
          this.activeTab === "campaign" &&
          (ev.key === "ArrowLeft" || ev.key === "ArrowRight")
        ) {
          const pool =
            this.selectedActFilter === 0
              ? CAMPAIGN_MISSIONS
              : getCampaignMissionsByAct(this.selectedActFilter);
          if (pool.length > 0) {
            ev.preventDefault();
            const curIdx = pool.findIndex((m) => m.id === this.selectedMissionId);
            const delta = ev.key === "ArrowRight" ? 1 : -1;
            const nextIdx =
              curIdx < 0
                ? 0
                : (curIdx + delta + pool.length) % pool.length;
            const nextMission = pool[nextIdx];
            if (nextMission && nextMission.id !== this.selectedMissionId) {
              this.cb.onPlayUiClick?.();
              this.selectedMissionId = nextMission.id;
              this.render();
            }
          }
          return;
        }
        if (
          this.activeTab === "campaign" &&
          ev.key === "Enter" &&
          (!target ||
            target.tagName !== "BUTTON" ||
            target.hasAttribute("data-wr-mission"))
        ) {
          const profile = this.cb.getProfile();
          const completedSet = new Set(
            Object.keys(profile.campaign?.completedMissions ?? {}),
          );
          if (isCampaignMissionUnlocked(this.selectedMissionId, completedSet)) {
            ev.preventDefault();
            const diff = profile.campaign?.selectedDifficulty ?? "normal";
            this.cb.onPlayUiClick?.();
            this.close();
            this.cb.onDeployCampaignMission(this.selectedMissionId, diff);
          }
        }
      },
      opts,
    );

    this.dialog.addEventListener(
      "dblclick",
      (ev) => {
        const target = ev.target as HTMLElement | null;
        const pinBtn = target?.closest<HTMLElement>("[data-wr-mission]");
        if (!pinBtn) return;
        const mId = pinBtn.dataset.wrMission;
        if (!mId || !getCampaignMission(mId)) return;
        const profile = this.cb.getProfile();
        const completedSet = new Set(
          Object.keys(profile.campaign?.completedMissions ?? {}),
        );
        if (isCampaignMissionUnlocked(mId, completedSet)) {
          const diff = profile.campaign?.selectedDifficulty ?? "normal";
          this.cb.onPlayUiClick?.();
          this.close();
          this.cb.onDeployCampaignMission(mId, diff);
        }
      },
      opts,
    );

    this.dialog.addEventListener(
      "click",
      (ev) => {
        if (ev.target === this.dialog) {
          this.close();
          return;
        }
        const target = ev.target as HTMLElement | null;
        if (!target) return;

        const closeBtn = target.closest<HTMLElement>("[data-wr-close]");
        if (closeBtn) {
          this.cb.onPlayUiClick?.();
          this.close();
          return;
        }

        const tabBtn = target.closest<HTMLElement>("[data-wr-tab]");
        if (tabBtn) {
          const nextTab = tabBtn.dataset.wrTab as WarRoomTabId | undefined;
          if (nextTab && WAR_ROOM_TABS.includes(nextTab)) {
            this.cb.onPlayUiClick?.();
            this.activeTab = nextTab;
            this.feedbackMsg = null;
            this.render();
          }
          return;
        }

        const actBtn = target.closest<HTMLElement>("[data-wr-act]");
        if (actBtn) {
          const val = Number(actBtn.dataset.wrAct);
          if (val >= 0 && val <= 4) {
            this.cb.onPlayUiClick?.();
            this.selectedActFilter = val as 0 | 1 | 2 | 3 | 4;
            if (val > 0) {
              const firstInAct = getCampaignMissionsByAct(val as 1 | 2 | 3 | 4)[0];
              if (firstInAct) this.selectedMissionId = firstInAct.id;
            }
            this.render();
          }
          return;
        }

        const pinBtn = target.closest<HTMLElement>("[data-wr-mission]");
        if (pinBtn) {
          const mId = pinBtn.dataset.wrMission;
          if (mId && getCampaignMission(mId)) {
            this.cb.onPlayUiClick?.();
            this.selectedMissionId = mId;
            this.render();
          }
          return;
        }

        const diffBtn = target.closest<HTMLElement>("[data-wr-difficulty]");
        if (diffBtn) {
          const diff = diffBtn.dataset.wrDifficulty as CampaignDifficulty | undefined;
          if (diff === "normal" || diff === "veteran" || diff === "mythic") {
            this.cb.onPlayUiClick?.();
            this.cb.onSetCampaignDifficulty(diff);
            this.render();
          }
          return;
        }

        const deployBtn = target.closest<HTMLElement>("[data-wr-deploy]");
        if (deployBtn) {
          const mId = deployBtn.dataset.wrDeploy;
          const profile = this.cb.getProfile();
          const diff = profile.campaign?.selectedDifficulty ?? "normal";
          if (mId && getCampaignMission(mId)) {
            this.cb.onPlayUiClick?.();
            this.close();
            this.cb.onDeployCampaignMission(mId, diff);
          }
          return;
        }

        const talentBtn = target.closest<HTMLElement>("[data-wr-talent]");
        if (talentBtn) {
          const tid = talentBtn.dataset.wrTalent as TalentNodeId | undefined;
          if (tid) {
            const res = this.cb.onInvestTalent(tid);
            if (res.ok) {
              this.cb.onPlayFanfare?.("talent");
              this.feedbackMsg = { text: "Commander Talent upgraded!", tone: "ok" };
            } else {
              this.cb.onPlayUiClick?.();
              this.feedbackMsg = {
                text: res.reason ?? "Cannot invest talent point.",
                tone: "err",
              };
            }
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-respec]")) {
          this.cb.onPlayUiClick?.();
          this.cb.onRespecTalents();
          this.feedbackMsg = {
            text: "All Talent Points refunded cleanly!",
            tone: "info",
          };
          this.render();
          return;
        }

        const forgeBtn = target.closest<HTMLElement>("[data-wr-forge]");
        if (forgeBtn) {
          const gid = forgeBtn.dataset.wrForge as StandardGadgetId | undefined;
          if (gid) {
            const res = this.cb.onUpgradeForge(gid);
            if (res.ok) {
              this.lastForgedGadgetId = gid;
              this.cb.onPlayFanfare?.("forge", res.newTier ?? 2);
              this.feedbackMsg = {
                text: `${GADGET_CATALOG[gid].name} tempered to Mk.${res.newTier ?? 2}!`,
                tone: "ok",
              };
            } else {
              this.cb.onPlayUiClick?.();
              this.feedbackMsg = {
                text: res.reason ?? "Forge upgrade unavailable.",
                tone: "err",
              };
            }
            this.render();
          }
          return;
        }

        const relicBtn = target.closest<HTMLElement>("[data-wr-relic]");
        if (relicBtn) {
          const rid = relicBtn.dataset.wrRelic;
          if (rid) {
            const res = this.cb.onToggleRelic(rid);
            if (res.ok) {
              const def = getRelicDefinition(rid);
              const nextProfile = this.cb.getProfile();
              const activeSyns = resolveActiveRelicSynergies(
                nextProfile.equippedRelics ?? [],
              );
              if (res.equipped && activeSyns.length > 0) {
                this.cb.onPlayFanfare?.("talent");
                this.feedbackMsg = {
                  text: `Equipped ${def?.name ?? rid} — Synergy Active: ${activeSyns[0]?.name ?? "Guild Resonance"}!`,
                  tone: "ok",
                };
              } else {
                this.cb.onPlayUiClick?.();
                this.feedbackMsg = {
                  text: res.equipped
                    ? `Equipped ${def?.name ?? rid}!`
                    : `Unequipped ${def?.name ?? rid}.`,
                  tone: "ok",
                };
              }
            } else {
              this.cb.onPlayUiClick?.();
              this.feedbackMsg = {
                text: res.reason ?? "Relic locked.",
                tone: "err",
              };
            }
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-auto-relics]") && this.cb.onAutoEquipRelics) {
          const res = this.cb.onAutoEquipRelics();
          if (res.ok) {
            const syns = resolveActiveRelicSynergies(res.equippedIds);
            this.cb.onPlayFanfare?.("talent");
            this.feedbackMsg = {
              text:
                syns.length > 0
                  ? `Equipped Top ${res.equippedIds.length} Relics — Synergy Active: ${syns[0]?.name ?? "Guild Resonance"}!`
                  : `Auto-equipped your strongest ${res.equippedIds.length} Relic${res.equippedIds.length === 1 ? "" : "s"}!`,
              tone: "ok",
            };
          } else {
            this.cb.onPlayUiClick?.();
            this.feedbackMsg = {
              text: res.reason ?? "No Relics owned yet.",
              tone: "info",
            };
          }
          this.render();
          return;
        }

        const chestBtn = target.closest<HTMLElement>("[data-wr-open-chest]");
        if (chestBtn) {
          const tier = chestBtn.dataset.wrOpenChest as WarChestTier | undefined;
          if (tier) {
            const res = this.cb.onOpenWarChest(tier);
            if (res.ok && res.result) {
              this.cb.onPlayFanfare?.("chest");
              this.activeChestReveal = res.result;
              this.chestRevealStage = "revealed";
              this.feedbackMsg = null;
            } else {
              this.cb.onPlayUiClick?.();
              this.feedbackMsg = {
                text: res.reason ?? "No chests of that tier owned.",
                tone: "err",
              };
            }
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-dismiss-chest]")) {
          this.cb.onPlayUiClick?.();
          this.activeChestReveal = null;
          this.render();
          return;
        }

        const bountyBtn = target.closest<HTMLElement>("[data-wr-claim-bounty]");
        if (bountyBtn) {
          const bid = bountyBtn.dataset.wrClaimBounty;
          if (bid) {
            const res = this.cb.onClaimBounty(bid);
            if (res.ok) {
              this.cb.onPlayFanfare?.("bounty");
              this.feedbackMsg = {
                text: res.rewardChest
                  ? `Bounty claimed! +1 ${CHEST_META[res.rewardChest].label} added to Vault!`
                  : "Bounty rewards claimed!",
                tone: "ok",
              };
            } else {
              this.cb.onPlayUiClick?.();
              this.feedbackMsg = {
                text: res.reason ?? "Bounty incomplete.",
                tone: "err",
              };
            }
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-reroll-bounties]") && this.cb.onRerollBounties) {
          const res = this.cb.onRerollBounties();
          this.cb.onPlayUiClick?.();
          if (res.ok) {
            this.feedbackMsg = {
              text: `Refreshed ${res.rerolledCount} open Bounty contract${res.rerolledCount === 1 ? "" : "s"}!`,
              tone: "info",
            };
          } else {
            this.feedbackMsg = {
              text: res.reason ?? "No open bounties to refresh.",
              tone: "err",
            };
          }
          this.render();
          return;
        }

        const milestoneBtn = target.closest<HTMLElement>("[data-wr-claim-milestone]");
        if (milestoneBtn) {
          const starsReq = Number(milestoneBtn.dataset.wrClaimMilestone);
          if (Number.isFinite(starsReq) && starsReq > 0 && this.cb.onClaimStarMilestone) {
            const res = this.cb.onClaimStarMilestone(starsReq);
            if (res.ok) {
              this.cb.onPlayFanfare?.("chest");
              this.feedbackMsg = {
                text: res.rewardChest
                  ? `Star Milestone claimed! +1 ${CHEST_META[res.rewardChest].label} delivered to Vault!`
                  : "Star Milestone rewards claimed!",
                tone: "ok",
              };
            } else {
              this.cb.onPlayUiClick?.();
              this.feedbackMsg = {
                text: res.reason ?? "Milestone locked.",
                tone: "err",
              };
            }
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-claim-daily]") && this.cb.onClaimDailySupply) {
          const res = this.cb.onClaimDailySupply();
          if (res.ok) {
            this.cb.onPlayFanfare?.("chest");
            this.feedbackMsg = {
              text: res.rewardChest
                ? `Day ${res.day} Supply Drop claimed! +${res.essenceEarned} Ess, +${res.alloyEarned} Alloy & +1 ${CHEST_META[res.rewardChest].label}!`
                : `Day ${res.day} Supply Drop claimed! +${res.essenceEarned} Essence & +${res.alloyEarned} Forge Alloy!`,
              tone: "ok",
            };
          } else {
            this.cb.onPlayUiClick?.();
            this.feedbackMsg = {
              text: res.reason ?? "Daily Supply already claimed.",
              tone: "info",
            };
          }
          this.render();
          return;
        }

        const speciesBtn = target.closest<HTMLElement>("[data-wr-select-species]");
        if (speciesBtn) {
          const sp = speciesBtn.dataset.wrSelectSpecies as SpeciesId | undefined;
          if (sp && SPECIES_IDS.includes(sp) && this.cb.onSelectSpecies) {
            this.cb.onPlayUiClick?.();
            this.cb.onSelectSpecies(sp);
            this.feedbackMsg = {
              text: `${SPECIES_CATALOG[sp].name} deployed as Active Commander!`,
              tone: "info",
            };
            this.render();
          }
          return;
        }

        const relFilterBtn = target.closest<HTMLElement>("[data-wr-relic-filter]");
        if (relFilterBtn) {
          const flt = relFilterBtn.dataset.wrRelicFilter as
            | "all"
            | "owned"
            | RelicRarity
            | undefined;
          if (flt) {
            this.cb.onPlayUiClick?.();
            this.relicFilter = flt;
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-claim-all]") && this.cb.onClaimAllRewards) {
          const res = this.cb.onClaimAllRewards();
          if (res.ok) {
            this.cb.onPlayFanfare?.(
              res.chestsGranted.length > 0 ? "chest" : "bounty",
            );
            const parts: string[] = [];
            if (res.totalEssence > 0) parts.push(`+${res.totalEssence} Essence`);
            if (res.totalAlloy > 0) parts.push(`+${res.totalAlloy} Alloy`);
            if (res.totalXp > 0) parts.push(`+${res.totalXp} XP`);
            if (res.chestsGranted.length > 0) {
              parts.push(
                `+${res.chestsGranted.length} War Chest${res.chestsGranted.length === 1 ? "" : "s"}`,
              );
            }
            this.feedbackMsg = {
              text: `Jackpot! Claimed ${res.claimedCount} rewards: ${parts.join(" · ")}!`,
              tone: "ok",
            };
          } else {
            this.feedbackMsg = {
              text: "No ready rewards to claim right now.",
              tone: "info",
            };
          }
          this.render();
          return;
        }

        if (target.closest("[data-wr-random-trial]")) {
          const profile = this.cb.getProfile();
          const completedMap = profile.campaign?.completedMissions ?? {};
          const completedSet = new Set(Object.keys(completedMap));
          const unlocked = CAMPAIGN_MISSIONS.filter((m) =>
            isCampaignMissionUnlocked(m.id, completedSet),
          );
          const priorityPool = unlocked.filter(
            (m) => (completedMap[m.id]?.stars ?? 0) < 3 || m.boss !== null,
          );
          const pool = priorityPool.length > 0 ? priorityPool : unlocked;
          const pick =
            pool.length > 0
              ? pool[Math.floor(Math.random() * pool.length)]
              : CAMPAIGN_MISSIONS[0];
          if (pick) {
            this.cb.onPlayUiClick?.();
            this.selectedActFilter = 0;
            this.selectedMissionId = pick.id;
            this.feedbackMsg = {
              text: `Random Trial selected: Act ${pick.act}.${pick.indexInAct} — ${pick.title}!`,
              tone: "info",
            };
            this.render();
          }
          return;
        }

        if (target.closest("[data-wr-toggle-chronicle]")) {
          this.cb.onPlayUiClick?.();
          this.chronicleOpen = !this.chronicleOpen;
          this.render();
          return;
        }

        if (target.closest("[data-wr-export-save]") && this.cb.onExportProfileCode) {
          this.cb.onPlayUiClick?.();
          const code = this.cb.onExportProfileCode();
          this.exportedCode = code;
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(code).catch(() => {});
          }
          this.feedbackMsg = {
            text: "Signed CS1 Backup Code generated & copied to clipboard!",
            tone: "ok",
          };
          this.render();
          return;
        }

        if (target.closest("[data-wr-import-save]") && this.cb.onImportProfileCode) {
          const input = this.dialog.querySelector<HTMLInputElement>(
            "[data-wr-save-input]",
          );
          const raw = input?.value?.trim() ?? "";
          if (!raw) {
            this.feedbackMsg = {
              text: "Paste a valid CS1.* backup code to restore.",
              tone: "err",
            };
            this.render();
            return;
          }
          this.cb.onPlayUiClick?.();
          this.cb.onImportProfileCode(raw);
          this.exportedCode = null;
          this.feedbackMsg = {
            text: "Save restore attempted — verify Commander stats above.",
            tone: "info",
          };
          this.render();
          return;
        }
      },
      opts,
    );
  }

  private render(): void {
    const profile = this.cb.getProfile();
    const completedMap = profile.campaign?.completedMissions ?? {};
    const completedIds = Object.keys(completedMap);
    let totalStars = 0;
    for (const rec of Object.values(completedMap)) {
      totalStars += Math.min(3, Math.max(0, rec.stars));
    }

    const cmdLevel = computeCommanderLevel(profile.xp ?? 0, totalStars);
    const powerRating = computeCommanderPowerRating({
      commanderLevel: cmdLevel.level,
      totalStars,
      talentRanks: profile.talentRanks,
      forgeLevels: profile.forgeLevels,
      unlockedRelics: profile.unlockedRelics,
      equippedRelics: profile.equippedRelics,
    });
    const spentTalents = countSpentTalentPoints(profile.talentRanks ?? {});
    const availTalents = Math.max(
      0,
      cmdLevel.totalTalentPointsEarned - spentTalents,
    );
    const chests = profile.chests ?? { bronze: 0, silver: 0, gold: 0, mythic: 0 };
    const totalChests =
      chests.bronze + chests.silver + chests.gold + chests.mythic;
    const claimedMilestones = new Set(profile.campaign?.claimedStarMilestones ?? []);
    const claimableMilestones = CAMPAIGN_STAR_MILESTONES.filter(
      (m) => totalStars >= m.starsRequired && !claimedMilestones.has(m.starsRequired),
    ).length;
    const todayUtc = new Date().toISOString().slice(0, 10);
    const dailySupplyReady = (profile.dailySupply?.lastClaimDate ?? "") !== todayUtc;
    const claimableBounties =
      (profile.bounties ?? []).filter((b) => {
        const def = getBountyDefinition(b.id);
        return def !== null && !b.claimed && b.progress >= def.target;
      }).length +
      claimableMilestones +
      (dailySupplyReady ? 1 : 0);

    const forgeLevels = profile.forgeLevels ?? {};
    const alloyBal = profile.alloy ?? 0;
    const readyToForgeCount = STANDARD_GADGET_IDS.filter((gid) => {
      const nextCost = getNextForgeUpgradeCost(forgeLevels[gid] ?? 1);
      return (
        nextCost !== null &&
        profile.essence >= nextCost.essenceCost &&
        alloyBal >= nextCost.alloyCost
      );
    }).length;

    const feedbackHtml = this.feedbackMsg
      ? `<div class="cs-wr-toast cs-wr-toast-${this.feedbackMsg.tone}" role="status">${escapeHtml(this.feedbackMsg.text)}</div>`
      : "";

    let bodyHtml = "";
    switch (this.activeTab) {
      case "campaign":
        bodyHtml = this.renderCampaignTab(profile, completedIds, totalStars);
        break;
      case "talents":
        bodyHtml = this.renderTalentsTab(profile, cmdLevel, availTalents);
        break;
      case "forge":
        bodyHtml = this.renderForgeTab(profile);
        break;
      case "relics":
        bodyHtml = this.renderRelicsTab(profile);
        break;
      case "bounties":
        bodyHtml = this.renderBountiesTab(profile, totalStars);
        break;
    }

    const chestOverlayHtml = this.activeChestReveal
      ? this.renderChestRevealOverlay(this.activeChestReveal, profile)
      : "";

    this.dialog.innerHTML = `
      <div class="cs-wr-shell">
        <header class="cs-wr-header">
          <div class="cs-wr-brand">
            <span class="cs-wr-kicker">SHATTERED ARCHIPELAGO · COMMAND HEADQUARTERS</span>
            <h2 id="cs-warroom-title" class="cs-wr-title">War Room &amp; Campaign</h2>
          </div>
          <div class="cs-wr-currencies" aria-label="Commander Resources">
            <span class="cs-wr-pill cs-wr-pill-power" title="Combined RPG Commander Power (Level, Stars, Talents, Forge &amp; Relics)">
              <strong>PWR ${powerRating}</strong>
            </span>
            <span class="cs-wr-pill cs-wr-pill-level" title="Commander Level ${cmdLevel.level} — ${escapeHtml(cmdLevel.title)}">
              <strong>Lv.${cmdLevel.level}</strong>
              <span>${escapeHtml(cmdLevel.title)}</span>
            </span>
            <span class="cs-wr-pill cs-wr-pill-essence" title="Siege Essence">
              ${getUiIcon("essence", 14)}
              <strong>${profile.essence}</strong>
            </span>
            <span class="cs-wr-pill cs-wr-pill-alloy" title="Forge Alloy">
              <svg viewBox="0 0 18 18" width="14" height="14" aria-hidden="true"><polygon points="3,13 6,5 12,5 15,13" fill="#f59e0b" stroke="#78350f" stroke-width="1.3"/><line x1="6" y1="9" x2="12" y2="9" stroke="#fef3c7" stroke-width="1.2"/></svg>
              <strong>${profile.alloy ?? 0}</strong>
            </span>
            <span class="cs-wr-pill cs-wr-pill-stars" title="Campaign Stars Earned">
              ${renderStarsSvg(1, 1, 13)}
              <strong>${totalStars}/72</strong>
            </span>
          </div>
          <button type="button" class="cs-close-btn cs-settings-close" data-wr-close aria-label="Close War Room">×</button>
        </header>

        <nav class="cs-wr-tabs" role="tablist" aria-label="War Room Sections">
          <button type="button" role="tab" class="cs-wr-tab ${this.activeTab === "campaign" ? "cs-active" : ""}" data-wr-tab="campaign" aria-selected="${this.activeTab === "campaign"}">
            Campaign Map <span class="cs-wr-tab-meta">${completedIds.length}/24</span>
          </button>
          <button type="button" role="tab" class="cs-wr-tab ${this.activeTab === "talents" ? "cs-active" : ""}" data-wr-tab="talents" aria-selected="${this.activeTab === "talents"}">
            Talents &amp; Mastery ${availTalents > 0 ? `<span class="cs-wr-badge-alert">${availTalents}</span>` : ""}
          </button>
          <button type="button" role="tab" class="cs-wr-tab ${this.activeTab === "forge" ? "cs-active" : ""}" data-wr-tab="forge" aria-selected="${this.activeTab === "forge"}">
            Siege Forge ${readyToForgeCount > 0 ? `<span class="cs-wr-badge-alert cs-wr-badge-forge">${readyToForgeCount}</span>` : ""}
          </button>
          <button type="button" role="tab" class="cs-wr-tab ${this.activeTab === "relics" ? "cs-active" : ""}" data-wr-tab="relics" aria-selected="${this.activeTab === "relics"}">
            Vault &amp; Chests ${totalChests > 0 ? `<span class="cs-wr-badge-alert">${totalChests}</span>` : ""}
          </button>
          <button type="button" role="tab" class="cs-wr-tab ${this.activeTab === "bounties" ? "cs-active" : ""}" data-wr-tab="bounties" aria-selected="${this.activeTab === "bounties"}">
            Bounties ${claimableBounties > 0 ? `<span class="cs-wr-badge-alert">${claimableBounties}</span>` : ""}
          </button>
        </nav>

        ${feedbackHtml}

        <div class="cs-wr-body">
          ${bodyHtml}
        </div>
        ${chestOverlayHtml}
      </div>
    `;
  }

  private renderCampaignTab(
    profile: PlayerProfile,
    completedIds: readonly string[],
    totalStars: number,
  ): string {
    const completedSet = new Set(completedIds);
    const completedMap = profile.campaign?.completedMissions ?? {};
    const selectedDiff = profile.campaign?.selectedDifficulty ?? "normal";
    const firstMission = CAMPAIGN_MISSIONS[0];
    if (!firstMission) return "";
    const activeMission: CampaignMissionSpec =
      getCampaignMission(this.selectedMissionId) ?? firstMission;
    const activeUnlocked = isCampaignMissionUnlocked(
      activeMission.id,
      completedSet,
    );
    const activeRecord = completedMap[activeMission.id];
    const diffCfg = CAMPAIGN_DIFFICULTY_CONFIG[selectedDiff];

    // Build SVG voyage path connecting all 24 pins across the 4 archipelago acts
    const pathPoints = CAMPAIGN_MISSIONS.map(
      (m) => `${m.mapPos.x},${m.mapPos.y}`,
    ).join(" ");

    const compactActNames: Record<number, string> = {
      1: "Act I",
      2: "Act II",
      3: "Act III",
      4: "Act IV",
    };
    const actFilterButtons = `
      <button type="button" class="cs-wr-act-pill ${this.selectedActFilter === 0 ? "cs-active" : ""}" data-wr-act="0">All</button>
      ${CAMPAIGN_ACTS.map(
        (a) =>
          `<button type="button" class="cs-wr-act-pill ${this.selectedActFilter === a.act ? "cs-active" : ""}" data-wr-act="${a.act}" style="--act-accent:${a.accentColor}" title="${escapeHtml(a.title)} — ${escapeHtml(a.subtitle)}">${escapeHtml(compactActNames[a.act] ?? `Act ${a.act}`)}</button>`,
      ).join("")}
    `;

    const visibleMissions =
      this.selectedActFilter === 0
        ? CAMPAIGN_MISSIONS
        : getCampaignMissionsByAct(this.selectedActFilter);

    const recommendedId = getNextRecommendedCampaignMissionId(completedIds);
    const pinsHtml = visibleMissions.map((m) => {
      const unlocked = isCampaignMissionUnlocked(m.id, completedSet);
      const rec = completedMap[m.id];
      const cleared = Boolean(rec);
      const selected = m.id === activeMission.id;
      const isFrontier = !cleared && m.id === recommendedId;
      const isBoss = m.boss !== null;
      const actSpec = CAMPAIGN_ACTS[m.act - 1] ?? CAMPAIGN_ACTS[0];
      const pinAccent = actSpec?.accentColor ?? "#f59e0b";
      const diffCls =
        rec?.bestDifficulty === "mythic"
          ? "cs-pin-mythic"
          : rec?.bestDifficulty === "veteran"
            ? "cs-pin-vet"
            : "";
      const diffTip = rec ? ` · Best: ${rec.bestDifficulty.toUpperCase()}` : isFrontier ? " · Next Story Mission" : "";
      return `
        <button
          type="button"
          class="cs-map-pin ${selected ? "cs-pin-selected" : ""} ${cleared ? "cs-pin-cleared" : unlocked ? "cs-pin-open" : "cs-pin-locked"} ${isFrontier ? "cs-pin-frontier" : ""} ${isBoss ? "cs-pin-boss" : ""} ${diffCls}"
          data-wr-mission="${m.id}"
          style="left:${m.mapPos.x}%;top:${m.mapPos.y}%;--pin-accent:${pinAccent}"
          title="${m.act}.${m.indexInAct} ${escapeHtml(m.title)}${diffTip}"
        >
          <span class="cs-pin-code">${isBoss ? "★" : `${m.act}.${m.indexInAct}`}</span>
          ${cleared ? `<span class="cs-pin-stars">${renderStarsSvg(rec?.stars ?? 0, 3, 9)}</span>` : ""}
        </button>
      `;
    }).join("");

    const actRegionLabelsHtml = CAMPAIGN_ACTS.map((a, idx) => {
      const xPos = idx === 0 ? 15 : idx === 1 ? 41 : idx === 2 ? 65 : 88;
      const compactSubtitle =
        a.act === 3 ? "Sanctuary Isles" : a.subtitle;
      return `<div class="cs-chart-region-label" style="left:${xPos}%;--act-accent:${a.accentColor}"><span>ACT ${a.act}</span><strong>${escapeHtml(compactSubtitle)}</strong></div>`;
    }).join("");

    const diffPillsHtml = (["normal", "veteran", "mythic"] as const)
      .map((d) => {
        const cfg = CAMPAIGN_DIFFICULTY_CONFIG[d];
        return `<button type="button" class="cs-wr-diff-btn ${selectedDiff === d ? "cs-active" : ""}" data-wr-difficulty="${d}" title="${escapeHtml(cfg.description)}">${escapeHtml(cfg.label)} ${d !== "normal" ? `(${Math.round(cfg.rewardMult * 100)}%)` : ""}</button>`;
      })
      .join("");

    const mutatorsHtml = activeMission.mutators
      .map((mid) => {
        const mut = CAMPAIGN_MUTATOR_CATALOG[mid];
        return `<span class="cs-wr-mut-chip" style="--mut-color:${mut.badgeColor}" title="${escapeHtml(mut.description)}">${escapeHtml(mut.name)}</span>`;
      })
      .join("");

    const starsListHtml = activeMission.starObjectives
      .map((obj, idx) => {
        const done = (activeRecord?.stars ?? 0) > idx;
        return `<li class="${done ? "cs-obj-done" : ""}">${renderStarsSvg(done ? 1 : 0, 1, 13)}<span>${escapeHtml(obj.label)}</span></li>`;
      })
      .join("");

    const isFirstClear = !activeRecord;
    const estEssence = Math.round(
      (isFirstClear
        ? activeMission.rewards.firstClearEssence
        : activeMission.rewards.repeatEssence) * diffCfg.rewardMult,
    );
    const estAlloy = Math.round(
      (isFirstClear
        ? activeMission.rewards.firstClearAlloy
        : activeMission.rewards.repeatAlloy) * diffCfg.rewardMult,
    );
    const estXp = Math.round(
      (isFirstClear
        ? activeMission.rewards.firstClearXp
        : activeMission.rewards.repeatXp) * diffCfg.rewardMult,
    );

    let mythicClears = 0;
    let veteranPlusClears = 0;
    for (const rec of Object.values(completedMap)) {
      if (rec.bestDifficulty === "mythic") {
        mythicClears += 1;
        veteranPlusClears += 1;
      } else if (rec.bestDifficulty === "veteran") {
        veteranPlusClears += 1;
      }
    }

    return `
      <div class="cs-campaign-layout">
        <div class="cs-chart-column">
          <div class="cs-chart-toolbar">
            <div class="cs-chart-acts">${actFilterButtons}</div>
            <div class="cs-chart-toolbar-right">
              ${
                activeMission.id !== recommendedId
                  ? `<button type="button" class="cs-wr-quick-trial-btn cs-wr-frontier-btn" data-wr-mission="${recommendedId}" title="Jump back to your next recommended Story Campaign mission">Next Story</button>`
                  : ""
              }
              <button type="button" class="cs-wr-quick-trial-btn" data-wr-random-trial title="Pick a random unlocked mission (prioritizing incomplete 3-Star &amp; Boss stages) for instant replay!">Random Trial</button>
              <div class="cs-chart-progress-text">${completedIds.length}/24 · ${totalStars}/72★${mythicClears > 0 ? ` · <span class="cs-mythic-count">Mythic ${mythicClears}/24</span>` : veteranPlusClears > 0 ? ` · <span class="cs-vet-count">Vet ${veteranPlusClears}/24</span>` : ""}</div>
            </div>
          </div>

          <div class="cs-sea-chart" role="region" aria-label="Shattered Archipelago Campaign Sea Chart">
            <svg class="cs-sea-chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <radialGradient id="cs-sea-glow" cx="50%" cy="50%" r="65%">
                  <stop offset="0%" stop-color="#1b3a5c" stop-opacity="0.72"/>
                  <stop offset="100%" stop-color="#0b1526" stop-opacity="0.96"/>
                </radialGradient>
              </defs>
              <rect width="100" height="100" fill="url(#cs-sea-glow)"/>
              <!-- Subtle Nautical Latitude / Longitude Grid -->
              <g stroke="rgba(212,161,78,0.10)" stroke-width="0.22">
                <line x1="25" y1="0" x2="25" y2="100"/><line x1="50" y1="0" x2="50" y2="100"/><line x1="75" y1="0" x2="75" y2="100"/>
                <line x1="0" y1="25" x2="100" y2="25"/><line x1="0" y1="50" x2="100" y2="50"/><line x1="0" y1="75" x2="100" y2="75"/>
              </g>
              <!-- Stylized Archipelago Island Silhouettes & Topographic Contours for Acts I–IV -->
              <path d="M7,78 Q12,56 22,42 Q32,26 36,36 Q33,58 28,78 Q18,86 7,78 Z" fill="rgba(34,197,94,0.18)" stroke="rgba(34,197,94,0.48)" stroke-width="0.45"/>
              <path d="M13,73 Q17,57 23,48 Q29,38 31,45 Q29,60 25,73 Q19,78 13,73 Z" fill="none" stroke="rgba(34,197,94,0.24)" stroke-width="0.28"/>
              <path d="M39,76 Q43,48 49,31 Q57,19 60,30 Q58,56 58,76 Q48,84 39,76 Z" fill="rgba(249,115,22,0.18)" stroke="rgba(249,115,22,0.48)" stroke-width="0.45"/>
              <path d="M44,71 Q47,52 51,38 Q55,30 56,39 Q55,56 54,71 Q49,76 44,71 Z" fill="none" stroke="rgba(249,115,22,0.24)" stroke-width="0.28"/>
              <path d="M61,76 Q64,46 69,24 Q77,14 80,26 Q78,52 74,77 Q67,83 61,76 Z" fill="rgba(56,189,248,0.18)" stroke="rgba(56,189,248,0.48)" stroke-width="0.45"/>
              <path d="M65,70 Q67,50 71,33 Q75,26 76,34 Q75,52 72,70 Q68,75 65,70 Z" fill="none" stroke="rgba(56,189,248,0.24)" stroke-width="0.28"/>
              <path d="M81,77 Q82,42 87,16 Q94,6 96,19 Q95,52 93,76 Q87,84 81,77 Z" fill="rgba(245,158,11,0.18)" stroke="rgba(245,158,11,0.52)" stroke-width="0.45"/>
              <path d="M85,70 Q86,46 89,26 Q92,19 93,28 Q92,51 91,70 Q88,75 85,70 Z" fill="none" stroke="rgba(245,158,11,0.26)" stroke-width="0.28"/>
              <!-- Nautical Wave Hatch Strokes & Brass Compass Rose -->
              <g stroke="rgba(186,230,253,0.14)" stroke-width="0.32" fill="none">
                <path d="M4,22 Q8,20 12,22 Q16,24 20,22"/>
                <path d="M29,14 Q33,12 37,14 Q41,16 45,14"/>
                <path d="M35,88 Q39,86 43,88 Q47,90 51,88"/>
                <path d="M68,90 Q72,88 76,90 Q80,92 84,90"/>
              </g>
              <g transform="translate(8,14)" opacity="0.68">
                <circle cx="0" cy="0" r="4.6" fill="rgba(12,20,34,0.55)" stroke="rgba(245,196,105,0.65)" stroke-width="0.35"/>
                <polygon class="cs-chart-compass-star" points="0,-4.4 1.0,-1.0 4.4,0 1.0,1.0 0,4.4 -1.0,1.0 -4.4,0 -1.0,-1.0" fill="rgba(245,196,105,0.82)"/>
                <circle cx="0" cy="0" r="0.85" fill="#0f172a" stroke="#f5c469" stroke-width="0.28"/>
              </g>
              <!-- Dotted Brass Voyage Route -->
              <polyline points="${pathPoints}" fill="none" stroke="rgba(245,196,105,0.58)" stroke-width="0.48" stroke-dasharray="1.2,1.1"/>
            </svg>
            ${actRegionLabelsHtml}
            ${pinsHtml}
          </div>

          <div class="cs-act-progress-row" aria-label="4-Act Campaign Chapter Progress">
            ${CAMPAIGN_ACTS.map((a) => {
              const actMissions = getCampaignMissionsByAct(a.act);
              const clearedCnt = actMissions.filter((m) => Boolean(completedMap[m.id])).length;
              const actStars = actMissions.reduce(
                (acc, m) => acc + Math.max(0, Math.min(3, completedMap[m.id]?.stars ?? 0)),
                0,
              );
              const actMaxStars = actMissions.length * 3;
              const actDone = clearedCnt >= actMissions.length;
              const pct = Math.round((clearedCnt / Math.max(1, actMissions.length)) * 100);
              const isActSelected = this.selectedActFilter === a.act;
              return `
                <button type="button" class="cs-act-prog-chip ${actDone ? "cs-act-complete" : ""} ${isActSelected ? "cs-act-selected" : ""}" data-wr-act="${isActSelected ? 0 : a.act}" style="--act-accent:${a.accentColor}" title="${escapeHtml(a.title)} — ${clearedCnt}/${actMissions.length} missions · ${actStars}/${actMaxStars} Stars (Click to ${isActSelected ? "show all Acts" : `focus Act ${a.act}`})">
                  <div class="cs-act-prog-head">
                    <strong>${actDone ? "✓ " : ""}Act ${a.act}</strong>
                    <span>${clearedCnt}/${actMissions.length} · ${actStars}/${actMaxStars}★</span>
                  </div>
                  <div class="cs-act-prog-bar"><span style="width:${pct}%"></span></div>
                </button>
              `;
            }).join("")}
          </div>

          <div class="cs-chart-act-lore">
            <div class="cs-chart-act-lore-copy">
              <div class="cs-act-lore-head">
                <strong>${escapeHtml(CAMPAIGN_ACTS[activeMission.act - 1]?.title ?? "")}</strong>
                ${(() => {
                  const actIdx = activeMission.act;
                  const actClaimed = (profile.campaign?.claimedActs ?? []).includes(actIdx);
                  const actBonusTier: WarChestTier =
                    actIdx === 4 ? "mythic" : actIdx >= 2 ? "gold" : "silver";
                  const bonusLabel = CHEST_META[actBonusTier].label;
                  return actClaimed
                    ? `<span class="cs-act-bonus-pill cs-act-bonus-done">✓ Act ${actIdx} Bonus Claimed</span>`
                    : `<span class="cs-act-bonus-pill" style="--bonus-col:${CHEST_META[actBonusTier].color}">Act ${actIdx} Clear Bonus: +1 ${escapeHtml(bonusLabel)}</span>`;
                })()}
              </div>
              <span>${escapeHtml(CAMPAIGN_ACTS[activeMission.act - 1]?.summary ?? "")}</span>
            </div>
            <div class="cs-act-trophies" aria-label="Act Boss Trophies (Click to Jump to Boss)">
              ${CAMPAIGN_ACTS.map((a) => {
                const bossMissionId = `m${a.act}_6`;
                const bossRec = completedMap[bossMissionId];
                const defeated = Boolean(bossRec);
                const bossTitle =
                  getCampaignMission(bossMissionId)?.boss?.name ?? a.subtitle;
                const tierCls =
                  bossRec?.bestDifficulty === "mythic"
                    ? "cs-trophy-mythic"
                    : bossRec?.bestDifficulty === "veteran"
                      ? "cs-trophy-vet"
                      : "";
                const diffSuffix = bossRec
                  ? ` · Cleared (${bossRec.bestDifficulty.toUpperCase()} · ${bossRec.stars}/3★)`
                  : "";
                return `<button type="button" class="cs-trophy-medallion ${defeated ? "cs-trophy-won" : ""} ${tierCls}" data-wr-mission="${bossMissionId}" style="--act-accent:${a.accentColor}" title="Jump to Act ${a.act} Boss: ${escapeHtml(bossTitle)}${diffSuffix}">${defeated ? "★" : "◇"} A${a.act}</button>`;
              }).join("")}
            </div>
          </div>
        </div>

        <aside class="cs-mission-dossier" data-ref="mission-dossier">
          <div class="cs-dossier-head">
            <span class="cs-dossier-kicker">ACT ${activeMission.act} · MISSION ${activeMission.act}.${activeMission.indexInAct} · ${escapeHtml(activeMission.locationName.toUpperCase())}</span>
            <h3 class="cs-dossier-title">${escapeHtml(activeMission.title)}</h3>
            <div class="cs-dossier-sub">${escapeHtml(activeMission.subtitle)}</div>
            ${
              activeRecord
                ? `<div class="cs-dossier-record cs-rec-${activeRecord.bestDifficulty}">Cleared ${activeRecord.clears}× · Best: ${activeRecord.stars}/3★ · ${activeRecord.bestDifficulty.toUpperCase()} · ${activeRecord.bestTurns} Turns</div>`
                : ""
            }
          </div>

          <p class="cs-dossier-synopsis">${escapeHtml(activeMission.synopsis)}</p>

          ${(() => {
            const leadLine = activeMission.briefing[0];
            if (!leadLine) return "";
            const char = CAMPAIGN_CHARACTERS[leadLine.speaker];
            if (!char) return "";
            const epLine = activeRecord ? activeMission.epilogue : undefined;
            const epChar = epLine ? CAMPAIGN_CHARACTERS[epLine.speaker] : undefined;
            const epilogueHtml =
              epLine && epChar
                ? `
                  <div class="cs-dossier-cast-teaser cs-dossier-epilogue" style="--cast-accent:${epChar.accentColor}">
                    <img src="${this.cb.getSpeciesPortraitUrl(epChar.species)}" alt="${escapeHtml(epChar.name)}" />
                    <div>
                      <strong>EPILOGUE · ${escapeHtml(epChar.name)}</strong>
                      <span>"${escapeHtml(epLine.text.slice(0, 96))}${epLine.text.length > 96 ? "..." : ""}"</span>
                    </div>
                  </div>
                `
                : "";
            return `
              <div class="cs-dossier-cast-teaser" style="--cast-accent:${char.accentColor}">
                <img src="${this.cb.getSpeciesPortraitUrl(char.species)}" alt="${escapeHtml(char.name)}" />
                <div>
                  <strong>${escapeHtml(char.name)}</strong>
                  <span>"${escapeHtml(leadLine.text.slice(0, 92))}${leadLine.text.length > 92 ? "..." : ""}"</span>
                </div>
              </div>
              ${epilogueHtml}
            `;
          })()}

          <div class="cs-dossier-tags">
            <span class="cs-dossier-env-chip">${escapeHtml(MOOD_LABELS[activeMission.lightingMood] ?? activeMission.lightingMood)}</span>
            <span class="cs-dossier-env-chip">${escapeHtml(WEATHER_LABELS[activeMission.weather] ?? activeMission.weather)}</span>
            ${activeMission.allies[0] ? `<span class="cs-dossier-env-chip cs-chip-ally">Ally: ${escapeHtml(activeMission.allies[0].name)}</span>` : ""}
            ${activeMission.boss ? `<span class="cs-dossier-env-chip cs-chip-boss">BOSS: ${escapeHtml(activeMission.boss.name)}</span>` : ""}
          </div>

          ${mutatorsHtml ? `<div class="cs-dossier-mutators">${mutatorsHtml}</div>` : ""}

          <div class="cs-dossier-section">
            <div class="cs-dossier-label">Star Objectives (${activeRecord?.stars ?? 0}/3)</div>
            <ul class="cs-dossier-stars">${starsListHtml}</ul>
          </div>

          <div class="cs-dossier-section">
            <div class="cs-dossier-label">Difficulty Tier${
              selectedDiff !== "normal"
                ? ` · Enemies ${diffCfg.enemyHpMult.toFixed(2)}× · Loot ${Math.round(diffCfg.rewardMult * 100)}%`
                : ""
            }</div>
            <div class="cs-dossier-diffs">${diffPillsHtml}</div>
          </div>

          <div class="cs-dossier-section">
            <div class="cs-dossier-label">${isFirstClear ? "First-Clear Rewards" : "Repeatable Farm Rewards"}</div>
            <div class="cs-dossier-rewards">
              <span class="cs-rew-chip">+${estEssence} Essence</span>
              <span class="cs-rew-chip cs-rew-alloy">+${estAlloy} Alloy</span>
              <span class="cs-rew-chip cs-rew-xp">+${estXp} XP</span>
              ${isFirstClear ? `<span class="cs-rew-chip cs-rew-chest">+1 ${escapeHtml(CHEST_META[activeMission.rewards.firstClearChest].label)}</span>` : ""}
              ${isFirstClear && activeMission.rewards.guaranteedRelicId ? `<span class="cs-rew-chip cs-rew-relic">Relic: ${escapeHtml(getRelicDefinition(activeMission.rewards.guaranteedRelicId)?.name ?? "Relic")}</span>` : ""}
              ${isFirstClear && activeMission.rewards.unlockSpecies ? `<span class="cs-rew-chip cs-rew-species">Unlocks ${escapeHtml(SPECIES_CATALOG[activeMission.rewards.unlockSpecies].name)}</span>` : ""}
            </div>
          </div>

          <button
            type="button"
            class="cs-btn cs-btn-primary cs-btn-full cs-dossier-deploy-btn"
            data-wr-deploy="${activeMission.id}"
            ${activeUnlocked ? "" : "disabled"}
          >
            ${activeUnlocked ? `DEPLOY: ${escapeHtml(activeMission.title.toUpperCase())}` : "CLEAR PREVIOUS MISSION TO UNLOCK"}
          </button>

          <button type="button" class="cs-chronicle-toggle" data-wr-toggle-chronicle aria-expanded="${this.chronicleOpen}">
            <span>Act ${activeMission.act} Chronicle &amp; Boss Intel</span>
            <span>${this.chronicleOpen ? "Hide ▲" : "Read ▼"}</span>
          </button>
          ${
            this.chronicleOpen
              ? (() => {
                  const actSpec = CAMPAIGN_ACTS[activeMission.act - 1];
                  const actBossMission = getCampaignMission(`m${activeMission.act}_6`);
                  const actBoss = actBossMission?.boss;
                  const bossDefeated = Boolean(
                    actBossMission && completedMap[actBossMission.id],
                  );
                  const beatsHtml = activeMission.briefing
                    .map((line) => {
                      const c = CAMPAIGN_CHARACTERS[line.speaker];
                      return `<div class="cs-chronicle-beat"><strong>${escapeHtml(c?.name ?? line.speaker)}:</strong> "${escapeHtml(line.text)}"</div>`;
                    })
                    .join("");
                  const epilogueBeatsHtml =
                    activeRecord && activeMission.epilogue
                      ? (() => {
                          const ep = activeMission.epilogue;
                          const c = CAMPAIGN_CHARACTERS[ep.speaker];
                          return `<div class="cs-chronicle-epilogue-tag">UNLOCKED POST-BATTLE EPILOGUE</div><div class="cs-chronicle-beat cs-chronicle-beat-epilogue"><strong>${escapeHtml(c?.name ?? ep.speaker)}:</strong> "${escapeHtml(ep.text)}"</div>`;
                        })()
                      : "";
                  return `
                    <div class="cs-chronicle-drawer" style="--act-accent:${actSpec?.accentColor ?? "#f59e0b"}">
                      ${
                        actBoss
                          ? `<div class="cs-chronicle-boss-box">
                              <strong>ACT ${activeMission.act} BOSS: ${escapeHtml(actBoss.name)} (${bossDefeated ? "DEFEATED" : "ACTIVE THREAT"})</strong>
                              <span>Hull ${actBoss.maxHp} HP · Twin Turrets ${actBoss.turretHp} HP each · Break turrets first to expose core!</span>
                            </div>`
                          : ""
                      }
                      ${beatsHtml}
                      ${epilogueBeatsHtml}
                    </div>
                  `;
                })()
              : ""
          }
        </aside>
      </div>
    `;
  }

  private renderTalentsTab(
    profile: PlayerProfile,
    cmdLevel: ReturnType<typeof computeCommanderLevel>,
    availTalents: number,
  ): string {
    const ranks = profile.talentRanks ?? {};
    const bonuses = computePlayerCombatBonuses({
      selectedSpecies: profile.selectedSpecies,
      speciesXp: profile.speciesXp,
      talentRanks: ranks,
      equippedRelics: profile.equippedRelics,
      forgeLevels: profile.forgeLevels,
    });

    const branchesHtml = (
      ["ballistics", "fortification", "tactics"] as const
    )
      .map((branchId) => {
        const meta = BRANCH_META[branchId];
        const nodes = TALENT_TREE_CATALOG.filter((n) => n.branch === branchId);
        const nodesHtml = nodes
          .map((node) => {
            const curRank = ranks[node.id] ?? 0;
            const check = canInvestTalent(node.id, ranks, availTalents);
            const isMax = curRank >= node.maxRank;
            const prereqMet =
              !node.prerequisite || (ranks[node.prerequisite] ?? 0) >= 1;
            const stateCls = isMax
              ? "cs-tn-maxed"
              : curRank > 0
                ? "cs-tn-active"
                : check.ok
                  ? "cs-tn-unlockable"
                  : prereqMet
                    ? "cs-tn-unaffordable"
                    : "cs-tn-locked";
            return `
              <button
                type="button"
                class="cs-talent-node ${stateCls}"
                data-wr-talent="${node.id}"
                style="--branch-accent:${meta.accent}"
                title="${escapeHtml(node.descriptionPerRank)}"
              >
                <div class="cs-tn-top">
                  <span class="cs-tn-tier">T${node.tier}</span>
                  <strong class="cs-tn-name">${escapeHtml(node.name)}</strong>
                  <span class="cs-tn-rank">${curRank}/${node.maxRank}</span>
                </div>
                <div class="cs-tn-desc">${escapeHtml(node.descriptionPerRank)}</div>
              </button>
            `;
          })
          .join("");
        return `
          <section class="cs-talent-branch" style="--branch-accent:${meta.accent}">
            <header class="cs-tb-head">
              <h3>${escapeHtml(meta.title)}</h3>
              <span>${escapeHtml(meta.sub)}</span>
            </header>
            <div class="cs-tb-nodes">${nodesHtml}</div>
          </section>
        `;
      })
      .join("");

    const speciesMasteryHtml = SPECIES_IDS.map((sp) => {
      const m = computeSpeciesMastery(sp, profile.speciesXp?.[sp] ?? 0);
      const unlocked = profile.unlockedSpecies.includes(sp);
      const pct = Math.round(m.progress * 100);
      const isSelected = sp === profile.selectedSpecies;
      const perksList = (SPECIES_MASTERY_PERKS[sp] ?? [])
        .map((pk) => {
          const earned = m.level >= pk.unlockLevel;
          return `<span class="cs-perk-chip ${earned ? "cs-perk-on" : ""}" title="${escapeHtml(pk.description)}">Lv.${pk.unlockLevel} ${escapeHtml(pk.name)}</span>`;
        })
        .join("");
      return `
        <button
          type="button"
          class="cs-mastery-card cs-mastery-card-btn ${isSelected ? "cs-selected" : ""} ${unlocked ? "" : "cs-locked"}"
          data-wr-select-species="${sp}"
          ${unlocked ? "" : "disabled"}
          title="${unlocked ? `Switch Active Commander to ${escapeHtml(SPECIES_CATALOG[sp].name)}` : "Unlock via Story Campaign or Shop"}"
        >
          <img src="${this.cb.getSpeciesPortraitUrl(sp)}" alt="${escapeHtml(SPECIES_CATALOG[sp].name)}" />
          <div class="cs-mastery-info">
            <div class="cs-mastery-top">
              <strong>${escapeHtml(SPECIES_CATALOG[sp].name)}${isSelected ? " · ACTIVE" : ""}</strong>
              <span>Lv.${m.level}/10</span>
            </div>
            <div class="cs-mastery-bar"><span style="width:${pct}%"></span></div>
            <div class="cs-mastery-perks">${perksList}</div>
          </div>
        </button>
      `;
    }).join("");

    const activeSpeciesMastery = computeSpeciesMastery(
      profile.selectedSpecies,
      profile.speciesXp?.[profile.selectedSpecies] ?? 0,
    );
    const activeSpeciesPct = Math.round(activeSpeciesMastery.progress * 100);
    const activeSpeciesPerks = SPECIES_MASTERY_PERKS[profile.selectedSpecies] ?? [];
    const activeSpeciesPerksTotal = activeSpeciesPerks.length;
    const activeSpeciesPerksUnlocked = activeSpeciesPerks.filter(
      (pk) => activeSpeciesMastery.level >= pk.unlockLevel,
    ).length;
    const nextSpeciesPerk = activeSpeciesPerks.find(
      (pk) => activeSpeciesMastery.level < pk.unlockLevel,
    );
    const nextSpeciesPerkText = nextSpeciesPerk
      ? `Next Lv.${nextSpeciesPerk.unlockLevel}: ${nextSpeciesPerk.name} (${nextSpeciesPerk.description})`
      : "All 3 Species Mastery Perks Unlocked!";

    const nextLv = Math.min(50, cmdLevel.level + 1);
    const nextChestTier = cmdLevel.level < 50 ? getLevelUpMilestoneChest(nextLv) : null;
    const nextLvRewardText = nextChestTier
      ? `Next Lv.${nextLv}: +1 Talent Pt & +1 ${CHEST_META[nextChestTier].label}`
      : "Max Commander Rank Achieved!";

    return `
      <div class="cs-talents-wrap">
        <div class="cs-talents-topbar">
          <div class="cs-tp-summary">
            <span class="cs-tp-badge">Available Talent Points: <strong>${availTalents}</strong></span>
            <span class="cs-tp-stat">Lv.${cmdLevel.level} (${cmdLevel.xp}/${cmdLevel.nextLevelXp} XP) · ${escapeHtml(nextLvRewardText)}</span>
            <span class="cs-tp-stat">DMG +${Math.round(bonuses.damageBonusPct * 100)}% · HP +${bonuses.bonusMaxHp} · Wind ${Math.round(bonuses.windResistPct * 100) > 0 ? `-${Math.round(bonuses.windResistPct * 100)}%` : "0%"} · Coins +${bonuses.bonusStartingCoins}</span>
          </div>
          <div class="cs-talents-topbar-right">
            <div class="cs-active-hero-mastery">
              <img src="${this.cb.getSpeciesPortraitUrl(profile.selectedSpecies)}" alt="${escapeHtml(SPECIES_CATALOG[profile.selectedSpecies].name)}" />
              <div>
                <strong>${escapeHtml(SPECIES_CATALOG[profile.selectedSpecies].name)} · Mastery Lv.${activeSpeciesMastery.level}/10 · Perks ${activeSpeciesPerksUnlocked}/${activeSpeciesPerksTotal}</strong>
                <div class="cs-mastery-bar"><span style="width:${activeSpeciesPct}%"></span></div>
                <span class="cs-active-perk-next">${escapeHtml(nextSpeciesPerkText)}</span>
              </div>
            </div>
            <button type="button" class="cs-btn cs-btn-secondary cs-wr-respec-btn" data-wr-respec>Free Respec</button>
          </div>
        </div>

        <div class="cs-talent-grid">${branchesHtml}</div>

        <div class="cs-mastery-strip-section">
          <div class="cs-dossier-label">Species Mastery Progression (Play any species to level 1–10)</div>
          <div class="cs-mastery-grid">${speciesMasteryHtml}</div>
        </div>
      </div>
    `;
  }

  private renderForgeTab(profile: PlayerProfile): string {
    const forgeLevels = profile.forgeLevels ?? {};
    const alloy = profile.alloy ?? 0;

    const cardsHtml = STANDARD_GADGET_IDS.map((gid) => {
      const def = GADGET_CATALOG[gid];
      const tier = forgeLevels[gid] ?? 1;
      const curBonus = getForgeBonusForTier(tier);
      const nextCost = getNextForgeUpgradeCost(tier);
      const canAfford =
        nextCost !== null &&
        profile.essence >= nextCost.essenceCost &&
        alloy >= nextCost.alloyCost;
      const tierClass =
        tier >= 5
          ? "cs-rar-legendary"
          : tier === 4
            ? "cs-rar-epic"
            : tier === 3
              ? "cs-rar-rare"
              : tier === 2
                ? "cs-rar-uncommon"
                : "cs-rar-common";

      const isHealGadget = gid === "mend_brew";
      const isGrappleGadget = gid === "vine_grapple";
      const hasCarve = def.carveRadius > 0;
      const gainsExtraCharges = def.startingCharges !== null && gid !== "mend_brew";
      const deltaHtml = nextCost
        ? (() => {
            const parts: string[] = [];
            if (isHealGadget) {
              parts.push(
                `<span class="cs-delta-up">HEAL +${Math.round((nextCost.damageBonusPct - curBonus.damageBonusPct) * 100)}% ▲</span>`,
              );
            } else if (isGrappleGadget) {
              parts.push(
                `<span class="cs-delta-up">REACH +${Math.round((nextCost.carveBonusPct - curBonus.carveBonusPct) * 100)}% ▲</span>`,
              );
            } else {
              parts.push(
                `<span class="cs-delta-up">DMG +${Math.round((nextCost.damageBonusPct - curBonus.damageBonusPct) * 100)}% ▲</span>`,
              );
              if (hasCarve) {
                parts.push(
                  `<span class="cs-delta-up">CARVE +${Math.round((nextCost.carveBonusPct - curBonus.carveBonusPct) * 100)}% ▲</span>`,
                );
              }
            }
            if (gainsExtraCharges && nextCost.extraCharges > curBonus.extraCharges) {
              parts.push(
                `<span class="cs-delta-up">CHARGES +${nextCost.extraCharges - curBonus.extraCharges} ▲</span>`,
              );
            }
            return `<div class="cs-forge-deltas">${parts.join("")}</div>`;
          })()
        : `<div class="cs-forge-deltas"><span class="cs-delta-max">MASTERWORK MAXED (Mk.V)</span></div>`;

      const pipsHtml = Array.from({ length: MAX_FORGE_TIER }, (_, idx) => {
        const lit = idx + 1 <= tier;
        return `<span class="cs-forge-pip ${lit ? "cs-pip-lit" : ""}" aria-hidden="true"></span>`;
      }).join("");
      const isJustForged = this.lastForgedGadgetId === gid;
      const flashCls = isJustForged ? "cs-forge-flash" : "";
      const readyCls = canAfford ? "cs-forge-ready" : "";
      const sparksHtml = isJustForged
        ? `<div class="cs-forge-sparks" aria-hidden="true">${Array.from({ length: 12 }, (_, idx) => {
            const deg = idx * 30 + (idx % 2) * 9;
            const dist = 34 + (idx % 3) * 14;
            return `<span class="cs-forge-spark" style="--spark-deg:${deg}deg;--spark-dist:${dist}px;--spark-delay:${(idx % 4) * 28}ms"></span>`;
          }).join("")}</div>`
        : "";

      const runeLabel =
        tier >= 5
          ? "3D RUNE: MYTHIC GOLD"
          : tier === 4
            ? "3D RUNE: AMETHYST"
            : tier === 3
              ? "3D RUNE: SAPPHIRE"
              : tier === 2
                ? "3D RUNE: EMERALD"
                : null;
      return `
        <article class="cs-forge-card ${tierClass} ${flashCls} ${readyCls}">
          ${sparksHtml}
          <div class="cs-forge-head">
            <span class="cs-forge-icon">${getGadgetSvgIcon(gid, 30)}</span>
            <div class="cs-forge-head-meta">
              <div class="cs-forge-tier-row">
                <div class="cs-forge-tier-pill">${escapeHtml(curBonus.label)} (${tier}/${MAX_FORGE_TIER})</div>
                ${runeLabel ? `<span class="cs-forge-rune-chip cs-rune-mk${Math.min(5, tier)}">${runeLabel}</span>` : ""}
                ${canAfford ? `<span class="cs-forge-ready-tag">READY</span>` : ""}
              </div>
              <h3 class="cs-forge-name">${escapeHtml(def.name)}</h3>
              <div class="cs-forge-pips">${pipsHtml}</div>
            </div>
          </div>
          <div class="cs-forge-current">
            ${
              isHealGadget
                ? `Current PvE Bonus: <strong>+${Math.round(curBonus.damageBonusPct * 100)}% Heal</strong> (${Math.round((def.healAmount ?? 45) * (1 + curBonus.damageBonusPct))} HP)`
                : isGrappleGadget
                  ? `Current PvE Bonus: <strong>+${Math.round(curBonus.carveBonusPct * 100)}% Reach</strong>${gainsExtraCharges && curBonus.extraCharges > 0 ? ` · <strong>+${curBonus.extraCharges} Chg</strong>` : ""}`
                  : `Current PvE Bonus: <strong>+${Math.round(curBonus.damageBonusPct * 100)}% DMG</strong>${hasCarve ? ` · <strong>+${Math.round(curBonus.carveBonusPct * 100)}% Carve</strong>` : ""}${gainsExtraCharges && curBonus.extraCharges > 0 ? ` · <strong>+${curBonus.extraCharges} Chg</strong>` : ""}`
            }
          </div>
          ${deltaHtml}
          <div class="cs-forge-foot">
            ${
              nextCost
                ? `<button type="button" class="cs-btn ${canAfford ? "cs-btn-primary" : "cs-btn-secondary"} cs-btn-full" data-wr-forge="${gid}">
                    Forge Mk.${nextCost.targetTier} · ${nextCost.essenceCost} Ess + ${nextCost.alloyCost} Alloy
                  </button>`
                : `<button type="button" class="cs-btn cs-btn-secondary cs-btn-full" disabled>Masterwork Complete</button>`
            }
          </div>
        </article>
      `;
    }).join("");

      let totalForgeMarks = 0;
      let readyForgeCount = 0;
      for (const gid of STANDARD_GADGET_IDS) {
        const t = forgeLevels[gid] ?? 1;
        totalForgeMarks += t;
        const nc = getNextForgeUpgradeCost(t);
        if (nc && profile.essence >= nc.essenceCost && alloy >= nc.alloyCost) {
          readyForgeCount += 1;
        }
      }
      const maxForgeMarks = STANDARD_GADGET_IDS.length * MAX_FORGE_TIER;
      const forgePct = Math.round((totalForgeMarks / maxForgeMarks) * 100);
      this.lastForgedGadgetId = null;
      return `
      <div class="cs-forge-wrap">
        <div class="cs-forge-intro cs-forge-intro-bar">
          <div>
            <strong>Pip's Siege Forge</strong>${readyForgeCount > 0 ? ` <span class="cs-forge-ready-count">${readyForgeCount} Ready to Temper</span>` : ""} — Temper your 9 standard weapons from Mk.I to Mk.V Masterwork using Siege Essence and Forge Alloy. Forge upgrades amplify Campaign, Gauntlet &amp; Solo Skirmish while keeping Online PvP fair.
          </div>
          <div class="cs-forge-mastery-box">
            <span>Arsenal Mastery</span>
            <strong>${totalForgeMarks} / ${maxForgeMarks} Mk</strong>
            <div class="cs-mastery-bar"><span style="width:${forgePct}%"></span></div>
          </div>
        </div>
        <div class="cs-forge-grid">${cardsHtml}</div>
      </div>
    `;
  }

  private renderRelicsTab(profile: PlayerProfile): string {
    const chests = profile.chests ?? { bronze: 0, silver: 0, gold: 0, mythic: 0 };
    const ownedRelics = new Set(profile.unlockedRelics ?? []);
    const equippedRelics = profile.equippedRelics ?? [];
    const pity = profile.pityState ?? { epicMisses: 0, legendaryMisses: 0 };

    const chestCardsHtml = (
      ["bronze", "silver", "gold", "mythic"] as const
    )
      .map((tier) => {
        const count = chests[tier] ?? 0;
        const meta = CHEST_META[tier];
        return `
          <div class="cs-chest-card ${count > 0 ? "cs-chest-ready" : ""}" style="--chest-accent:${meta.color}">
            <div class="cs-chest-top">
              <strong class="cs-chest-name">${escapeHtml(meta.label)}</strong>
              <span class="cs-chest-count">×${count}</span>
            </div>
            <div class="cs-chest-sub">${escapeHtml(meta.sub)}</div>
            <button type="button" class="cs-btn ${count > 0 ? "cs-btn-primary" : "cs-btn-secondary"} cs-btn-full" data-wr-open-chest="${tier}" ${count > 0 ? "" : "disabled"}>
              ${count > 0 ? "OPEN WAR CHEST" : "Earn in Campaign / Bounties"}
            </button>
          </div>
        `;
      })
      .join("");

    const equippedSlotsHtml = Array.from({ length: MAX_EQUIPPED_RELICS }, (_, idx) => {
      const rid = equippedRelics[idx];
      const def = rid ? getRelicDefinition(rid) : null;
      const setMeta = def ? RELIC_SET_META[getRelicSetId(def)] : null;
      return def && setMeta
        ? `<button type="button" class="cs-relic-slot cs-slot-filled cs-rar-${def.rarity}" data-wr-relic="${def.id}" title="Click to unequip ${escapeHtml(def.name)}">
            <span class="cs-slot-title-row"><strong>${escapeHtml(def.name)}</strong><span class="cs-set-tag" style="--set-color:${setMeta.color}">${escapeHtml(setMeta.label)}</span></span>
            <span>${escapeHtml(def.rarity.toUpperCase())} · Click to unequip</span>
          </button>`
        : `<div class="cs-relic-slot cs-slot-empty">Empty Relic Slot ${idx + 1}</div>`;
    }).join("");

    const activeBonuses = computePlayerCombatBonuses({
      selectedSpecies: profile.selectedSpecies,
      speciesXp: profile.speciesXp,
      talentRanks: profile.talentRanks,
      equippedRelics: profile.equippedRelics,
      forgeLevels: profile.forgeLevels,
    });

    const rarityRank: Readonly<Record<RelicRarity, number>> = {
      legendary: 4,
      epic: 3,
      rare: 2,
      common: 1,
    };
    const filteredRelics = RELIC_CATALOG.filter((rel) => {
      if (this.relicFilter === "all") return true;
      if (this.relicFilter === "owned") return ownedRelics.has(rel.id);
      return rel.rarity === this.relicFilter;
    }).sort((a, b) => {
      const aEq = equippedRelics.includes(a.id) ? 2 : ownedRelics.has(a.id) ? 1 : 0;
      const bEq = equippedRelics.includes(b.id) ? 2 : ownedRelics.has(b.id) ? 1 : 0;
      if (bEq !== aEq) return bEq - aEq;
      return (rarityRank[b.rarity] ?? 0) - (rarityRank[a.rarity] ?? 0);
    });

    const filterButtonsHtml = (
      [
        ["all", `All (${RELIC_CATALOG.length})`],
        ["owned", `Owned (${ownedRelics.size})`],
        ["legendary", "Legendary"],
        ["epic", "Epic"],
        ["rare", "Rare"],
        ["common", "Common"],
      ] as const
    )
      .map(
        ([key, label]) =>
          `<button type="button" class="cs-wr-act-pill ${this.relicFilter === key ? "cs-active" : ""}" data-wr-relic-filter="${key}">${escapeHtml(label)}</button>`,
      )
      .join("");

    const activeSynergies = resolveActiveRelicSynergies(equippedRelics);
    const synergyStripHtml =
      activeSynergies.length > 0
        ? `<div class="cs-synergy-strip" aria-label="Active Relic Set Synergies">${activeSynergies
            .map(
              (syn) =>
                `<span class="cs-synergy-pill" style="--syn-color:${syn.color}"><strong>${escapeHtml(syn.name)}</strong> · ${escapeHtml(syn.summary)}</span>`,
            )
            .join("")}</div>`
        : `<div class="cs-synergy-hint">Set Resonance: Equip 2 Relics of the same Guild Set (Vanguard / Citadel / Fortune) or 1 of each for Tri-Guild Harmony!</div>`;

    const relicGridHtml = filteredRelics.map((rel) => {
      const owned = ownedRelics.has(rel.id);
      const equipped = equippedRelics.includes(rel.id);
      const setMeta = RELIC_SET_META[getRelicSetId(rel)];
      const completesSynergy =
        owned &&
        !equipped &&
        equippedRelics.length < MAX_EQUIPPED_RELICS &&
        resolveActiveRelicSynergies([...equippedRelics, rel.id]).length >
          activeSynergies.length;
      return `
        <button
          type="button"
          class="cs-relic-card cs-rar-${rel.rarity} ${owned ? "" : "cs-relic-locked"} ${equipped ? "cs-relic-equipped" : ""} ${completesSynergy ? "cs-relic-synergy-ready" : ""}"
          data-wr-relic="${rel.id}"
          ${owned ? "" : "disabled"}
        >
          <div class="cs-relic-top">
            <span class="cs-relic-rar">${escapeHtml(rel.rarity.toUpperCase())}</span>
            <span class="cs-set-tag" style="--set-color:${setMeta.color}">${escapeHtml(setMeta.label)}</span>
            ${
              equipped
                ? `<span class="cs-relic-eq-pill">EQUIPPED</span>`
                : completesSynergy
                  ? `<span class="cs-relic-eq-pill cs-synergy-add">+SET BONUS</span>`
                  : owned
                    ? `<span class="cs-relic-eq-pill cs-owned">OWNED</span>`
                    : `<span class="cs-relic-eq-pill cs-locked-tag">LOCKED</span>`
            }
          </div>
          <strong class="cs-relic-name">${escapeHtml(rel.name)}</strong>
          <div class="cs-relic-summary">${escapeHtml(rel.summary)}</div>
          <div class="cs-relic-lore">${escapeHtml(rel.lore)}</div>
        </button>
      `;
    }).join("");

    const epicProg = Math.min(5, Math.max(0, pity.epicMisses));
    const legProg = Math.min(10, Math.max(0, pity.legendaryMisses));
    return `
      <div class="cs-vault-wrap">
        <section class="cs-vault-section">
          <div class="cs-vault-head">
            <h3>War Chest Altar</h3>
            <div class="cs-pity-meters" aria-label="War Chest Pity Guarantees">
              <div class="cs-pity-gauge cs-pity-epic" title="Guaranteed Epic Relic at 5/5">
                <div class="cs-pity-gauge-top"><span>Epic Pity</span><strong>${epicProg}/5</strong></div>
                <div class="cs-pity-bar"><span style="width:${Math.round((epicProg / 5) * 100)}%"></span></div>
              </div>
              <div class="cs-pity-gauge cs-pity-leg" title="Guaranteed Legendary Relic at 10/10">
                <div class="cs-pity-gauge-top"><span>Legendary Pity</span><strong>${legProg}/10</strong></div>
                <div class="cs-pity-bar"><span style="width:${Math.round((legProg / 10) * 100)}%"></span></div>
              </div>
            </div>
          </div>
          <div class="cs-chest-grid">${chestCardsHtml}</div>
        </section>

        <section class="cs-vault-section">
          <div class="cs-vault-head">
            <h3>Active Relic Loadout (${equippedRelics.length}/${MAX_EQUIPPED_RELICS}) · Discovered ${ownedRelics.size}/${RELIC_CATALOG.length}</h3>
            <div class="cs-vault-filters">
              ${
                this.cb.onAutoEquipRelics && ownedRelics.size > 0
                  ? `<button type="button" class="cs-wr-quick-trial-btn" data-wr-auto-relics title="Automatically equip your highest-rarity owned Relics prioritizing Guild Set Synergies!">Auto-Equip Best</button>`
                  : ""
              }
              ${filterButtonsHtml}
            </div>
          </div>
          <div class="cs-build-summary-strip" aria-label="Combined PvE Combat Power">
            <span>DMG <strong>+${Math.round(activeBonuses.damageBonusPct * 100)}%</strong></span>
            <span>Max HP <strong>+${activeBonuses.bonusMaxHp}</strong></span>
            <span>Armor <strong>${Math.round(activeBonuses.firstHitArmorPct * 100)}%</strong></span>
            <span>Wind <strong>${Math.round(activeBonuses.windResistPct * 100) > 0 ? `-${Math.round(activeBonuses.windResistPct * 100)}%` : "0%"}</strong></span>
            <span>Coins <strong>+${activeBonuses.bonusStartingCoins}</strong></span>
            <span>Loot <strong>+${Math.round(activeBonuses.rewardGoldBonusPct * 100)}%</strong></span>
            ${activeBonuses.braceHealHp > 0 ? `<span>Brace <strong>+${activeBonuses.braceHealHp} HP</strong></span>` : ""}
            ${activeBonuses.overdriveEarlyCycles > 0 ? `<span>Overdrive <strong>-${activeBonuses.overdriveEarlyCycles}C</strong></span>` : ""}
          </div>
          ${synergyStripHtml}
          <div class="cs-equipped-slots">${equippedSlotsHtml}</div>
          <div class="cs-relic-grid">${relicGridHtml}</div>
        </section>
      </div>
    `;
  }

  private renderBountiesTab(profile: PlayerProfile, totalStars: number): string {
    const bounties = profile.bounties ?? [];
    const claimedMilestones = new Set(profile.campaign?.claimedStarMilestones ?? []);

    const milestoneCardsHtml = CAMPAIGN_STAR_MILESTONES.map((ms) => {
      const claimed = claimedMilestones.has(ms.starsRequired);
      const ready = !claimed && totalStars >= ms.starsRequired;
      const pct = Math.min(100, Math.round((totalStars / ms.starsRequired) * 100));
      return `
        <article class="cs-ms-card ${ready ? "cs-ms-ready" : ""} ${claimed ? "cs-ms-claimed" : ""}">
          <div class="cs-ms-head">
            <span class="cs-ms-stars">${renderStarsSvg(1, 1, 13)} ${ms.starsRequired} Stars</span>
            <strong>${escapeHtml(ms.title)}</strong>
          </div>
          <div class="cs-bounty-bar"><span style="width:${pct}%"></span></div>
          <div class="cs-dossier-rewards">
            <span class="cs-rew-chip">+${ms.rewardEssence} Ess</span>
            <span class="cs-rew-chip cs-rew-alloy">+${ms.rewardAlloy} Alloy</span>
            <span class="cs-rew-chip cs-rew-chest">+1 ${escapeHtml(CHEST_META[ms.rewardChest].label)}</span>
          </div>
          <button
            type="button"
            class="cs-btn ${ready ? "cs-btn-primary" : "cs-btn-secondary"} cs-btn-full"
            data-wr-claim-milestone="${ms.starsRequired}"
            ${ready ? "" : "disabled"}
          >
            ${claimed ? "CLAIMED" : ready ? "CLAIM MILESTONE" : `${totalStars}/${ms.starsRequired} STARS`}
          </button>
        </article>
      `;
    }).join("");

    const cardsHtml = bounties
      .map((b) => {
        const def = getBountyDefinition(b.id);
        if (!def) return "";
        const pct = Math.min(100, Math.round((b.progress / Math.max(1, def.target)) * 100));
        const ready = !b.claimed && b.progress >= def.target;
        return `
          <article class="cs-bounty-card ${ready ? "cs-bounty-ready" : ""} ${b.claimed ? "cs-bounty-claimed" : ""}">
            <div class="cs-bounty-top">
              <div>
                <h3>${escapeHtml(def.title)}</h3>
                <p>${escapeHtml(def.description)}</p>
              </div>
              <span class="cs-bounty-count">${b.progress} / ${def.target}</span>
            </div>
            <div class="cs-bounty-bar"><span style="width:${pct}%"></span></div>
            <div class="cs-bounty-foot">
              <div class="cs-dossier-rewards">
                <span class="cs-rew-chip">+${def.rewardEssence} Essence</span>
                <span class="cs-rew-chip cs-rew-alloy">+${def.rewardAlloy} Alloy</span>
                <span class="cs-rew-chip cs-rew-xp">+${def.rewardXp} XP</span>
                ${def.rewardChest ? `<span class="cs-rew-chip cs-rew-chest">+1 ${escapeHtml(CHEST_META[def.rewardChest].label)}</span>` : ""}
              </div>
              <button
                type="button"
                class="cs-btn ${ready ? "cs-btn-primary" : "cs-btn-secondary"}"
                data-wr-claim-bounty="${def.id}"
                ${ready ? "" : "disabled"}
              >
                ${b.claimed ? "CLAIMED" : ready ? "CLAIM REWARD" : "IN PROGRESS"}
              </button>
            </div>
          </article>
        `;
      })
      .join("");

    const stats = profile.careerStats;
    const bestStylePts = stats?.bestStylePoints ?? 0;
    const bestStyleGrade = resolveStyleGrade(bestStylePts);
    const bestStreak = stats?.bestComboStreak ?? 0;
    const goldenCaches = stats?.goldenCachesSalvaged ?? 0;
    const winStreak = stats?.bestWinStreak ?? 0;

    const todayUtc = new Date().toISOString().slice(0, 10);
    const dailyInfo = profile.dailySupply ?? { lastClaimDate: "", streakDay: 0 };
    const dailyReady = dailyInfo.lastClaimDate !== todayUtc;
    const activeDay = dailyReady
      ? (dailyInfo.streakDay % 7) + 1
      : Math.max(1, dailyInfo.streakDay);
    const dailyTrackHtml = DAILY_SUPPLY_SCHEDULE.map((d) => {
      const done = dailyReady ? d.day < activeDay : d.day <= activeDay;
      const isCurrent = d.day === activeDay && dailyReady;
      return `
        <div class="cs-daily-day ${done ? "cs-day-done" : ""} ${isCurrent ? "cs-day-ready" : ""}">
          <span class="cs-daily-kicker">${escapeHtml(d.label)}</span>
          <strong>${d.chest ? `+1 ${escapeHtml(d.chest.toUpperCase())}` : `+${d.essence} Ess`}</strong>
          <span>+${d.alloy} Alloy</span>
        </div>
      `;
    }).join("");

    const readyBountyCount = bounties.filter((b) => {
      const def = getBountyDefinition(b.id);
      return def !== null && !b.claimed && b.progress >= def.target;
    }).length;
    const readyMilestoneCount = CAMPAIGN_STAR_MILESTONES.filter(
      (ms) => totalStars >= ms.starsRequired && !claimedMilestones.has(ms.starsRequired),
    ).length;
    const totalReadyRewards =
      readyBountyCount + readyMilestoneCount + (dailyReady ? 1 : 0);
    const claimAllBannerHtml =
      this.cb.onClaimAllRewards && totalReadyRewards >= 2
        ? `
          <div class="cs-claim-all-banner">
            <div>
              <strong>${totalReadyRewards} Commander Rewards Ready to Collect!</strong>
              <span>Claim Daily Supply, Completed Bounties &amp; Star Milestones in one burst.</span>
            </div>
            <button type="button" class="cs-btn cs-btn-primary" data-wr-claim-all>CLAIM ALL (${totalReadyRewards})</button>
          </div>
        `
        : "";

    return `
      <div class="cs-bounties-wrap">
        ${claimAllBannerHtml}
        <div class="cs-honor-banner" aria-label="Commander Career Records">
          <div class="cs-honor-stat">
            <span>Best Style Score</span>
            <strong>${bestStylePts > 0 ? `${bestStylePts} (${escapeHtml(bestStyleGrade.id)})` : "Unranked"}</strong>
          </div>
          <div class="cs-honor-stat">
            <span>Best Hit Streak</span>
            <strong>${bestStreak}×</strong>
          </div>
          <div class="cs-honor-stat">
            <span>Golden Caches</span>
            <strong>${goldenCaches}</strong>
          </div>
          <div class="cs-honor-stat">
            <span>Best Win Streak</span>
            <strong>${winStreak}</strong>
          </div>
        </div>
        ${(() => {
          const clearedMissionCnt = Object.keys(
            profile.campaign?.completedMissions ?? {},
          ).length;
          const campPct = Math.round(
            (clearedMissionCnt / Math.max(1, CAMPAIGN_MISSIONS.length)) * 100,
          );
          const unlockedSpCnt = new Set(profile.unlockedSpecies ?? []).size;
          const unlockedRelicCnt = new Set(profile.unlockedRelics ?? []).size;
          const totalForgeMk = STANDARD_GADGET_IDS.reduce(
            (sum, gid) => sum + Math.max(1, Math.min(MAX_FORGE_TIER, profile.forgeLevels?.[gid] ?? 1)),
            0,
          );
          const maxForgeMk = STANDARD_GADGET_IDS.length * MAX_FORGE_TIER;
          return `
            <div class="cs-completion-strip" aria-label="Grand Commander Mastery Completion">
              <div class="cs-comp-pill"><span>Campaign</span><strong>${clearedMissionCnt}/${CAMPAIGN_MISSIONS.length} (${campPct}%)</strong></div>
              <div class="cs-comp-pill"><span>Species Roster</span><strong>${unlockedSpCnt}/${SPECIES_IDS.length}</strong></div>
              <div class="cs-comp-pill"><span>Relic Vault</span><strong>${unlockedRelicCnt}/${RELIC_CATALOG.length}</strong></div>
              <div class="cs-comp-pill"><span>Siege Forge</span><strong>${totalForgeMk}/${maxForgeMk} Mk</strong></div>
            </div>
          `;
        })()}
        <section class="cs-daily-supply-box" aria-label="7-Day Quartermaster Supply Drop">
          <div class="cs-daily-head">
            <div>
              <strong>Quartermaster 7-Day Supply Drop</strong>
              <span>Free daily commander rations escalating to a Day-7 Mythic War Chest!</span>
            </div>
            <button type="button" class="cs-btn ${dailyReady ? "cs-btn-primary" : "cs-btn-secondary"}" data-wr-claim-daily ${dailyReady ? "" : "disabled"}>
              ${dailyReady ? `CLAIM DAY ${activeDay} DROP` : `DAY ${activeDay} CLAIMED`}
            </button>
          </div>
          <div class="cs-daily-grid">${dailyTrackHtml}</div>
        </section>
        <div class="cs-bounty-sec-head">
          <h3 class="cs-wr-sec-title">Rolling Tactical Bounties</h3>
          ${
            this.cb.onRerollBounties &&
            bounties.some((b) => !b.claimed && b.progress <= 0)
              ? `<button type="button" class="cs-wr-quick-trial-btn" data-wr-reroll-bounties title="Swap unclaimed 0-progress bounties for fresh contracts from the 11-bounty pool!">Refresh Open Bounties</button>`
              : ""
          }
        </div>
        <div class="cs-bounty-list">${cardsHtml}</div>
        <h3 class="cs-wr-sec-title">72-Star Campaign Milestone Track (${totalStars}/72 Stars)</h3>
        <div class="cs-milestone-grid">${milestoneCardsHtml}</div>
        ${
          this.cb.onExportProfileCode
            ? `
          <section class="cs-save-vault-box" aria-label="Commander Save Backup and Restore">
            <div class="cs-save-vault-head">
              <strong>Commander Save Vault (Cross-Device Signed Backup)</strong>
              <span>Export or restore your full Campaign, Talents, Forge Marks &amp; Relic Vault</span>
            </div>
            <div class="cs-save-vault-row">
              <button type="button" class="cs-btn cs-btn-secondary" data-wr-export-save>Copy Backup Code</button>
              <input
                type="text"
                class="cs-save-code-input"
                data-wr-save-input
                placeholder="Paste CS1.* backup code here..."
                value="${escapeHtml(this.exportedCode ?? "")}"
                aria-label="Signed Commander Save Transfer Code"
              />
              <button type="button" class="cs-btn cs-btn-secondary" data-wr-import-save>Restore Save</button>
            </div>
          </section>
        `
            : ""
        }
      </div>
    `;
  }

  private renderChestRevealOverlay(
    roll: WarChestRollResult,
    profile: PlayerProfile,
  ): string {
    const meta = CHEST_META[roll.tier];
    const chests = profile.chests;
    const sameTierLeft = chests?.[roll.tier] ?? 0;
    const tierOrder: readonly WarChestTier[] = ["mythic", "gold", "silver", "bronze"];
    const nextTier: WarChestTier | null =
      sameTierLeft > 0
        ? roll.tier
        : (tierOrder.find((t) => (chests?.[t] ?? 0) > 0) ?? null);
    const nextCount = nextTier ? (chests?.[nextTier] ?? 0) : 0;
    const nextMeta = nextTier ? CHEST_META[nextTier] : null;
    const openNextBtnHtml =
      nextTier && nextMeta && nextCount > 0
        ? `<button type="button" class="cs-btn cs-btn-secondary cs-reveal-next-btn" data-wr-open-chest="${nextTier}">OPEN NEXT ${escapeHtml(nextMeta.label.toUpperCase())} (${nextCount} LEFT)</button>`
        : "";

    const renderRevealEmblem = (
      card: WarChestRollResult["cards"][number],
    ): string => {
      if (card.kind === "essence") {
        return `<span class="cs-reveal-emblem cs-emblem-essence" aria-hidden="true">${getUiIcon("essence", 26)}</span>`;
      }
      if (card.kind === "alloy" || card.kind === "duplicate_alloy") {
        return `<span class="cs-reveal-emblem cs-emblem-alloy" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26"><polygon points="3,18 7,7 17,7 21,18" fill="#f59e0b" stroke="#78350f" stroke-width="1.5"/><line x1="7.5" y1="12.5" x2="16.5" y2="12.5" stroke="#fef3c7" stroke-width="1.5"/></svg></span>`;
      }
      const relicDef = card.relicId ? getRelicDefinition(card.relicId) : null;
      const setColor = relicDef
        ? RELIC_SET_META[getRelicSetId(relicDef)].color
        : "#f5c469";
      return `<span class="cs-reveal-emblem cs-emblem-relic" style="--emblem-color:${setColor}" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26"><polygon points="12,2.4 20,7.2 20,16.8 12,21.6 4,16.8 4,7.2" fill="rgba(15,23,42,0.8)" stroke="${setColor}" stroke-width="1.8"/><polygon points="12,6.2 15.8,12 12,17.8 8.2,12" fill="${setColor}"/></svg></span>`;
    };

    const cardsHtml = roll.cards
      .map(
        (card, idx) => `
        <div class="cs-reveal-card cs-rar-${card.rarity}" style="--card-delay:${idx * 130}ms">
          <div class="cs-reveal-rarity">${escapeHtml(card.rarity.toUpperCase())}</div>
          ${renderRevealEmblem(card)}
          <div class="cs-reveal-title">${escapeHtml(card.title)}</div>
          <div class="cs-reveal-sub">${escapeHtml(card.subtitle)}</div>
        </div>
      `,
      )
      .join("");

    return `
      <div class="cs-chest-reveal-overlay" data-ref="chest-reveal-overlay" data-stage="${this.chestRevealStage}">
        <div class="cs-chest-reveal-box" style="--chest-accent:${meta.color}">
          <div class="cs-reveal-kicker">WAR CHEST UNSEALED</div>
          <h3 class="cs-reveal-heading">${escapeHtml(meta.label)} Spoils!</h3>
          <div class="cs-reveal-cards">${cardsHtml}</div>
          <div class="cs-reveal-actions">
            <button type="button" class="cs-btn cs-btn-primary" data-wr-dismiss-chest>COLLECT SPOILS</button>
            ${openNextBtnHtml}
          </div>
          <div class="cs-reveal-keyhint">Enter / Space to Collect · Esc to Close</div>
        </div>
      </div>
    `;
  }
}
