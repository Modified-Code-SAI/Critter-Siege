import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCENE_DIR = path.resolve(__dirname, "../src/scene");

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Extract template literals that appear to contain GLSL shader code
 * (functions, uniforms, varyings, attributes, or shader chunk replacements).
 */
function extractGlslBlocks(source: string): string[] {
  const blocks: string[] = [];
  const regex = /`([\s\S]*?)`/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const body = match[1] ?? "";
    if (
      /\b(void\s+main\s*\(|gl_Position|gl_FragColor|gl_FragCoord|smoothstep\s*\(|pow\s*\(|#include\s+<|uniform\s+(float|vec2|vec3|vec4|sampler2D))\b/.test(
        body,
      )
    ) {
      // Strip TS interpolations `${...}` to avoid false positives from JS expressions
      blocks.push(body.replace(/\$\{[^}]*\}/g, " 1.0 "));
    }
  }
  return blocks;
}

/** Split balanced top-level comma-separated arguments inside a GLSL function call `fn(...)`. */
function splitBalancedArgs(
  text: string,
  openParenIndex: number,
): { args: string[]; endIndex: number } | null {
  const args: string[] = [];
  let depth = 0;
  let argStart = openParenIndex + 1;
  for (let i = openParenIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        args.push(text.slice(argStart, i).trim());
        return { args, endIndex: i };
      }
    } else if (ch === "," && depth === 1) {
      args.push(text.slice(argStart, i).trim());
      argStart = i + 1;
    }
  }
  return null;
}

function tryEvalNumericExpr(expr: string): number | null {
  const cleaned = expr.trim();
  if (!/^[+\-*/().0-9\s]+$/.test(cleaned)) {
    return null;
  }
  try {
    const val = Function(`"use strict"; return (${cleaned});`)() as unknown;
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

describe("GLSL Shader Safety & Three.js WebGL2 Isolation Audit", () => {
  const sceneFiles = collectTsFiles(SCENE_DIR);

  it("enforces strict Three.js WebGL2 isolation with zero 'three/webgpu' or 'three/tsl' imports", () => {
    expect(sceneFiles.length).toBeGreaterThan(5);
    const violations: string[] = [];
    for (const file of sceneFiles) {
      const src = fs.readFileSync(file, "utf8");
      if (/from\s+["']three\/(webgpu|tsl)["']/.test(src)) {
        violations.push(path.basename(file));
      }
    }
    expect(violations).toEqual([]);
  });

  it("contains zero reversed smoothstep(edge0 >= edge1) calls across all GLSL shaders", () => {
    const violations: string[] = [];

    for (const file of sceneFiles) {
      const src = fs.readFileSync(file, "utf8");
      const base = path.basename(file);
      for (const glsl of extractGlslBlocks(src)) {
        const callRegex = /\bsmoothstep\s*\(/g;
        let m: RegExpExecArray | null;
        while ((m = callRegex.exec(glsl)) !== null) {
          const parenIdx = glsl.indexOf("(", m.index);
          const parsed = splitBalancedArgs(glsl, parenIdx);
          if (!parsed || parsed.args.length !== 3) continue;

          const edge0 = parsed.args[0] ?? "";
          const edge1 = parsed.args[1] ?? "";
          const n0 = tryEvalNumericExpr(edge0);
          const n1 = tryEvalNumericExpr(edge1);
          if (n0 !== null && n1 !== null && n0 >= n1) {
            violations.push(`${base}: smoothstep(${edge0}, ${edge1}, ...)`);
            continue;
          }
          // Catch symbolic descending ranges like smoothstep(ringWidth, 0.0, dist) or smoothstep(0.96, 0.38, h)
          if (n1 === 0 && n0 === null && /^[a-zA-Z_][a-zA-Z0-9_.*+\s]*$/.test(edge0)) {
            violations.push(`${base}: suspicious descending smoothstep(${edge0}, ${edge1}, ...)`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("guards every GLSL pow(base, exp) call with max(...) to prevent NaN/undefined behavior", () => {
    const violations: string[] = [];

    for (const file of sceneFiles) {
      const src = fs.readFileSync(file, "utf8");
      const base = path.basename(file);
      for (const glsl of extractGlslBlocks(src)) {
        const callRegex = /\bpow\s*\(/g;
        let m: RegExpExecArray | null;
        while ((m = callRegex.exec(glsl)) !== null) {
          const parenIdx = glsl.indexOf("(", m.index);
          const parsed = splitBalancedArgs(glsl, parenIdx);
          if (!parsed || parsed.args.length !== 2) continue;

          const baseArg = parsed.args[0] ?? "";
          if (!/\bmax\s*\(/.test(baseArg)) {
            violations.push(`${base}: unguarded pow(${baseArg}, ${parsed.args[1]})`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
