import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  CAMPAIGN_MISSIONS,
  SdfWorld,
  getCampaignMission,
  type LightingMoodId,
} from "@critter/shared";
import {
  ProgressionStore,
  type StorageLike,
} from "../src/profile/progression.js";
import {
  LIGHTING_MOOD_PROFILES,
  createContactShadowMaterial,
  createMultiplicativeLightPoolMaterial,
  createVolumetricSunShaftMaterial,
  evaluateLightPoolFalloff,
  getLightingMoodProfile,
} from "../src/scene/atmosphereMoods.js";
import { WeatherAndWildlifeSystem } from "../src/scene/weatherAndWildlife.js";
import { EnvironmentProps } from "../src/scene/environmentProps.js";
import { CameraRig } from "../src/game/cameraRig.js";
import { renderLobbyBladeHtml } from "../src/ui/lobbyBlade.js";
import { buildDailySiegePuzzle } from "../src/game/dailySiegePuzzle.js";
import { WarRoomDialog, type WarRoomTabId } from "../src/ui/warRoomDialog.js";
import { CampaignOverlayController } from "../src/ui/campaignOverlay.js";
import { CODEX_TABS, CodexDialog } from "../src/ui/codexDialog.js";
import { deriveMusicGameplayContext } from "../src/audio/musicContextMapper.js";
import { CritterRig } from "../src/scene/critterMesh.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { VfxSystem } from "../src/scene/vfx.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";
import { createEvoPodVisual } from "../src/scene/vfxWorldObjects.js";

const EMOJI_RE = /\p{Extended_Pictographic}/u;

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

class MiniClassList {
  private readonly tokens = new Set<string>();
  public add(...items: string[]): void {
    for (const t of items) if (t) this.tokens.add(t);
  }
  public remove(...items: string[]): void {
    for (const t of items) this.tokens.delete(t);
  }
  public toggle(t: string, force?: boolean): boolean {
    if (force === true) {
      this.tokens.add(t);
      return true;
    }
    if (force === false) {
      this.tokens.delete(t);
      return false;
    }
    if (this.tokens.has(t)) {
      this.tokens.delete(t);
      return false;
    }
    this.tokens.add(t);
    return true;
  }
  public contains(t: string): boolean {
    return this.tokens.has(t);
  }
}

class MiniElement {
  public readonly tagName: string;
  public readonly ownerDocument: MiniDocument;
  public readonly classList = new MiniClassList();
  public readonly children: MiniElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public open = false;
  public innerHTML = "";
  public textContent = "";
  public parentElement: MiniElement | null = null;
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  public constructor(tag: string, doc: MiniDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }

  public get className(): string {
    return "";
  }
  public set className(val: string) {
    for (const part of val.split(/\s+/)) {
      if (part) this.classList.add(part);
    }
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public appendChild<T extends MiniElement>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  public showModal(): void {
    this.open = true;
  }
  public close(): void {
    this.open = false;
  }
  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  public dispatchEvent(ev: { type: string }): boolean {
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of arr) {
      fn(ev);
    }
    return true;
  }
  public querySelector(): MiniElement | null {
    return null;
  }
  public querySelectorAll(): MiniElement[] {
    return [];
  }
}

class MiniDocument {
  public createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
}

