import { s3, $, Glob } from "bun";
import { stat, rm } from "node:fs/promises";

export interface FileTarget {
  id: string;
  macFile: string;
  winFile: string;
}

export interface ChapterGlob {
  macPattern: string;
  regex: string;
  winTemplate: string;
  idTemplate: string;
}

export interface GameConfig {
  name: string;
  appId: string;
  macDepot: string;
  winDepot: string;
  targets: FileTarget[];
  chapterGlob?: ChapterGlob;
}

interface PatchEntry {
  key: string;
  size: number;
}

interface BuildInfo {
  name: string;
  buildId: string;
  updatedAt: string;
  patches: Record<string, PatchEntry>;
}

type InfoManifest = Record<string, BuildInfo>;

const CONFIG_PATH = "./games.json";
const MAX_PATCH_RATIO = 0.2;

async function resolveTargets(game: GameConfig, macDir: string): Promise<FileTarget[]> {
  const targets = [...game.targets];

  if (game.chapterGlob) {
    const { macPattern, regex, winTemplate, idTemplate } = game.chapterGlob;
    const re = new RegExp(regex);
    const glob = new Glob(macPattern);

    for await (const macFile of glob.scan(macDir)) {
      const match = macFile.match(re);
      if (!match) continue;
      const num = match[1];
      targets.push({
        id: idTemplate.replace("$1", num),
        macFile,
        winFile: winTemplate.replace("$1", num),
      });
    }
  }

  return targets;
}

async function processGame(game: GameConfig, index: number, manifest: InfoManifest) {
  const steamRes = await fetch(`https://api.steamcmd.net/v1/info/${game.appId}`).then((r) =>
    r.json()
  );
  const latestBuildId: string | undefined =
    steamRes.data?.[game.appId]?.depots?.branches?.public?.buildid;

  if (!latestBuildId) {
    console.warn(`[${game.appId}] Kon buildid niet ophalen`);
    return;
  }

  if (manifest[game.appId]?.buildId === latestBuildId) {
    console.log(`[${game.appId}] ${game.name} is up-to-date (build ${latestBuildId})`);
    return;
  }

  const workDir = `/tmp/steam-build-${game.appId}-${latestBuildId}`;
  const baseLoginId = 99100 + index * 2;
  const steamUser = process.env.STEAM_USER;

  if (!steamUser) {
    throw new Error("STEAM_USER environment variable ontbreekt");
  }

  try {
    console.log(`[${game.appId}] Nieuwe build ${latestBuildId} gevonden voor ${game.name}`);

    await $`DepotDownloader -app ${game.appId} -depot ${game.macDepot} -os macos -username ${steamUser} -loginid ${baseLoginId} -remember-password -dir ${workDir}/mac`;
    await $`DepotDownloader -app ${game.appId} -depot ${game.winDepot} -os windows -username ${steamUser} -loginid ${baseLoginId + 1} -remember-password -dir ${workDir}/win`;

    const targets = await resolveTargets(game, `${workDir}/mac`);
    const patches: Record<string, PatchEntry> = {};

    for (const target of targets) {
      const macPath = `${workDir}/mac/${target.macFile}`;
      const winPath = `${workDir}/win/${target.winFile}`;
      const patchPath = `${workDir}/${target.id}.xdelta`;

      await $`xdelta3 -e -s ${macPath} ${winPath} ${patchPath}`;

      const [macStat, winStat, patchStat] = await Promise.all([
        stat(macPath),
        stat(winPath),
        stat(patchPath),
      ]);

      const limit = Math.min(macStat.size, winStat.size) * MAX_PATCH_RATIO;
      if (patchStat.size >= limit) {
        console.error(
          `[${game.appId}:${target.id}] Patch te groot: ${patchStat.size} bytes (limiet: ${Math.floor(limit)})`
        );
        return; // Hele build skippen als een target faalt
      }

      const patchKey = `patches/${game.appId}/${latestBuildId}/${target.id}.xdelta`;
      await s3.write(patchKey, Bun.file(patchPath));
      patches[target.id] = { key: patchKey, size: patchStat.size };
      console.log(`[${game.appId}:${target.id}] Geupload (${patchStat.size} bytes)`);
    }

    manifest[game.appId] = {
      name: game.name,
      buildId: latestBuildId,
      updatedAt: new Date().toISOString(),
      patches,
    };

    await s3.write("info.json", JSON.stringify(manifest, null, 2), {
      type: "application/json",
    });

    console.log(`[${game.appId}] info.json bijgewerkt naar build ${latestBuildId}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const games: GameConfig[] = await Bun.file(CONFIG_PATH).json();
  const infoFile = s3.file("info.json");
  const manifest: InfoManifest = (await infoFile.exists()) ? await infoFile.json() : {};

  for (let i = 0; i < games.length; i++) {
    try {
      await processGame(games[i], i, manifest);
    } catch (err) {
      console.error(`[${games[i].appId}] Fout bij ${games[i].name}:`, err);
    }
  }
}

if (import.meta.main) {
  await main();
}
