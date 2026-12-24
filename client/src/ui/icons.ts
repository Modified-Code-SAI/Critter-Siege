import type {
  EnemyArchetypeId,
  GadgetId,
  GuildId,
  HardpointSlot,
  MutationId,
  SpeciesId,
} from "@critter/shared";
import type {
  AchievementIconKey,
  AchievementId,
} from "../profile/progression.js";

/** Ordered catalog of every stylized multi-tone UI icon emblem. */
export const UI_ICON_NAMES = [
  "coin",
  "essence",
  "shield",
  "lock",
  "armory",
  "flood",
  "cam_shoulder",
  "cam_visor",
  "cam_drone",
  "help",
  "music_on",
  "music_off",
  "sfx_on",
  "sfx_off",
  "narrator_on",
  "narrator_off",
  "home",
  "wind",
  "overdrive",
  "fire",
  "broadcast_mic",
  "pause",
  "tutorial",
  "settings",
] as const;

/** Valid stylized UI icon identifier. */
export type UiIconName = (typeof UI_ICON_NAMES)[number];

/** Distinct colorblind-safe geometric marker shapes for teams, enemies, bosses, and telegraphs. */
export type ShapeMarkerKind = "circle" | "triangle" | "diamond" | "square";

/** Lobby mode and utility vector icon identifiers. */
export type LobbyModeIconId =
  | "skirmish"
  | "gauntlet"
  | "online"
  | "daily"
  | "codex"
  | "quick_match";

/** Optional configuration for {@link getShapeMarkerSvg}. */
export interface ShapeMarkerOptions {
  size?: number;
  color?: string;
  danger?: boolean;
  title?: string;
}

function sanitizeSize(size: number | undefined, fallback: number): number {
  if (size === undefined || !Number.isFinite(size)) {
    return fallback;
  }
  return Math.max(8, Math.min(128, Math.round(size)));
}