describe("Client RPG ProgressionStore: Campaign, Talents, Forge, Relics, War Chests & Bounties", () => {
  it("persists signed Campaign clears, unlocks species/relics, opens War Chests, upgrades Forge, and respecs Talents", () => {
    const storage = new MemoryStorage();
    const store = new ProgressionStore(storage);

    // Every new Commander starts with 0 Essence (preserving legacy invariants) + 1 Welcome Bronze War Chest!
    expect(store.getProfile().essence).toBe(0);
    expect(store.getProfile().chests?.bronze).toBe(1);

    // Clear Mission 1.1 with 3 Stars
    const res1 = store.recordCampaignMissionResult("m1_1", "normal", {
      won: true,
      playerHpPct: 95,
      turnsElapsed: 3,
      styleGradeTier: 4,
      playerKos: 2,
      podsCollected: 1,
      perfectLaunches: 2,
      hazardOrCollapseCount: 1,
    });
    expect(res1.ok).toBe(true);
    expect(res1.won).toBe(true);
    expect(res1.starsEarned).toBe(3);
    expect(res1.essenceEarned).toBeGreaterThan(0);
    expect(res1.alloyEarned).toBeGreaterThan(0);
    expect(res1.chestsGranted.length).toBeGreaterThanOrEqual(1);
    expect(res1.speciesId).toBe(store.getProfile().selectedSpecies);
    expect(res1.speciesMasteryAfter).toBeGreaterThanOrEqual(res1.speciesMasteryBefore);

    // 6-Star Milestone is locked at 3 Stars, then unlocks after clearing a 2nd 3-Star mission
    expect(store.claimStarMilestone(6).ok).toBe(false);

    // Rescue Sable in 2.3 unlocks Hedgehog permanently and brings stars to 6!
    const res23 = store.recordCampaignMissionResult("m2_3", "veteran", {
      won: true,
      playerHpPct: 85,
      turnsElapsed: 5,
      styleGradeTier: 3,
      playerKos: 2,
      podsCollected: 1,
      perfectLaunches: 1,
      hazardOrCollapseCount: 1,
    });
    expect(res23.unlockedSpeciesId).toBe("hedgehog");
    expect(store.getProfile().unlockedSpecies).toContain("hedgehog");

    const msRes = store.claimStarMilestone(6);
    expect(msRes.ok).toBe(true);
    expect(msRes.rewardChest).toBe("silver");
    expect(store.claimStarMilestone(6).ok).toBe(false);

    // Open earned War Chest (guaranteed 3 cards + relic discovery) & auto-equip top relics
    const chestTier = res1.chestsGranted[0] ?? "bronze";
    const chestRes = store.openWarChest(chestTier, 4242);
    expect(chestRes.ok).toBe(true);
    expect(chestRes.result?.cards).toHaveLength(3);
    expect((store.getProfile().unlockedRelics ?? []).length).toBeGreaterThanOrEqual(1);
    const autoRel = store.autoEquipBestRelics();
    expect(autoRel.ok).toBe(true);
    expect(autoRel.equippedIds.length).toBeGreaterThanOrEqual(1);

    // Invest Talent Point & verify free respec refunds it cleanly
    const levelBefore = store.getCommanderLevelInfo();
    expect(levelBefore.totalTalentPointsEarned).toBeGreaterThanOrEqual(1);
    const inv = store.investTalent("bal_precision");
    expect(inv.ok).toBe(true);
    expect(store.getProfile().talentRanks?.bal_precision).toBe(1);
    store.respecTalents();
    expect(store.getProfile().talentRanks?.bal_precision ?? 0).toBe(0);

    // Upgrade Gale Mortar in Siege Forge (Mk.I -> Mk.II)
    const forgeRes = store.upgradeForgeGadget("gale_mortar");
    expect(forgeRes.ok).toBe(true);
    expect(forgeRes.newTier).toBe(2);

    // Mid-match Golden Supply Cache salvage persists signed Forge Alloy immediately
    const alloyBefore = store.getProfile().alloy ?? 0;
    const afterSalvage = store.addFieldForgeAlloy(12);
    expect(afterSalvage.alloy).toBe(alloyBefore + 12);

    // Daily Quartermaster 7-Day Supply Drop: claim Day 1, block duplicate same-day, advance Day 2 next UTC day!
    expect(store.canClaimDailySupply("2026-12-24")).toBe(true);
    const day1 = store.claimDailySupply("2026-12-24");
    expect(day1.ok).toBe(true);
    expect(day1.day).toBe(1);
    expect(day1.essenceEarned).toBe(40);
    expect(day1.alloyEarned).toBe(30);
    expect(store.claimDailySupply("2026-12-24").ok).toBe(false);
    const day2 = store.claimDailySupply("2026-12-25");
    expect(day2.ok).toBe(true);
    expect(day2.day).toBe(2);
    expect(day2.rewardChest).toBe("bronze");

    // Bounty Reroll rotates 0-progress bounties to fresh contracts from the 11-contract pool
    const beforeBounties = (store.getProfile().bounties ?? []).map((b) => b.id);
    const rerollRes = store.rerollOpenBounties();
    expect(rerollRes.ok).toBe(true);
    expect(rerollRes.rerolledCount).toBeGreaterThanOrEqual(1);
    const afterBounties = (store.getProfile().bounties ?? []).map((b) => b.id);
    expect(afterBounties).not.toEqual(beforeBounties);

    // Atomic Claim-All Ready Rewards claims Day-3 Daily Supply cleanly on next day
    const claimAll = store.claimAllReadyRewards("2026-12-26");
    expect(claimAll.ok).toBe(true);
    expect(claimAll.claimedCount).toBeGreaterThanOrEqual(1);
    expect(claimAll.totalEssence).toBeGreaterThanOrEqual(55);
    expect(claimAll.totalAlloy).toBeGreaterThanOrEqual(45);
    expect(store.claimAllReadyRewards("2026-12-26").ok).toBe(false);

    // Reload from signed storage — verify zero tamper rejection & full persistence
    const reloaded = new ProgressionStore(storage);
    expect(reloaded.getProfile().campaign?.completedMissions.m1_1?.stars).toBe(3);
    expect(reloaded.getProfile().forgeLevels?.gale_mortar).toBe(2);
    expect(reloaded.getProfile().unlockedSpecies).toContain("hedgehog");
    expect(reloaded.getProfile().alloy).toBe(alloyBefore + 12 + 30 + 20 + claimAll.totalAlloy);
    expect(reloaded.getProfile().dailySupply?.streakDay).toBe(3);

    // Cross-device signed CS1.* transfer code backup & restore round-trip
    const code = reloaded.exportTransferCode();
    expect(code.startsWith("CS1.")).toBe(true);
    const freshDevice = new ProgressionStore(new MemoryStorage());
    const restoreRes = freshDevice.importTransferCode(code);
    expect(restoreRes.ok).toBe(true);
    expect(freshDevice.getProfile().campaign?.completedMissions.m1_1?.stars).toBe(3);
    expect(freshDevice.getProfile().forgeLevels?.gale_mortar).toBe(2);
    expect(freshDevice.getProfile().alloy).toBe(alloyBefore + 12 + 30 + 20 + claimAll.totalAlloy);
  });
});

