import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { $ } from "bun";
import type { GameConfig, FileTarget } from "./sync";

const CONFIG_PATH = "./games.json";
const rl = createInterface({ input, output });

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const clear = () => output.write("\x1b[2J\x1b[H");

async function loadGames(): Promise<GameConfig[]> {
  const file = Bun.file(CONFIG_PATH);
  return (await file.exists()) ? await file.json() : [];
}

async function saveGames(games: GameConfig[]) {
  await Bun.write(CONFIG_PATH, JSON.stringify(games, null, 2) + "\n");
}

async function prompt(label: string, fallback = ""): Promise<string> {
  const suffix = fallback ? ` ${dim(`[${fallback}]`)}` : "";
  const ans = (await rl.question(`${label}${suffix}: `)).trim();
  return ans || fallback;
}

async function addGame(games: GameConfig[]) {
  clear();
  console.log(bold("Add game\n"));

  const name = await prompt("Name");
  const appId = await prompt("App ID");
  const macDepot = await prompt("macOS Depot ID");
  const winDepot = await prompt("Windows Depot ID");

  const targets: FileTarget[] = [];
  console.log(dim("\nAdd file targets (leave ID empty to stop):"));
  while (true) {
    const id = await prompt("Target ID (e.g. main or launcher)");
    if (!id) break;
    const macFile = await prompt("  macOS file path");
    const winFile = await prompt("  Windows file path");
    targets.push({ id, macFile, winFile });
  }

  const useGlob = (await prompt("Add chapter glob? (y/N)", "n")).toLowerCase() === "y";
  const game: GameConfig = { name, appId, macDepot, winDepot, targets };

  if (useGlob) {
    game.chapterGlob = {
      macPattern: await prompt("  macOS glob pattern", "DELTARUNE.app/Contents/Resources/chapter*_mac/game.ios"),
      regex: await prompt("  Chapter regex", "chapter(\\d+)_mac"),
      winTemplate: await prompt("  Windows path template", "chapter$1_windows/data.win"),
      idTemplate: await prompt("  Target ID template", "chapter$1"),
    };
  }

  games.push(game);
  await saveGames(games);
  console.log("\nSaved.");
  await rl.question(dim("Press Enter to go back..."));
}

async function removeGame(games: GameConfig[]) {
  if (games.length === 0) return;
  const idxStr = await prompt("Game number to remove (empty = cancel)");
  const idx = Number(idxStr) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= games.length) return;

  const [removed] = games.splice(idx, 1);
  if (!removed) return;
  await saveGames(games);
  console.log(`Removed: ${removed.name}`);
  await rl.question(dim("Press Enter to go back..."));
}

async function menu() {
  while (true) {
    const games = await loadGames();
    clear();
    console.log(bold("Steam Patch Sync - Configuration\n"));

    if (games.length === 0) {
      console.log(dim("No games configured.\n"));
    } else {
      games.forEach((g, i) => {
        const globTag = g.chapterGlob ? " + chapter-glob" : "";
        console.log(
          `  ${i + 1}. ${bold(g.name)} (${g.appId})  ${dim(`mac:${g.macDepot} win:${g.winDepot} | ${g.targets.length} target(s)${globTag}`)}`
        );
      });
      console.log("");
    }

    console.log("  [a] Add game");
    console.log("  [d] Remove game");
    console.log("  [r] Run sync now");
    console.log("  [q] Quit\n");

    const choice = (await rl.question("> ")).trim().toLowerCase();

    if (choice === "a") {
      await addGame(games);
    } else if (choice === "d") {
      await removeGame(games);
    } else if (choice === "r") {
      clear();
      console.log(bold("Sync started...\n"));
      await $`bun run sync.ts`.nothrow();
      await rl.question(dim("\nDone. Press Enter to go back..."));
    } else if (choice === "q") {
      break;
    }
  }
  rl.close();
}

await menu();