function escapeSvgTitle(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sanitizeSvgColor(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  const trimmed = color.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
}

function wrapSvg(
  body: string,
  size: number,
  viewBox = "0 0 24 24",
  accessibleTitle?: string,
): string {
  const trimmedTitle = accessibleTitle?.trim();
  if (trimmedTitle) {
    return `<svg class="cs-ui-svg" viewBox="${viewBox}" width="${size}" height="${size}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img"><title>${escapeSvgTitle(trimmedTitle)}</title>${body}</svg>`;
  }
  return `<svg class="cs-ui-svg" viewBox="${viewBox}" width="${size}" height="${size}" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${body}</svg>`;
}

/**
 * Handcrafted multi-tone stylized SVG emblem for all 15 Critter Siege gadgets
 * (10 standard Armory weapons/tools + 5 escalating Final-Minute Overdrive super-weapons).
 */
export function getGadgetSvgIcon(gadget: GadgetId, size = 24): string {
  const s = sanitizeSize(size, 24);
  switch (gadget) {
    case "gale_mortar":
      // Angled steel-gold mortar barrel + fiery coral shell + cyan gale wind arc
      return wrapSvg(
        `<path d="M3.5 19.5h13" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M6.5 19.5l1.8-4.5h4.2l1.2 4.5" fill="#475569" stroke="#cbd5e1" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M6.8 14.8l7.6-8.4 3.4 3.1-7.6 8.4z" fill="#334155" stroke="#fbbf24" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M13.2 5.4l4.6 4.1" stroke="#fde68a" stroke-width="2" stroke-linecap="round"/>
         <circle cx="18.6" cy="5.4" r="2.5" fill="#fb7185" stroke="#fde68a" stroke-width="1.2"/>
         <path d="M4 9.5c2.2-2.6 5.4-3.8 8.6-3.2" stroke="#38f5ff" stroke-width="1.5" stroke-linecap="round"/>
         <path d="M5.5 6.4c1.6-1.2 3.5-1.8 5.5-1.6" stroke="#38f5ff" stroke-width="1.2" stroke-linecap="round" opacity="0.75"/>`,
        s,
      );

    case "quake_club":
      // Gale Scatter: twin-barrel pneumatic wind shotgun + layered cyan/coral shockwave
      return wrapSvg(
        `<path d="M2.5 15.2l3.8-2.2 2.4 2.4-3.8 2.8z" fill="#b45309" stroke="#fbbf24" stroke-width="1.2" stroke-linejoin="round"/>
         <path d="M6 12.2l5.6-3.2 1.2 2-5.6 3.2z" fill="#475569" stroke="#e2e8f0" stroke-width="1.1"/>
         <path d="M7.3 14.3l5.6-3.2 1.2 2-5.6 3.2z" fill="#334155" stroke="#cbd5e1" stroke-width="1.1"/>
         <path d="M13.5 9.2l7-4.4M14.2 11.8h7.6M13.5 14.4l7 4.4" stroke="#38f5ff" stroke-width="1.7" stroke-linecap="round"/>
         <path d="M15.8 6.4a8.2 8.2 0 0 1 0 11.2" stroke="#fb7185" stroke-width="1.7" stroke-linecap="round"/>
         <path d="M18.6 4.6a10.4 10.4 0 0 1 0 14.8" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round" opacity="0.9"/>`,
        s,
      );

    case "vine_grapple":
      // Leafy emerald vine rope + forged steel 3-prong grapple claw
      return wrapSvg(
        `<path d="M4 20c3-3.2 5.4-5.4 9.5-9.5" stroke="#10b981" stroke-width="2.4" stroke-linecap="round"/>
         <path d="M6.4 14.2c-1.8-.8-2.5-2.6-1.2-3.5 1.5-.8 3.2.4 3.4 2.1z" fill="#34d399" stroke="#a7f3d0" stroke-width="0.9"/>
         <path d="M10.8 16.2c1.6.9 3.4.3 3.5-1.2.1-1.6-1.6-2.5-3.1-1.9z" fill="#34d399" stroke="#a7f3d0" stroke-width="0.9"/>
         <path d="M13.4 10.6l5-5" stroke="#e2e8f0" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M12.4 5.2l6.2.4.4 6.2" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M15.5 3.6l3.3 1.9 1.9 3.3" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
         <circle cx="13.4" cy="10.6" r="1.8" fill="#fbbf24" stroke="#1e293b" stroke-width="1"/>`,
        s,
      );

    case "spore_burst":
      // Riveted iron cluster canister bursting into 5 glowing amber/coral bomblets
      return wrapSvg(
        `<rect x="8.2" y="9.2" width="7.6" height="8.6" rx="2.2" fill="#475569" stroke="#cbd5e1" stroke-width="1.4"/>
         <path d="M8.5 13.5h7" stroke="#fbbf24" stroke-width="1.6"/>
         <path d="M10.2 9.2V7.6h3.6v1.6" fill="#94a3b8" stroke="#e2e8f0" stroke-width="1"/>
         <path d="M12 6.8V3.8M7.6 10L4.4 7.8M16.4 10l3.2-2.2M7.6 17.2l-2.8 2.4M16.4 17.2l2.8 2.4" stroke="#fb7185" stroke-width="1.4" stroke-linecap="round"/>
         <circle cx="12" cy="3.2" r="1.8" fill="#fbbf24" stroke="#fde68a" stroke-width="0.9"/>
         <circle cx="3.8" cy="7.4" r="1.7" fill="#fb7185" stroke="#fde68a" stroke-width="0.9"/>
         <circle cx="20.2" cy="7.4" r="1.7" fill="#fb7185" stroke="#fde68a" stroke-width="0.9"/>
         <circle cx="4.4" cy="20" r="1.7" fill="#fbbf24" stroke="#fde68a" stroke-width="0.9"/>
         <circle cx="19.6" cy="20" r="1.7" fill="#fbbf24" stroke="#fde68a" stroke-width="0.9"/>`,
        s,
      );

    case "burrow_bore":
      // Golden-copper spiral drill auger boring through terracotta rock
      return wrapSvg(
        `<path d="M15 4.2l5.2 2.4 1.3 5.8-2.6 6.8-5.1 1.3 2.4-8.2z" fill="#b45309" stroke="#fdba74" stroke-width="1.2" stroke-linejoin="round" opacity="0.88"/>
         <path d="M3 10.2h4.2l11.6 1.8-11.6 3.6H3z" fill="#f59e0b" stroke="#fde68a" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M8.8 10.6l1.4 4.1M11.8 11l1.2 3.3M14.8 11.4l.9 2.2" stroke="#7c2d12" stroke-width="1.6" stroke-linecap="round"/>
         <rect x="2.5" y="9.4" width="3.8" height="5.2" rx="1.2" fill="#475569" stroke="#e2e8f0" stroke-width="1.2"/>
         <path d="M18.8 8.2l2-1.6M19.4 15.6l1.8 1.5" stroke="#38f5ff" stroke-width="1.4" stroke-linecap="round"/>`,
        s,
      );

    case "seeker_firefly":
      // Glowing cyan winged homing missile inside GPS lock reticle
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.4" stroke="#38f5ff" stroke-width="1.4" stroke-dasharray="3.2 2.6" opacity="0.85"/>
         <path d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22" stroke="#fb7185" stroke-width="1.6" stroke-linecap="round"/>
         <path d="M6.8 14.2c1-3.2 2.6-4.2 5-4.4-1 2.2-1.8 3.8-5 4.4z" fill="#34d399" opacity="0.9"/>
         <path d="M9.8 17.2c3.2-1 4.2-2.6 4.4-5-2.2 1-3.8 1.8-4.4 5z" fill="#34d399" opacity="0.9"/>
         <path d="M7.6 16.4L16.6 7.4" stroke="#e0f2fe" stroke-width="2.6" stroke-linecap="round"/>
         <path d="M13 7.2l4-.3-.3 4z" fill="#fbbf24" stroke="#fde68a" stroke-width="1"/>
         <circle cx="7.4" cy="16.6" r="1.6" fill="#38f5ff"/>`,
        s,
      );

    case "gravity_mine":
      // Violet singularity core + inward orbital vortex arrows
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.2" fill="#581c87" fill-opacity="0.34" stroke="#c084fc" stroke-width="1.5" stroke-dasharray="4 2.5"/>
         <circle cx="12" cy="12" r="4.1" fill="#1e1b4b" stroke="#e879f9" stroke-width="1.8"/>
         <circle cx="12" cy="12" r="1.8" fill="#38f5ff"/>
         <path d="M4.2 5.4l3.2 3.2M7.4 8.6H5.2M7.4 8.6V6.4" stroke="#38f5ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M19.8 18.6l-3.2-3.2M16.6 15.4h2.2M16.6 15.4v2.2" stroke="#38f5ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M19.8 5.4l-3.2 3.2M16.6 8.6h2.2M16.6 8.6V6.4" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M4.2 18.6l3.2-3.2M7.4 15.4H5.2M7.4 15.4v2.2" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
        s,
      );

    case "shock_magnet":
      // Magnetic crimson-steel horseshoe beacon + electric blue-gold arcs
      return wrapSvg(
        `<path d="M6 5.2v6.6a6 6 0 0 0 12 0V5.2" stroke="#fb7185" stroke-width="3.2" stroke-linecap="butt"/>
         <path d="M6 5.2v6.6a6 6 0 0 0 12 0V5.2" stroke="#e2e8f0" stroke-width="1.1" opacity="0.65"/>
         <rect x="4.2" y="4" width="3.6" height="3.2" rx="0.8" fill="#e2e8f0" stroke="#94a3b8" stroke-width="0.9"/>
         <rect x="16.2" y="4" width="3.6" height="3.2" rx="0.8" fill="#e2e8f0" stroke="#94a3b8" stroke-width="0.9"/>
         <path d="M9.6 6.2l2.1-2.6-.5 2.4 2.4-.2-2.2 3.2.5-2.2z" fill="#fbbf24" stroke="#fde68a" stroke-width="0.7" stroke-linejoin="round"/>
         <path d="M8.8 10.6c1.1-1 2.1-1 3.2 0s2.1 1 3.2 0" stroke="#38f5ff" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
      );

    case "tactical_nuke":
      // Compact finned tactical fissile warhead + stylized mini mushroom plume
      return wrapSvg(
        `<path d="M5.6 10.6c0-3.3 2.8-5.8 6.4-5.8s6.4 2.5 6.4 5.8c0 1.2-1 2.1-2.4 2.1H8c-1.4 0-2.4-.9-2.4-2.1z" fill="#f97316" stroke="#fde68a" stroke-width="1.35"/>
         <path d="M8.1 10.3c0-1.9 1.7-3.4 3.9-3.4s3.9 1.5 3.9 3.4H8.1z" fill="#bef264"/>
         <path d="M10.4 12.7v3.8L8.2 19h7.6l-2.2-2.5v-3.8" fill="#fb923c" stroke="#fde68a" stroke-width="1.25" stroke-linejoin="round"/>
         <ellipse cx="12" cy="15.2" rx="4.4" ry="1.15" stroke="#e0f2fe" stroke-width="1.25"/>
         <path d="M5.2 20.6h13.6" stroke="#bef264" stroke-width="1.5" stroke-linecap="round"/>
         <circle cx="12" cy="8.9" r="1.2" fill="#fef08a"/>`,
        s,
      );

    case "mend_brew":
      // Glowing emerald herbal potion flask + crisp healing cross
      return wrapSvg(
        `<rect x="9.2" y="2.8" width="5.6" height="2.6" rx="1" fill="#b45309" stroke="#fbbf24" stroke-width="1.1"/>
         <path d="M10 5.4v3.1l-4.8 6.8a4.2 4.2 0 0 0 3.4 6.6h6.8a4.2 4.2 0 0 0 3.4-6.6L14 8.5V5.4" fill="#064e3b" fill-opacity="0.65" stroke="#a7f3d0" stroke-width="1.5" stroke-linejoin="round"/>
         <path d="M6.4 14.8c1.8-.9 3.6-.4 5.6 0s3.8.7 5.6 0l.8 1.3a3.6 3.6 0 0 1-3 5.2H8.6a3.6 3.6 0 0 1-3-5.2z" fill="#34d399"/>
         <path d="M12 13.4v4.8M9.6 15.8h4.8" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>
         <circle cx="9.6" cy="11.6" r="1" fill="#38f5ff"/>`,
        s,
      );

    case "napalm_bomb":
      // Overdrive R1: Crimson-amber incendiary canister + roaring layered flame tongues
      return wrapSvg(
        `<path d="M12 2.4c2.8 3.4 6.8 6.1 6.8 10.8a6.8 6.8 0 0 1-13.6 0c0-2.8 1.3-5.2 3-7 .3 1.7 1.2 2.6 2.3 2.9-.7-2.4-.2-4.7 1.5-6.7z" fill="#f97316" stroke="#fb7185" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M12 7.2c1.8 2 3.8 3.8 3.8 6.5a3.8 3.8 0 0 1-7.6 0c0-1.6.8-3 1.8-4.1.2 1 .8 1.5 1.5 1.7-.3-1.4-.1-2.8.5-4.1z" fill="#fbbf24"/>
         <circle cx="12" cy="15.2" r="2" fill="#fef08a"/>
         <rect x="6.2" y="18.2" width="11.6" height="3.2" rx="1.4" fill="#334155" stroke="#fbbf24" stroke-width="1.2"/>
         <path d="M9.5 19.8h5" stroke="#fb7185" stroke-width="1.4" stroke-linecap="round"/>`,
        s,
      );

    case "thunder_barrage":
      // Overdrive R2: Stormcloud crest + jagged triple golden-cyan lightning strike
      return wrapSvg(
        `<path d="M6.5 10.2h11.4a3.2 3.2 0 0 0 .4-6.3 4.6 4.6 0 0 0-8.8-1 3.4 3.4 0 0 0-3 7.3z" fill="#334155" stroke="#94a3b8" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M12.4 9.5l-3.4 5.4h3l-1.2 6.6 5.2-7.6h-3l1.4-4.4z" fill="#fbbf24" stroke="#fef08a" stroke-width="1" stroke-linejoin="round"/>
         <path d="M7.2 10.8L4.8 15h2.1l-.8 3.8" stroke="#38f5ff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M17.4 10.8l2.2 3.8h-2l.9 4.2" stroke="#38f5ff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
        s,
      );

    case "meteor_swarm":
      // Overdrive R3: Flaming rocky meteoroids streaking down with fiery trails
      return wrapSvg(
        `<path d="M20.5 3.5l-9.2 9.2M15.4 3.2l-5.6 5.6M21 9.2l-5.2 5.2" stroke="#fb7185" stroke-width="2" stroke-linecap="round"/>
         <path d="M19 5l-7 7M14.2 4.6l-3.8 3.8" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round"/>
         <polygon points="8.6,11.6 12.2,13.1 12.6,16.8 9.2,19.6 5.4,18.2 4.8,14.2" fill="#7c2d12" stroke="#fbbf24" stroke-width="1.5" stroke-linejoin="round"/>
         <circle cx="8.2" cy="15.4" r="1.6" fill="#fb7185"/>
         <circle cx="16.8" cy="15.2" r="2.1" fill="#9a3412" stroke="#fde68a" stroke-width="1.2"/>
         <circle cx="7.4" cy="7.6" r="1.7" fill="#9a3412" stroke="#fde68a" stroke-width="1.1"/>`,
        s,
      );

    case "singularity_rift":
      // Overdrive R4: Black-hole event horizon + magenta-violet accretion spiral
      return wrapSvg(
        `<circle cx="12" cy="12" r="9" fill="#3b0764" fill-opacity="0.45"/>
         <path d="M12 3.2a8.8 8.8 0 0 1 8.4 6.2M12 20.8a8.8 8.8 0 0 1-8.4-6.2" stroke="#c084fc" stroke-width="2" stroke-linecap="round"/>
         <path d="M3.2 12a8.8 8.8 0 0 1 6.2-8.4M20.8 12a8.8 8.8 0 0 1-6.2 8.4" stroke="#fb7185" stroke-width="1.8" stroke-linecap="round"/>
         <ellipse cx="12" cy="12" rx="8.6" ry="3.2" transform="rotate(-26 12 12)" stroke="#38f5ff" stroke-width="1.4"/>
         <circle cx="12" cy="12" r="4.2" fill="#090d16" stroke="#f0abfc" stroke-width="1.7"/>
         <circle cx="12" cy="12" r="1.5" fill="#fbbf24"/>`,
        s,
      );

    case "acorn_nuke":
      // Overdrive R5: Golden-uranium radioactive acorn warhead + glowing atomic mushroom cloud burst
      return wrapSvg(
        `<path d="M4.2 11.4c0-4.2 3.4-7.4 7.8-7.4s7.8 3.2 7.8 7.4c0 1.4-1.2 2.4-2.8 2.4H7c-1.6 0-2.8-1-2.8-2.4z" fill="#f97316" stroke="#fde68a" stroke-width="1.4"/>
         <path d="M6.8 11c0-2.6 2.3-4.6 5.2-4.6s5.2 2 5.2 4.6H6.8z" fill="#fbbf24"/>
         <path d="M10.2 13.8v4.2l-2.8 2.6h9.2L13.8 18v-4.2" fill="#fb7185" stroke="#fde68a" stroke-width="1.3" stroke-linejoin="round"/>
         <ellipse cx="12" cy="16.4" rx="5.6" ry="1.4" stroke="#38f5ff" stroke-width="1.3"/>
         <path d="M12 2.2v2.2M4 21h16" stroke="#34d399" stroke-width="1.6" stroke-linecap="round"/>
         <circle cx="12" cy="9.4" r="1.5" fill="#34d399"/>`,
        s,
      );
  }
}

/**
 * Handcrafted multi-tone stylized SVG emblem for all 8 physical hardpoint mutations.
 */
export function getMutationSvgIcon(mutId: MutationId, size = 24): string {
  const s = sanitizeSize(size, 24);
  switch (mutId) {
    case "glider_wings":
      return wrapSvg(
        `<path d="M2.5 13c2.4-5 6.2-6.8 9.5-3.4 3.3-3.4 7.1-1.6 9.5 3.4-2.8 3.8-6.4 4.4-9.5 1.8-3.1 2.6-6.7 2-9.5-1.8z" fill="#0ea5e9" fill-opacity="0.45" stroke="#38f5ff" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M5.5 12.6c1.8-2.4 4.2-3 6.5-.8 2.3-2.2 4.7-1.6 6.5.8" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round"/>
         <circle cx="12" cy="11.8" r="1.8" fill="#fde68a"/>`,
        s,
      );

    case "rocket_pack":
      return wrapSvg(
        `<rect x="5.2" y="4.2" width="5.2" height="10.4" rx="2.4" fill="#475569" stroke="#fbbf24" stroke-width="1.4"/>
         <rect x="13.6" y="4.2" width="5.2" height="10.4" rx="2.4" fill="#475569" stroke="#fbbf24" stroke-width="1.4"/>
         <path d="M10.4 8.5h3.2" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
         <path d="M6.4 15.2l1.4 5.4 1.4-5.4M14.8 15.2l1.4 5.4 1.4-5.4" fill="#f97316" stroke="#fde68a" stroke-width="1.2" stroke-linejoin="round"/>`,
        s,
      );

    case "spring_paws":
      return wrapSvg(
        `<path d="M6.5 19.5h11" stroke="#34d399" stroke-width="2.4" stroke-linecap="round"/>
         <path d="M7.5 16.5l9-2.4M7.5 12.8l9-2.4M7.5 9.1l9-2.4" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>
         <path d="M8.5 5.4c1.2-1.6 5.8-1.6 7 0" stroke="#38f5ff" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="12" cy="4.2" r="1.4" fill="#38f5ff"/>`,
        s,
      );

    case "strider_spurs":
      return wrapSvg(
        `<path d="M4.5 16.5l5.2-10.5 3.6 3.4 6.2-5.4-3.8 11.4-4.2-2.2z" fill="#f59e0b" fill-opacity="0.45" stroke="#fbbf24" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M4 19.5h16" stroke="#38f5ff" stroke-width="1.8" stroke-linecap="round"/>
         <path d="M6.5 11.2l-2.5 1.8M17.5 13.8l2.5-1.6" stroke="#fde68a" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
      );

    case "twin_pod":
      return wrapSvg(
        `<path d="M5.4 18.6l3.4-11 3 .9-3.4 11z" fill="#475569" stroke="#cbd5e1" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M12.6 18.6l3.4-11 3 .9-3.4 11z" fill="#475569" stroke="#cbd5e1" stroke-width="1.3" stroke-linejoin="round"/>
         <circle cx="10.4" cy="5.6" r="2" fill="#fb7185" stroke="#fde68a" stroke-width="1.1"/>
         <circle cx="17.6" cy="5.6" r="2" fill="#fbbf24" stroke="#fde68a" stroke-width="1.1"/>
         <path d="M4 19.2h14.5" stroke="#38f5ff" stroke-width="2" stroke-linecap="round"/>`,
        s,
      );

    case "burrow_claws":
      return wrapSvg(
        `<path d="M4.2 7.2l4.4 11.4 3.4-5.2 3.4 5.2 4.4-11.4" stroke="#fbbf24" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M12 4v14.8" stroke="#f97316" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M5 6.8h14" stroke="#e2e8f0" stroke-width="2.4" stroke-linecap="round"/>
         <path d="M7.5 19.6h9" stroke="#b45309" stroke-width="1.8" stroke-linecap="round"/>`,
        s,
      );

    case "optic_visor":
      return wrapSvg(
        `<path d="M2.5 12s3.8-6 9.5-6 9.5 6 9.5 6-3.8 6-9.5 6-9.5-6-9.5-6z" fill="#0c4a6e" fill-opacity="0.7" stroke="#38f5ff" stroke-width="1.6" stroke-linejoin="round"/>
         <circle cx="12" cy="12" r="3.6" fill="#0891b2" stroke="#fde68a" stroke-width="1.5"/>
         <circle cx="12" cy="12" r="1.4" fill="#fb7185"/>
         <path d="M12 4.2v2.4M12 17.4v2.4M4.8 12h2.2M17 12h2.2" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round"/>`,
        s,
      );

    case "predator_crest":
      return wrapSvg(
        `<path d="M3.5 16.5L6.5 6l5.5 5 5.5-5 3 10.5z" fill="#9f1239" fill-opacity="0.65" stroke="#fb7185" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M6.5 16.5h11" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>
         <circle cx="12" cy="11.5" r="2.1" fill="#fbbf24" stroke="#fef08a" stroke-width="1"/>
         <path d="M12 3.2v3" stroke="#fde68a" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );

    case "wind_vane":
      return wrapSvg(
        `<path d="M4 17.5V6.5m0 0l13.5 3.5-5.5 2.5L4 12.5" fill="#0ea5e9" fill-opacity="0.45" stroke="#38f5ff" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M8 17.5c3-2.2 7.5-2.2 11.5 0" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="4" cy="6.5" r="1.8" fill="#fde68a"/>`,
        s,
      );

    case "amber_shell":
      return wrapSvg(
        `<path d="M5 17.5c0-6.8 3.2-12 7-12s7 5.2 7 12c-4.5 1.8-9.5 1.8-14 0z" fill="#b45309" fill-opacity="0.7" stroke="#fbbf24" stroke-width="1.7" stroke-linejoin="round"/>
         <path d="M8.5 16.2c.6-4.2 1.8-7.4 3.5-8.5M15.5 16.2c-.6-4.2-1.8-7.4-3.5-8.5" stroke="#fde68a" stroke-width="1.3" stroke-linecap="round"/>
         <circle cx="12" cy="13.2" r="2" fill="#f97316" stroke="#fef08a" stroke-width="1"/>`,
        s,
      );

    case "moss_cleats":
      return wrapSvg(
        `<path d="M4.5 15.5l2.5 4.2 2.4-4.2 2.6 4.2 2.6-4.2 2.4 4.2 2.5-4.2" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <rect x="4.5" y="9.2" width="15" height="6" rx="2.6" fill="#065f46" stroke="#6ee7b7" stroke-width="1.4"/>
         <path d="M7.5 9.2c1.2-2.5 7.8-2.5 9 0" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
      );

    case "mag_greaves":
      return wrapSvg(
        `<path d="M7 5.5v7.5a5 5 0 0 0 10 0V5.5" fill="none" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round"/>
         <path d="M5.5 5.5h3M15.5 5.5h3" stroke="#fb7185" stroke-width="2.4" stroke-linecap="round"/>
         <path d="M12 17.5v3" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>`,
        s,
      );

    case "scatter_rack":
      return wrapSvg(
        `<circle cx="7.2" cy="15.8" r="2.6" fill="#f97316" stroke="#fde68a" stroke-width="1.3"/>
         <circle cx="12" cy="8.2" r="2.8" fill="#fb7185" stroke="#fde68a" stroke-width="1.3"/>
         <circle cx="16.8" cy="15.8" r="2.6" fill="#fbbf24" stroke="#fef08a" stroke-width="1.3"/>
         <path d="M7.2 13.2L12 11l4.8 2.2" stroke="#38f5ff" stroke-width="1.4" stroke-linecap="round"/>`,
        s,
      );

    case "plasma_core":
      return wrapSvg(
        `<circle cx="12" cy="12" r="5.2" fill="#0891b2" fill-opacity="0.7" stroke="#38f5ff" stroke-width="1.6"/>
         <circle cx="12" cy="12" r="2.2" fill="#fef08a"/>
         <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2" stroke="#c084fc" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );

    case "echo_crown":
      return wrapSvg(
        `<path d="M4 16.5l2.5-8 5.5 4.2 5.5-4.2 2.5 8z" fill="#312e81" fill-opacity="0.7" stroke="#c084fc" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M7 5.5c2.8-2.2 7.2-2.2 10 0" stroke="#38f5ff" stroke-width="1.6" stroke-linecap="round"/>
         <circle cx="12" cy="12.5" r="1.8" fill="#fbbf24"/>`,
        s,
      );

    case "iron_horn":
      return wrapSvg(
        `<path d="M5 17.5c1.5-6.5 6.8-11 14-12.5-2.5 5.2-6 9.8-11 12.5z" fill="#64748b" stroke="#e2e8f0" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M4.5 18.5h8" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>
         <circle cx="13.5" cy="9.5" r="1.5" fill="#f97316"/>`,
        s,
      );
  }
}

/**
 * Handcrafted multi-tone stylized SVG emblem for all 6 unique Species Signature Skills.
 */
export function getSpeciesSkillSvgIcon(
  skillId: import("@critter/shared").SpeciesSkillId,
  size = 24,
): string {
  const s = sanitizeSize(size, 24);
  switch (skillId) {
    case "seismic_tunnel":
      return wrapSvg(
        `<path d="M3 16c2.5-6 5.5-9 9-9s6.5 3 9 9" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/>
         <path d="M6.5 18l5.5-7 5.5 7" fill="#7c2d12" fill-opacity="0.55" stroke="#fde68a" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M12 3.5v4.5M8.5 5.2l1.6 2.6M15.5 5.2l-1.6 2.6" stroke="#38f5ff" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );
    case "scrap_barrage":
      return wrapSvg(
        `<circle cx="7" cy="14.5" r="3.1" fill="#475569" stroke="#fbbf24" stroke-width="1.4"/>
         <circle cx="16.5" cy="14" r="3.1" fill="#475569" stroke="#fb7185" stroke-width="1.4"/>
         <circle cx="12" cy="7.5" r="3.3" fill="#334155" stroke="#38f5ff" stroke-width="1.5"/>
         <path d="M12 2.4v2M4 10l2 1.2M20 10l-2 1.2" stroke="#fde68a" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
      );
    case "boulder_hurl":
      return wrapSvg(
        `<polygon points="7,6 15.5,4.8 20,10.5 17.5,18.2 9.2,19.4 4.2,13.5" fill="#78716c" stroke="#fbbf24" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M8.5 10.5l4.2-1.8 2.6 3.5M6.5 15.2l3.8-1.4" stroke="#e2e8f0" stroke-width="1.3" stroke-linecap="round"/>
         <path d="M3 5.5l2.5 2M19.5 4.2l-1.8 2.2" stroke="#fb7185" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );
    case "updraft_dive":
      return wrapSvg(
        `<path d="M12 3.5v11.5M8 7.5L12 3.5l4 4" stroke="#38f5ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M5 14c2.4-2.4 5-3 7-1 2-2 4.6-1.4 7 1" stroke="#34d399" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="12" cy="18.2" r="2.6" fill="#f97316" stroke="#fde68a" stroke-width="1.3"/>`,
        s,
      );
    case "quill_volley":
      return wrapSvg(
        `<path d="M4.5 19.5L19.5 4.5M14.5 4.5h5v5" stroke="#fb7185" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M3.5 13.5l10-10M10.5 20.5l10-10" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="12" cy="12" r="2" fill="#38f5ff"/>`,
        s,
      );
    case "cannonball_roll":
      return wrapSvg(
        `<circle cx="12.8" cy="12.5" r="6.4" fill="#b45309" stroke="#fbbf24" stroke-width="1.7"/>
         <path d="M9.5 9.8a4.2 4.2 0 0 1 6.4 1.2M9.2 15.2a4.2 4.2 0 0 0 6.6-1" stroke="#fde68a" stroke-width="1.5" stroke-linecap="round"/>
         <path d="M2.5 10h3.2M2 13.5h3.5M3.2 17h3" stroke="#38f5ff" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );
  }
}

/**
 * Stylized multi-tone SVG icons for the 4 physical critter hardpoint slots.
 */
export function getSlotSvgIcon(slot: HardpointSlot, size = 18): string {
  const s = sanitizeSize(size, 18);
  switch (slot) {
    case "back":
      return wrapSvg(
        `<path d="M3.5 12.2c2.2-4.4 5.6-5.4 8.5-2.6 2.9-2.8 6.3-1.8 8.5 2.6-2.4 3.6-5.6 4.4-8.5 1.8-2.9 2.6-6.1 1.8-8.5-1.8z" fill="#38f5ff" fill-opacity="0.28" stroke="#38f5ff" stroke-width="1.7" stroke-linejoin="round"/>
         <circle cx="12" cy="11.6" r="1.5" fill="#fbbf24"/>`,
        s,
      );

    case "legs":
      return wrapSvg(
        `<path d="M8.5 4.2v6.6L5.6 17h5.2M15.5 4.2v6.6l2.9 6.2h-5.2" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M7.4 19.6h9.2" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>`,
        s,
      );

    case "offense":
      return wrapSvg(
        `<path d="M5 19L17.8 6.2" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M12.6 5.6h5.8v5.8" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M7.2 12.8l4 4" stroke="#38f5ff" stroke-width="2" stroke-linecap="round"/>`,
        s,
      );

    case "crest":
      return wrapSvg(
        `<path d="M12 3.2l6.2 7.2L12 20.6 5.8 10.4z" fill="#c084fc" fill-opacity="0.32" stroke="#c084fc" stroke-width="1.7" stroke-linejoin="round"/>
         <circle cx="12" cy="10.6" r="1.8" fill="#fbbf24"/>`,
        s,
      );
  }
}

/**
 * Custom mini multi-tone SVG emblems for each playable Critter Siege species trait.
 */
export function getSpeciesTraitIcon(species: SpeciesId, size = 14): string {
  const s = sanitizeSize(size, 14);
  switch (species) {
    case "mole":
      // Excavator pickaxe (editorial brass & parchment)
      return wrapSvg(
        `<path d="M5.2 19L15.4 8.8" stroke="#b4833e" stroke-width="2.4" stroke-linecap="round"/>
         <path d="M9.6 4.4c3.6.6 7.4 3.4 9.6 8.4l-2.6 1c-1.8-3.4-4.2-5.4-7.4-6.2z" fill="#e8c67c" stroke="#f4efe4" stroke-width="1.2" stroke-linejoin="round"/>`,
        s,
      );

    case "norway_rat":
      // Lightning sprint bolt (editorial brass & ivory)
      return wrapSvg(
        `<path d="M13.6 2.5L5.2 13h5.4l-1.4 8.5 9.6-11.2h-5.4z" fill="#e8c67c" stroke="#f4efe4" stroke-width="1.3" stroke-linejoin="round"/>`,
        s,
      );

    case "badger":
      // Crested iron tank shield (editorial slate & brass)
      return wrapSvg(
        `<path d="M12 3l7.4 3.2v5.6c0 4.6-3.1 7.8-7.4 9.2-4.3-1.4-7.4-4.6-7.4-9.2V6.2z" fill="#2b3644" stroke="#d4a14e" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M12 5.6v12.8M7.5 10.6h9" stroke="#f4efe4" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
      );

    case "glider_squirrel":
      // Soaring patagium wing (editorial parchment & bronze)
      return wrapSvg(
        `<path d="M3.5 16.5C5.2 9.4 10.6 5.2 20 4.5c-1.2 4.6-4.4 8.6-9.4 10.4 2.4.2 4.8-.2 7-.9-2.8 3.2-6.8 4.4-14.1 2.5z" fill="#d4a14e" stroke="#f4efe4" stroke-width="1.3" stroke-linejoin="round"/>`,
        s,
      );

    case "hedgehog":
      // Radiating brass thorns
      return wrapSvg(
        `<polygon points="12,2.2 14.1,7.8 20.2,6.2 16.6,11.2 21.4,14.8 15.2,15.6 15.6,21.2 12,17.2 8.4,21.2 8.8,15.6 2.6,14.8 7.4,11.2 3.8,6.2 9.9,7.8" fill="#d4a14e" stroke="#f4efe4" stroke-width="1.1" stroke-linejoin="round"/>
         <circle cx="12" cy="12" r="2.6" fill="#2b3644"/>`,
        s,
      );

    case "armadillo":
      // Plated armored roll spiral
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.4" fill="#2b3644" fill-opacity="0.72" stroke="#d4a14e" stroke-width="1.8"/>
         <path d="M12 5.4a6.6 6.6 0 1 1-6.2 8.8 4.6 4.6 0 1 1 8.4-2.8 2.4 2.4 0 1 1-3.2 1.2" stroke="#f4efe4" stroke-width="1.7" stroke-linecap="round"/>`,
        s,
      );
  }
}

/**
 * Handcrafted multi-tone stylized SVG UI emblems replacing all raw OS emojis and flat glyphs.
 */
export function getUiIcon(name: UiIconName, size = 16): string {
  const s = sanitizeSize(size, 16);
  switch (name) {
    case "coin":
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.8" fill="#f59e0b" stroke="#fde68a" stroke-width="1.7"/>
         <circle cx="12" cy="12" r="5.6" fill="#fbbf24" stroke="#b45309" stroke-width="1.1"/>
         <path d="M12 8.4l1.4 2.4 2.4 1.2-2.4 1.2-1.4 2.4-1.4-2.4L8.2 12l2.4-1.2z" fill="#fffbeb"/>`,
        s,
      );

    case "essence":
      return wrapSvg(
        `<path d="M12 2.4l3 6.6 6.6 3-6.6 3-3 6.6-3-6.6-6.6-3 6.6-3z" fill="#38f5ff" stroke="#e0f2fe" stroke-width="1.3" stroke-linejoin="round"/>
         <circle cx="12" cy="12" r="2.4" fill="#fbbf24"/>`,
        s,
      );

    case "shield":
      return wrapSvg(
        `<path d="M12 2.8l7.6 3.4v5.6c0 4.8-3.2 8-7.6 9.4-4.4-1.4-7.6-4.6-7.6-9.4V6.2z" fill="#0e7490" stroke="#38f5ff" stroke-width="1.7" stroke-linejoin="round"/>
         <path d="M12 5.8l4.4 2v4c0 2.8-1.8 4.8-4.4 5.8V5.8z" fill="#67e8f9" fill-opacity="0.45"/>
         <path d="M9.4 12l1.8 1.9 3.8-4" stroke="#fde68a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
        s,
      );

    case "lock":
      return wrapSvg(
        `<path d="M7.6 10.6V7.8a4.4 4.4 0 0 1 8.8 0v2.8" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
         <rect x="5.2" y="10.4" width="13.6" height="9.8" rx="2.6" fill="#8f6b36" stroke="#e8c67c" stroke-width="1.5"/>
         <circle cx="12" cy="14.6" r="1.5" fill="#0e121b"/>
         <path d="M12 16v2" stroke="#0e121b" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );

    case "armory":
      return wrapSvg(
        `<path d="M5 19L18.4 5.6M15 4.8l4.2.4-.4 4.2" stroke="#e8c67c" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M19 19L5.6 5.6M9 4.8l-4.2.4.4 4.2" stroke="#f4efe4" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M7 14.4l2.6 2.6M17 14.4l-2.6 2.6" stroke="#d4a14e" stroke-width="2" stroke-linecap="round"/>`,
        s,
      );

    case "flood":
      return wrapSvg(
        `<path d="M3 13.4c2.4-2.8 4.6-2.8 6.8 0 2.2 2.8 4.4 2.8 6.6 0 1.6-2 3.2-2.4 4.6-1.2" stroke="#38f5ff" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M3 18.2c2.4-2.4 4.6-2.4 6.8 0 2.2 2.4 4.4 2.4 6.6 0 1.6-1.7 3.2-2.1 4.6-1" stroke="#0ea5e9" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M8.5 9.2c1.4-3.2 4.6-4.4 7.4-2.8-1.4.4-2.2 1.4-2.2 2.8" fill="#fb7185" stroke="#fde68a" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`,
        s,
      );

    case "cam_shoulder":
      return wrapSvg(
        `<circle cx="12" cy="7.4" r="3.4" fill="#38f5ff" fill-opacity="0.32" stroke="#38f5ff" stroke-width="1.7"/>
         <path d="M4.8 19.4c0-3.8 3.2-6 7.2-6s7.2 2.2 7.2 6" fill="#0e7490" fill-opacity="0.35" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>`,
        s,
      );

    case "cam_visor":
      return wrapSvg(
        `<circle cx="12" cy="12" r="7.2" fill="#0891b2" fill-opacity="0.22" stroke="#38f5ff" stroke-width="1.7"/>
         <circle cx="12" cy="12" r="2.2" fill="#fb7185"/>
         <path d="M12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>`,
        s,
      );

    case "cam_drone":
      return wrapSvg(
        `<path d="M5.2 6.8l4.4 3.4M18.8 6.8l-4.4 3.4M5.2 17.2l4.4-3.4M18.8 17.2l-4.4-3.4" stroke="#cbd5e1" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="5" cy="6.6" r="2.2" fill="#38f5ff" fill-opacity="0.35" stroke="#38f5ff" stroke-width="1.4"/>
         <circle cx="19" cy="6.6" r="2.2" fill="#38f5ff" fill-opacity="0.35" stroke="#38f5ff" stroke-width="1.4"/>
         <circle cx="5" cy="17.4" r="2.2" fill="#38f5ff" fill-opacity="0.35" stroke="#38f5ff" stroke-width="1.4"/>
         <circle cx="19" cy="17.4" r="2.2" fill="#38f5ff" fill-opacity="0.35" stroke="#38f5ff" stroke-width="1.4"/>
         <circle cx="12" cy="12" r="3" fill="#fbbf24" stroke="#fde68a" stroke-width="1.3"/>`,
        s,
      );

    case "help":
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.8" fill="#0e7490" fill-opacity="0.38" stroke="#38f5ff" stroke-width="1.6"/>
         <path d="M9.4 9.2a2.8 2.8 0 0 1 5.4.9c0 1.8-2.8 2.2-2.8 3.9" stroke="#fde68a" stroke-width="2" stroke-linecap="round"/>
         <circle cx="12" cy="17.4" r="1.2" fill="#fbbf24"/>`,
        s,
      );

    case "music_on":
      return wrapSvg(
        `<path d="M9.4 16.4V6.4l9-2v10" stroke="#38f5ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M9.4 9.6l9-2" stroke="#fbbf24" stroke-width="1.6" stroke-linecap="round"/>
         <circle cx="7.2" cy="17" r="2.4" fill="#34d399" stroke="#a7f3d0" stroke-width="1.2"/>
         <circle cx="16.2" cy="15" r="2.4" fill="#34d399" stroke="#a7f3d0" stroke-width="1.2"/>`,
        s,
      );

    case "music_off":
      return wrapSvg(
        `<path d="M9.4 16.4V6.4l9-2v10" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity="0.65"/>
         <circle cx="7.2" cy="17" r="2.2" fill="#64748b"/>
         <circle cx="16.2" cy="15" r="2.2" fill="#64748b"/>
         <path d="M4.2 4.2l15.6 15.6" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/>`,
        s,
      );

    case "sfx_on":
      return wrapSvg(
        `<path d="M3.6 9.2h3.8l4.8-4.2v14l-4.8-4.2H3.6z" fill="#38f5ff" fill-opacity="0.3" stroke="#e2e8f0" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M15.4 8.6a4.8 4.8 0 0 1 0 6.8" stroke="#34d399" stroke-width="1.8" stroke-linecap="round"/>
         <path d="M18 5.8a8.4 8.4 0 0 1 0 12.4" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>`,
        s,
      );

    case "sfx_off":
      return wrapSvg(
        `<path d="M3.6 9.2h3.8l4.8-4.2v14l-4.8-4.2H3.6z" fill="#475569" stroke="#94a3b8" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M15.2 9l5.2 6M20.4 9l-5.2 6" stroke="#fb7185" stroke-width="2.1" stroke-linecap="round"/>`,
        s,
      );

    case "narrator_on":
      return wrapSvg(
        `<rect x="8.6" y="3.2" width="6.8" height="10.2" rx="3.4" fill="#fbbf24" stroke="#fde68a" stroke-width="1.4"/>
         <path d="M5.8 11.4a6.2 6.2 0 0 0 12.4 0M12 17.6v3.2M8.8 20.8h6.4" stroke="#38f5ff" stroke-width="1.8" stroke-linecap="round"/>
         <path d="M18.6 6.2a3.6 3.6 0 0 1 0 4.6" stroke="#fb7185" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
      );

    case "narrator_off":
      return wrapSvg(
        `<rect x="8.6" y="3.2" width="6.8" height="10.2" rx="3.4" fill="#475569" stroke="#94a3b8" stroke-width="1.4"/>
         <path d="M5.8 11.4a6.2 6.2 0 0 0 12.4 0M12 17.6v3.2M8.8 20.8h6.4" stroke="#64748b" stroke-width="1.7" stroke-linecap="round"/>
         <path d="M4.2 4.2l15.6 15.6" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/>`,
        s,
      );

    case "home":
      return wrapSvg(
        `<path d="M3.4 11.2L12 3.8l8.6 7.4" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M6.2 9.8V19.6h11.6V9.8" fill="#0e7490" fill-opacity="0.35" stroke="#38f5ff" stroke-width="1.7" stroke-linejoin="round"/>
         <rect x="10.2" y="13.8" width="3.6" height="5.8" rx="0.8" fill="#fbbf24"/>`,
        s,
      );

    case "wind":
      return wrapSvg(
        `<path d="M12 2.8l6.8 16.4L12 15.4l-6.8 3.8z" fill="#38f5ff" stroke="#e0f2fe" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M12 5.4v9.6" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round"/>`,
        s,
      );

    case "overdrive":
      return wrapSvg(
        `<path d="M12 2.4c2.8 3.2 6.4 6 6.4 10.6a6.4 6.4 0 0 1-12.8 0c0-2.6 1.2-5 2.8-6.6.4 1.4 1.2 2.2 2.2 2.4-.6-2.2-.1-4.4 1.4-6.4z" fill="#fb7185" stroke="#fde68a" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M12.8 8.4l-3.4 5h2.6l-.8 4.8 4-5.8h-2.6z" fill="#fbbf24"/>`,
        s,
      );

    case "fire":
      return wrapSvg(
        `<circle cx="12" cy="12" r="7.4" fill="#fb7185" fill-opacity="0.24" stroke="#fde68a" stroke-width="1.7"/>
         <path d="M12 2.6v3.6M12 17.8v3.6M2.6 12h3.6M17.8 12h3.6" stroke="#38f5ff" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="12" cy="12" r="2.8" fill="#fbbf24" stroke="#ffffff" stroke-width="1"/>`,
        s,
      );

    case "broadcast_mic":
      return wrapSvg(
        `<rect x="8.8" y="3.4" width="6.4" height="9.4" rx="3.2" fill="#fb7185" stroke="#fde68a" stroke-width="1.3"/>
         <path d="M6.2 11.2a5.8 5.8 0 0 0 11.6 0M12 17v3.4M9 20.4h6" stroke="#38f5ff" stroke-width="1.8" stroke-linecap="round"/>
         <path d="M4.2 6.6a5.4 5.4 0 0 0 0 6.8M19.8 6.6a5.4 5.4 0 0 1 0 6.8" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
      );

    case "pause":
      return wrapSvg(
        `<rect x="5.5" y="4.5" width="4.4" height="15" rx="1.6" fill="#38f5ff" stroke="#e0f2fe" stroke-width="1.3"/>
         <rect x="14.1" y="4.5" width="4.4" height="15" rx="1.6" fill="#fbbf24" stroke="#fef3c7" stroke-width="1.3"/>`,
        s,
      );

    case "tutorial":
      return wrapSvg(
        `<path d="M4 6.2c2.8-1.4 5.4-1.4 8 0v12.2c-2.6-1.3-5.2-1.3-8 0z" fill="#0e7490" fill-opacity="0.55" stroke="#38f5ff" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M20 6.2c-2.8-1.4-5.4-1.4-8 0v12.2c2.6-1.3 5.2-1.3 8 0z" fill="#1e293b" fill-opacity="0.7" stroke="#fbbf24" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M6.6 9.6h2.8M6.6 12.6h2.8M14.6 9.6h2.8M14.6 12.6h2.8" stroke="#e0f2fe" stroke-width="1.3" stroke-linecap="round"/>`,
        s,
      );

    case "settings":
      return wrapSvg(
        `<path d="M12 2.8l1.6 2.1 2.6-.5.8 2.5 2.4 1.1-.7 2.6 1.5 2.1-1.5 2.1.7 2.6-2.4 1.1-.8 2.5-2.6-.5L12 21.2l-1.6-2.1-2.6.5-.8-2.5-2.4-1.1.7-2.6-1.5-2.1 1.5-2.1-.7-2.6 2.4-1.1.8-2.5 2.6.5z" fill="#1e293b" fill-opacity="0.75" stroke="#38f5ff" stroke-width="1.5" stroke-linejoin="round"/>
         <circle cx="12" cy="12" r="3.4" fill="#0e7490" fill-opacity="0.65" stroke="#fbbf24" stroke-width="1.7"/>
         <circle cx="12" cy="12" r="1.3" fill="#fde68a"/>`,
        s,
      );
  }
}