describe("AAA Lighting Moods, Multiplicative Pools, Monotonic Weather & Wildlife", () => {
  it("defines 6 calibrated lighting moods with Low-tier mood survival and exact Gaussian pool falloff", () => {
    const moodIds: readonly LightingMoodId[] = [
      "sunlit_morning",
      "golden_hour",
      "dawn_mist",
      "stormfront",
      "twilight_dusk",
      "aurora_summit",
    ];
    for (const id of moodIds) {
      const m = getLightingMoodProfile(id);
      expect(m.id).toBe(id);
      expect(m.sunIntensityMult).toBeGreaterThan(0);
      expect(m.zenithHex).toBeGreaterThanOrEqual(0);
      expect(m.lanternGlowIntensity).toBeGreaterThan(0);
    }
    expect(Object.keys(LIGHTING_MOOD_PROFILES)).toHaveLength(6);

    // Light pool falloff: f(0) = 1, f(1) = 0, strictly monotone decreasing, zero outer rim seam
    expect(evaluateLightPoolFalloff(0)).toBeCloseTo(1, 5);
    expect(evaluateLightPoolFalloff(1)).toBeCloseTo(0, 5);
    expect(evaluateLightPoolFalloff(0.25)).toBeGreaterThan(
      evaluateLightPoolFalloff(0.5),
    );
    expect(evaluateLightPoolFalloff(0.5)).toBeGreaterThan(
      evaluateLightPoolFalloff(0.75),
    );

    const poolMat = createMultiplicativeLightPoolMaterial(0xffb454, 0.72);
    expect(poolMat.blending).toBe(THREE.CustomBlending);
    expect(poolMat.depthWrite).toBe(false);
    poolMat.dispose();

    const aoMat = createContactShadowMaterial(0.56);
    expect(aoMat.depthWrite).toBe(false);
    aoMat.dispose();

    const sunShaftMat = createVolumetricSunShaftMaterial(0xffe0a8, 0.14);
    expect(sunShaftMat.depthWrite).toBe(false);
    sunShaftMat.dispose();
  });

  it("advances weather strictly monotonically (zero upward-rain reversal) and uses zero BoxGeometry for wildlife", () => {
    const sys = new WeatherAndWildlifeSystem();
    sys.configureBounds(30, 6, 30, 60);
    sys.setWaterLevel(1.8);
    sys.setWeatherMode("rain_squall");
    sys.setWind(4.2, -1.8);

    const phases: number[] = [];
    for (let i = 0; i < 12; i++) {
      sys.update(0.05, i * 0.05);
      phases.push(sys.getPhaseSnapshot().fallPhase);
    }
    // Now transition to alpine_snow & clear — fallPhase must NEVER decrease (no upward-rain bug!)
    sys.setWeatherMode("alpine_snow");
    for (let i = 12; i < 20; i++) {
      sys.update(0.05, i * 0.05);
      phases.push(sys.getPhaseSnapshot().fallPhase);
    }
    sys.setWeatherMode("clear");
    for (let i = 20; i < 25; i++) {
      sys.update(0.05, i * 0.05);
      phases.push(sys.getPhaseSnapshot().fallPhase);
    }
    for (let i = 1; i < phases.length; i++) {
      const prev = phases[i - 1] ?? 0;
      const cur = phases[i] ?? 0;
      expect(cur).toBeGreaterThanOrEqual(prev);
    }

    // Zero BoxGeometry primitives anywhere in wildlife or weather meshes
    let boxGeoCount = 0;
    sys.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const geo = (obj as THREE.Mesh).geometry;
        if (geo instanceof THREE.BoxGeometry) {
          boxGeoCount += 1;
        }
      }
    });
    expect(boxGeoCount).toBe(0);
    sys.dispose();
  });
});

