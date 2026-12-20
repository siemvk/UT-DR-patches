import { S3Client, $, Glob } from "bun";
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

interface BuildEntry {
  buildId: string;
  updatedAt: string;
  patches: Record<string, PatchEntry>;
}

interface GameManifest {
  name: string;
  builds: BuildEntry[];
}

type InfoManifest = Record<string, GameManifest>;

const CONFIG_PATH = "./games.json";
const MAX_PATCH_RATIO = 0.2;

const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT?.replace(/\/$/, ""),
  region: process.env.S3_REGION ?? "us-east-1",
  bucket: process.env.S3_BUCKET,
  accessKeyId: process.env.S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  virtualHostedStyle: false,
});

async function resolveTargets(game: GameConfig, macDir: string): Promise<FileTarget[]> {
  const targets = [...game.targets];

  if (game.chapterGlob) {
    const { macPattern, regex, winTemplate, idTemplate } = game.chapterGlob;
    const re = new RegExp(regex);
    const glob = new Glob(macPattern);

    for await (const macFile of glob.scan(macDir)) {
      const match = macFile.match(re);
      const num = match?.[1];
      if (!num) continue;
      targets.push({
        id: idTemplate.replace("$1", num),
        macFile,
        winFile: winTemplate.replace("$1", num),
      });
    }
  }

  return targets;
}

async function loadManifest(): Promise<InfoManifest> {
  try {
    return await s3.file("info.json").json();
  } catch (err: any) {
    const isMissing = err?.code === "NoSuchKey" || err?.status === 404;
    if (!isMissing) throw err;
    console.log("info.json does not exist yet; it will be created after the first sync.");
    return {};
  }
}

async function processGame(game: GameConfig, index: number, manifest: InfoManifest) {
  const steamRes: any = await fetch(`https://api.steamcmd.net/v1/info/${game.appId}`).then((r) =>
    r.json()
  );
  const latestBuildId: string | undefined =
    steamRes.data?.[game.appId]?.depots?.branches?.public?.buildid;

  if (!latestBuildId) {
    console.warn(`[${game.appId}] Could not fetch build ID`);
    return;
  }

  if (manifest[game.appId]?.builds?.some((b) => b.buildId === latestBuildId)) {
    console.log(`[${game.appId}] ${game.name} is up-to-date (build ${latestBuildId})`);
    return;
  }

  const steamUser = process.env.STEAM_USER;
  if (!steamUser) {
    throw new Error("Missing STEAM_USER environment variable");
  }

  const workDir = `/tmp/steam-build-${game.appId}-${latestBuildId}`;
  const baseLoginId = 99100 + index * 2;

  try {
    console.log(`[${game.appId}] Found new build ${latestBuildId} for ${game.name}`);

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
          `[${game.appId}:${target.id}] Patch too large: ${patchStat.size} bytes (limit: ${Math.floor(limit)})`
        );
        return;
      }

      const patchKey = `patches/${game.appId}/${latestBuildId}/${target.id}.xdelta`;
      await s3.write(patchKey, Bun.file(patchPath));
      patches[target.id] = { key: patchKey, size: patchStat.size };
      console.log(`[${game.appId}:${target.id}] Uploaded (${patchStat.size} bytes)`);
    }

    let entry = manifest[game.appId];
    if (!entry || !Array.isArray(entry.builds)) {
      entry = { name: game.name, builds: [] };
      manifest[game.appId] = entry;
    }
    entry.name = game.name;
    entry.builds.unshift({
      buildId: latestBuildId,
      updatedAt: new Date().toISOString(),
      patches,
    });

    await s3.write("info.json", JSON.stringify(manifest, null, 2), {
      type: "application/json",
    });

    console.log(`[${game.appId}] Updated info.json with build ${latestBuildId}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const games: GameConfig[] = await Bun.file(CONFIG_PATH).json();
  const manifest = await loadManifest();

  for (const [i, game] of games.entries()) {
    try {
      await processGame(game, i, manifest);
    } catch (err) {
      console.error(`[${game.appId}] Error processing ${game.name}:`, err);
    }
  }
}

if (import.meta.main) {
  await main();
}
