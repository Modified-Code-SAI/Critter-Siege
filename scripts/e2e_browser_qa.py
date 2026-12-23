#!/usr/bin/env python3
"""
Critter Siege — Automated Live Browser Multi-Viewport, Visual, 6-Frame Motion,
Gameplay Video & Multi-Tab WebSocket E2E QA Suite.

Runs 7 automated Playwright gates against a live Critter Siege unified server:
  - Gate A: Title Screen (Beat 1) & Staging (Beat 2) @ 1280x720
            -> 01_live_lobby.png, 01b_live_staging.png, chrome_ui_hud_and_menu.png
  - Gate B: Skirmish HUD Budget, 6-Frame Motion & WebM Video @ 1280x720
            -> 02_live_skirmish.png, chrome_overall_gameplay.png,
               motion_frame_0..5.png, live_motion_filmstrip.png, live_gameplay_clip.webm
  - Gate C: Stage 4 Boss, Low vs High Mood Parity, 4 Look-Dev Plates & Scene Fidelity @ 1280x720
            -> 03_live_boss.png, low_tier_mood.png, high_tier_mood.png,
               chrome_environment_vista.png, chrome_environment_detail.png,
               chrome_character_hero.png, chrome_character_action_roster.png,
               scene_fidelity_audit.json
  - Gate D: Live Multi-Tab WebSocket Sync (2p Co-op Gauntlet -> HOST_TRANSFERRED)
            -> 07_live_coop_sync.png
  - Gate E: Steam Deck 1280x800 Minimum Font Size (>= 12px) Check
            -> 05_live_deck_1280x800.png
  - Gate F: Mobile Portrait 390x844 Overflow, Overlap & >= 44px Tap Targets
            -> 04_live_mobile_390x844.png
  - Gate G: Ultrawide 5120x1440 (32:9) [data-aaa-hud-safezone] Clamp (<= 2564px)
            -> 06_live_ultrawide_5120x1440.png

Writes `<out-dir>/e2e_report.json` and exits 0 only if all 7 gates pass.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageDraw, ImageStat
from playwright.sync_api import Browser, BrowserContext, Page, Route, WebSocket, sync_playwright


CHROME_ARGS = [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--autoplay-policy=no-user-gesture-required",
]

ROOM_CODE_RE = re.compile(r"^[A-Z]{4}$")


@dataclass
class PageDiagnostics:
    pageerrors: list[str] = field(default_factory=list)
    console_errors: list[str] = field(default_factory=list)
    failed_requests: list[str] = field(default_factory=list)
    http_errors: list[str] = field(default_factory=list)
    ws_messages: list[dict[str, Any]] = field(default_factory=list)
    ws_urls: list[str] = field(default_factory=list)
    stubbed_external_fonts: int = 0

    def has_errors(self) -> bool:
        return bool(
            self.pageerrors
            or self.console_errors
            or self.failed_requests
            or self.http_errors
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "pageerrorCount": len(self.pageerrors),
            "pageerrors": self.pageerrors[:10],
            "consoleErrorCount": len(self.console_errors),
            "consoleErrors": self.console_errors[:10],
            "failedRequestCount": len(self.failed_requests),
            "failedRequests": self.failed_requests[:10],
            "httpErrorCount": len(self.http_errors),
            "httpErrors": self.http_errors[:10],
            "wsMessageCount": len(self.ws_messages),
            "stubbedExternalFonts": self.stubbed_external_fonts,
        }


def is_external_font_url(url: str) -> bool:
    return "fonts.googleapis.com" in url or "fonts.gstatic.com" in url


def attach_monitors(
    context: BrowserContext,
    page: Page,
    base_url: str,
    diag: PageDiagnostics,
) -> None:
    base_origin = urllib.parse.urlparse(base_url).netloc

    def handle_external_font(route: Route) -> None:
        diag.stubbed_external_fonts += 1
        route.fulfill(status=200, content_type="text/css", body="")

    context.route("**://fonts.googleapis.com/**", handle_external_font)
    context.route("**://fonts.gstatic.com/**", handle_external_font)

    def on_pageerror(err: Any) -> None:
        diag.pageerrors.append(str(err))

    def on_console(msg: Any) -> None:
        if msg.type == "error":
            text = msg.text or ""
            if is_external_font_url(text):
                return
            diag.console_errors.append(text)

    def on_requestfailed(req: Any) -> None:
        url = req.url or ""
        if is_external_font_url(url):
            return
        failure = req.failure or "unknown"
        if "/ws" in url and "aborted" in str(failure).lower():
            return
        diag.failed_requests.append(f"{req.method} {url} -> {failure}")

    def on_response(res: Any) -> None:
        url = res.url or ""
        if is_external_font_url(url):
            return
        parsed = urllib.parse.urlparse(url)
        if parsed.netloc == base_origin and res.status >= 400:
            diag.http_errors.append(f"HTTP {res.status} {url}")

    def on_websocket(ws: WebSocket) -> None:
        diag.ws_urls.append(ws.url)

        def on_frame_received(payload: Any) -> None:
            if isinstance(payload, bytes):
                try:
                    raw = payload.decode("utf-8")
                except Exception:
                    return
            elif isinstance(payload, str):
                raw = payload
            else:
                return
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    diag.ws_messages.append(parsed)
            except Exception:
                return

        ws.on("framereceived", on_frame_received)

    page.on("pageerror", on_pageerror)
    page.on("console", on_console)
    page.on("requestfailed", on_requestfailed)
    page.on("response", on_response)
    page.on("websocket", on_websocket)


def wait_raf_frames(page: Page, count: int = 4) -> None:
    page.evaluate(
        """(n) => new Promise((resolve) => {
            let remaining = Math.max(1, n);
            const step = () => {
                remaining -= 1;
                if (remaining <= 0) resolve();
                else requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        })""",
        count,
    )


def analyze_image(img: Image.Image, crop_box: tuple[int, int, int, int] | None = None) -> dict[str, Any]:
    rgb = img.convert("RGB")
    target = rgb.crop(crop_box) if crop_box else rgb
    stat = ImageStat.Stat(target)
    mean_rgb = [round(v, 2) for v in stat.mean]
    stddev_rgb = [round(v, 2) for v in stat.stddev]
    avg_stddev = sum(stat.stddev) / 3.0
    non_blank = avg_stddev > 2.5 and max(stat.mean) > 4.0 and min(stat.mean) < 252.0
    return {
        "width": target.width,
        "height": target.height,
        "meanRgb": mean_rgb,
        "stddevRgb": stddev_rgb,
        "avgStddev": round(avg_stddev, 2),
        "nonBlank": non_blank,
    }


def mean_abs_diff(img_a: Image.Image, img_b: Image.Image) -> float:
    a = img_a.convert("RGB")
    b = img_b.convert("RGB")
    if a.size != b.size:
        b = b.resize(a.size)
    diff = ImageChops.difference(a, b)
    stat = ImageStat.Stat(diff)
    return sum(stat.mean) / 3.0


def stitch_motion_filmstrip(
    frames: list[Image.Image],
    pair_diffs: list[float],
    labels: list[str],
    out_path: Path,
) -> None:
    cols = 3
    rows = 2
    tile_w = 480
    tile_h = 270
    header_h = 34
    pad = 8
    sheet_w = cols * tile_w + (cols + 1) * pad
    sheet_h = rows * (tile_h + header_h) + (rows + 1) * pad

    sheet = Image.new("RGB", (sheet_w, sheet_h), (14, 18, 27))
    draw = ImageDraw.Draw(sheet)

    for idx, frame in enumerate(frames[:6]):
        r = idx // cols
        c = idx % cols
        x0 = pad + c * (tile_w + pad)
        y0 = pad + r * (tile_h + header_h + pad)
        resized = frame.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        sheet.paste(resized, (x0, y0 + header_h))
        draw.rectangle([x0, y0, x0 + tile_w - 1, y0 + header_h - 1], fill=(23, 29, 42))
        diff_note = f" | MAD={pair_diffs[idx - 1]:.2f}" if idx > 0 and idx - 1 < len(pair_diffs) else " | BASE"
        label_text = f"F{idx}: {labels[idx]}{diff_note}"
        draw.text((x0 + 8, y0 + 10), label_text, fill=(212, 161, 78))
        draw.rectangle([x0, y0, x0 + tile_w - 1, y0 + header_h + tile_h - 1], outline=(78, 108, 140), width=1)

    sheet.save(out_path, format="PNG")


def get_canvas_metrics(page: Page) -> dict[str, Any]:
    return page.evaluate(
        """() => {
            const canvas = document.querySelector("canvas");
            if (!canvas) return { found: false, width: 0, height: 0 };
            const rect = canvas.getBoundingClientRect();
            return {
                found: true,
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                attrWidth: canvas.width,
                attrHeight: canvas.height,
            };
        }"""
    )


def call_inspect_game(page: Page) -> dict[str, Any] | None:
    return page.evaluate(
        """() => {
            if (typeof window.inspectGame === "function") {
                try {
                    return window.inspectGame();
                } catch (err) {
                    return { __error: String(err) };
                }
            }
            return null;
        }"""
    )


def fallback_hud_budget(page: Page) -> dict[str, Any]:
    return page.evaluate(
        """() => {
            const hudRoot = document.querySelector("#hud-root") || document.body;
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const viewArea = vw * vh;
            const visibleNodes = Array.from(hudRoot.querySelectorAll("*")).filter((el) => {
                const style = window.getComputedStyle(el);
                if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.05) {
                    return false;
                }
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });
            const rawText = (hudRoot.innerText || "").trim();
            const words = rawText ? rawText.split(/\\s+/).filter(Boolean) : [];
            let covered = 0;
            const panels = hudRoot.querySelectorAll(
                ".cs-hud-corner, .cs-turn-pill, .cs-action-bar, .cs-gadget-dock, .cs-boss-bar, .cs-gauntlet-header, .cs-coach-pill"
            );
            panels.forEach((el) => {
                const style = window.getComputedStyle(el);
                if (style.display === "none" || style.visibility === "hidden") return;
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0 && r.width < vw * 0.95 && r.height < vh * 0.95) {
                    covered += r.width * r.height;
                }
            });
            return {
                hudWordCount: words.length,
                hudCoverageRatio: Math.min(1, covered / Math.max(1, viewArea)),
                visibleElementCount: visibleNodes.length,
            };
        }"""
    )


def wait_until(
    predicate,
    timeout_sec: float = 15.0,
    interval_sec: float = 0.15,
    pump_pages: list[Page] | None = None,
) -> bool:
    deadline = time.monotonic() + timeout_sec
    step_ms = max(25, int(interval_sec * 1000))
    while time.monotonic() < deadline:
        if predicate():
            return True
        if pump_pages:
            pumped = False
            for pg in pump_pages:
                try:
                    if not pg.is_closed():
                        pg.wait_for_timeout(step_ms)
                        pumped = True
                except Exception:
                    pass
            if not pumped:
                time.sleep(interval_sec)
        else:
            time.sleep(interval_sec)
    return bool(predicate())


def wait_for_glbs(
    page: Page,
    min_count: int = 1,
    min_skinned: int = 0,
    require_hero: bool = False,
    timeout_sec: float = 12.0,
) -> int:
    """Wait until Meshopt+WebP GLBs (and rigged SkinnedMeshes/lobby hero) have finished attaching."""
    count = 0
    def _ready() -> bool:
        nonlocal count
        insp = call_inspect_game(page) or {}
        sf = insp.get("sceneFidelity") or {}
        count = int(sf.get("glbPropOrRigCount", 0))
        skinned = int(sf.get("skinnedMeshCount", 0))
        hero_ok = (not require_hero) or bool(sf.get("heroGlbReady", False))
        return count >= min_count and skinned >= min_skinned and hero_ok
    wait_until(_ready, timeout_sec=timeout_sec, interval_sec=0.25, pump_pages=[page])
    page.evaluate("() => window.stepGame && window.stepGame(32)")
    wait_raf_frames(page, 6)
    return count


def open_online_drawer(page: Page) -> None:
    """Open the online multiplayer drawer across both Title Beat 1 and Staging Beat 2."""
    if page.locator('[data-action="create-room"]').count() > 0:
        return
    if page.locator('[data-action="enter-staging"][data-stage-mode="online"]').count() > 0:
        page.locator('[data-action="enter-staging"][data-stage-mode="online"]').first.click()
        page.wait_for_selector('[data-action="create-room"]', timeout=10_000)
        return
    if page.locator('[data-action="toggle-mp"]').count() > 0:
        page.locator('[data-action="toggle-mp"]').first.click()
        page.wait_for_selector('[data-action="create-room"]', timeout=10_000)


# ============================================================================
# GATE A: Title Screen (Beat 1) & Squad Staging (Beat 2) @ 1280x720
# ============================================================================
def run_gate_a_lobby(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    context = browser.new_context(viewport={"width": 1280, "height": 720})
    page = context.new_page()
    attach_monitors(context, page, base_url, diag)

    try:
        page.goto(f"{base_url}/?agent=1&scene=lobby&quality=high", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        page.wait_for_selector('[data-ref="lobby-blade"], .cs-title-stage', timeout=15_000)
        wait_raf_frames(page, 12)
        glb_count = wait_for_glbs(page, min_count=6, min_skinned=6, require_hero=True, timeout_sec=22.0)
        time.sleep(0.6)
        wait_raf_frames(page, 6)

        canvas = get_canvas_metrics(page)
        shot_path = out_dir / "01_live_lobby.png"
        png_bytes = page.screenshot(path=str(shot_path), type="png")
        img = Image.open(io.BytesIO(png_bytes))
        img.save(out_dir / "chrome_ui_hud_and_menu.png", format="PNG")
        full_stats = analyze_image(img)
        right_viewport_stats = analyze_image(img, (520, 60, 1240, 660))

        # Verify Beat 1 -> Beat 2 Staging transition
        staging_found = False
        if page.locator('[data-action="enter-staging"][data-stage-mode="skirmish"]').count() > 0:
            page.locator('[data-action="enter-staging"][data-stage-mode="skirmish"]').first.click()
            page.wait_for_selector('[data-lobby-beat="staging"]', timeout=8_000)
            page.mouse.move(10, 10)
            wait_raf_frames(page, 6)
            page.screenshot(path=str(out_dir / "01b_live_staging.png"), type="png")
            staging_found = True

        reasons = []
        if diag.has_errors():
            reasons.append("Uncaught pageerror, console error, or failed local request detected")
        if glb_count < 1:
            reasons.append("No sculpted AntiMeshy GLBs attached in Lobby scene (Meshopt/WebP load failure)")
        if not canvas.get("found") or canvas["width"] <= 0 or canvas["height"] <= 0:
            reasons.append(f"Invalid canvas bounding box: {canvas}")
        if not full_stats["nonBlank"]:
            reasons.append(f"Lobby screenshot appears blank: {full_stats}")
        if not right_viewport_stats["nonBlank"]:
            reasons.append(f"Right-side 3D lobby showcase appears blank: {right_viewport_stats}")
        if not staging_found:
            reasons.append("Beat 1 -> Beat 2 Staging Panel transition failed")

        return {
            "gate": "A_lobby_title_and_staging_1280x720",
            "passed": len(reasons) == 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "screenshot": str(shot_path),
            "stagingScreenshot": str(out_dir / "01b_live_staging.png"),
            "canvas": canvas,
            "imageStats": full_stats,
            "right3dShowcaseStats": right_viewport_stats,
            "diagnostics": diag.to_dict(),
            "failureReasons": reasons,
        }
    finally:
        context.close()


# ============================================================================
# GATE B: Skirmish HUD Budget, 6-Frame Motion & Gameplay Video @ 1280x720
# ============================================================================
def run_gate_b_skirmish_motion(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    video_dir = Path(tempfile.mkdtemp(prefix="cs_e2e_vid_"))
    t_ctx_open = time.monotonic()
    context = browser.new_context(
        viewport={"width": 1280, "height": 720},
        record_video_dir=str(video_dir),
        record_video_size={"width": 1280, "height": 720},
    )
    page = context.new_page()
    attach_monitors(context, page, base_url, diag)

    video_path_out = out_dir / "live_gameplay_clip.webm"
    try:
        page.goto(f"{base_url}/?agent=1&scene=skirmish&quality=high", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(page, 12)
        wait_for_glbs(page, min_count=6, min_skinned=2, timeout_sec=22.0)
        time.sleep(0.6)
        t_gameplay_start = time.monotonic()

        inspect = call_inspect_game(page)
        if not inspect or inspect.get("phase") == "LOBBY":
            page.evaluate('() => window.loadSceneBookmark && window.loadSceneBookmark("skirmish")')
            wait_raf_frames(page, 12)
            time.sleep(1.0)
            inspect = call_inspect_game(page)

        canvas = get_canvas_metrics(page)
        hud_fallback = fallback_hud_budget(page)
        hud_word_count = (
            inspect.get("hudWordCount")
            if isinstance(inspect, dict) and isinstance(inspect.get("hudWordCount"), (int, float))
            else hud_fallback["hudWordCount"]
        )
        hud_coverage_ratio = (
            inspect.get("hudCoverageRatio")
            if isinstance(inspect, dict) and isinstance(inspect.get("hudCoverageRatio"), (int, float))
            else hud_fallback["hudCoverageRatio"]
        )
        open_viewport_ratio = round(1.0 - float(hud_coverage_ratio), 4)

        skirmish_path = out_dir / "02_live_skirmish.png"
        skirmish_bytes = page.screenshot(path=str(skirmish_path), type="png")
        skirmish_img = Image.open(io.BytesIO(skirmish_bytes))
        skirmish_img.save(out_dir / "chrome_overall_gameplay.png", format="PNG")
        skirmish_stats = analyze_image(skirmish_img)

        frames: list[Image.Image] = [skirmish_img]
        labels = [
            "Initial Skirmish",
            "Move Forward+Right",
            "Orbit Camera + Move",
            "Aim Charge Hold",
            "Fire Release",
            "Projectile Flight",
        ]

        def step_and_snap() -> Image.Image:
            page.evaluate('() => window.stepGame && window.stepGame(220)')
            wait_raf_frames(page, 5)
            return Image.open(io.BytesIO(page.screenshot(type="png")))

        page.mouse.click(640, 360)
        time.sleep(0.15)
        try:
            slot_btn = page.locator('[data-slot="1"], [data-slot="2"]').first
            if slot_btn.count() > 0:
                slot_btn.click(timeout=1500)
                time.sleep(0.08)
        except Exception:
            pass

        page.keyboard.down("KeyD")
        page.keyboard.down("KeyW")
        time.sleep(0.45)
        frames.append(step_and_snap())
        page.keyboard.up("KeyD")
        page.keyboard.up("KeyW")

        page.mouse.move(640, 360)
        page.mouse.down(button="right")
        page.mouse.move(860, 320, steps=8)
        page.mouse.up(button="right")
        page.keyboard.down("KeyQ")
        time.sleep(0.35)
        page.keyboard.up("KeyQ")
        frames.append(step_and_snap())

        page.keyboard.down("KeyE")
        time.sleep(0.25)
        page.keyboard.up("KeyE")
        page.keyboard.down("Space")
        time.sleep(0.38)
        frames.append(step_and_snap())

        page.keyboard.up("Space")
        time.sleep(0.35)
        frames.append(step_and_snap())

        page.mouse.move(640, 360)
        page.mouse.down(button="right")
        page.mouse.move(460, 390, steps=6)
        page.mouse.up(button="right")
        time.sleep(0.55)
        frames.append(step_and_snap())

        for idx, fr in enumerate(frames[:6]):
            fr.convert("RGB").save(out_dir / f"motion_frame_{idx}.png", format="PNG")

        inspect_post = page.evaluate('() => window.inspectGame ? window.inspectGame() : null')
        if isinstance(inspect, dict) and isinstance(inspect_post, dict) and "audioStats" in inspect_post:
            inspect["audioStats"] = inspect_post["audioStats"]

        pair_diffs = [
            round(mean_abs_diff(frames[i], frames[i + 1]), 3)
            for i in range(len(frames) - 1)
        ]
        max_mad = max(pair_diffs) if pair_diffs else 0.0
        avg_mad = round(sum(pair_diffs) / max(1, len(pair_diffs)), 3)

        filmstrip_path = out_dir / "live_motion_filmstrip.png"
        stitch_motion_filmstrip(frames, pair_diffs, labels, filmstrip_path)

        reasons = []
        if diag.has_errors():
            reasons.append("Uncaught pageerror, console error, or failed local request detected")
        if inspect is None:
            reasons.append("window.inspectGame() is not exposed under ?agent=1")
        elif inspect.get("__error"):
            reasons.append(f"window.inspectGame() threw: {inspect['__error']}")
        if not canvas.get("found") or canvas["width"] <= 0 or canvas["height"] <= 0:
            reasons.append(f"Invalid canvas bounding box: {canvas}")
        if not skirmish_stats["nonBlank"]:
            reasons.append(f"Skirmish screenshot appears blank: {skirmish_stats}")
        if hud_word_count > 28:
            reasons.append(f"HUD word count {hud_word_count} exceeds budget <= 28")
        if open_viewport_ratio < 0.82:
            reasons.append(
                f"Open viewport ratio {open_viewport_ratio:.3f} below floor 0.82 (hudCoverageRatio={hud_coverage_ratio})"
            )
        if avg_mad < 1.25 or max_mad < 1.25:
            reasons.append(
                f"Insufficient inter-frame pixel motion (avg_mad={avg_mad}, max_mad={max_mad}, diffs={pair_diffs})"
            )

        vid_obj = page.video
        context.close()
        if vid_obj is not None:
            raw_vid = Path(vid_obj.path())
            if raw_vid.exists():
                trim_sec = max(0.0, t_gameplay_start - t_ctx_open - 0.15)
                ffmpeg = shutil.which("ffmpeg")
                if ffmpeg and trim_sec > 0.2:
                    cmd = [
                        ffmpeg, "-y",
                        "-ss", f"{trim_sec:.2f}",
                        "-i", str(raw_vid),
                        "-vf", "scale=1280:720",
                        "-c:v", "libvpx",
                        "-b:v", "2500k",
                        "-crf", "16",
                        "-cpu-used", "4",
                        "-an",
                        str(video_path_out),
                    ]
                    res = subprocess.run(cmd, capture_output=True, timeout=60)
                    if res.returncode != 0 or not video_path_out.exists() or video_path_out.stat().st_size < 10_000:
                        shutil.copy2(raw_vid, video_path_out)
                else:
                    shutil.copy2(raw_vid, video_path_out)
        shutil.rmtree(video_dir, ignore_errors=True)

        if not video_path_out.exists() or video_path_out.stat().st_size < 10_000:
            reasons.append("Gameplay WebM clip failed to record or is unexpectedly small")

        return {
            "gate": "B_skirmish_hud_motion_and_video_1280x720",
            "passed": len(reasons) == 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "screenshot": str(skirmish_path),
            "filmstrip": str(filmstrip_path),
            "video": str(video_path_out),
            "canvas": canvas,
            "imageStats": skirmish_stats,
            "hudWordCount": hud_word_count,
            "hudCoverageRatio": round(float(hud_coverage_ratio), 4),
            "openViewportPercent": round(open_viewport_ratio * 100.0, 2),
            "meetsTarget85PercentOpen": open_viewport_ratio >= 0.85,
            "motionPairwiseMad": pair_diffs,
            "motionAvgMad": avg_mad,
            "motionMaxMad": max_mad,
            "inspect": inspect,
            "diagnostics": diag.to_dict(),
            "failureReasons": reasons,
        }
    finally:
        try:
            context.close()
        except Exception:
            pass
        shutil.rmtree(video_dir, ignore_errors=True)


# ============================================================================
# GATE C: Boss, Low vs High Mood Parity, 4 Look-Dev Plates & Scene Fidelity
# ============================================================================
def run_gate_c_boss_plates_and_fidelity(
    browser: Browser, base_url: str, out_dir: Path
) -> dict[str, Any]:
    t0 = time.monotonic()
    reasons: list[str] = []
    diag = PageDiagnostics()
    ctx = browser.new_context(viewport={"width": 1280, "height": 720})
    page = ctx.new_page()
    attach_monitors(ctx, page, base_url, diag)

    boss_info: dict[str, Any] = {}
    plate_stats: dict[str, Any] = {}
    fidelity_audit: dict[str, Any] = {}
    try:
        # 1. Stage 4 Ironback Boss
        page.goto(f"{base_url}/?agent=1&scene=boss&quality=high", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(page, 12)
        wait_for_glbs(page, min_count=1, timeout_sec=14.0)
        time.sleep(0.8)
        inspect = call_inspect_game(page)
        if not inspect or not inspect.get("hasBoss"):
            page.evaluate('() => window.loadSceneBookmark && window.loadSceneBookmark("boss")')
            wait_raf_frames(page, 12)
            wait_for_glbs(page, min_count=1, timeout_sec=14.0)
            time.sleep(0.8)
            inspect = call_inspect_game(page)

        boss_bytes = page.screenshot(path=str(out_dir / "03_live_boss.png"), type="png")
        boss_stats = analyze_image(Image.open(io.BytesIO(boss_bytes)))
        has_boss = bool(isinstance(inspect, dict) and inspect.get("hasBoss") is True)
        if not has_boss:
            reasons.append(f"Boss scene inspectGame().hasBoss is not True: {inspect}")
        if not boss_stats["nonBlank"]:
            reasons.append(f"Boss scene screenshot appears blank: {boss_stats}")
        boss_info = {"hasBoss": has_boss, "bossHp": (inspect or {}).get("bossHp"), "imageStats": boss_stats}

        # 2. Capture genuine 3D Look-Dev parity plates
        for bm, filename in (
            ("vista", "chrome_environment_vista.png"),
            ("detail", "chrome_environment_detail.png"),
            ("hero", "chrome_character_hero.png"),
            ("roster", "chrome_character_action_roster.png"),
        ):
            page.evaluate(f'() => window.loadSceneBookmark && window.loadSceneBookmark("{bm}")')
            wait_raf_frames(page, 10)
            wait_for_glbs(
                page,
                min_count=1,
                min_skinned=7 if bm == "roster" else (2 if bm == "hero" else 0),
                timeout_sec=24.0 if bm in ("hero", "roster") else 12.0,
            )
            time.sleep(0.4)
            raw = page.screenshot(path=str(out_dir / filename), type="png")
            st = analyze_image(Image.open(io.BytesIO(raw)))
            plate_stats[bm] = st
            if not st["nonBlank"]:
                reasons.append(f"Look-Dev plate {filename} appears blank")

        # 3. Record real Scene Fidelity Audit from active high-tier skirmish (plus roster skinned count)
        roster_inspect = call_inspect_game(page) or {}
        roster_sf = roster_inspect.get("sceneFidelity") or {}
        page.goto(f"{base_url}/?agent=1&scene=skirmish&quality=high", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(page, 12)
        wait_for_glbs(page, min_count=6, min_skinned=2, timeout_sec=22.0)
        time.sleep(0.4)
        skirmish_inspect = call_inspect_game(page) or {}
        sf = skirmish_inspect.get("sceneFidelity") or {}
        visible_ucx = int(sf.get("visibleUcxCount", 0))
        mesh_count = int(sf.get("meshCount", 0))
        glb_count = int(sf.get("glbPropOrRigCount", 0))
        fidelity_audit = {
            "schema_version": 1,
            "sampled_scene": "skirmish_high",
            "mesh_count": mesh_count,
            "instanced_mesh_count": int(sf.get("instancedMeshCount", 0)),
            "skinned_mesh_count": int(sf.get("skinnedMeshCount", 0)),
            "roster_skinned_mesh_count": int(roster_sf.get("skinnedMeshCount", 0)),
            "glb_prop_or_rig_count": glb_count,
            "visible_ucx_proxies_detected": visible_ucx > 0,
            "primitive_mannequins_detected": glb_count == 0,
            "foliage_cards": int(skirmish_inspect.get("foliageCards", 0)),
            "watchtower_count": int(skirmish_inspect.get("watchtowerCount", 0)),
            "intact_bridges": int(skirmish_inspect.get("intactBridges", 0)),
        }
        (out_dir / "scene_fidelity_audit.json").write_text(
            json.dumps(fidelity_audit, indent=2) + "\n", encoding="utf-8"
        )
        if visible_ucx > 0:
            reasons.append(f"Detected {visible_ucx} visible UCX_ collision proxies")
        if glb_count == 0:
            reasons.append("Zero sculpted AntiMeshy GLBs detected in scene graph (fell back to primitives)")
        if mesh_count == 0:
            reasons.append("Scene reported zero rendered meshes")
    finally:
        ctx.close()

    # 4. Low vs High Tier Mood Survival parity
    mood_stats: dict[str, Any] = {}
    for q in ("low", "high"):
        q_ctx = browser.new_context(viewport={"width": 1280, "height": 720})
        q_page = q_ctx.new_page()
        q_diag = PageDiagnostics()
        attach_monitors(q_ctx, q_page, base_url, q_diag)
        try:
            q_page.goto(
                f"{base_url}/?agent=1&scene=skirmish&quality={q}",
                wait_until="domcontentloaded",
                timeout=30_000,
            )
            q_page.wait_for_selector("canvas", timeout=15_000)
            wait_raf_frames(q_page, 12)
            wait_for_glbs(q_page, min_count=6, min_skinned=2, timeout_sec=16.0)
            time.sleep(0.6)
            raw = q_page.screenshot(path=str(out_dir / f"{q}_tier_mood.png"), type="png")
            st = analyze_image(Image.open(io.BytesIO(raw)))
            insp = call_inspect_game(q_page) or {}
            mood_stats[q] = {"quality": insp.get("quality"), "imageStats": st, "errors": q_diag.to_dict()}
            if q_diag.has_errors():
                reasons.append(f"{q}-tier mood capture had runtime errors")
            if not st["nonBlank"]:
                reasons.append(f"{q}-tier mood capture appears blank")
        finally:
            q_ctx.close()

    if diag.has_errors():
        reasons.append("Gate C boss/plates context had console/page/HTTP errors")

    return {
        "gate": "C_boss_plates_mood_and_fidelity_1280x720",
        "passed": len(reasons) == 0,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "boss": boss_info,
        "plateStats": plate_stats,
        "moodParity": mood_stats,
        "sceneFidelity": fidelity_audit,
        "diagnostics": diag.to_dict(),
        "failureReasons": reasons,
    }


# ============================================================================
# GATE E: Steam Deck 1280x800 Minimum Computed Font Size (>= 12px)
# ============================================================================
def run_gate_e_steam_deck_fonts(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    page = ctx.new_page()
    attach_monitors(ctx, page, base_url, diag)
    reasons: list[str] = []
    font_checks: dict[str, Any] = {}
    deck_shot = out_dir / "05_live_deck_1280x800.png"
    try:
        for scene_name in ("lobby", "skirmish"):
            page.goto(
                f"{base_url}/?agent=1&scene={scene_name}&quality=high",
                wait_until="domcontentloaded",
                timeout=30_000,
            )
            page.wait_for_selector("canvas", timeout=15_000)
            wait_raf_frames(page, 10)
            if scene_name == "skirmish":
                wait_for_glbs(page, min_count=4, min_skinned=2, timeout_sec=16.0)
                raw = page.screenshot(path=str(deck_shot), type="png")
                st = analyze_image(Image.open(io.BytesIO(raw)))
                if not st["nonBlank"]:
                    reasons.append(f"Steam Deck 1280x800 skirmish capture appears blank: {st}")
            res = page.evaluate(
                """() => {
                    const offenders = [];
                    const root = document.querySelector("#hud-root") || document.body;
                    for (const el of root.querySelectorAll("*")) {
                        const style = window.getComputedStyle(el);
                        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.05) continue;
                        const rect = el.getBoundingClientRect();
                        if (rect.width < 2 || rect.height < 2) continue;
                        const hasDirectText = Array.from(el.childNodes).some(
                            (n) => n.nodeType === Node.TEXT_NODE && (n.textContent || "").trim().length > 0
                        );
                        if (!hasDirectText) continue;
                        const px = parseFloat(style.fontSize || "0");
                        if (px > 0 && px < 11.9) {
                            offenders.push({
                                tag: el.tagName,
                                cls: (el.className || "").toString().slice(0, 48),
                                text: (el.textContent || "").trim().slice(0, 24),
                                fontSizePx: Number(px.toFixed(2)),
                            });
                        }
                    }
                    return { offenderCount: offenders.length, offenders: offenders.slice(0, 10) };
                }"""
            )
            font_checks[scene_name] = res
            if res["offenderCount"] > 0:
                reasons.append(f"Steam Deck 1280x800 {scene_name} has {res['offenderCount']} text node(s) < 12px: {res['offenders'][:3]}")
        if diag.has_errors():
            reasons.append("Steam Deck gate had console/page/HTTP errors")
    finally:
        ctx.close()

    return {
        "gate": "E_steam_deck_fonts_1280x800",
        "passed": len(reasons) == 0,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "fontChecks": font_checks,
        "diagnostics": diag.to_dict(),
        "failureReasons": reasons,
    }


# ============================================================================
# GATE F: Mobile Portrait 390x844 Overflow, Overlap & >= 44px Tap Targets
# ============================================================================
def run_gate_f_mobile_390x844(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        has_touch=True,
        is_mobile=True,
        device_scale_factor=2,
    )
    page = ctx.new_page()
    attach_monitors(ctx, page, base_url, diag)
    reasons: list[str] = []
    try:
        page.goto(f"{base_url}/?agent=1&scene=skirmish&quality=high", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(page, 12)
        wait_for_glbs(page, min_count=4, min_skinned=2, timeout_sec=16.0)
        time.sleep(0.6)

        metrics = page.evaluate(
            """() => {
                const vw = window.innerWidth;
                const sw = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
                const smallButtons = [];
                const hudRoot = document.querySelector("#hud-root") || document.body;
                for (const btn of hudRoot.querySelectorAll("button")) {
                    const style = window.getComputedStyle(btn);
                    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.05) continue;
                    const r = btn.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if (r.width < 43.5 || r.height < 43.5) {
                        smallButtons.push({
                            ref: btn.getAttribute("data-ref") || btn.getAttribute("data-action") || (btn.textContent || "").trim().slice(0, 18),
                            w: Math.round(r.width),
                            h: Math.round(r.height),
                        });
                    }
                }
                const touchEls = Array.from(document.querySelectorAll(".cs-touch-dpad, .cs-touch-actions, .cs-touch-stick"))
                    .filter((el) => {
                        const s = window.getComputedStyle(el);
                        const r = el.getBoundingClientRect();
                        return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
                    });
                const hudPanels = Array.from(document.querySelectorAll(".cs-top-bar, .cs-turn-pill, .cs-gadget-dock"))
                    .filter((el) => {
                        const s = window.getComputedStyle(el);
                        const r = el.getBoundingClientRect();
                        return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
                    });
                const overlaps = [];
                for (const t of touchEls) {
                    const tr = t.getBoundingClientRect();
                    for (const h of hudPanels) {
                        const hr = h.getBoundingClientRect();
                        const ox = Math.min(tr.right, hr.right) - Math.max(tr.left, hr.left);
                        const oy = Math.min(tr.bottom, hr.bottom) - Math.max(tr.top, hr.top);
                        if (ox > 4 && oy > 4) {
                            overlaps.push({ touch: t.className, hud: h.className, ox: Math.round(ox), oy: Math.round(oy) });
                        }
                    }
                }
                const clippedDockButtons = [];
                const dockRow = document.querySelector(".cs-dock-row");
                if (dockRow) {
                    for (const btn of dockRow.querySelectorAll("button")) {
                        const s = window.getComputedStyle(btn);
                        if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) continue;
                        const r = btn.getBoundingClientRect();
                        if (r.width === 0 || r.height === 0) continue;
                        if (r.left < 2 || r.right > vw - 2) {
                            clippedDockButtons.push({
                                ref: btn.getAttribute("data-ref") || (btn.textContent || "").trim().slice(0, 18),
                                left: Math.round(r.left),
                                right: Math.round(r.right),
                                vw,
                            });
                        }
                    }
                }
                return { innerWidth: vw, scrollWidth: sw, smallButtons: smallButtons.slice(0, 10), smallButtonCount: smallButtons.length, overlaps, clippedDockButtons };
            }"""
        )
        mob_bytes = page.screenshot(path=str(out_dir / "04_live_mobile_390x844.png"), type="png")
        mob_stats = analyze_image(Image.open(io.BytesIO(mob_bytes)))
        no_overflow = metrics["scrollWidth"] <= metrics["innerWidth"] + 2
        if not no_overflow:
            reasons.append(f"Mobile horizontal overflow: scrollWidth={metrics['scrollWidth']} > {metrics['innerWidth'] + 2}")
        if metrics["clippedDockButtons"]:
            reasons.append(f"Mobile dock buttons clipped horizontally: {metrics['clippedDockButtons']}")
        if metrics["overlaps"]:
            reasons.append(f"Mobile touch/HUD overlaps: {metrics['overlaps']}")
        if metrics["smallButtonCount"] > 0:
            reasons.append(f"Mobile buttons < 44x44px ({metrics['smallButtonCount']}): {metrics['smallButtons'][:5]}")
        if not mob_stats["nonBlank"]:
            reasons.append("Mobile screenshot appears blank")
        if diag.has_errors():
            reasons.append("Mobile 390x844 produced console/page/HTTP errors")
    finally:
        ctx.close()

    return {
        "gate": "F_mobile_portrait_390x844",
        "passed": len(reasons) == 0,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "metrics": metrics,
        "diagnostics": diag.to_dict(),
        "failureReasons": reasons,
    }


# ============================================================================
# GATE G: Ultrawide 5120x1440 (32:9) [data-aaa-hud-safezone] Clamp (<= 2564px)
# ============================================================================
def run_gate_g_ultrawide_5120x1440(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    ctx = browser.new_context(viewport={"width": 5120, "height": 1440})
    page = ctx.new_page()
    attach_monitors(ctx, page, base_url, diag)
    reasons: list[str] = []
    checks: dict[str, Any] = {}
    uw_shot = out_dir / "06_live_ultrawide_5120x1440.png"
    try:
        for scene_name in ("lobby", "skirmish"):
            page.goto(
                f"{base_url}/?agent=1&scene={scene_name}&quality=high",
                wait_until="domcontentloaded",
                timeout=45_000,
            )
            page.wait_for_selector("canvas", timeout=15_000)
            wait_raf_frames(page, 8)
            if scene_name == "skirmish":
                wait_for_glbs(page, min_count=4, min_skinned=2, timeout_sec=16.0)
                raw = page.screenshot(path=str(uw_shot), type="png")
                st = analyze_image(Image.open(io.BytesIO(raw)))
                if not st["nonBlank"]:
                    reasons.append(f"Ultrawide 5120x1440 skirmish capture appears blank: {st}")
            safe = page.evaluate(
                """() => {
                    const zones = Array.from(document.querySelectorAll("[data-aaa-hud-safezone]"))
                        .map((el) => {
                            const s = window.getComputedStyle(el);
                            const r = el.getBoundingClientRect();
                            return { display: s.display, width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left) };
                        })
                        .filter((z) => z.display !== "none" && z.width > 0 && z.height > 0);
                    const escaped = [];
                    for (const sel of [".cs-onboarding-coach", ".cs-standings-panel", ".cs-combat-feed", ".cs-top-bar", ".cs-bottom-center", ".cs-bottom-left"]) {
                        for (const el of document.querySelectorAll(sel)) {
                            const s = window.getComputedStyle(el);
                            if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) continue;
                            const r = el.getBoundingClientRect();
                            if (r.width === 0 || r.height === 0) continue;
                            if (r.left < 1276 || r.right > 3844) {
                                escaped.push({ sel, left: Math.round(r.left), right: Math.round(r.right) });
                            }
                        }
                    }
                    return { zones, escaped };
                }"""
            )
            checks[scene_name] = safe
            if not safe["zones"]:
                reasons.append(f"Ultrawide {scene_name}: no visible [data-aaa-hud-safezone] element")
            for z in safe["zones"]:
                if z["width"] > 2564:
                    reasons.append(f"Ultrawide {scene_name}: safezone width {z['width']}px > 2564px")
            if safe["escaped"]:
                reasons.append(f"Ultrawide {scene_name}: HUD widgets escaped 16:9 safe zone [1276, 3844]: {safe['escaped']}")
        if diag.has_errors():
            reasons.append("Ultrawide gate had console/page/HTTP errors")
    finally:
        ctx.close()

    return {
        "gate": "G_ultrawide_safezone_5120x1440",
        "passed": len(reasons) == 0,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "checks": checks,
        "diagnostics": diag.to_dict(),
        "failureReasons": reasons,
    }


# ============================================================================
# GATE D: Live Multi-Tab WebSocket Sync (2p Co-op Gauntlet -> HOST_TRANSFERRED)
# ============================================================================
def run_gate_d_multitab_sync(
    p: Any,
    executable_path: str | None,
    browser: Browser,
    base_url: str,
    out_dir: Path,
) -> dict[str, Any]:
    t0 = time.monotonic()
    ws_url = (
        base_url.replace("https://", "wss://", 1).replace("http://", "ws://", 1).rstrip("/")
        + "/ws"
    )
    encoded_ws = urllib.parse.quote(ws_url, safe="")

    diag_host = PageDiagnostics()
    diag_guest = PageDiagnostics()
    browser_guest = p.chromium.launch(
        executable_path=executable_path,
        headless=True,
        args=CHROME_ARGS,
    )
    ctx_host = browser.new_context(viewport={"width": 1280, "height": 720})
    ctx_guest = browser_guest.new_context(viewport={"width": 1280, "height": 720})
    tab_host = ctx_host.new_page()
    tab_guest = ctx_guest.new_page()
    attach_monitors(ctx_host, tab_host, base_url, diag_host)
    attach_monitors(ctx_guest, tab_guest, base_url, diag_guest)

    reasons: list[str] = []
    room_code: str | None = None
    host_player_id: str | None = None
    guest_player_id: str | None = None
    host_match_info: dict[str, Any] = {}
    guest_match_info: dict[str, Any] = {}
    host_transfer_msg: dict[str, Any] | None = None
    coop_screenshot_path: str | None = None

    def last_msg(diag: PageDiagnostics, msg_type: str) -> dict[str, Any] | None:
        for m in reversed(diag.ws_messages):
            if m.get("type") == msg_type:
                return m
        return None

    def extract_match_info(diag: PageDiagnostics) -> dict[str, Any] | None:
        for m in reversed(diag.ws_messages):
            t = m.get("type")
            if t in ("STATE_SNAPSHOT", "MATCH_STARTED"):
                st = m.get("state") or m.get("match") or m
                if isinstance(st, dict) and st.get("phase") and st.get("phase") != "LOBBY":
                    return {
                        "matchId": st.get("matchId"),
                        "seed": st.get("seed"),
                        "mode": st.get("mode"),
                        "phase": st.get("phase"),
                        "round": st.get("round"),
                        "gauntletStage": (st.get("gauntlet") or {}).get("stageIndex")
                        if isinstance(st.get("gauntlet"), dict)
                        else None,
                    }
        return None

    try:
        tab_host.goto(
            f"{base_url}/?agent=1&scene=lobby&server={encoded_ws}",
            wait_until="domcontentloaded",
            timeout=30_000,
        )
        tab_host.wait_for_selector('[data-ref="lobby-blade"], .cs-title-stage', timeout=15_000)
        wait_raf_frames(tab_host, 6)

        open_online_drawer(tab_host)
        tab_host.evaluate(
            """() => {
                const inp = document.querySelector('[data-ref="player-name"]');
                if (inp) { inp.value = "Milo"; inp.dispatchEvent(new Event("change", { bubbles: true })); }
            }"""
        )
        tab_host.wait_for_timeout(120)
        tab_host.locator('[data-action="create-room"]').first.click()
        tab_host.wait_for_selector(".cs-room-code", timeout=15_000)
        wait_until(
            lambda: last_msg(diag_host, "ROOM_JOINED") is not None,
            timeout_sec=10.0,
            pump_pages=[tab_host],
        )

        dom_code = (tab_host.locator(".cs-room-code").first.inner_text() or "").strip().upper()
        host_join = last_msg(diag_host, "ROOM_JOINED")
        room_code = (host_join or {}).get("roomCode") or dom_code
        host_player_id = (host_join or {}).get("playerId")

        if not room_code or not ROOM_CODE_RE.match(room_code):
            reasons.append(f"Host did not receive valid 4-letter roomCode (got {room_code!r}, dom={dom_code!r})")

        # Ensure room mode is gauntlet
        if tab_host.locator(".cs-rules-body.cs-hidden").count() > 0 and tab_host.locator('[data-action="toggle-rules"]').count() > 0:
            tab_host.locator('[data-action="toggle-rules"]').first.click()
            time.sleep(0.15)
        if tab_host.locator('[data-mode="gauntlet"]:not([disabled])').count() > 0:
            tab_host.locator('[data-mode="gauntlet"]').first.click()
            tab_host.wait_for_timeout(250)

        if room_code and ROOM_CODE_RE.match(room_code):
            tab_guest.goto(
                f"{base_url}/?agent=1&scene=lobby&server={encoded_ws}",
                wait_until="domcontentloaded",
                timeout=60_000,
            )
            tab_guest.wait_for_selector('[data-ref="lobby-blade"], .cs-title-stage', timeout=25_000)
            wait_raf_frames(tab_guest, 6)

            open_online_drawer(tab_guest)
            tab_guest.evaluate(
                """() => {
                    const inp = document.querySelector('[data-ref="player-name"]');
                    if (inp) { inp.value = "Bramble"; inp.dispatchEvent(new Event("change", { bubbles: true })); }
                    const badger = document.querySelector('[data-species-card="badger"]');
                    if (badger) badger.click();
                }"""
            )
            tab_guest.wait_for_timeout(180)
            tab_guest.wait_for_selector('[data-ref="join-code"]', timeout=10_000)
            tab_guest.locator('[data-ref="join-code"]').first.fill(room_code)
            tab_guest.locator('[data-action="join-room"]').first.click()

            joined_ok = wait_until(
                lambda: (
                    (last_msg(diag_guest, "ROOM_JOINED") is not None or last_msg(diag_guest, "LOBBY_STATE") is not None)
                    and tab_host.locator(".cs-roster-row").count() >= 2
                    and tab_guest.locator(".cs-roster-row").count() >= 2
                ),
                timeout_sec=15.0,
                pump_pages=[tab_host, tab_guest],
            )
            guest_join = last_msg(diag_guest, "ROOM_JOINED")
            guest_player_id = (guest_join or {}).get("playerId")
            if not joined_ok:
                reasons.append(f"Guest failed to join room {room_code} cleanly")

            for _label, pg in (("host", tab_host), ("guest", tab_guest)):
                ready_btn = pg.locator('[data-action="toggle-ready"]')
                if ready_btn.count() > 0:
                    cls = ready_btn.first.get_attribute("class") or ""
                    txt = (ready_btn.first.inner_text() or "").strip()
                    if "cs-btn-open" not in cls and "✓" not in txt:
                        ready_btn.first.click()
                        pg.wait_for_timeout(250)

            launch_ready = wait_until(
                lambda: tab_host.locator('[data-action="start-online"]:not([disabled])').count() > 0,
                timeout_sec=12.0,
                pump_pages=[tab_host, tab_guest],
            )
            if not launch_ready:
                reasons.append("Host Launch Match button remained disabled after both players readied")
            else:
                tab_host.locator('[data-action="start-online"]').first.click()

                def read_live_match(pg: Page, diag: PageDiagnostics) -> dict[str, Any] | None:
                    ws_info = extract_match_info(diag)
                    if ws_info and ws_info.get("matchId") and ws_info.get("seed") is not None:
                        return ws_info
                    insp = call_inspect_game(pg) or {}
                    if insp.get("phase") and insp.get("phase") != "LOBBY" and insp.get("matchId"):
                        return {
                            "matchId": insp.get("matchId"),
                            "seed": insp.get("seed"),
                            "mode": insp.get("mode"),
                            "phase": insp.get("phase"),
                            "round": insp.get("round"),
                            "gauntletStage": insp.get("gauntletStage"),
                        }
                    return None

                synced = wait_until(
                    lambda: (
                        read_live_match(tab_host, diag_host) is not None
                        and read_live_match(tab_guest, diag_guest) is not None
                    ),
                    timeout_sec=20.0,
                    pump_pages=[tab_host, tab_guest],
                )
                host_match_info = read_live_match(tab_host, diag_host) or {}
                guest_match_info = read_live_match(tab_guest, diag_guest) or {}
                if not synced:
                    reasons.append(f"Both tabs did not enter active match (host={host_match_info}, guest={guest_match_info})")
                else:
                    if not host_match_info.get("matchId") or host_match_info.get("matchId") != guest_match_info.get("matchId"):
                        reasons.append("matchId mismatch between Host and Guest")
                    if host_match_info.get("seed") is None or host_match_info.get("seed") != guest_match_info.get("seed"):
                        reasons.append("seed mismatch between Host and Guest")

                wait_for_glbs(tab_host, min_count=4, min_skinned=2, timeout_sec=16.0)
                wait_for_glbs(tab_guest, min_count=4, min_skinned=2, timeout_sec=16.0)
                wait_raf_frames(tab_host, 6)
                wait_raf_frames(tab_guest, 6)
                for _ in range(45):
                    milo_framed = tab_host.evaluate(
                        """() => {
                            const markers = Array.from(document.querySelectorAll(".cs-drone-marker"));
                            const you = markers.find((el) => (el.textContent || "").includes("YOU"));
                            if (!you) return false;
                            if (you.classList.contains("cs-dm-offscreen")) return false;
                            const r = you.getBoundingClientRect();
                            return r.width > 0 && r.height > 0 && r.top >= 120 && r.bottom <= 560;
                        }"""
                    )
                    if milo_framed:
                        break
                    wait_raf_frames(tab_host, 1)
                for lbl, pg in (("host", tab_host), ("guest", tab_guest)):
                    stuck_toast = pg.evaluate(
                        """() => {
                            const t = document.querySelector(".cs-toast");
                            if (!t) return null;
                            const s = window.getComputedStyle(t);
                            if (s.display === "none" || s.visibility === "hidden" || t.classList.contains("cs-hidden")) return null;
                            return (t.textContent || "").trim();
                        }"""
                    )
                    if stuck_toast and "connecting" in stuck_toast.lower():
                        reasons.append(f"Co-op active match ({lbl}) still displayed stuck toast: {stuck_toast!r}")
                coop_shot = out_dir / "07_live_coop_sync.png"
                tab_host.screenshot(path=str(coop_shot), type="png")
                coop_screenshot_path = str(coop_shot)

                tab_host.close()
                ctx_host.close()

                transferred = wait_until(
                    lambda: last_msg(diag_guest, "HOST_TRANSFERRED") is not None,
                    timeout_sec=24.0,
                    interval_sec=0.25,
                    pump_pages=[tab_guest],
                )
                host_transfer_msg = last_msg(diag_guest, "HOST_TRANSFERRED")
                if not transferred or not host_transfer_msg:
                    reasons.append("Tab 2 (Guest) did not receive HOST_TRANSFERRED after Host disconnected")
                elif guest_player_id and host_transfer_msg.get("newHostId") != guest_player_id:
                    reasons.append("HOST_TRANSFERRED newHostId mismatch")

        if diag_host.has_errors():
            reasons.append(f"Tab 1 (Host) had errors: {diag_host.to_dict()}")
        if diag_guest.has_errors():
            reasons.append(f"Tab 2 (Guest) had errors: {diag_guest.to_dict()}")

        return {
            "gate": "D_multitab_ws_sync",
            "passed": len(reasons) == 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "wsUrl": ws_url,
            "roomCode": room_code,
            "hostPlayerId": host_player_id,
            "guestPlayerId": guest_player_id,
            "hostMatch": host_match_info,
            "guestMatch": guest_match_info,
            "hostTransferred": host_transfer_msg,
            "screenshot": coop_screenshot_path,
            "hostDiagnostics": diag_host.to_dict(),
            "guestDiagnostics": diag_guest.to_dict(),
            "failureReasons": reasons,
        }
    finally:
        for obj in (ctx_host, ctx_guest, browser_guest):
            try:
                obj.close()
            except Exception:
                pass


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Critter Siege Live Browser Multi-Viewport Visual, Motion, Video & WS Sync E2E QA"
    )
    parser.add_argument("--url", default="http://127.0.0.1:4173", help="Base URL of live Critter Siege server")
    parser.add_argument("--out-dir", default=".agents/qa_captures", help="Directory for captures & e2e_report.json")
    parser.add_argument("--chrome", default="/usr/bin/google-chrome", help="Path to Google Chrome executable")
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    base_url = args.url.rstrip("/")

    executable_path = args.chrome if os.path.exists(args.chrome) else None
    t_start = time.monotonic()
    gates: list[dict[str, Any]] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path=executable_path,
            headless=True,
            args=CHROME_ARGS,
        )
        try:
            gates.append(run_gate_a_lobby(browser, base_url, out_dir))
            gates.append(run_gate_b_skirmish_motion(browser, base_url, out_dir))
            gates.append(run_gate_c_boss_plates_and_fidelity(browser, base_url, out_dir))
            gates.append(run_gate_d_multitab_sync(p, executable_path, browser, base_url, out_dir))
            gates.append(run_gate_e_steam_deck_fonts(browser, base_url, out_dir))
            gates.append(run_gate_f_mobile_390x844(browser, base_url, out_dir))
            gates.append(run_gate_g_ultrawide_5120x1440(browser, base_url, out_dir))
        finally:
            browser.close()

    all_passed = all(g["passed"] for g in gates)
    report = {
        "schemaVersion": 2,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "baseUrl": base_url,
        "outDir": str(out_dir),
        "chromeExecutable": executable_path or "playwright-bundled",
        "passed": all_passed,
        "totalElapsedSec": round(time.monotonic() - t_start, 2),
        "gates": gates,
    }

    report_path = out_dir / "e2e_report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    sep = "=" * 84
    print(f"\n{sep}")
    print("  CRITTER SIEGE — LIVE BROWSER 7-GATE MULTI-VIEWPORT, VIDEO & WS SYNC E2E REPORT")
    print(sep)
    for g in gates:
        tag = "PASS" if g["passed"] else "FAIL"
        print(f"  [{tag}] {g['gate']} ({g['elapsedSec']}s)")
        for reason in g.get("failureReasons", []):
            print(f"         -> {reason}")
    print(sep)
    print(f"  OVERALL E2E: {'PASS (7/7 GATES)' if all_passed else 'FAIL'} | Report: {report_path}")
    print(f"{sep}\n")

    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