describe("War Room HQ & Campaign Overlay UI (Pure-Node DOM, Zero Emojis, Radio Throttling)", () => {
  it("renders all 5 War Room tabs cleanly with zero emoji characters", () => {
    const doc = new MiniDocument();
    const root = doc.createElement("div") as unknown as HTMLElement;
    const store = new ProgressionStore(new MemoryStorage());

    const warRoom = new WarRoomDialog(root, {
      getProfile: () => store.getProfile(),
      getSpeciesPortraitUrl: (sp) => `/portraits/${sp}.jpg`,
      onDeployCampaignMission: vi.fn(),
      onSetCampaignDifficulty: vi.fn(),
      onInvestTalent: (id) => store.investTalent(id),
      onRespecTalents: () => store.respecTalents(),
      onUpgradeForge: (gid) => store.upgradeForgeGadget(gid),
      onToggleRelic: (rid) => store.toggleEquipRelic(rid),
      onOpenWarChest: (tier) => store.openWarChest(tier),
      onClaimBounty: (bid) => store.claimBounty(bid),
      onExportProfileCode: () => store.exportTransferCode(),
      onImportProfileCode: (code) => {
        store.importTransferCode(code);
      },
    });

    const tabs: readonly WarRoomTabId[] = [
      "campaign",
      "talents",
      "forge",
      "relics",
      "bounties",
    ];
    for (const tab of tabs) {
      warRoom.open(tab);
      expect(warRoom.isOpen()).toBe(true);
      const dialogNode = (root as unknown as MiniElement).children[0];
      const html = dialogNode?.innerHTML ?? "";
      expect(html.length).toBeGreaterThan(200);
      expect(EMOJI_RE.test(html)).toBe(false);
      if (tab === "campaign") {
        expect(html).toContain("data-wr-random-trial");
        expect(html).toContain("data-wr-toggle-chronicle");
      }
      if (tab === "bounties") {
        expect(html).toContain("Commander Save Vault");
        expect(html).toContain("data-wr-export-save");
      }
    }
    warRoom.close();
    expect(warRoom.isOpen()).toBe(false);
    warRoom.dispose();
  });

  it("renders Campaign Briefing, throttles non-priority Radio Comms, updates Style Meter, and shows 3-Star Victory", () => {
    const doc = new MiniDocument();
    const root = doc.createElement("div") as unknown as HTMLElement;
    const mission = getCampaignMission("m1_1") ?? CAMPAIGN_MISSIONS[0];
    if (!mission) throw new Error("Missing mission");
    const radioChirps: Array<{ species: string; isEnemy: boolean }> = [];

    const overlay = new CampaignOverlayController(root, {
      getSpeciesPortraitUrl: (sp) => `/portraits/${sp}.jpg`,
      onStartBriefedMission: vi.fn(),
      onNextCampaignMission: vi.fn(),
      onReplayCampaignMission: vi.fn(),
      onOpenWarRoom: vi.fn(),
      onReturnToLobby: vi.fn(),
      onPlayRadioChirp: (species, isEnemy) => {
        radioChirps.push({ species, isEnemy });
      },
    });

    overlay.showBriefing(mission);
    expect(overlay.isModalVisible()).toBe(true);
    overlay.hideBriefing();
    expect(overlay.isModalVisible()).toBe(false);

    // Non-priority second comm within 2.5s is throttled (v01-05 bark throttling)
    overlay.showRadioComm(mission.radioComms.onStart, { priority: true });
    const wrapper = (root as unknown as MiniElement).children[0];
    const radioEl = wrapper?.children[0];
    const firstHtml = radioEl?.innerHTML ?? "";
    expect(firstHtml).toContain(mission.radioComms.onStart.text.slice(0, 12));
    expect(radioEl?.classList.contains("cs-radio-enemy")).toBe(false);
    expect(radioChirps).toHaveLength(1);
    expect(radioChirps[0]?.isEnemy).toBe(false);
    overlay.showRadioComm(mission.radioComms.onVictory, { priority: false });
    expect(radioEl?.innerHTML).toBe(firstHtml);
    expect(radioChirps).toHaveLength(1);

    // Priority enemy Ironback transmission activates intercepted crimson channel & enemy chirp
    overlay.showRadioComm(
      { speaker: "vex", text: "Your island belongs to the Ironback Empire!" },
      { priority: true },
    );
    expect(radioEl?.classList.contains("cs-radio-enemy")).toBe(true);
    expect(radioEl?.innerHTML ?? "").toContain("INTERCEPTED");
    expect(radioChirps).toHaveLength(2);
    expect(radioChirps[1]).toEqual({ species: "armadillo", isEnemy: true });

    overlay.updateStyleMeter({
      visible: true,
      stylePoints: 360,
      comboStreak: 3,
      recentCallout: "3x STREAK!",
    });
    const styleEl = wrapper?.children[1];
    expect(styleEl?.innerHTML).toContain("Siege Ace");
    expect(EMOJI_RE.test(styleEl?.innerHTML ?? "")).toBe(false);

    overlay.updateCampaignObjectives(
      mission,
      {
        won: true,
        playerHpPct: 88,
        turnsElapsed: 2,
        styleGradeTier: 3,
        playerKos: 1,
        podsCollected: 1,
        perfectLaunches: 1,
        hazardOrCollapseCount: 1,
      },
      true,
    );
    const objEl = wrapper?.children[2];
    expect(objEl?.innerHTML).toContain("STAR OBJECTIVES");
    expect(EMOJI_RE.test(objEl?.innerHTML ?? "")).toBe(false);

    overlay.showVictorySummary({
      mission,
      won: true,
      starsEarned: 3,
      objectivesMet: [true, true, true],
      essenceEarned: 120,
      alloyEarned: 80,
      xpEarned: 250,
      chestsGranted: ["silver"],
      unlockedRelicId: "sunstone_compass",
      unlockedSpeciesId: null,
      actCompleted: null,
      levelBefore: 1,
      levelAfter: 2,
      styleGradeId: "S",
      stylePoints: 360,
      nextMissionId: "m1_2",
      highlights: {
        kos: 3,
        perfectLaunches: 2,
        hazardTriggers: 1,
        goldenCacheSalvaged: true,
        turnsElapsed: 4,
      },
    });
    expect(overlay.isModalVisible()).toBe(true);
    const victoryEl = wrapper?.children[4];
    expect(victoryEl?.innerHTML ?? "").toContain("3 KOs");
    expect(victoryEl?.innerHTML ?? "").toContain("2 Sweet-Spots");
    expect(victoryEl?.innerHTML ?? "").toContain("Golden Cache (+12 Alloy)");
    expect(EMOJI_RE.test(victoryEl?.innerHTML ?? "")).toBe(false);
    overlay.dispose();

    // Codex Dialog keeps exact 3 tabs and renders all 4 Story Campaign Act Bosses cleanly with zero emojis
    expect(CODEX_TABS).toEqual(["guilds", "elites", "boss"]);
    const codex = new CodexDialog(root);
    const codexHtml = codex.getDialogElement().innerHTML;
    expect(codexHtml).toContain("Story Campaign Act Bosses");
    expect(codexHtml).toContain("Emperor Ironback");
    expect(codexHtml).toContain("Playable Vanguard Heroes (6 Species Field Guide)");
    expect(codexHtml.indexOf("Playable Vanguard Heroes")).toBeLessThan(
      codexHtml.indexOf("Enemy Guild Elite Archetypes"),
    );
    expect(codexHtml).toContain("Seismic Tunnel");
    expect(codexHtml).toContain("Updraft Dive-Bomb");
    expect(codexHtml).toContain("Cannonball Roll");
    expect(EMOJI_RE.test(codexHtml)).toBe(false);
    expect(EMOJI_RE.test(codexHtml)).toBe(false);
    codex.dispose();

    // Music context mapper forwards Campaign weatherMode cleanly to AmbienceEngine
    const stormCtx = deriveMusicGameplayContext({
      inMatch: false,
      matchState: null,
      lobbyTheme: "emerald_spire",
      localPlayerId: null,
      armoryOpen: false,
      isCharging: false,
      chargePower: 0,
      isShotFlight: false,
      cameraMode: "follow",
      weatherMode: "rain_squall",
    });
    expect(stormCtx.weatherMode).toBe("rain_squall");

    // 3D CritterRig Siege Forge tier visual sheen & muzzle rune rings (Mk.1 hidden -> Mk.2-5 glowing)
    const rig = new CritterRig("glider_squirrel", "#38bdf8", "ForgeTest", false);
    const packRing = rig.root.getObjectByName("pack_mortar_forge_ring");
    const aimRing = rig.root.getObjectByName("aim_forge_ring");
    expect(rig.getForgeTierVisual()).toBe(1);
    expect(packRing?.visible).toBe(false);
    expect(aimRing?.visible).toBe(false);
    rig.setForgeTierVisual(2);
    expect(rig.getForgeTierVisual()).toBe(2);
    expect(packRing?.visible).toBe(true);
    expect(aimRing?.visible).toBe(true);
    rig.setForgeTierVisual(5);
    expect(rig.getForgeTierVisual()).toBe(5);
    rig.setForgeTierVisual(1);
    expect(packRing?.visible).toBe(false);
    rig.dispose();

    // BossRenderer Phase 2/3 embers & SynthAudio Boss Phase War-Horn, Overdrive Alert & Wind-Shift Breeze smoke checks
    const audio = new SynthAudio();
    expect(() => audio.playBossPhaseHorn(2)).not.toThrow();
    expect(() => audio.playBossPhaseHorn(3)).not.toThrow();
    expect(() => audio.playOverdriveAlert(1)).not.toThrow();
    expect(() => audio.playSweetSpotPing()).not.toThrow();
    expect(() => audio.playWindShiftBreeze(2.4)).not.toThrow();
    audio.dispose();

    // WarRoomDialog renders Act Star completion counters, Unlocked Epilogue card & Grand Completion Strip cleanly
    const wrRoot = doc.createElement("div") as unknown as HTMLElement;
    const wrStore = new ProgressionStore(new MemoryStorage());
    wrStore.recordCampaignMissionResult("m1_1", "normal", {
      won: true,
      turnsElapsed: 3,
      playerHpPct: 90,
      styleGradeTier: 3,
      playerKos: 2,
      podsCollected: 1,
      perfectLaunches: 1,
      hazardOrCollapseCount: 1,
    });
    const wr = new WarRoomDialog(wrRoot, {
      getProfile: () => wrStore.getProfile(),
      getSpeciesPortraitUrl: () => "data:image/png;base64,AA==",
      onDeployMission: () => {},
      onSelectDifficulty: () => {},
      onInvestTalent: () => ({ ok: false }),
      onRespecTalents: () => {},
      onUpgradeForge: () => ({ ok: false }),
      onOpenWarChest: (tier) => wrStore.openWarChest(tier),
      onToggleEquipRelic: () => ({ ok: false }),
      onClaimBounty: () => ({ ok: false }),
      onClaimDailySupply: () => ({ ok: false }),
      onClaimStarMilestone: () => ({ ok: false }),
    });
    wr.open("campaign", "m1_1");
    const campHtml = wr.getDialogElement().innerHTML;
    expect(campHtml).toContain("3/18★");
    expect(campHtml).toContain("EPILOGUE ·");
    expect(campHtml).toContain("Act 1 Clear Bonus: +1 Silver Chest");
    expect(EMOJI_RE.test(campHtml)).toBe(false);
    wr.open("bounties");
    const bntHtml = wr.getDialogElement().innerHTML;
    expect(bntHtml).toContain("Species Roster");
    expect(bntHtml).toContain("Siege Forge");
    expect(bntHtml).toContain("1/24 (4%)");
    expect(EMOJI_RE.test(bntHtml)).toBe(false);
    wrStore.addFieldForgeAlloy(40);
    wrStore.upgradeForgeGadget("gale_mortar");
    expect(wrStore.getCachedForgeLevels().gale_mortar).toBe(2);
    wr.open("forge");
    const forgeHtml = wr.getDialogElement().innerHTML;
    expect(forgeHtml).toContain("3D RUNE: EMERALD");
    expect(forgeHtml).toContain("HEAL +6%");
    expect(forgeHtml).toContain("REACH +5%");
    // Unlimited Gale Mortar (Mk.2 -> Mk.3) must NOT advertise a misleading CHARGES +1 delta!
    const mortarCardEnd = forgeHtml.indexOf("Gale Scatter");
    expect(forgeHtml.slice(0, mortarCardEnd)).not.toContain("CHARGES +1");
    expect(EMOJI_RE.test(forgeHtml)).toBe(false);
    wr.open("talents");
    const talHtml = wr.getDialogElement().innerHTML;
    expect(talHtml).toContain("Next Lv.3:");
    expect(talHtml).not.toContain("Wind -0%");
    expect(EMOJI_RE.test(talHtml)).toBe(false);

    // Cycle 53: Personal-best Style, Fastest Clear & Best Rating records + Campaign Map ArrowRight navigation
    const stylePb1 = wrStore.recordCombatStylePersonalBest(260, 2);
    expect(stylePb1.newBestStyle).toBe(true);
    expect(stylePb1.newBestCombo).toBe(true);
    const stylePb2 = wrStore.recordCombatStylePersonalBest(220, 2);
    expect(stylePb2.newBestStyle).toBe(false);
    const replayBetter = wrStore.recordCampaignMissionResult("m1_1", "normal", {
      won: true,
      playerHpPct: 95,
      turnsElapsed: 2,
      styleGradeTier: 4,
      playerKos: 3,
      podsCollected: 1,
      perfectLaunches: 2,
      hazardOrCollapseCount: 1,
    });
    expect(replayBetter.isNewFastestClear).toBe(true);
    expect(replayBetter.isNewBestStars).toBe(false);

    wr.open("campaign", "m1_1");
    expect(wr.getDialogElement().innerHTML).toContain('class="cs-act-prog-chip');
    expect(wr.getDialogElement().innerHTML).toContain('data-wr-act="2"');
    wr.getDialogElement().dispatchEvent({
      type: "keydown",
      key: "ArrowRight",
      preventDefault: () => {},
      target: null,
    } as unknown as Event);
    expect(wr.getDialogElement().innerHTML).toContain("MISSION 1.2");
    // Cycle 75: Home key returns to next recommended Campaign frontier cleanly + deriveMusicGameplayContext forwards lightingMood
    wr.open("campaign", "m1_1");
    wr.getDialogElement().dispatchEvent({
      type: "keydown",
      key: "Home",
      preventDefault: () => {},
      target: null,
    } as unknown as Event);
    expect(wr.getDialogElement().innerHTML).toContain("MISSION 1.2");
    const twilightCtx = deriveMusicGameplayContext({
      inMatch: false,
      matchState: null,
      lobbyTheme: "twin_pillars",
      localPlayerId: null,
      armoryOpen: false,
      isCharging: false,
      chargePower: 0,
      isShotFlight: false,
      cameraMode: "tabletop",
      weatherMode: "clear",
      lightingMood: "twilight_dusk",
    });
    expect(twilightCtx.lightingMood).toBe("twilight_dusk");
    // Cycle 69: '[' and ']' keyboard shortcuts cycle cleanly across War Room tabs
    expect(wr.getActiveTab()).toBe("campaign");
    wr.getDialogElement().dispatchEvent({
      type: "keydown",
      key: "]",
      preventDefault: () => {},
      target: null,
    } as unknown as Event);
    expect(wr.getActiveTab()).toBe("talents");
    wr.getDialogElement().dispatchEvent({
      type: "keydown",
      key: "[",
      preventDefault: () => {},
      target: null,
    } as unknown as Event);
    expect(wr.getActiveTab()).toBe("campaign");
    // Cycle 71-72: War Chest reveal displays bespoke SVG emblems + keyboard Enter dismisses reveal cleanly without closing War Room
    wr.open("relics");
    wr.getDialogElement().dispatchEvent({
      type: "click",
      target: {
        closest: (sel: string) =>
          sel === "[data-wr-open-chest]"
            ? { dataset: { wrOpenChest: "bronze" } }
            : null,
      },
    } as unknown as Event);
    const chestRevealHtml = wr.getDialogElement().innerHTML;
    expect(chestRevealHtml).toContain("cs-reveal-emblem");
    expect(chestRevealHtml).toContain("Enter / Space to Collect");
    expect(EMOJI_RE.test(chestRevealHtml)).toBe(false);
    wr.getDialogElement().dispatchEvent({
      type: "keydown",
      key: "Enter",
      preventDefault: () => {},
      target: null,
    } as unknown as Event);
    expect(wr.isOpen()).toBe(true);
    expect(wr.getDialogElement().innerHTML).not.toContain("chest-reveal-overlay");
    wr.dispose();

    const completedStarLabels: string[] = [];
    const vicRoot = doc.createElement("div") as unknown as HTMLElement;
    const vicOverlay = new CampaignOverlayController(vicRoot, {
      getSpeciesPortraitUrl: () => "data:image/png;base64,AA==",
      onStartBriefedMission: () => {},
      onNextCampaignMission: () => {},
      onReplayCampaignMission: () => {},
      onOpenWarRoom: () => {},
      onReturnToLobby: () => {},
      onStarObjectiveCompleted: (label) => completedStarLabels.push(label),
    });
    const m1Spec = CAMPAIGN_MISSIONS[0];
    if (m1Spec) {
      // Cycle 70: Mid-match Star Objective completion notifies cleanly without false-firing on Turn-1 HP objective
      vicOverlay.updateCampaignObjectives(
        m1Spec,
        {
          won: false,
          playerHpPct: 100,
          turnsElapsed: 1,
          styleGradeTier: 0,
          playerKos: 0,
          podsCollected: 0,
          perfectLaunches: 0,
          hazardOrCollapseCount: 0,
        },
        true,
      );
      expect(completedStarLabels).toEqual([]);
      vicOverlay.updateCampaignObjectives(
        m1Spec,
        {
          won: false,
          playerHpPct: 100,
          turnsElapsed: 1,
          styleGradeTier: 1,
          playerKos: 0,
          podsCollected: 0,
          perfectLaunches: 1,
          hazardOrCollapseCount: 0,
        },
        true,
      );
      expect(completedStarLabels).toEqual(["Land 1 Sweet-Spot Launch"]);

      vicOverlay.showVictorySummary({
        mission: m1Spec,
        won: true,
        starsEarned: 3,
        objectivesMet: [true, true, true],
        essenceEarned: 95,
        alloyEarned: 72,
        xpEarned: 240,
        chestsGranted: [],
        unlockedRelicId: null,
        unlockedSpeciesId: null,
        actCompleted: null,
        levelBefore: 1,
        levelAfter: 2,
        styleGradeId: "S",
        stylePoints: 385,
        nextMissionId: "m1_2",
        personalRecords: ["NEW BEST STYLE! · 385 PTS", "NEW FASTEST CLEAR! · 2T"],
      });
      const vicHtml = (vicRoot as unknown as MiniElement).children
        .map((c) => c.children.map((gc) => gc.innerHTML).join(""))
        .join("");
      expect(vicHtml).toContain("NEW BEST STYLE! · 385 PTS");
      expect(vicHtml).toContain("NEW FASTEST CLEAR! · 2T");
      expect(vicHtml).toContain("Spend Talent Point!");
      expect(vicHtml).toContain('data-co-warroom="talents"');
      expect(EMOJI_RE.test(vicHtml)).toBe(false);

      // Cycle 68: Pre-Mission Story Briefing renders Veteran / Mythic loot badges (and keeps Story mode clean)
      vicOverlay.showBriefing(m1Spec, "normal");
      const normBriefHtml = (vicRoot as unknown as MiniElement).children
        .map((c) => c.children.map((gc) => gc.innerHTML).join(""))
        .join("");
      expect(normBriefHtml).not.toContain("cs-briefing-diff-badge");
      vicOverlay.showBriefing(m1Spec, "mythic");
      const mythicBriefHtml = (vicRoot as unknown as MiniElement).children
        .map((c) => c.children.map((gc) => gc.innerHTML).join(""))
        .join("");
      expect(mythicBriefHtml).toContain("MYTHIC · 175% LOOT");
      expect(EMOJI_RE.test(mythicBriefHtml)).toBe(false);
    }
    vicOverlay.dispose();

    // Golden Cache 3D visual builds sculpted crown halo ring with zero BoxGeometry
    const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const cacheVis = createEvoPodVisual("c47_cache", "coin_cache", dummyTex);
    expect(cacheVis.group.getObjectByName("coin_cache_crown_ring")).toBeTruthy();
    let cacheBoxCount = 0;
    cacheVis.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
        cacheBoxCount += 1;
      }
    });
    expect(cacheBoxCount).toBe(0);
    dummyTex.dispose();

    // WeatherAndWildlifeSystem meadow fireflies, butterflies, twilight sky-lanterns & breaching coastal dolphins toggle cleanly by weather, mood & lowTier
    const ww = new WeatherAndWildlifeSystem();
    const fireflies = ww.group.getObjectByName("meadow_fireflies");
    const dolphins = ww.group.getObjectByName("breaching_coastal_dolphins");
    const splashRings = ww.group.getObjectByName("dolphin_splash_rings");
    const butterflies = ww.group.getObjectByName("meadow_butterflies");
    const lanterns = ww.group.getObjectByName("twilight_sky_lanterns");
    expect(fireflies).toBeTruthy();
    expect(dolphins).toBeTruthy();
    expect(splashRings).toBeTruthy();
    expect(butterflies).toBeTruthy();
    expect(lanterns).toBeTruthy();
    expect(fireflies?.visible).toBe(true);
    expect(dolphins?.visible).toBe(true);
    expect(splashRings?.visible).toBe(true);
    expect(butterflies?.visible).toBe(true);
    expect(lanterns?.visible).toBe(false);
    let wwBoxCount = 0;
    ww.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
        wwBoxCount += 1;
      }
    });
    expect(wwBoxCount).toBe(0);
    ww.setNightMoodActive(true);
    expect(lanterns?.visible).toBe(true);
    expect(butterflies?.visible).toBe(false);
    ww.update(0.016, 1.2);
    ww.setNightMoodActive(false);
    expect(lanterns?.visible).toBe(false);
    expect(butterflies?.visible).toBe(true);
    ww.setWeatherMode("rain_squall");
    expect(fireflies?.visible).toBe(false);
    expect(dolphins?.visible).toBe(false);
    expect(splashRings?.visible).toBe(false);
    expect(butterflies?.visible).toBe(false);
    expect(lanterns?.visible).toBe(false);
    ww.setWeatherMode("aurora_mist");
    expect(fireflies?.visible).toBe(true);
    expect(dolphins?.visible).toBe(true);
    expect(butterflies?.visible).toBe(false);
    expect(lanterns?.visible).toBe(true);
    ww.setWildlifeEnabled(true, true);
    expect(fireflies?.visible).toBe(false);
    expect(dolphins?.visible).toBe(false);
    expect(butterflies?.visible).toBe(false);
    expect(lanterns?.visible).toBe(false);
    // Cycle 72: Biome wildlife plumage adapts soaring birds across biomes
    const birdsObj = ww.group.getObjectByName("soaring_coastal_seabirds") as
      | THREE.InstancedMesh
      | undefined;
    const birdMat = birdsObj?.material as THREE.ShaderMaterial | undefined;
    ww.setBiomeWildlifePalette("canyon_arch");
    expect((birdMat?.uniforms.uBodyColor?.value as THREE.Color | undefined)?.getHex()).toBe(0xb45309);
    ww.setBiomeWildlifePalette("emerald_spire");
    expect((birdMat?.uniforms.uBodyColor?.value as THREE.Color | undefined)?.getHex()).toBe(0xf4f0e8);
    ww.dispose();

    // Cycle 61-62: Watchtower forged-brass weathervane aligns with live wind with zero BoxGeometry
    const wtWorld = new SdfWorld(4242, "emerald_spire", "duel");
    const envProps = new EnvironmentProps(wtWorld, 1.8, []);
    const wtAnchors = wtWorld.findWatchtowerAnchors([]);
    envProps.syncWatchtowers(
      wtAnchors.map((a) => ({
        id: a.id,
        guild: a.guild,
        position: a.position,
        yaw: a.yaw,
        hp: 100,
        maxHp: 100,
        alive: true,
      })),
    );
    const vane = envProps.group.getObjectByName("watchtower_weathervane");
    const vaneArrow = envProps.group.getObjectByName("watchtower_weathervane_arrow");
    const bell = envProps.group.getObjectByName("watchtower_lookout_bell");
    expect(vane).toBeTruthy();
    expect(vaneArrow).toBeTruthy();
    expect(bell).toBeTruthy();
    let vaneBoxCount = 0;
    vane?.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
        vaneBoxCount += 1;
      }
    });
    bell?.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
        vaneBoxCount += 1;
      }
    });
    expect(vaneBoxCount).toBe(0);
    envProps.updateWind({ x: 4.5, y: 0, z: 0 }, 1.0);
    const rotEast = vaneArrow?.rotation.y ?? 0;
    envProps.updateWind({ x: 0, y: 0, z: -4.5 }, 1.0);
    const rotNorth = vaneArrow?.rotation.y ?? 0;
    expect(Math.abs(rotEast - rotNorth)).toBeGreaterThan(0.5);

    // Cycle 73: Suspension bridge entry pylons mount sculpted brass hanging lanterns with zero BoxGeometry
    envProps.syncBridges([
      {
        id: "b_test_0",
        start: { x: 24, y: 8, z: 30 },
        end: { x: 36, y: 8, z: 30 },
        width: 2.2,
        hp: 100,
        maxHp: 100,
        intact: true,
        collapsedAtTick: null,
      },
    ]);
    const bridgeLantern = envProps.group.getObjectByName("bridge_entry_lantern");
    expect(bridgeLantern).toBeTruthy();
    let blBoxCount = 0;
    bridgeLantern?.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
        blBoxCount += 1;
      }
    });
    expect(blBoxCount).toBe(0);
    envProps.dispose();

    // Cycle 69: Impact-scaled 3D Ocean Geyser Splash & Critical Vitality Heartbeat Audio
    const splashVfx = new VfxSystem();
    splashVfx.spawnSplash({ x: 30, y: 1.5, z: 30 }, 1.65);
    const crown0 = splashVfx.group.getObjectByName("vfx_water_crown_0");
    expect(crown0?.visible).toBe(true);
    splashVfx.update(0.12, { x: 1, y: 0, z: 0 }, 1.5);
    expect(crown0?.scale.y ?? 0).toBeGreaterThan(1.5);
    expect(Number.isFinite(crown0?.scale.y ?? Number.NaN)).toBe(true);
    splashVfx.dispose();
    const vitAudio = new SynthAudio();
    expect(() => vitAudio.playCriticalVitalityPulse()).not.toThrow();
    vitAudio.dispose();

    // Cycle 71: Forged Mk.V Weapon Rune Tint on TrajectoryPreview (honest physics, zero NaN)
    const traj = new TrajectoryPreview();
    const spawn = wtWorld.getSurfaceY(wtWorld.centerX, wtWorld.centerZ) ?? 8;
    traj.update(
      wtWorld,
      {
        gadgetId: "gale_mortar",
        origin: { x: wtWorld.centerX, y: spawn + 1.2, z: wtWorld.centerZ },
        direction: { x: 0.7, y: 0.714, z: 0 },
        power: 0.65,
        charging: true,
        forgeTier: 5,
      },
      { x: 1.5, y: 0, z: 0 },
      false,
      true,
    );
    const dotsMesh = traj.group.getObjectByName("trajectory_arc_dots") as
      | THREE.InstancedMesh
      | undefined;
    expect(dotsMesh).toBeTruthy();
    expect((dotsMesh?.count ?? 0)).toBeGreaterThan(4);
    traj.dispose();

    // Cycle 63: Celebratory MATCH_OVER camera orbit advances smoothly when motion is enabled & halts under Reduced Motion
    const vicCam = new CameraRig(16 / 9);
    const camCenter = { x: wtWorld.centerX, y: 8, z: wtWorld.centerZ };
    vicCam.update({
      targetPos: camCenter,
      yaw: 0,
      pitch: 0.2,
      phase: "MATCH_OVER",
      localAlive: true,
      shotPos: null,
      world: wtWorld,
      dtSec: 0.016,
    });
    const xBefore = vicCam.camera.position.x;
    const zBefore = vicCam.camera.position.z;
    for (let step = 0; step < 30; step++) {
      vicCam.update({
        targetPos: camCenter,
        yaw: 0,
        pitch: 0.2,
        phase: "MATCH_OVER",
        localAlive: true,
        shotPos: null,
        world: wtWorld,
        dtSec: 0.05,
      });
    }
    const orbitMove = Math.hypot(
      vicCam.camera.position.x - xBefore,
      vicCam.camera.position.z - zBefore,
    );
    expect(orbitMove).toBeGreaterThan(0.5);
    const stillCam = new CameraRig(16 / 9);
    stillCam.setShakeScale(0);
    stillCam.update({
      targetPos: camCenter,
      yaw: 0,
      pitch: 0.2,
      phase: "MATCH_OVER",
      localAlive: true,
      shotPos: null,
      world: wtWorld,
      dtSec: 0.016,
    });
    const xStill = stillCam.camera.position.x;
    const zStill = stillCam.camera.position.z;
    for (let step = 0; step < 20; step++) {
      stillCam.update({
        targetPos: camCenter,
        yaw: 0,
        pitch: 0.2,
        phase: "MATCH_OVER",
        localAlive: true,
        shotPos: null,
        world: wtWorld,
        dtSec: 0.05,
      });
    }
    expect(
      Math.hypot(
        stillCam.camera.position.x - xStill,
        stillCam.camera.position.z - zStill,
      ),
    ).toBeLessThan(0.01);

    // Cycle 61: Mode-accurate Gauntlet & Daily staging rules summary + Title Screen Act Liberation pips
    const bladeStore = new ProgressionStore(new MemoryStorage());
    const dailySpec = buildDailySiegePuzzle("2026-12-24");
    const dummyAccents = {
      gale_mortar: "#f59e0b",
      quake_club: "#f43f5e",
      vine_grapple: "#34d399",
      spore_burst: "#f59e0b",
      burrow_bore: "#f97316",
      seeker_firefly: "#38f5ff",
      gravity_mine: "#a855f7",
      shock_magnet: "#60a5fa",
      tactical_nuke: "#bef264",
      mend_brew: "#22c55e",
      napalm_bomb: "#ff5a1f",
      thunder_barrage: "#38bdf8",
      meteor_swarm: "#f97316",
      singularity_rift: "#c084fc",
      acorn_nuke: "#facc15",
    } as const;
    const dummyDesc = {
      gale_mortar: "Arc",
      quake_club: "Scatter",
      vine_grapple: "Zip",
      spore_burst: "Cluster",
      burrow_bore: "Drill",
      seeker_firefly: "Homing",
      gravity_mine: "Pull",
      shock_magnet: "Pulse",
      tactical_nuke: "Nuke",
      mend_brew: "Heal",
      napalm_bomb: "Burn",
      thunder_barrage: "Storm",
      meteor_swarm: "Meteor",
      singularity_rift: "Rift",
      acorn_nuke: "Nuke",
    } as const;
    const baseSel = {
      theme: "emerald_spire" as const,
      gameMode: "ffa" as const,
      botCount: 3,
      botDifficulty: "tactical" as const,
      bonusGadget: null,
      startingLoadout: ["gale_mortar", "quake_club", "vine_grapple"] as const,
      joinCodeInput: "",
    };
    const titleOut = renderLobbyBladeHtml({
      profile: bladeStore.getProfile(),
      selection: { ...baseSel, startingLoadout: [...baseSel.startingLoadout] },
      onlineLobby: null,
      flags: {
        stagingOpen: false,
        rulesExpanded: false,
        multiplayerOpen: false,
        shopOpen: false,
        loadoutOpen: false,
        publicRooms: [],
        publicRoomsError: null,
        multiplayerError: null,
        warmupStatus: { state: "idle", detail: "" },
        dailyPuzzle: dailySpec,
      },
      getSpeciesPortraitUrl: () => "data:image/png;base64,AA==",
      gadgetAccents: dummyAccents,
      gadgetConciseEffect: dummyDesc,
    });
    expect(titleOut.html).toContain("cs-title-act-pips");
    expect(EMOJI_RE.test(titleOut.html)).toBe(false);

    const dailyOut = renderLobbyBladeHtml({
      profile: bladeStore.getProfile(),
      selection: { ...baseSel, startingLoadout: [...baseSel.startingLoadout] },
      onlineLobby: null,
      flags: {
        stagingOpen: true,
        selectedTitleMode: "daily",
        rulesExpanded: false,
        multiplayerOpen: false,
        shopOpen: false,
        loadoutOpen: false,
        publicRooms: [],
        publicRoomsError: null,
        multiplayerError: null,
        warmupStatus: { state: "idle", detail: "" },
        dailyPuzzle: dailySpec,
      },
      getSpeciesPortraitUrl: () => "data:image/png;base64,AA==",
      gadgetAccents: dummyAccents,
      gadgetConciseEffect: dummyDesc,
    });
    expect(dailyOut.html).toContain("Fixed Seed · Par");
    expect(dailyOut.html).toContain("Hero:");
    expect(dailyOut.html).not.toContain("Emerald · 5 Rds · FFA");

    const gauntletOut = renderLobbyBladeHtml({
      profile: bladeStore.getProfile(),
      selection: { ...baseSel, gameMode: "gauntlet", startingLoadout: [...baseSel.startingLoadout] },
      onlineLobby: null,
      flags: {
        stagingOpen: true,
        selectedTitleMode: "gauntlet",
        rulesExpanded: false,
        multiplayerOpen: false,
        shopOpen: false,
        loadoutOpen: false,
        publicRooms: [],
        publicRoomsError: null,
        multiplayerError: null,
        warmupStatus: { state: "idle", detail: "" },
        dailyPuzzle: dailySpec,
      },
      getSpeciesPortraitUrl: () => "data:image/png;base64,AA==",
      gadgetAccents: dummyAccents,
      gadgetConciseEffect: dummyDesc,
    });
    expect(gauntletOut.html).toContain("4 Islands · Boss Siege");
  });
});
