// Neon Tide — make.fun entry program (program/v1, Node 22, stdlib only).
//
// Hands the game in: copies game/ and screenshots/ from this repository
// into the output directory and writes dossier.json there with
// buildDossier from vendor/makefun-game.ts. The run is deterministic:
// same input files, same output bytes — no clock, no randomness, no
// network. Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output.

import { copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
    } else {
      throw new Error(`refusing to copy special file: ${src}`);
    }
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

  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  copyTree(gameDir, join(OUT_DIR, 'game'));
  copyTree(shotsDir, join(OUT_DIR, 'screenshots'));
  writeFileSync(join(OUT_DIR, 'dossier.json'), buildDossier(OUT_DIR, DOSSIER_CAPS));
  console.log(`wrote ${join(OUT_DIR, 'dossier.json')} (${shots.length} screenshots)`);
}

main();
