#!/usr/bin/env python3
"""
Critter Siege — Automated Live Browser Visual, 6-Frame Motion, Mobile 390x844 & Multi-Tab WebSocket E2E QA.

Runs 4 automated Playwright gates against a live Critter Siege unified server using
/usr/bin/google-chrome (headless WebGL2 via ANGLE SwiftShader):
  - Gate A: Lobby Left-Blade Visual & Zero-Error Boot (1440x900) -> 01_live_lobby.png
  - Gate B: Skirmish Gameplay + HUD Budget + 6-Frame Motion Filmstrip (1440x900)
            -> 02_live_skirmish.png, live_motion_filmstrip.png
  - Gate C: Stage 4 Ironback Boss (1440x900) + Mobile 390x844 Responsive Check
            -> 03_live_boss.png, 04_live_mobile_390x844.png
  - Gate D: Live Multi-Tab WebSocket Sync (2p Co-op Gauntlet Room Create -> Join ->
            Synced Launch [matchId/seed] -> Host Disconnect -> Automatic HOST_TRANSFERRED)
            -> 05_live_coop_sync.png

Writes full JSON telemetry report to `<out-dir>/e2e_report.json` and exits 0 only if all 4 gates pass.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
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
        # Ignore intentional websocket teardown after test ends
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
    # Non-blank requires visible contrast/texture rather than flat black/white/solid fill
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
    tile_h = 300
    header_h = 34
    pad = 8
    sheet_w = cols * tile_w + (cols + 1) * pad
    sheet_h = rows * (tile_h + header_h) + (rows + 1) * pad

    sheet = Image.new("RGB", (sheet_w, sheet_h), (14, 21, 32))
    draw = ImageDraw.Draw(sheet)

    for idx, frame in enumerate(frames[:6]):
        r = idx // cols
        c = idx % cols
        x0 = pad + c * (tile_w + pad)
        y0 = pad + r * (tile_h + header_h + pad)
        resized = frame.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        sheet.paste(resized, (x0, y0 + header_h))
        draw.rectangle([x0, y0, x0 + tile_w - 1, y0 + header_h - 1], fill=(22, 34, 52))
        diff_note = f" | MAD={pair_diffs[idx - 1]:.2f}" if idx > 0 and idx - 1 < len(pair_diffs) else " | BASE"
        label_text = f"F{idx}: {labels[idx]}{diff_note}"
        draw.text((x0 + 8, y0 + 10), label_text, fill=(245, 198, 92))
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
            const vw = window.innerWidth || 1440;
            const vh = window.innerHeight || 900;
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


# ============================================================================
# GATE A: Lobby Left-Blade Visual & Zero-Error Boot (1440x900)
# ============================================================================
def run_gate_a_lobby(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    attach_monitors(context, page, base_url, diag)

    try:
        page.goto(f"{base_url}/?agent=1&scene=lobby", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        page.wait_for_selector('[data-ref="lobby-blade"], .cs-left-blade', timeout=15_000)
        wait_raf_frames(page, 12)
        time.sleep(1.2)
        wait_raf_frames(page, 6)

        canvas = get_canvas_metrics(page)
        blade_metrics = page.evaluate(
            """() => {
                const el = document.querySelector('[data-ref="lobby-blade"], .cs-left-blade');
                if (!el) return { found: false };
                const r = el.getBoundingClientRect();
                return {
                    found: true,
                    width: Math.round(r.width),
                    height: Math.round(r.height),
                    openRightWidthRatio: Number(((window.innerWidth - r.right) / window.innerWidth).toFixed(3)),
                };
            }"""
        )
        inspect = call_inspect_game(page)

        shot_path = out_dir / "01_live_lobby.png"
        png_bytes = page.screenshot(path=str(shot_path), type="png")
        img = Image.open(io.BytesIO(png_bytes))
        full_stats = analyze_image(img)
        # Right 60% of the 1440x900 screen should render the sunlit 3D island showcase
        right_viewport_stats = analyze_image(img, (576, 80, 1400, 820))

        reasons = []
        if diag.has_errors():
            reasons.append("Uncaught pageerror, console error, or failed local request detected")
        if not canvas.get("found") or canvas["width"] <= 0 or canvas["height"] <= 0:
            reasons.append(f"Invalid canvas bounding box: {canvas}")
        if not full_stats["nonBlank"]:
            reasons.append(f"Lobby screenshot appears blank: {full_stats}")
        if not right_viewport_stats["nonBlank"]:
            reasons.append(f"Right-side 3D lobby showcase appears blank: {right_viewport_stats}")
        if not blade_metrics.get("found"):
            reasons.append("Left-Blade Lobby element missing")

        return {
            "gate": "A_lobby_boot",
            "passed": len(reasons) == 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "screenshot": str(shot_path),
            "canvas": canvas,
            "lobbyBlade": blade_metrics,
            "imageStats": full_stats,
            "right3dShowcaseStats": right_viewport_stats,
            "inspect": inspect,
            "diagnostics": diag.to_dict(),
            "failureReasons": reasons,
        }
    finally:
        context.close()


# ============================================================================
# GATE B: Skirmish Gameplay + HUD Budget + 6-Frame Motion Filmstrip (1440x900)
# ============================================================================
def run_gate_b_skirmish_motion(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    diag = PageDiagnostics()
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    attach_monitors(context, page, base_url, diag)

    try:
        page.goto(f"{base_url}/?agent=1&scene=skirmish", wait_until="domcontentloaded", timeout=30_000)
        page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(page, 12)
        time.sleep(1.4)

        inspect = call_inspect_game(page)
        if not inspect or inspect.get("phase") == "LOBBY":
            page.evaluate(
                """() => {
                    if (typeof window.loadSceneBookmark === "function") {
                        window.loadSceneBookmark("skirmish");
                    }
                }"""
            )
            wait_raf_frames(page, 12)
            time.sleep(1.2)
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
        skirmish_stats = analyze_image(skirmish_img)

        # Capture 6 sequential frames while driving real movement, camera rotation & weapon firing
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
            page.evaluate(
                """() => {
                    if (typeof window.stepGame === "function") {
                        window.stepGame(220);
                    }
                }"""
            )
            wait_raf_frames(page, 5)
            return Image.open(io.BytesIO(page.screenshot(type="png")))

        # Click canvas center to ensure keyboard focus
        page.mouse.click(720, 450)
        time.sleep(0.15)

        # Frame 1: real WASD movement
        page.keyboard.down("KeyD")
        page.keyboard.down("KeyW")
        time.sleep(0.45)
        frames.append(step_and_snap())
        page.keyboard.up("KeyD")
        page.keyboard.up("KeyW")

        # Frame 2: real camera orbit drag + lateral move
        page.mouse.move(720, 450)
        page.mouse.down(button="right")
        page.mouse.move(940, 400, steps=8)
        page.mouse.up(button="right")
        page.keyboard.down("KeyQ")
        time.sleep(0.35)
        page.keyboard.up("KeyQ")
        frames.append(step_and_snap())

        # Frame 3: aim pitch / charge weapon hold
        page.keyboard.down("KeyE")
        time.sleep(0.25)
        page.keyboard.up("KeyE")
        page.keyboard.down("Space")
        time.sleep(0.38)
        frames.append(step_and_snap())

        # Frame 4: release fire!
        page.keyboard.up("Space")
        time.sleep(0.32)
        frames.append(step_and_snap())

        # Frame 5: follow projectile flight / detonation / camera pan
        page.mouse.move(720, 450)
        page.mouse.down(button="right")
        page.mouse.move(540, 480, steps=6)
        page.mouse.up(button="right")
        time.sleep(0.55)
        frames.append(step_and_snap())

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
        if avg_mad <= 0.5 or max_mad <= 0.5:
            reasons.append(
                f"Insufficient inter-frame pixel motion (avg_mad={avg_mad}, max_mad={max_mad}, diffs={pair_diffs})"
            )

        return {
            "gate": "B_skirmish_hud_and_motion",
            "passed": len(reasons) == 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "screenshot": str(skirmish_path),
            "filmstrip": str(filmstrip_path),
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
        context.close()


# ============================================================================
# GATE C: Stage 4 Ironback Boss (1440x900) + Mobile 390x844 Responsive Check
# ============================================================================
def run_gate_c_boss_and_mobile(browser: Browser, base_url: str, out_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    reasons: list[str] = []

    # C1: Stage 4 Ironback Boss at 1440x900
    boss_diag = PageDiagnostics()
    boss_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    boss_page = boss_ctx.new_page()
    attach_monitors(boss_ctx, boss_page, base_url, boss_diag)
    boss_result: dict[str, Any] = {}
    try:
        boss_page.goto(f"{base_url}/?agent=1&scene=boss", wait_until="domcontentloaded", timeout=30_000)
        boss_page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(boss_page, 14)
        time.sleep(1.8)

        inspect = call_inspect_game(boss_page)
        if not inspect or not inspect.get("hasBoss"):
            boss_page.evaluate(
                """() => {
                    if (typeof window.loadSceneBookmark === "function") {
                        window.loadSceneBookmark("boss");
                    }
                }"""
            )
            wait_raf_frames(boss_page, 14)
            time.sleep(1.6)
            inspect = call_inspect_game(boss_page)

        boss_path = out_dir / "03_live_boss.png"
        boss_bytes = boss_page.screenshot(path=str(boss_path), type="png")
        boss_img = Image.open(io.BytesIO(boss_bytes))
        boss_stats = analyze_image(boss_img)
        boss_canvas = get_canvas_metrics(boss_page)

        has_boss = bool(isinstance(inspect, dict) and inspect.get("hasBoss") is True)
        if boss_diag.has_errors():
            reasons.append("Boss scene produced uncaught pageerror, console error, or failed request")
        if not has_boss:
            reasons.append(f"Boss scene inspectGame().hasBoss is not True: {inspect}")
        if not boss_stats["nonBlank"]:
            reasons.append(f"Boss scene screenshot appears blank: {boss_stats}")

        boss_result = {
            "screenshot": str(boss_path),
            "canvas": boss_canvas,
            "hasBoss": has_boss,
            "inspect": inspect,
            "imageStats": boss_stats,
            "diagnostics": boss_diag.to_dict(),
        }
    finally:
        boss_ctx.close()

    # C2: Mobile Portrait 390x844 Responsive Check
    mob_diag = PageDiagnostics()
    mob_ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        has_touch=True,
        is_mobile=True,
        device_scale_factor=2,
    )
    mob_page = mob_ctx.new_page()
    attach_monitors(mob_ctx, mob_page, base_url, mob_diag)
    mobile_result: dict[str, Any] = {}
    try:
        mob_page.goto(f"{base_url}/?agent=1&scene=skirmish", wait_until="domcontentloaded", timeout=30_000)
        mob_page.wait_for_selector("canvas", timeout=15_000)
        wait_raf_frames(mob_page, 12)
        time.sleep(1.4)

        overflow_info = mob_page.evaluate(
            """() => ({
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
                scrollWidth: document.documentElement.scrollWidth,
                bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
            })"""
        )
        mob_canvas = get_canvas_metrics(mob_page)
        mob_path = out_dir / "04_live_mobile_390x844.png"
        mob_bytes = mob_page.screenshot(path=str(mob_path), type="png")
        mob_img = Image.open(io.BytesIO(mob_bytes))
        mob_stats = analyze_image(mob_img)

        max_scroll_w = max(overflow_info["scrollWidth"], overflow_info["bodyScrollWidth"])
        no_overflow = max_scroll_w <= overflow_info["innerWidth"] + 2
        if mob_diag.has_errors():
            reasons.append("Mobile 390x844 skirmish produced pageerror, console error, or failed request")
        if not no_overflow:
            reasons.append(
                f"Mobile horizontal overflow detected: scrollWidth={max_scroll_w} > innerWidth+2 ({overflow_info['innerWidth'] + 2})"
            )
        if not mob_canvas.get("found") or mob_canvas["width"] <= 0 or mob_canvas["height"] <= 0:
            reasons.append(f"Mobile canvas invalid bounding box: {mob_canvas}")
        if not mob_stats["nonBlank"]:
            reasons.append(f"Mobile screenshot appears blank: {mob_stats}")

        mobile_result = {
            "screenshot": str(mob_path),
            "canvas": mob_canvas,
            "overflow": overflow_info,
            "noHorizontalOverflow": no_overflow,
            "imageStats": mob_stats,
            "diagnostics": mob_diag.to_dict(),
        }
    finally:
        mob_ctx.close()

    return {
        "gate": "C_boss_and_mobile_390x844",
        "passed": len(reasons) == 0,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "boss": boss_result,
        "mobile": mobile_result,
        "failureReasons": reasons,
    }


# ============================================================================
# GATE D: Live Multi-Tab WebSocket Sync Test (2 Real Browser Tabs)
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
    ctx_host = browser.new_context(viewport={"width": 960, "height": 640})
    ctx_guest = browser_guest.new_context(viewport={"width": 960, "height": 640})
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
        # 1. Tab 1 (Host) boots Lobby and creates a 2p Co-op Gauntlet room
        tab_host.goto(
            f"{base_url}/?agent=1&scene=lobby&server={encoded_ws}",
            wait_until="domcontentloaded",
            timeout=30_000,
        )
        tab_host.wait_for_selector('[data-ref="lobby-blade"], .cs-left-blade', timeout=15_000)
        wait_raf_frames(tab_host, 6)

        # Expand rules and choose Gauntlet mode so room is 2p Co-op Gauntlet
        rules_hidden = tab_host.locator(".cs-rules-body.cs-hidden").count() > 0
        if rules_hidden and tab_host.locator('[data-action="toggle-rules"]').count() > 0:
            tab_host.locator('[data-action="toggle-rules"]').first.click()
            time.sleep(0.15)
        if tab_host.locator('[data-mode="gauntlet"]').count() > 0:
            tab_host.locator('[data-mode="gauntlet"]').first.click()
            time.sleep(0.15)

        # Open ONLINE CO-OP / PVP drawer & Create Room
        tab_host.locator('[data-action="toggle-mp"]').first.click()
        tab_host.wait_for_selector('[data-action="create-room"]', timeout=10_000)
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

        # Ensure room mode is gauntlet if default was ffa
        if host_join and isinstance(host_join.get("lobby"), dict) and host_join["lobby"].get("mode") != "gauntlet":
            if tab_host.locator('[data-mode="gauntlet"]:not([disabled])').count() > 0:
                tab_host.locator('[data-mode="gauntlet"]').first.click()
                tab_host.wait_for_timeout(250)

        # 2. Tab 2 (Guest) joins via the 4-letter room code
        if room_code and ROOM_CODE_RE.match(room_code):
            tab_guest.goto(
                f"{base_url}/?agent=1&scene=lobby&server={encoded_ws}",
                wait_until="domcontentloaded",
                timeout=60_000,
            )
            tab_guest.wait_for_selector('[data-ref="lobby-blade"], .cs-left-blade', timeout=25_000)
            wait_raf_frames(tab_guest, 6)

            tab_guest.locator('[data-action="toggle-mp"]').first.click()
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
                reasons.append(
                    f"Guest failed to join room {room_code} cleanly (host rows={tab_host.locator('.cs-roster-row').count()}, guest rows={tab_guest.locator('.cs-roster-row').count()})"
                )

            # 3. Both tabs Ready Up & Host launches match -> synchronized matchId + seed
            for label, pg in (("host", tab_host), ("guest", tab_guest)):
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
                reasons.append("Host Launch Match button remained disabled after both players joined & readied")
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
                    reasons.append(
                        f"Both tabs did not enter active match after launch (host={host_match_info}, guest={guest_match_info})"
                    )
                else:
                    if not host_match_info.get("matchId") or host_match_info.get("matchId") != guest_match_info.get("matchId"):
                        reasons.append(
                            f"matchId mismatch between Host ({host_match_info.get('matchId')}) and Guest ({guest_match_info.get('matchId')})"
                        )
                    if host_match_info.get("seed") is None or host_match_info.get("seed") != guest_match_info.get("seed"):
                        reasons.append(
                            f"seed mismatch between Host ({host_match_info.get('seed')}) and Guest ({guest_match_info.get('seed')})"
                        )

                wait_raf_frames(tab_guest, 6)
                coop_shot = out_dir / "05_live_coop_sync.png"
                tab_guest.screenshot(path=str(coop_shot), type="png")
                coop_screenshot_path = str(coop_shot)

                # 4. Tab 1 (Host) disconnects/closes -> Tab 2 receives automatic HOST_TRANSFERRED!
                # Note: Server waits DEFAULT_DISCONNECT_GRACE_MS (15s) mid-match before transferring host.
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
                    reasons.append(
                        f"HOST_TRANSFERRED newHostId={host_transfer_msg.get('newHostId')} != Tab 2 playerId={guest_player_id}"
                    )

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
            "matchIdSynced": bool(
                host_match_info.get("matchId")
                and host_match_info.get("matchId") == guest_match_info.get("matchId")
            ),
            "seedSynced": (
                host_match_info.get("seed") is not None
                and host_match_info.get("seed") == guest_match_info.get("seed")
            ),
            "hostTransferred": host_transfer_msg,
            "screenshot": coop_screenshot_path,
            "hostDiagnostics": diag_host.to_dict(),
            "guestDiagnostics": diag_guest.to_dict(),
            "failureReasons": reasons,
        }
    finally:
        try:
            ctx_host.close()
        except Exception:
            pass
        try:
            ctx_guest.close()
        except Exception:
            pass
        try:
            browser_guest.close()
        except Exception:
            pass


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Critter Siege Live Browser Visual, 6-Frame Motion, Mobile 390x844 & Multi-Tab WS E2E QA"
    )
    parser.add_argument("--url", default="http://127.0.0.1:4173", help="Base URL of live Critter Siege server")
    parser.add_argument("--out-dir", default=".agents/qa_captures", help="Directory for screenshots & e2e_report.json")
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
            gates.append(run_gate_c_boss_and_mobile(browser, base_url, out_dir))
            gates.append(run_gate_d_multitab_sync(p, executable_path, browser, base_url, out_dir))
        finally:
            browser.close()

    all_passed = all(g["passed"] for g in gates)
    report = {
        "schemaVersion": 1,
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

    sep = "=" * 82
    print(f"\n{sep}")
    print("  CRITTER SIEGE — LIVE BROWSER VISUAL, MOTION, MOBILE & WS SYNC E2E REPORT")
    print(sep)
    for g in gates:
        tag = "PASS" if g["passed"] else "FAIL"
        print(f"  [{tag}] {g['gate']} ({g['elapsedSec']}s)")
        for reason in g.get("failureReasons", []):
            print(f"         -> {reason}")
    print(sep)
    print(f"  OVERALL E2E: {'PASS (4/4 GATES)' if all_passed else 'FAIL'} | Report: {report_path}")
    print(f"{sep}\n")

    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
