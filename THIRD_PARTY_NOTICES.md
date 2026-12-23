# Third-Party Notices

This document lists the third-party software, codecs, fonts, authoring tools, and
commercial-safe generative models used by **Critter Siege** (`commercial_public`
release compliance).

---

## 1. Runtime Dependencies (Bundled / Shipped)

| Package | Version | License | Role | Source |
| :--- | :--- | :--- | :--- | :--- |
| `three` | `0.187.0` (pinned) | **MIT** | WebGL2 3D rendering engine (`three` & `three/examples/jsm/*`, zero `three/webgpu` mixing) | https://github.com/mrdoob/three.js |
| `ws` | `^8.18.3` (locked `8.23.0`) | **MIT** | Authoritative Node.js WebSocket server | https://github.com/websockets/ws |

---

## 2. Geometry & Asset Compression

| Component | Version | License | Role & Notes |
| :--- | :--- | :--- | :--- |
| **meshoptimizer** / `gltfpack` | `1.3.0` | **MIT** | Profile A `EXT_meshopt_compression` geometry encoding for `.glb` assets (Arseny Kapoulkine, https://github.com/zeux/meshoptimizer) |
| **Google Draco** (legacy decoders, `client/public/draco/`) | Bundled Three.js copy | **Apache-2.0** | Retained only while migrating remaining legacy geometry; Profile A standardizes on Meshopt + WebP (`studio/contract.json`) (https://github.com/google/draco) |

---

## 3. Self-Hosted Typography (SIL Open Font License 1.1)

All display, UI, and numeric fonts are licensed under the **SIL Open Font License 1.1 (OFL-1.1)** (`https://openfontlicense.org/`). Self-hosted `.woff2` subsets replace external Google Fonts CDN calls in production builds. No font files may be sold standalone, and any modified/subsetted font carrying a Reserved Font Name (RFN) must be renamed.

| Font Family | Weights | Designer / Foundry | License |
| :--- | :--- | :--- | :--- |
| **Chakra Petch** | `600`, `700` | Cadson Demak | **SIL OFL 1.1** |
| **Fredoka** | `600`, `700` | Milena Brandao / Hafontia | **SIL OFL 1.1** |
| **Plus Jakarta Sans** | `500`, `600`, `700`, `800` | Tokotype | **SIL OFL 1.1** |

---

## 4. Offline 3D Asset Factory & AI Model Provenance (`AntiMeshy`, `commercial_safe_lock=1`)

All 3D models, rigs, and baked textures are produced **offline** and exported as
inert `.glb` assets (zero model weights, `.blend*`, `.ckpt`, `.pt`, or `.pkl`
files are shipped in runtime builds or Docker images).

### Tier 1 Authoring Tools (External, Never Linked)
- **Blender `5.2.4 LTS`** — `GPL-3.0` (external authoring tool only; exported `.glb`, `.png`, and `.webp` outputs carry zero copyleft obligations). Always invoked with `-y` (`--disable-autoexec`).

### Commercial-Safe Offline ML Models
| Model / Component | License | Runtime Bundled? | Usage Scope |
| :--- | :--- | :--- | :--- |
| **`microsoft/TRELLIS`** (`trellis_v1`) | **MIT** | No (offline only) | Multi-engine image-to-3D mesh generation under `commercial_safe_lock=1` |
| **`Hi3DGen`** (`Stable-X/Hi3DGen`) | **MIT** | No (offline only) | High-detail geometry generation candidate |
| **`TripoSG`** (`VAST-AI/TripoSG`) | **MIT** | No (offline only) | Stylized SDF/mesh generation candidate |
| **`SkinTokens` / `UniRig`** | **MIT** | No (offline only) | Automated skeletal rigging & LBS4 skin weights |
| **`Marigold-IID`** (`prs-eth/marigold`) | **Apache-2.0** (code) / **Open RAIL++-M** (weights) | No (offline only) | Intrinsic albedo/normal de-lighting only; weights are **never** redistributed or bundled and remain subject to Open RAIL++-M use-based restrictions |

### Explicit Hard-Bans Verified for `commercial_public` Builds
- **Zero Tencent `Hunyuan3D`** weights/outputs (excluded in EU, UK, and South Korea).
- **Zero linked `GPL` / `AGPL`** runtime code and **zero static `LGPL`** (`OpenAL Soft`).
- **Zero unlabelled Shadertoy (`CC BY-NC-SA 3.0`)** or unlicensed **`LYGIA` (`Prosperity Public 3.0.0`)** shader code.
- **Zero `Bandai Namco` / `LAFAN1`** non-commercial mocap or **`BBC RemArc`** non-commercial SFX.
- **Zero PyTorch pickle weights** (`.ckpt`, `.pt`, `.pkl`) — `.safetensors` only offline.

---

## 5. Development, Build & Test Tooling (Not Shipped)

| Package | License | Role |
| :--- | :--- | :--- |
| `typescript` (`^5.9.3`) | **Apache-2.0** | Type checking & compilation |
| `vite` (`^7.1.12`) | **MIT** | Client bundler & dev server |
| `vitest` (`^4.0.8`) | **MIT** | Unit & integration test runner |
| `eslint` (`^9.39.1`), `@eslint/js`, `typescript-eslint`, `globals` | **MIT** | Linting |
| `tsx` (`^4.20.6`) | **MIT** | Local TypeScript runtime |
| `@types/node`, `@types/three`, `@types/ws` | **MIT** | Type definitions |

---

## 6. Reference MIT License Text (for Bundled MIT Dependencies)

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
