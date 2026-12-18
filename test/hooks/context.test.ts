import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHook } from "./helpers.js";

function fakeProject(sprint?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "proj-"));
  execSync(
    "git init -q -b feat/demo && git config user.email t@t && git config user.name t && git commit -q --allow-empty -m 'chore: init'",
    { cwd: dir },
  );
  if (sprint) {
    mkdirSync(join(dir, ".claude/context"), { recursive: true });
    writeFileSync(join(dir, ".claude/context/sprint.md"), sprint);
  }
  return dir;
}

describe("session-context hook", () => {
  it("prints branch, last commits and the sprint file", () => {
    const dir = fakeProject("Sprint 42: goal = ship RAG ingest\n");
    const r = runHook("session-context.sh", { hook_event_name: "SessionStart" }, { CLAUDE_PROJECT_DIR: dir });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Branch: feat/demo");
    expect(r.stdout).toContain("chore: init");
    expect(r.stdout).toContain("Sprint 42: goal = ship RAG ingest");
  });

  describe("missing Azure DevOps organization", () => {
    const configure = "/plugin configure brujula@brujula-equipo";
    const start = (source: string, env: Record<string, string>) =>
      runHook(
        "session-context.sh",
        { hook_event_name: "SessionStart", source },
        {
          CLAUDE_PROJECT_DIR: mkdtempSync(join(tmpdir(), "no-repo-")),
          CLAUDE_PLUGIN_DATA: "",
          ...env,
        },
      ).stdout;

    it("tells the model how the person sets it when the plugin runs without it", () => {
      for (const source of ["startup", "clear"]) {
        const out = start(source, { CLAUDE_PLUGIN_ROOT: "/plugin", CLAUDE_PLUGIN_OPTION_ADO_ORG: "" });
        expect(out, source).toContain(configure);
        expect(out, source).toContain("organization");
      }
    });

    it("says nothing when the organization is set, or outside the plugin", () => {
      expect(start("startup", { CLAUDE_PLUGIN_ROOT: "/plugin", CLAUDE_PLUGIN_OPTION_ADO_ORG: "x" })).not.toContain(
        configure,
      );
      expect(start("startup", { CLAUDE_PLUGIN_ROOT: "", CLAUDE_PLUGIN_OPTION_ADO_ORG: "" })).not.toContain(configure);
    });
  });

  describe("first-session welcome", () => {
    const start = (source: string) => ({ hook_event_name: "SessionStart", source });
    const welcome = "brujula:bienvenida";

    it("asks the model to welcome the person on their first session only, even outside a repository", () => {
      const data = mkdtempSync(join(tmpdir(), "plugin-data-"));
      const env = { CLAUDE_PROJECT_DIR: mkdtempSync(join(tmpdir(), "no-repo-")), CLAUDE_PLUGIN_DATA: data };
      const first = runHook("session-context.sh", start("startup"), env);
      expect(first.code).toBe(0);
      expect(first.stdout).toContain(welcome);
      expect(runHook("session-context.sh", start("startup"), env).stdout).not.toContain(welcome);
    });

    it("waits for a new session: a resume, a clear or a compaction does not use up the welcome", () => {
      const env = {
        CLAUDE_PROJECT_DIR: fakeProject(),
        CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "plugin-data-")),
      };
      for (const source of ["resume", "clear", "compact"]) {
        expect(runHook("session-context.sh", start(source), env).stdout, source).not.toContain(welcome);
      }
      expect(runHook("session-context.sh", start("startup"), env).stdout).toContain(welcome);
    });

    it("stays silent when there is no plugin data folder to remember it", () => {
      const r = runHook("session-context.sh", start("startup"), {
        CLAUDE_PROJECT_DIR: fakeProject(),
        CLAUDE_PLUGIN_DATA: "",
      });
      expect(r.stdout).not.toContain(welcome);
    });
  });

  describe("new version warning", () => {
    const update = "claude plugin marketplace update brujula-equipo";

    /** A local repository standing in for GitHub, with the given release tags. */
    function remote(...tags: string[]): string {
      const dir = mkdtempSync(join(tmpdir(), "remote-"));
      execSync(
        "git init -q && git config user.email t@t && git config user.name t && git commit -q --allow-empty -m x",
        {
          cwd: dir,
        },
      );
      for (const tag of tags) execSync(`git tag ${tag}`, { cwd: dir });
      return dir;
    }

    /** An installed plugin of the given version. */
    function plugin(version: string): string {
      const dir = mkdtempSync(join(tmpdir(), "plugin-root-"));
      mkdirSync(join(dir, ".claude-plugin"));
      writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "brujula", version }));
      return dir;
    }

    const start = (source: string, env: Record<string, string>) =>
      runHook(
        "session-context.sh",
        { hook_event_name: "SessionStart", source },
        {
          CLAUDE_PROJECT_DIR: mkdtempSync(join(tmpdir(), "no-repo-")),
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "plugin-data-")),
          CLAUDE_PLUGIN_OPTION_ADO_ORG: "x",
          ...env,
        },
      );

    it("tells the model the new version and the commands that update it", () => {
      const r = start("startup", {
        CLAUDE_PLUGIN_ROOT: plugin("0.6.0"),
        BRUJULA_UPDATE_REMOTE: remote("v0.5.1", "v0.7.0", "v0.6.0", "v0.10.0-rc.1"),
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("A newer Brújula is published: v0.7.0 (this session runs 0.6.0)");
      expect(r.stdout).toContain(update);
      expect(r.stdout).toContain(
        "claude plugin update brujula@brujula-equipo --scope user && claude plugin update brujula@brujula-equipo --scope project",
      );
      expect(r.stdout).toContain("not --resume");
      expect(r.stdout).not.toContain("git pull");
    });

    it("adds the git pull step in a project that pins the marketplace to a tag", () => {
      const project = mkdtempSync(join(tmpdir(), "pinned-"));
      mkdirSync(join(project, ".claude"));
      writeFileSync(
        join(project, ".claude/settings.json"),
        JSON.stringify({ extraKnownMarketplaces: { "brujula-equipo": { source: { source: "git", ref: "v0.6.0" } } } }),
      );
      const r = start("startup", {
        CLAUDE_PROJECT_DIR: project,
        CLAUDE_PLUGIN_ROOT: plugin("0.6.0"),
        BRUJULA_UPDATE_REMOTE: remote("v0.7.0"),
      });
      expect(r.stdout).toContain("pins the marketplace to v0.6.0: first run git pull here");
      expect(r.stdout).toContain(update);
    });

    it("says nothing when the installed version is the latest", () => {
      const r = start("startup", {
        CLAUDE_PLUGIN_ROOT: plugin("0.7.0"),
        BRUJULA_UPDATE_REMOTE: remote("v0.6.0", "v0.7.0"),
      });
      expect(r.stdout).not.toContain(update);
    });

    it("checks only on a new session, not on resume, clear or compaction", () => {
      for (const source of ["resume", "clear", "compact"]) {
        const r = start(source, { CLAUDE_PLUGIN_ROOT: plugin("0.6.0"), BRUJULA_UPDATE_REMOTE: remote("v0.7.0") });
        expect(r.stdout, source).not.toContain(update);
      }
    });

    it("starts the session normally, without a word, when the repository cannot be reached", () => {
      const r = start("startup", {
        CLAUDE_PLUGIN_ROOT: plugin("0.6.0"),
        BRUJULA_UPDATE_REMOTE: join(tmpdir(), "no-such-remote"),
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("## Session context");
      expect(r.stdout).not.toContain(update);
      expect(r.stderr).toBe("");
    });

    it("asks the repository at most once a day", () => {
      const env = {
        CLAUDE_PLUGIN_ROOT: plugin("0.6.0"),
        CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "plugin-data-")),
        BRUJULA_UPDATE_REMOTE: remote("v0.7.0"),
      };
      expect(start("startup", env).stdout).toContain("v0.7.0");
      // The repository is gone: the warning still comes, from the cache.
      const again = start("startup", { ...env, BRUJULA_UPDATE_REMOTE: join(tmpdir(), "no-such-remote") });
      expect(again.stdout).toContain("A newer Brújula is published: v0.7.0");
    });

    it("stays offline when Claude Code is told to avoid nonessential traffic", () => {
      const r = start("startup", {
        CLAUDE_PLUGIN_ROOT: plugin("0.6.0"),
        BRUJULA_UPDATE_REMOTE: remote("v0.7.0"),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      });
      expect(r.stdout).not.toContain(update);
    });
  });

  it("works without a sprint file", () => {
    const dir = fakeProject();
    const r = runHook("session-context.sh", { hook_event_name: "SessionStart" }, { CLAUDE_PROJECT_DIR: dir });
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("Current sprint");
  });
});

