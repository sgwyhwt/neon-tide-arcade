// Neon Tide — make.fun entry program (program/v1, Node 22, stdlib only).
//
// Hands the game in: copies game/ and screenshots/ from this repository
// into the output directory and writes dossier.json there with
// buildDossier from vendor/makefun-game.ts. The run is deterministic:
// same input files, same output bytes — no clock, no randomness, no
// network. Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output.

import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const DOSSIER_CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

function copyTree(srcDir: string, dstDir: string): void {
  mkdirSync(dstDir, { recursive: true });
  chmodSync(dstDir, 0o755);
  const entries = readdirSync(srcDir).sort();
  for (const name of entries) {
    const src = join(srcDir, name);
    const dst = join(dstDir, name);
    const st = lstatSync(src);
    if (st.isSymbolicLink()) throw new Error(`refusing to copy symlink: ${src}`);
    if (st.isDirectory()) {
      copyTree(src, dst);
    } else if (st.isFile()) {
      copyFileSync(src, dst);
      // The repo copy is read-only (0444); the output must be plainly
      // readable/writable files (0644), never a read-only copy.
      chmodSync(dst, 0o644);
    } else {
      throw new Error(`refusing to copy special file: ${src}`);
    }
  }
}

// Empty the output directory without touching the directory itself: in the
// grader sandbox /output is a mount the runner may write inside but may not
// remove, so rmSync(OUT_DIR) dies with EACCES. Clear entries inside instead.
function makeWritable(path: string): void {
  const st = lstatSync(path);
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) makeWritable(join(path, name));
    chmodSync(path, 0o755);
  } else if (st.isFile()) {
    chmodSync(path, 0o644);
  }
}

function clearDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    const entry = join(dir, name);
    makeWritable(entry);
    rmSync(entry, { recursive: true, force: true });
  }
}

function main(): void {
  const gameDir = join(REPO_ROOT, 'game');
  const shotsDir = join(REPO_ROOT, 'screenshots');
  if (!lstatSync(gameDir).isDirectory()) throw new Error('game/ is missing');
  if (!lstatSync(join(gameDir, 'index.html')).isFile()) throw new Error('game/index.html is missing');
  const shots = readdirSync(shotsDir).sort().filter((n) => /\.(png|jpe?g)$/i.test(n));
  if (shots.length < 3 || shots.length > 4) {
    throw new Error(`screenshots/ must hold 3 or 4 images, found ${shots.length}`);
  }

  clearDir(OUT_DIR);
  copyTree(gameDir, join(OUT_DIR, 'game'));
  copyTree(shotsDir, join(OUT_DIR, 'screenshots'));
  const dossierPath = join(OUT_DIR, 'dossier.json');
  writeFileSync(dossierPath, buildDossier(OUT_DIR, DOSSIER_CAPS));
  chmodSync(dossierPath, 0o644);
  console.log(`wrote ${dossierPath} (${shots.length} screenshots)`);
}

main();
