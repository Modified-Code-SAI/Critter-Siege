import { describe, expect, it } from "vitest";
import {
  HARDPOINT_SLOTS,
  MUTATION_IDS,
  OVERDRIVE_GADGET_IDS,
  SPECIES_IDS,
  STANDARD_GADGET_IDS,
  type GadgetId,
} from "@critter/shared";
import {
  UI_ICON_NAMES,
  getGadgetSvgIcon,
  getMutationSvgIcon,
  getSlotSvgIcon,
  getSpeciesTraitIcon,
  getUiIcon,
} from "../src/ui/icons.js";

const RAW_EMOJI_RE = /\p{Extended_Pictographic}/u;
const HEX_COLOR_RE = /#[0-9a-fA-F]{6}\b/g;

function assertValidMultiToneSvg(svg: string, expectedSize: number): void {
  const trimmed = svg.trim();
  expect(trimmed.startsWith("<svg ")).toBe(true);
  expect(trimmed.endsWith("</svg>")).toBe(true);
  expect(trimmed).toContain('viewBox="0 0 24 24"');
  expect(trimmed).toContain(`width="${expectedSize}"`);
  expect(trimmed).toContain(`height="${expectedSize}"`);
  expect(trimmed).toContain('aria-hidden="true"');
  expect(RAW_EMOJI_RE.test(trimmed)).toBe(false);

  const colors = new Set(
    (trimmed.match(HEX_COLOR_RE) ?? []).map((c) => c.toLowerCase()),
  );
  expect(colors.size).toBeGreaterThanOrEqual(2);
}

describe("Custom Multi-Tone Stylized SVG Icon Library (icons.ts)", () => {
  it("renders unique, valid, multi-tone SVGs with zero emojis for all 14 standard and Overdrive gadgets", () => {
    const allGadgets: readonly GadgetId[] = [
      ...STANDARD_GADGET_IDS,
      ...OVERDRIVE_GADGET_IDS,
    ];
    expect(allGadgets).toHaveLength(14);

    const seen = new Set<string>();
    for (const gadgetId of allGadgets) {
      const svg = getGadgetSvgIcon(gadgetId);
      assertValidMultiToneSvg(svg, 24);
      seen.add(svg);
    }
    expect(seen.size).toBe(14);

    const resized = getGadgetSvgIcon("acorn_nuke", 32);
    assertValidMultiToneSvg(resized, 32);
  });

  it("renders unique, valid, multi-tone SVGs with zero emojis for all hardpoint mutations", () => {
    expect(MUTATION_IDS.length).toBeGreaterThanOrEqual(8);
    const seen = new Set<string>();
    for (const mutId of MUTATION_IDS) {
      const svg = getMutationSvgIcon(mutId);
      assertValidMultiToneSvg(svg, 24);
      seen.add(svg);
    }
    expect(seen.size).toBe(MUTATION_IDS.length);
  });

  it("renders unique, valid, multi-tone SVGs with zero emojis for all 4 hardpoint slots", () => {
    expect(HARDPOINT_SLOTS).toHaveLength(4);
    const seen = new Set<string>();
    for (const slot of HARDPOINT_SLOTS) {
      const svg = getSlotSvgIcon(slot);
      assertValidMultiToneSvg(svg, 18);
      seen.add(svg);
    }
    expect(seen.size).toBe(4);
  });

  it("renders unique, valid, multi-tone SVGs with zero emojis for all 6 playable species traits", () => {
    expect(SPECIES_IDS).toHaveLength(6);
    const seen = new Set<string>();
    for (const species of SPECIES_IDS) {
      const svg = getSpeciesTraitIcon(species);
      assertValidMultiToneSvg(svg, 14);
      seen.add(svg);
    }
    expect(seen.size).toBe(6);
  });

  it("renders unique, valid, multi-tone SVGs with zero emojis for every UI icon name", () => {
    expect(UI_ICON_NAMES).toHaveLength(24);
    expect(UI_ICON_NAMES).toContain("pause");
    expect(UI_ICON_NAMES).toContain("tutorial");
    expect(UI_ICON_NAMES).toContain("settings");
    const seen = new Set<string>();
    for (const name of UI_ICON_NAMES) {
      const svg = getUiIcon(name);
      assertValidMultiToneSvg(svg, 16);
      seen.add(svg);
    }
    expect(seen.size).toBe(UI_ICON_NAMES.length);

    // Clamps extreme/non-finite sizes safely
    assertValidMultiToneSvg(getUiIcon("fire", 20), 20);
    assertValidMultiToneSvg(getUiIcon("overdrive", Number.NaN), 16);
    assertValidMultiToneSvg(getUiIcon("coin", 2), 8);
  });
});