/**
 * Distinct stylized multi-tone speech-bubble + sparkle emblem for Quick Emotes & Team Pings
 * (visually distinct from the Announcer microphone toggle).
 */
export function getEmoteUiIcon(size = 16): string {
  const s = sanitizeSize(size, 16);
  return wrapSvg(
    `<path d="M4.2 5.4h15.6a2.2 2.2 0 0 1 2.2 2.2v7.6a2.2 2.2 0 0 1-2.2 2.2h-7.8l-4.2 3.4v-3.4H4.2A2.2 2.2 0 0 1 2 15.2V7.6a2.2 2.2 0 0 1 2.2-2.2z" fill="#0e7490" fill-opacity="0.48" stroke="#38f5ff" stroke-width="1.6" stroke-linejoin="round"/>
     <circle cx="8.4" cy="11.4" r="1.25" fill="#fde68a"/>
     <circle cx="12" cy="11.4" r="1.25" fill="#fbbf24"/>
     <circle cx="15.6" cy="11.4" r="1.25" fill="#fb7185"/>`,
    s,
  );
}

/**
 * Stylized brass/parchment podium-bars SVG icon for the collapsible Standings drawer toggle.
 * Keeps `UI_ICON_NAMES` length fixed at 24.
 */
export function getStandingsUiIcon(size = 15): string {
  const s = sanitizeSize(size, 15);
  return wrapSvg(
    `<rect x="3" y="11" width="5" height="9" rx="1.2" fill="#334155" stroke="#e8c67c" stroke-width="1.5"/>
     <rect x="9.5" y="4.5" width="5" height="15.5" rx="1.2" fill="#d4a14e" stroke="#f4efe4" stroke-width="1.5"/>
     <rect x="16" y="8.5" width="5" height="11.5" rx="1.2" fill="#334155" stroke="#e8c67c" stroke-width="1.5"/>`,
    s,
  );
}

