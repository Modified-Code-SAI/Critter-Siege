#!/usr/bin/env node
/**
 * Google Colab 3D Asset Pipeline Output Sync & Validator
 *
 * Checks Google Drive `3D_Asset_Pipeline/outputs/` (`1p2SM1thjXLQKp2XWN-vD8g_7YzoAQrj3`)
 * via the authenticated `gdrive` CLI, downloads any completed Critter Siege `.glb` models
 * and `_manifest.json` files, validates glTF 2.0 binary integrity, triangle budgets, and
 * bottom-center pivot grounding (`min.y ~ 0`), and installs them cleanly into
 * `client/public/models/`.
 *
 * Usage:
 *   node scripts/sync-colab-assets.mjs
 *   node scripts/sync-colab-assets.mjs --dry-run
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(REPO_ROOT, "client", "public", "models");
const STUDIO_DIR = path.join(REPO_ROOT, "studio");
const COLAB_MANIFEST_PATH = path.join(STUDIO_DIR, "colab_manifest.json");

const DRIVE_INBOX_ID = "1qARBK_Q4iYSH4n1QhoXdO33nkW9rHFJh";
const DRIVE_OUTPUTS_ID = "1p2SM1thjXLQKp2XWN-vD8g_7YzoAQrj3";

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;

const ASSET_TARGETS = [
  {
    colabBase: "creature_ironback_boss",
    assetType: "creature",
    destGlb: path.join(MODELS_DIR, "ironback_boss.glb"),
    destRel: "client/public/models/ironback_boss.glb",
    targetTris: 20000,
    maxTrisBudget: 35000,
    targetHeight: 3.4,
    maxBytes: 4.5 * 1024 * 1024,
  },
  {
    colabBase: "prop_fortress_watchtower",
    assetType: "prop",
    destGlb: path.join(MODELS_DIR, "props", "fortress_watchtower.glb"),
    destRel: "client/public/models/props/fortress_watchtower.glb",
    targetTris: 10000,
    maxTrisBudget: 16000,
    targetHeight: 5.5,
    maxBytes: 2.5 * 1024 * 1024,
  },
  {
    colabBase: "prop_rope_bridge_post",
    assetType: "prop",
    destGlb: path.join(MODELS_DIR, "props", "rope_bridge_post.glb"),
    destRel: "client/public/models/props/rope_bridge_post.glb",
    targetTris: 8000,
    maxTrisBudget: 13000,
    targetHeight: 2.6,
    maxBytes: 2.0 * 1024 * 1024,
  },
];

function runGdriveJson(args) {
  const out = execFileSync("gdrive", [...args, "--json"], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function downloadDriveFile(fileId, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  execFileSync("gdrive", ["readonly", "download", fileId, "--out", destPath], {
    stdio: "pipe",
  });
}

function inspectGlbHeaderAndBounds(glbPath) {
  const buf = fs.readFileSync(glbPath);
  if (buf.length < 28) {
    throw new Error(`GLB too small (${buf.length} bytes)`);
  }
  if (buf.readUInt32LE(0) !== GLB_MAGIC || buf.readUInt32LE(4) !== GLB_VERSION) {
    throw new Error("Invalid binary glTF 2.0 magic/version header");
  }
  const totalLen = buf.readUInt32LE(8);
  if (totalLen !== buf.length) {
    throw new Error(`GLB length mismatch (header=${totalLen}, file=${buf.length})`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== CHUNK_JSON) {
    throw new Error("First GLB chunk is not JSON");
  }
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8").trim());
  let triCount = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.indices !== undefined && json.accessors?.[prim.indices]) {
        triCount += Math.floor(json.accessors[prim.indices].count / 3);
      } else if (prim.attributes?.POSITION !== undefined && json.accessors?.[prim.attributes.POSITION]) {
        triCount += Math.floor(json.accessors[prim.attributes.POSITION].count / 3);
      }
      const posAcc = prim.attributes?.POSITION !== undefined ? json.accessors?.[prim.attributes.POSITION] : null;
      if (posAcc?.min && posAcc.min.length >= 2) {
        if (posAcc.min[1] < minY) minY = posAcc.min[1];
      }
      if (posAcc?.max && posAcc.max.length >= 2) {
        if (posAcc.max[1] > maxY) maxY = posAcc.max[1];
      }
    }
  }

  return {
    byteLength: buf.length,
    triCount,
    minY: Number.isFinite(minY) ? minY : null,
    maxY: Number.isFinite(maxY) ? maxY : null,
    height: Number.isFinite(minY) && Number.isFinite(maxY) ? maxY - minY : null,
    dracoCompressed: Boolean(json.extensionsUsed?.includes("KHR_draco_mesh_compression")),
    animationCount: (json.animations ?? []).length,
    skinCount: (json.skins ?? []).length,
  };
}

function validateCandidate(target, glbPath, manifestObj) {
  const issues = [];
  const glbInfo = inspectGlbHeaderAndBounds(glbPath);

  if (glbInfo.byteLength < 8192) {
    issues.push(`GLB suspiciously small (${glbInfo.byteLength} bytes)`);
  }
  if (glbInfo.byteLength > target.maxBytes) {
    issues.push(
      `GLB exceeds size budget (${(glbInfo.byteLength / (1024 * 1024)).toFixed(2)} MB > ${(target.maxBytes / (1024 * 1024)).toFixed(2)} MB)`,
    );
  }

  const reportedTris = manifestObj?.tri_count ?? glbInfo.triCount;
  if (reportedTris <= 0) {
    issues.push("Triangle count is 0");
  } else if (reportedTris > target.maxTrisBudget) {
    issues.push(`Triangle count ${reportedTris} exceeds max budget ${target.maxTrisBudget}`);
  }

  // Validate bottom-center pivot (min.y ~ 0 in Y-up glTF, or Blender Z-up min[2] ~ 0 in manifest)
  const manifestMinZ = Array.isArray(manifestObj?.bounds_meters?.min)
    ? manifestObj.bounds_meters.min[2]
    : null;
  const manifestHeight = manifestObj?.bounds_meters?.height ?? null;

  if (manifestMinZ !== null && Math.abs(manifestMinZ) > 0.12) {
    issues.push(`Manifest bounds_meters.min[2]=${manifestMinZ} deviates from bottom-center 0`);
  }
  if (glbInfo.minY !== null && Math.abs(glbInfo.minY) > 0.15) {
    issues.push(`GLB mesh min.y=${glbInfo.minY.toFixed(3)} deviates from grounded y=0`);
  }

  if (manifestHeight !== null) {
    const ratio = manifestHeight / target.targetHeight;
    if (ratio < 0.5 || ratio > 1.8) {
      issues.push(
        `Manifest height ${manifestHeight.toFixed(2)}m far from target ${target.targetHeight}m`,
      );
    }
  }

  return { valid: issues.length === 0, issues, glbInfo, reportedTris };
}

function main() {
  const dryRun = process.argv.includes("--dry-run");
  console.log(`[sync-colab] Checking Google Drive outputs (${DRIVE_OUTPUTS_ID})...`);

  let outputFiles = [];
  let inboxFiles = [];
  try {
    outputFiles = runGdriveJson(["readonly", "ls", DRIVE_OUTPUTS_ID]);
    inboxFiles = runGdriveJson(["readonly", "ls", DRIVE_INBOX_ID]);
  } catch (err) {
    console.error("[sync-colab] Failed to query Google Drive via gdrive CLI:", err.message);
    process.exitCode = 1;
    return;
  }

  const outByName = new Map(outputFiles.map((f) => [f.name, f]));
  const inboxByName = new Map(inboxFiles.map((f) => [f.name, f]));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "critter-colab-sync-"));
  const manifestsDir = path.join(STUDIO_DIR, "colab_outputs");
  let manifestRecord = fs.existsSync(COLAB_MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(COLAB_MANIFEST_PATH, "utf8"))
    : { inbox_folder_id: DRIVE_INBOX_ID, outputs_folder_id: DRIVE_OUTPUTS_ID, jobs: {} };

  let syncedCount = 0;
  let pendingCount = 0;
  let failedValidationCount = 0;

  try {
    for (const target of ASSET_TARGETS) {
      const glbName = `${target.colabBase}.glb`;
      const manifestName = `${target.colabBase}_manifest.json`;
      const outGlb = outByName.get(glbName);
      const outManifest = outByName.get(manifestName);

      if (!outGlb) {
        pendingCount += 1;
        const inInbox = inboxByName.has(`${target.colabBase}.png`);
        console.log(
          `  [pending] ${glbName} -> not yet in outputs/ (${inInbox ? "queued in inbox/" : "processing or awaiting Colab"})`,
        );
        continue;
      }

      const tmpGlbPath = path.join(tmpDir, glbName);
      const tmpManifestPath = path.join(tmpDir, manifestName);

      console.log(`  [found]   ${glbName} (Drive ID: ${outGlb.id}) — downloading...`);
      downloadDriveFile(outGlb.id, tmpGlbPath);

      let manifestObj = null;
      if (outManifest) {
        downloadDriveFile(outManifest.id, tmpManifestPath);
        manifestObj = JSON.parse(fs.readFileSync(tmpManifestPath, "utf8"));
      }

      const check = validateCandidate(target, tmpGlbPath, manifestObj);
      if (!check.valid) {
        failedValidationCount += 1;
        console.error(`  [REJECT]  ${glbName} failed validation:`);
        for (const issue of check.issues) {
          console.error(`            - ${issue}`);
        }
        continue;
      }

      console.log(
        `  [valid]   ${glbName}: ${(check.glbInfo.byteLength / 1024).toFixed(1)} KB, ${check.reportedTris} tris, min.y=${check.glbInfo.minY?.toFixed(3) ?? "n/a"}, draco=${check.glbInfo.dracoCompressed}`,
      );

      if (!dryRun) {
        fs.mkdirSync(path.dirname(target.destGlb), { recursive: true });
        fs.copyFileSync(tmpGlbPath, target.destGlb);
        if (manifestObj) {
          fs.mkdirSync(manifestsDir, { recursive: true });
          fs.copyFileSync(tmpManifestPath, path.join(manifestsDir, manifestName));
        }
        manifestRecord.jobs = manifestRecord.jobs ?? {};
        manifestRecord.jobs[target.colabBase] = {
          ...(manifestRecord.jobs[target.colabBase] ?? {}),
          status: "synced_from_colab",
          output_glb_drive_id: outGlb.id,
          output_manifest_drive_id: outManifest?.id ?? null,
          synced_at: new Date().toISOString(),
          installed_path: target.destRel,
          installed_bytes: check.glbInfo.byteLength,
          tri_count: check.reportedTris,
          draco_compressed: check.glbInfo.dracoCompressed,
        };
        syncedCount += 1;
        console.log(`  [install] -> ${target.destRel}`);
      } else {
        console.log(`  [dry-run] Would install -> ${target.destRel}`);
      }
    }

    if (!dryRun && syncedCount > 0) {
      manifestRecord.last_sync_at = new Date().toISOString();
      fs.mkdirSync(STUDIO_DIR, { recursive: true });
      fs.writeFileSync(COLAB_MANIFEST_PATH, JSON.stringify(manifestRecord, null, 2) + "\n");
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(
    `[sync-colab] Summary: synced=${syncedCount}, pending=${pendingCount}, rejected=${failedValidationCount}`,
  );
  if (failedValidationCount > 0) {
    process.exitCode = 1;
  }
}

main();