const prompt = (text: string) => ({ hook_event_name: "UserPromptSubmit", prompt: text });

describe("user-prompt hook", () => {
  it.each([
    "mira esto AKIAIOSFODNN7EXAMPLE",
    "token ghp_" + "a".repeat(36),
    "-----BEGIN RSA PRIVATE KEY-----",
    "pat " + "abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst",
  ])("blocks a prompt with a secret: %s", (text) => {
    const r = runHook("user-prompt.sh", prompt(text));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).decision).toBe("block");
  });

  it("adds work item context for #id and AB#id references", () => {
    const r = runHook("user-prompt.sh", prompt("planifica #1234 y AB#1250, y otra vez #1234"));
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string;
    expect(ctx).toContain("#1234 #1250");
    expect(ctx.match(/#1234/g)).toHaveLength(1);
  });

  it("stays silent for a normal prompt", () => {
    const r = runHook("user-prompt.sh", prompt("refactoriza el chunker"));
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("");
  });
});

describe("notify hook", () => {
  const env = { BRUJULA_NOTIFY_DRY_RUN: "1", CLAUDE_PROJECT_DIR: "/home/u/repos/brujula" };

  it("uses the notification message", () => {
    const r = runHook("notify.sh", { hook_event_name: "Notification", message: "Claude needs your permission" }, env);
    expect(r.stdout.trim()).toBe("Claude Code · brujula|Claude needs your permission");
  });

  it("says the turn finished on Stop", () => {
    const r = runHook("notify.sh", { hook_event_name: "Stop" }, env);
    expect(r.stdout.trim()).toBe("Claude Code · brujula|Turn finished");
  });
});