/**
 * Handcrafted multi-tone SVG icons replacing all raw Unicode emojis for the 12 career achievements.
 * Accepts either an {@link AchievementId} (e.g. `"hat_trick"`) or an {@link AchievementIconKey} (e.g. `"trophy"`).
 * Provide `accessibleTitle` when rendered standalone (`role="img"` + `<title>`), or omit for decorative icons (`aria-hidden="true"`).
 */
export function getAchievementSvgIcon(
  idOrKey: AchievementId | AchievementIconKey | string,
  size = 16,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 16);
  const key = idOrKey.trim().toLowerCase();
  switch (key) {
    case "hat_trick":
    case "trophy":
      return wrapSvg(
        `<path d="M7 4.2h10v4.8a5 5 0 0 1-10 0V4.2z" fill="#f59e0b" stroke="#fde68a" stroke-width="1.5" stroke-linejoin="round"/>
         <path d="M7 5.8H4.2a2.4 2.4 0 0 0 2.4 4.2H7M17 5.8h2.8a2.4 2.4 0 0 1-2.4 4.2H17" stroke="#c89c54" stroke-width="1.6" stroke-linecap="round"/>
         <path d="M12 14v4.4M8.4 19.6h7.2" stroke="#fde68a" stroke-width="1.9" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "veteran_sieger":
    case "swords":
      return wrapSvg(
        `<path d="M5.2 18.8L18.4 5.6M14.8 4.8l4.4.4-.4 4.4" stroke="#e2e8f0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M18.8 18.8L5.6 5.6M9.2 4.8l-4.4.4.4 4.4" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M6.6 14.4l3 3M17.4 14.4l-3 3" stroke="#f5b942" stroke-width="2" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "ko_collector":
    case "explosion":
      return wrapSvg(
        `<polygon points="12,2.4 14.4,7.6 20.2,6.4 16.8,11.2 21.4,15.2 15.2,15.6 14.8,21.4 11.4,16.8 6.2,19.4 7.8,14 2.6,11.4 8.2,9.2" fill="#f97316" stroke="#fde68a" stroke-width="1.3" stroke-linejoin="round"/>
         <circle cx="12" cy="12" r="2.8" fill="#fef08a"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "pod_scavenger":
    case "dna":
      return wrapSvg(
        `<path d="M7.2 3.2c0 4.6 9.6 4.6 9.6 9.2s-9.6 4.6-9.6 8.4" stroke="#38f5ff" stroke-width="1.9" stroke-linecap="round"/>
         <path d="M16.8 3.2c0 4.6-9.6 4.6-9.6 9.2s9.6 4.6 9.6 8.4" stroke="#34d399" stroke-width="1.9" stroke-linecap="round"/>
         <path d="M8.6 6.4h6.8M9.4 12h5.2M8.6 17.6h6.8" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "win_streak_3":
    case "flame":
      return wrapSvg(
        `<path d="M12.4 2.4c3 3.4 6.6 6.4 6.6 11a7 7 0 0 1-14 0c0-2.8 1.4-5.2 3.2-7 .3 1.7 1.2 2.6 2.4 2.9-.7-2.4-.1-4.8 1.8-6.9z" fill="#f97316" stroke="#fb7185" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M12 9.4c1.6 1.8 3.2 3.2 3.2 5.4a3.2 3.2 0 0 1-6.4 0c0-1.4.8-2.8 1.8-3.8" fill="#fde047"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "first_perfect":
    case "target":
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.6" stroke="#38bdf8" stroke-width="1.7"/>
         <circle cx="12" cy="12" r="4.8" stroke="#f5b942" stroke-width="1.6"/>
         <circle cx="12" cy="12" r="2" fill="#fb7185"/>
         <path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="#e2e8f0" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "apex_predator":
    case "crown":
      return wrapSvg(
        `<path d="M3.4 17.4L5.6 7.4l4.4 4.2L12 5.2l2 6.4 4.4-4.2 2.2 10z" fill="#f59e0b" stroke="#fde68a" stroke-width="1.5" stroke-linejoin="round"/>
         <path d="M5 19.6h14" stroke="#38f5ff" stroke-width="2" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "chain_reaction":
    case "dynamite":
      return wrapSvg(
        `<rect x="6" y="7.4" width="4.4" height="12.6" rx="1.4" fill="#e11d48" stroke="#fda4af" stroke-width="1.2"/>
         <rect x="11.2" y="7.4" width="4.4" height="12.6" rx="1.4" fill="#be123c" stroke="#fda4af" stroke-width="1.2"/>
         <path d="M5.6 11.4h10.4M5.6 15.8h10.4" stroke="#fbbf24" stroke-width="1.6"/>
         <path d="M10.8 7.4c.6-2.4 2.4-3.6 5.2-3.4" stroke="#cbd5e1" stroke-width="1.5" stroke-linecap="round"/>
         <circle cx="17.8" cy="4.4" r="2.1" fill="#fde047" stroke="#f97316" stroke-width="1.1"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "ring_out_artist":
    case "wave":
      return wrapSvg(
        `<path d="M3 12.6c2.2-2.6 4.4-2.6 6.6 0 2.2 2.6 4.4 2.6 6.6 0 1.6-2 3.2-2.2 4.8-1" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M3 17.8c2.2-2.4 4.4-2.4 6.6 0 2.2 2.4 4.4 2.4 6.6 0 1.6-1.8 3.2-2 4.8-.8" stroke="#0ea5e9" stroke-width="2.2" stroke-linecap="round"/>
         <path d="M8.6 8.6c1.6-3.2 5-4.4 7.8-2.6-1.5.4-2.2 1.4-2.2 2.8" stroke="#fde68a" stroke-width="1.6" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "artillery_ace":
    case "comet":
      return wrapSvg(
        `<path d="M19.8 4.2l-9.4 9.4M15 3.6l-5.6 5.6M20.4 9l-5.4 5.4" stroke="#fb7185" stroke-width="1.8" stroke-linecap="round"/>
         <circle cx="8.2" cy="15.8" r="4.2" fill="#f59e0b" stroke="#fef08a" stroke-width="1.5"/>
         <circle cx="7.4" cy="15" r="1.4" fill="#ffffff"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "daily_champion":
    case "sun":
      return wrapSvg(
        `<circle cx="12" cy="12" r="4.8" fill="#f59e0b" stroke="#fef08a" stroke-width="1.5"/>
         <path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6M5.4 5.4l1.8 1.8M16.8 16.8l1.8 1.8M18.6 5.4l-1.8 1.8M7.2 16.8l-1.8 1.8" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "heavy_hitter":
    case "bomb":
    default:
      return wrapSvg(
        `<circle cx="10.8" cy="14" r="6.4" fill="#334155" stroke="#cbd5e1" stroke-width="1.6"/>
         <path d="M14.8 8.8l2-2.2" stroke="#f5b942" stroke-width="2" stroke-linecap="round"/>
         <circle cx="18.6" cy="5.4" r="2.2" fill="#fb7185" stroke="#fde047" stroke-width="1.1"/>
         <path d="M8.2 12a3.2 3.2 0 0 1 3.4-2.4" stroke="#38bdf8" stroke-width="1.4" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
  }
}

/**
 * Stylized vector Guild Crest SVGs for all 4 Shattered Archipelago guilds.
 */
export function getGuildSvgIcon(
  guildId: GuildId,
  size = 20,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 20);
  switch (guildId) {
    case "burrow_engineers":
      // Emerald Spire — crossed pickaxe & brass gear crest
      return wrapSvg(
        `<path d="M12 2.4l7.6 3.4v6c0 4.6-3.2 7.8-7.6 9.6-4.4-1.8-7.6-5-7.6-9.6v-6z" fill="#064e3b" stroke="#22c55e" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M7.6 15.8L15.4 8M9.4 6.6c2.6.4 5.2 2.2 6.8 5.4" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
         <circle cx="12" cy="13.4" r="2.1" fill="#34d399" stroke="#ecfdf5" stroke-width="1"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "ridge_raiders":
      // Canyon Arch — terracotta ordnance cannon & amber chevron
      return wrapSvg(
        `<path d="M12 2.4l7.6 3.4v6c0 4.6-3.2 7.8-7.6 9.6-4.4-1.8-7.6-5-7.6-9.6v-6z" fill="#431407" stroke="#f97316" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M7.2 14.6l7.2-6.6 2.4 2.4-7.2 6.6z" fill="#fb923c" stroke="#fef3c7" stroke-width="1.1" stroke-linejoin="round"/>
         <circle cx="16.8" cy="7.4" r="2" fill="#fde047"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "canopy_flyers":
      // Twin Pillars — twin sky-wing chevron crest
      return wrapSvg(
        `<path d="M12 2.4l7.6 3.4v6c0 4.6-3.2 7.8-7.6 9.6-4.4-1.8-7.6-5-7.6-9.6v-6z" fill="#0c4a6e" stroke="#38bdf8" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M6.4 12.2c2-3.2 4.2-4 5.6-1.8 1.4-2.2 3.6-1.4 5.6 1.8-1.8 2.2-4 2.6-5.6 1-1.6 1.6-3.8 1.2-5.6-1z" fill="#7dd3fc" stroke="#f0f9ff" stroke-width="1.1" stroke-linejoin="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );

    case "ironback_citadel":
      // Mountain Spine — riveted bronze-gold tortoise fortress hexagon crest
      return wrapSvg(
        `<polygon points="12,2.2 20,6.8 20,17.2 12,21.8 4,17.2 4,6.8" fill="#422006" stroke="#eab308" stroke-width="1.7" stroke-linejoin="round"/>
         <path d="M7.4 14.6a4.6 4.6 0 0 1 9.2 0v2H7.4z" fill="#c89c54" stroke="#fef08a" stroke-width="1.2"/>
         <path d="M9.4 9.2V7.2h1.6v2M13 9.2V7.2h1.6v2" stroke="#f97316" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
  }
}

/**
 * Vector SVG emblem for the Retreat Brace / Anchor action (`-40% KB / -20% SPLASH`).
 */
export function getBraceSvgIcon(
  size = 16,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 16);
  return wrapSvg(
    `<path d="M12 2.8l7.4 3.2v5.4c0 4.6-3.1 7.8-7.4 9.4-4.3-1.6-7.4-4.8-7.4-9.4V6z" fill="#1e293b" stroke="#c89c54" stroke-width="1.7" stroke-linejoin="round"/>
     <path d="M12 6.8v9.4M8.4 10h7.2" stroke="#38bdf8" stroke-width="1.9" stroke-linecap="round"/>
     <path d="M8.6 13.6c1 2 5.8 2 6.8 0" stroke="#f5b942" stroke-width="1.7" stroke-linecap="round"/>`,
    s,
    "0 0 24 24",
    accessibleTitle,
  );
}

/**
 * Vector SVG emblem for the Stage 4 Ironback Tortoise Dreadnought Boss.
 */
export function getBossSvgIcon(
  size = 22,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 22);
  return wrapSvg(
    `<path d="M3.6 16.4c0-5.2 3.8-9.2 8.4-9.2s8.4 4 8.4 9.2H3.6z" fill="#57391c" stroke="#f5b942" stroke-width="1.7" stroke-linejoin="round"/>
     <path d="M7 10.6L5 5.4l3.2 1.2M17 10.6l2-5.2-3.2 1.2" stroke="#fb7185" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M8 16.4v2.8M16 16.4v2.8M12 7.4v8.8" stroke="#c89c54" stroke-width="1.8" stroke-linecap="round"/>
     <circle cx="12" cy="12.2" r="2.2" fill="#f97316" stroke="#fef08a" stroke-width="1.1"/>`,
    s,
    "0 0 24 24",
    accessibleTitle,
  );
}

/**
 * Vector SVG icon for an intact or shattered Ironback Shell Mortar Turret.
 */
export function getBossTurretSvgIcon(
  intact: boolean,
  size = 16,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 16);
  if (intact) {
    return wrapSvg(
      `<rect x="5" y="12" width="14" height="7" rx="2" fill="#334155" stroke="#c89c54" stroke-width="1.5"/>
       <path d="M9.4 12V6.2h5.2V12" fill="#475569" stroke="#f5b942" stroke-width="1.5" stroke-linejoin="round"/>
       <circle cx="12" cy="5.4" r="1.8" fill="#fb7185"/>`,
      s,
      "0 0 24 24",
      accessibleTitle,
    );
  }
  return wrapSvg(
    `<rect x="5" y="13" width="14" height="6" rx="1.6" fill="#1e293b" stroke="#64748b" stroke-width="1.4" stroke-dasharray="3 2"/>
     <path d="M6.4 6.4l11.2 11.2M17.6 6.4L6.4 17.6" stroke="#fb7185" stroke-width="2" stroke-linecap="round"/>`,
    s,
    "0 0 24 24",
    accessibleTitle,
  );
}

/**
 * Colorblind-safe geometric shape marker SVG (`circle`, `triangle`, `diamond`, `square`),
 * optionally paired with cross-hatched danger strokes for bosses and telegraphs.
 */
export function getShapeMarkerSvg(
  shape: ShapeMarkerKind,
  sizeOrOptions?: number | ShapeMarkerOptions,
  color?: string,
  accessibleTitle?: string,
): string {
  const opts: ShapeMarkerOptions =
    typeof sizeOrOptions === "number"
      ? { size: sizeOrOptions, color, title: accessibleTitle }
      : (sizeOrOptions ?? {});
  const s = sanitizeSize(opts.size, 14);
  const fill = sanitizeSvgColor(
    opts.color ?? color,
    shape === "circle"
      ? "#34d399"
      : shape === "triangle"
        ? "#f97316"
        : shape === "diamond"
          ? "#38bdf8"
          : "#fb7185",
  );
  const danger = Boolean(opts.danger);
  const title = opts.title ?? accessibleTitle;
  const hatch = danger
    ? `<path d="M7.5 16.5l9-9M7.5 12l4.5-4.5M12 16.5l4.5-4.5" stroke="#0f172a" stroke-width="1.5" stroke-linecap="round"/>`
    : "";

  switch (shape) {
    case "circle":
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.2" fill="${fill}" stroke="#ffffff" stroke-width="2.2"/>${hatch}`,
        s,
        "0 0 24 24",
        title,
      );
    case "triangle":
      return wrapSvg(
        `<polygon points="12,3.4 20.8,19.4 3.2,19.4" fill="${fill}" stroke="#ffffff" stroke-width="2.1" stroke-linejoin="round"/>${hatch}`,
        s,
        "0 0 24 24",
        title,
      );
    case "diamond":
      return wrapSvg(
        `<polygon points="12,2.8 21.2,12 12,21.2 2.8,12" fill="${fill}" stroke="#ffffff" stroke-width="2.1" stroke-linejoin="round"/>${hatch}`,
        s,
        "0 0 24 24",
        title,
      );
    case "square":
      if (danger) {
        return wrapSvg(
          `<polygon points="12,1.6 22.4,12 12,22.4 1.6,12" fill="#0f172a" stroke="#0f172a" stroke-width="1.2" stroke-linejoin="round"/>
           <polygon points="12,3 21,12 12,21 3,12" fill="#7f1d1d" stroke="#fca5a5" stroke-width="1.7" stroke-linejoin="round"/>
           <path d="M12 7.4v5.6" stroke="#f4efe4" stroke-width="2.3" stroke-linecap="round"/>
           <circle cx="12" cy="16.2" r="1.3" fill="#f4efe4"/>`,
          s,
          "0 0 24 24",
          title,
        );
      }
      return wrapSvg(
        `<rect x="4" y="4" width="16" height="16" rx="2.4" fill="${fill}" stroke="#ffffff" stroke-width="2.1"/>`,
        s,
        "0 0 24 24",
        title,
      );
  }
}

/**
 * Clean flat vector SVG icons for the Left-Blade Lobby mode buttons and Codex trigger.
 */
export function getModeSvgIcon(
  mode: LobbyModeIconId,
  size = 18,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 18);
  switch (mode) {
    case "skirmish":
      return wrapSvg(
        `<path d="M5 19L18.4 5.6M14.6 4.8l4.4.4-.4 4.4" stroke="#f4efe4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M19 19L5.6 5.6M9.4 4.8l-4.4.4.4 4.4" stroke="#1e1810" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="M6.6 14.2l3 3M17.4 14.2l-3 3" stroke="#1e1810" stroke-width="2" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "gauntlet":
      return wrapSvg(
        `<polygon points="12,2.6 19.6,6.8 19.6,17.2 12,21.4 4.4,17.2 4.4,6.8" fill="#c89c54" fill-opacity="0.24" stroke="#f5b942" stroke-width="1.7" stroke-linejoin="round"/>
         <path d="M8.2 15.2L12 7.2l3.8 8H8.2z" fill="#fb923c" stroke="#fef3c7" stroke-width="1.3" stroke-linejoin="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "online":
      return wrapSvg(
        `<circle cx="12" cy="12" r="8.6" stroke="#38bdf8" stroke-width="1.7"/>
         <ellipse cx="12" cy="12" rx="4.2" ry="8.6" stroke="#c89c54" stroke-width="1.5"/>
         <path d="M3.8 12h16.4" stroke="#38bdf8" stroke-width="1.5"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "daily":
      return wrapSvg(
        `<polygon points="12,2.6 14.8,8.6 21.4,9.4 16.5,14 17.8,20.6 12,17.4 6.2,20.6 7.5,14 2.6,9.4 9.2,8.6" fill="#f59e0b" fill-opacity="0.34" stroke="#fde047" stroke-width="1.6" stroke-linejoin="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "codex":
      return wrapSvg(
        `<path d="M4.2 5.4c2.8-1.2 5.4-1.2 7.8.4v13.2c-2.4-1.4-5-1.4-7.8-.2z" fill="#1e293b" stroke="#c89c54" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M19.8 5.4c-2.8-1.2-5.4-1.2-7.8.4v13.2c2.4-1.4 5-1.4 7.8-.2z" fill="#0f172a" stroke="#f5b942" stroke-width="1.6" stroke-linejoin="round"/>
         <path d="M6.8 9.2h2.8M6.8 12.2h2.8M14.4 9.2h2.8M14.4 12.2h2.8" stroke="#38bdf8" stroke-width="1.3" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "quick_match":
      return wrapSvg(
        `<path d="M13.6 2.6L5.4 13h5.4l-1.4 8.4 9.2-11h-5.4z" fill="#34d399" stroke="#ecfdf5" stroke-width="1.4" stroke-linejoin="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
  }
}

/**
 * Vector SVG combat badges for the 3 Elite Guild enemy archetypes.
 */
export function getArchetypeSvgIcon(
  archetype: EnemyArchetypeId,
  size = 16,
  accessibleTitle?: string,
): string {
  const s = sanitizeSize(size, 16);
  switch (archetype) {
    case "guild_sniper":
      return wrapSvg(
        `<circle cx="12" cy="12" r="7.4" stroke="#38bdf8" stroke-width="1.7"/>
         <path d="M12 2.4v3.4M12 18.2v3.4M2.4 12h3.4M18.2 12h3.4" stroke="#f5b942" stroke-width="1.7" stroke-linecap="round"/>
         <circle cx="12" cy="12" r="2" fill="#fb7185"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "guild_demolisher":
      return wrapSvg(
        `<circle cx="10.8" cy="13.8" r="6" fill="#9a3412" stroke="#f97316" stroke-width="1.6"/>
         <path d="M14.6 8.8l2.2-2.2" stroke="#fde047" stroke-width="2" stroke-linecap="round"/>
         <circle cx="18.6" cy="5.4" r="2" fill="#fb7185"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
    case "guild_sapper":
      return wrapSvg(
        `<path d="M3.4 10h4.2l11.8 2-11.8 3.6H3.4z" fill="#15803d" stroke="#34d399" stroke-width="1.5" stroke-linejoin="round"/>
         <path d="M9.4 10.6l1.2 4.2M12.6 11.1l1 3.3" stroke="#fde68a" stroke-width="1.5" stroke-linecap="round"/>`,
        s,
        "0 0 24 24",
        accessibleTitle,
      );
  }
}

