import { spawnSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const payload = dirname(fileURLToPath(import.meta.url));
const root = join(homedir(), ".local", "niho-web");
const current = join(root, "current");
const launcher = join(root, "bin", "niho-edit");
const skill = join(homedir(), ".agents", "skills", "niho-site-edit");
const skillTarget = join(current, "skill");

async function existing(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}

async function checkLink(path, target) {
  const entry = await existing(path);
  if (entry && (!entry.isSymbolicLink() || await readlink(path) !== target)) {
    throw new Error(`既存の設定を保持しました。導入先が使用中です: ${path}`);
  }
  return !!entry;
}

async function checkCurrent() {
  const entry = await existing(current);
  if (!entry) return false;
  if (!entry.isSymbolicLink() || !/^releases\/install-[a-zA-Z0-9]+$/u.test(await readlink(current))) {
    throw new Error("既存の NIHO Web の導入先を確認してください。");
  }
  return true;
}

export async function install(args) {
  if (args.length !== 4 || args[0] !== "--origin" || args[2] !== "--site-url") {
    throw new Error("使用法: install.mjs --origin <Studio URL> --site-url <公開サイト URL>");
  }
  const hasSkill = await checkLink(skill, skillTarget);
  const hasCurrent = await checkCurrent();
  const build = await readFile(join(payload, "bundle-id"), "utf8");
  const launcherSource = '#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nexec "$base/current/bin/niho-edit" "$@"\n';
  const existingLauncher = await existing(launcher);
  if (existingLauncher) {
    if (!existingLauncher.isFile() || await readFile(launcher, "utf8") !== launcherSource) {
      throw new Error(`既存のコマンドを保持しました: ${launcher}`);
    }
  }
  const auth = spawnSync(join(payload, "bin", "niho-edit"), ["setup", ...args], { stdio: "inherit" });
  if (auth.error || auth.status !== 0) throw new Error("サイトの設定を完了できませんでした。");

  const releases = join(root, "releases");
  await mkdir(releases, { recursive: true, mode: 0o700 });
  await mkdir(dirname(launcher), { recursive: true, mode: 0o700 });
  await mkdir(dirname(skill), { recursive: true, mode: 0o700 });
  const currentBundle = join(current, "bundle-id");
  const currentBuild = hasCurrent && await existing(currentBundle) ? await readFile(currentBundle, "utf8") : null;
  if (!existingLauncher) await writeFile(launcher, launcherSource, { flag: "wx", mode: 0o755 });
  if (!hasSkill) await symlink(skillTarget, skill, "dir");
  if (build !== currentBuild) {
    const versionDir = await mkdtemp(join(releases, "install-"));
    await cp(payload, versionDir, { recursive: true });
    const next = join(versionDir, "activate");
    await symlink(relative(root, versionDir), next, "dir");
    await checkCurrent();
    await rename(next, current);
  }
  console.log("Codex で $niho-site-edit を選び、サイトで変更したいことを伝えてください。");
  console.log(`再ログイン: ${launcher} auth login`);
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  try {
    if (process.platform !== "darwin" || !process.stdin.isTTY) throw new Error("Mac のターミナルでセットアップを実行してください。");
    await install(process.argv.slice(2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
