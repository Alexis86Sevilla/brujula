// Tells the model, at the start of a new session, that a newer Brújula is published and which
// commands update it. Claude Code does not warn about new plugin versions, and the marketplace is
// off auto-update on purpose (an update once wiped ado_org). Plain ESM, no dependencies.
//
//   node update-check.mjs   env: CLAUDE_PLUGIN_ROOT (required), CLAUDE_PLUGIN_DATA (cache),
//                           CLAUDE_PROJECT_DIR, CLAUDE_CONFIG_DIR, BRUJULA_UPDATE_REMOTE (tests)
//
// Prints the warning or nothing, and always exits 0: a session must never fail or wait long
// because GitHub is unreachable. The latest tag is cached for a day in the plugin data folder.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MARKETPLACE = "brujula-equipo";
const DEFAULT_REMOTE = "https://github.com/Alexis86Sevilla/brujula.git";
const CACHE_MS = 24 * 60 * 60 * 1000;

const readJson = (file) => {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
};

/** [major, minor, patch] of "1.2.3" or "v1.2.3"; undefined for anything else (pre-releases too). */
const parse = (version) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? "").trim());
  return m ? m.slice(1).map(Number) : undefined;
};
const newer = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

/** The repository the person installed the marketplace from, as Claude Code registered it. */
function remote() {
  if (process.env.BRUJULA_UPDATE_REMOTE) return process.env.BRUJULA_UPDATE_REMOTE;
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const source = readJson(join(configDir, "plugins", "known_marketplaces.json"))[MARKETPLACE]?.source ?? {};
  if (typeof source.url === "string") return source.url;
  if (typeof source.repo === "string") return `https://github.com/${source.repo}.git`;
  return DEFAULT_REMOTE;
}

/** The highest vX.Y.Z tag of the repository, or undefined when it cannot be read in time. */
function latestTag() {
  const git = spawnSync("git", ["ls-remote", "--tags", "--refs", "--", remote()], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    timeout: 4000,
  });
  if (git.status !== 0) return undefined;
  let best;
  for (const line of git.stdout.split("\n")) {
    const tag = line.split("refs/tags/")[1]?.trim();
    const v = parse(tag);
    if (v && (!best || newer(v, best.v))) best = { tag, v };
  }
  return best?.tag;
}

/** The latest tag, from the day-old cache when there is one. Failures are not cached. */
function cachedLatestTag(data) {
  const file = data ? join(data, "latest-version") : undefined;
  if (file) {
    try {
      if (Date.now() - statSync(file).mtimeMs < CACHE_MS) return readFileSync(file, "utf8").trim();
    } catch {
      // no cache yet
    }
  }
  const tag = latestTag();
  if (tag && file) {
    try {
      mkdirSync(data, { recursive: true });
      writeFileSync(file, tag + "\n");
    } catch {
      // a read-only data folder only costs a network call per session
    }
  }
  return tag;
}

try {
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  const installed = root ? readJson(join(root, ".claude-plugin", "plugin.json")).version : undefined;
  const current = parse(installed);
  const tag = current ? cachedLatestTag(process.env.CLAUDE_PLUGIN_DATA) : undefined;
  const latest = parse(tag);
  if (current && latest && newer(latest, current)) {
    const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const pinned = readJson(join(projectDir, ".claude", "settings.json")).extraKnownMarketplaces?.[MARKETPLACE]?.source
      ?.ref;
    const steps = [
      ...(pinned
        ? [
            `This project pins the marketplace to ${pinned}: first run git pull here, then close Claude and open it again in this folder.`,
          ]
        : []),
      "In a terminal (not in this chat), run:",
      `    claude plugin marketplace update ${MARKETPLACE}`,
      `    claude plugin update brujula@${MARKETPLACE} --scope user && claude plugin update brujula@${MARKETPLACE} --scope project`,
      "Then close Claude and open it again (not --resume).",
      `If Azure DevOps stops answering after the update, type /plugin configure brujula@${MARKETPLACE} in the chat, fill in the organization and restart Claude.`,
    ];
    console.log(
      `A newer Brújula is published: ${tag} (this session runs ${installed}). At the start of your first reply,` +
        " tell the person in plain Spanish, briefly, and give them these steps with the commands exactly as written:",
    );
    for (const step of steps) console.log(step);
  }
} catch {
  // never break the session start
}
