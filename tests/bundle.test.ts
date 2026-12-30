import { describe, test, expect, beforeAll } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const DIST = resolve(import.meta.dirname, "..", "dist");
const ENTRY = resolve(DIST, "arbors.js");

let bundleContent: string;

beforeAll(async () => {
  execFileSync("pnpm", ["build"], {
    cwd: resolve(import.meta.dirname, ".."),
  });
  bundleContent = await readFile(ENTRY, "utf-8");
}, 30_000);

describe("bundle output", () => {
  test("should produce CLI and library entry files", async () => {
    const files = await readdir(DIST);
    const jsFiles = files.filter((f) => f.endsWith(".js") && !f.endsWith(".map")).sort();
    expect(jsFiles).toEqual(["arbors.js", "index.js"]);
  });

  test("should inject createRequire shim before __require helper", () => {
    const shimIndex = bundleContent.indexOf(
      "var require = __arbors_createRequire(import.meta.url)",
    );
    const requireHelperIndex = bundleContent.indexOf('typeof require !== "undefined"');

    expect(shimIndex).toBeGreaterThan(-1);
    expect(requireHelperIndex).toBeGreaterThan(-1);
    expect(shimIndex).toBeLessThan(requireHelperIndex);
  });

  test("should not contain external react-devtools-core import", () => {
    const hasExternalImport = /^import .* from ["']react-devtools-core["']/m.test(bundleContent);
    expect(hasExternalImport).toBe(false);
  });

  test("should execute without dynamic require errors", () => {
    const stdout = execFileSync("node", [ENTRY, "--version"], {
      encoding: "utf-8",
    });
    expect(stdout.trim()).toMatch(/^arbors v\d+\.\d+\.\d+$/);
  });

  test("should resolve Node built-in modules via createRequire", () => {
    const stdout = execFileSync("node", [ENTRY, "--help"], {
      encoding: "utf-8",
    });
    expect(stdout).toContain("Usage: arbors");
  });

  test("should keep every worktree when remove --all is a dry run or has no terminal", async () => {
    const home = await mkdtemp(join(tmpdir(), "arbors-"));
    const repo = join(home, "repo");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf-8",
      });

    try {
      git("init", "-q", repo);
      git("-C", repo, "commit", "-q", "--allow-empty", "-m", "init");
      git("-C", repo, "worktree", "add", "-q", "-b", "feature", join(home, "feature"));

      const removeAll = async (...flags: string[]) => {
        const child = spawn("node", [ENTRY, "remove", "--all", "--force", ...flags], {
          cwd: repo,
          env: { ...process.env, HOME: home },
          stdio: "ignore",
          detached: true, // no controlling terminal, so it cannot wait for the developer's keyboard
        });
        const [exitCode] = await once(child, "close");
        return exitCode;
      };

      expect(await removeAll("--dry-run")).toBe(0);
      expect(await removeAll()).toBe(1);
      expect(git("-C", repo, "worktree", "list")).toContain("[feature]");
    } finally {
      await rm(home, { recursive: true });
    }
  });

  test("should remove only clean worktrees without --force", async () => {
    const home = await mkdtemp(join(tmpdir(), "arbors-"));
    const repo = join(home, "repo");
    const lib = join(home, "lib");
    const bin = join(home, "bin");
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args],
        { cwd, encoding: "utf-8", stdio: "pipe" },
      );
    const arbors = (...args: string[]) =>
      spawnSync("node", [ENTRY, ...args], {
        cwd: repo,
        env: {
          ...process.env,
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          // Set as in a git hook: the checks must still look at the worktree being removed.
          GIT_DIR: join(repo, ".git"),
          GIT_WORK_TREE: repo,
        },
      }).status;
    const branches = () =>
      git(repo, "branch", "--format=%(refname:short)", "--list", "wt-*").trim().split("\n");

    try {
      for (const dir of [lib, repo]) {
        await mkdir(dir);
        git(dir, "init", "-q");
        git(dir, "commit", "-q", "--allow-empty", "-m", "init");
      }
      git(repo, "submodule", "add", "-q", lib, "lib");
      git(repo, "commit", "-q", "-m", "add submodule");
      for (const name of ["wt-dirty", "wt-hook", "wt-submodule"]) {
        git(repo, "worktree", "add", "-q", "-b", name, join(home, name));
      }
      git(join(home, "wt-submodule"), "submodule", "update", "-q", "--init");
      await writeFile(join(home, "wt-dirty", "new.txt"), "work");
      await mkdir(join(repo, ".arbors"));
      await writeFile(
        join(repo, ".arbors", "config.json"),
        JSON.stringify({ hooks: { preRemove: "touch keep.txt" } }),
      );
      await mkdir(bin);
      await writeFile(join(bin, "gh"), "#!/bin/sh\necho MERGED\n", { mode: 0o755 });

      expect(arbors("remove", "wt-hook", "-n")).toBe(0);
      expect(git(join(home, "wt-hook"), "status", "--porcelain")).toBe("");

      git(repo, "config", "status.showUntrackedFiles", "no");
      expect(arbors("remove", "wt-hook")).toBe(1);
      expect(branches()).toEqual(["wt-dirty", "wt-hook", "wt-submodule"]);

      arbors("prune", "--merged");
      expect(branches()).toEqual(["wt-dirty", "wt-hook"]);

      arbors("prune", "--merged", "--force");
      expect(branches()).toEqual([""]);
    } finally {
      await rm(home, { recursive: true });
    }
  });
});
