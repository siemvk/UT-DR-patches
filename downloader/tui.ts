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
  console.log(bold("Game toevoegen\n"));

  const name = await prompt("Naam");
  const appId = await prompt("App ID");
  const macDepot = await prompt("macOS Depot ID");
  const winDepot = await prompt("Windows Depot ID");

  const targets: FileTarget[] = [];
  console.log(dim("\nVoeg file targets toe (laat ID leeg om te stoppen):"));
  while (true) {
    const id = await prompt("Target ID (bijv. main of launcher)");
    if (!id) break;
    const macFile = await prompt("  macOS bestandspad");
    const winFile = await prompt("  Windows bestandspad");
    targets.push({ id, macFile, winFile });
  }

  const useGlob = (await prompt("Chapter glob toevoegen? (y/N)", "n")).toLowerCase() === "y";
  const game: GameConfig = { name, appId, macDepot, winDepot, targets };

  if (useGlob) {
    game.chapterGlob = {
      macPattern: await prompt("  macOS glob pattern", "DELTARUNE.app/Contents/Resources/chapter*_mac/game.ios"),
      regex: await prompt("  Chapter regex", "chapter(\\d+)_mac"),
      winTemplate: await prompt("  Windows pad template", "chapter$1_windows/data.win"),
      idTemplate: await prompt("  Target ID template", "chapter$1"),
    };
  }

  games.push(game);
  await saveGames(games);
  console.log("\nOpgeslagen.");
  await rl.question(dim("Druk op Enter om terug te gaan..."));
}

async function removeGame(games: GameConfig[]) {
  if (games.length === 0) return;
  const idxStr = await prompt("Nummer van game om te verwijderen (leeg = annuleren)");
  const idx = Number(idxStr) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= games.length) return;

  const [removed] = games.splice(idx, 1);
  await saveGames(games);
  console.log(`Verwijderd: ${removed.name}`);
  await rl.question(dim("Druk op Enter om terug te gaan..."));
}

async function menu() {
  while (true) {
    const games = await loadGames();
    clear();
    console.log(bold("Steam Patch Sync - Configuratie\n"));

    if (games.length === 0) {
      console.log(dim("Geen games geconfigureerd.\n"));
    } else {
      games.forEach((g, i) => {
        const globTag = g.chapterGlob ? " + chapter-glob" : "";
        console.log(
          `  ${i + 1}. ${bold(g.name)} (${g.appId})  ${dim(`mac:${g.macDepot} win:${g.winDepot} | ${g.targets.length} target(s)${globTag}`)}`
        );
      });
      console.log("");
    }

    console.log("  [a] Game toevoegen");
    console.log("  [d] Game verwijderen");
    console.log("  [r] Sync nu draaien");
    console.log("  [q] Afsluiten\n");

    const choice = (await rl.question("> ")).trim().toLowerCase();

    if (choice === "a") {
      await addGame(games);
    } else if (choice === "d") {
      await removeGame(games);
    } else if (choice === "r") {
      clear();
      console.log(bold("Sync gestart...\n"));
      await $`bun run sync.ts`.nothrow();
      await rl.question(dim("\nKlaar. Druk op Enter om terug te gaan..."));
    } else if (choice === "q") {
      break;
    }
  }
  rl.close();
}

await menu();
