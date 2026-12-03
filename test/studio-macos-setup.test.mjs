import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const operator = fileURLToPath(new URL("../scripts/studio-macos-install-command.mjs", import.meta.url));
const installer = fileURLToPath(new URL("../distribution/macos/install.mjs", import.meta.url));

async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), "niho-edit-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("the distribution command pins both architecture checksums and rejects a mismatched name", async (t) => {
  const path = await temporary(t);
  const armName = "niho-edit-macos-arm64.tar.gz", intelName = "niho-edit-macos-x86_64.tar.gz";
  await writeFile(join(path, `${armName}.sha256`), `${"a".repeat(64)}  ${armName}\n`);
  await writeFile(join(path, `${intelName}.sha256`), `${"b".repeat(64)}  ${intelName}\n`);
  const render = () => spawnSync(process.execPath, [operator, "niho-edit-v1.0.0", path, "https://studio.example", "https://site.example"], { encoding: "utf8" });
  const command = render();
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, new RegExp(`arm64\\) sha=${"a".repeat(64)}`));
  assert.match(command.stdout, new RegExp(`x86_64\\) sha=${"b".repeat(64)}`));
  assert.ok(command.stdout.indexOf("/usr/bin/shasum -a 256 -c -") < command.stdout.indexOf("/usr/bin/tar -xzf"));
  assert.equal(spawnSync("/bin/sh", ["-n"], { input: command.stdout }).status, 0);
  await writeFile(join(path, `${intelName}.sha256`), `${"b".repeat(64)}  ${armName}\n`);
  assert.equal(render().status, 1);
});

test("Mac setup preserves another skill and activates the tested release once", { skip: process.platform === "win32" }, async (t) => {
  const path = await temporary(t);
  const bundle = join(path, "bundle"), user = join(path, "user");
  const skill = join(user, ".agents", "skills", "niho-site-edit");
  const installRoot = join(user, ".local", "niho-web");
  await mkdir(join(bundle, "bin"), { recursive: true });
  await mkdir(join(bundle, "skill"));
  await mkdir(skill, { recursive: true });
  await cp(installer, join(bundle, "install.mjs"));
  await writeFile(join(bundle, "bundle-id"), "fixture-build\n");
  await writeFile(join(bundle, "skill", "SKILL.md"), "fixture skill\n");
  await writeFile(join(skill, "SKILL.md"), "existing skill\n");
  const binary = join(bundle, "bin", "niho-edit");
  await writeFile(binary, '#!/bin/sh\ncase "$1" in setup) touch "$HOME/setup-ran" ;; *) printf "fixture CLI\\n" ;; esac\n');
  await chmod(binary, 0o755);
  const invoke = `
    import { pathToFileURL } from "node:url";
    const { install } = await import(pathToFileURL(${JSON.stringify(join(bundle, "install.mjs"))}));
    try { await install(process.argv.slice(1)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `;
  const setup = () => spawnSync(process.execPath, ["--input-type=module", "--eval", invoke, "--",
    "--origin", "https://studio.example", "--site-url", "https://site.example"], {
    encoding: "utf8", timeout: 5000, env: { ...process.env, HOME: user, PATH: "/usr/bin:/bin" }
  });
  const protectedSetup = setup();
  assert.match(`${protectedSetup.stdout}${protectedSetup.stderr}`, /既存の設定を保持/);
  await assert.rejects(readFile(join(user, "setup-ran")), { code: "ENOENT" });
  assert.equal(await readFile(join(skill, "SKILL.md"), "utf8"), "existing skill\n");
  await rm(skill, { recursive: true });
  const first = setup();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Codex で \$niho-site-edit/);
  const current = await readlink(join(installRoot, "current"));
  assert.equal(await readFile(join(skill, "SKILL.md"), "utf8"), "fixture skill\n");
  assert.equal(spawnSync(join(installRoot, "bin", "niho-edit"), ["--help"], { encoding: "utf8" }).stdout, "fixture CLI\n");
  const repeat = setup();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.match(repeat.stdout, /Codex で \$niho-site-edit/);
  assert.equal(await readlink(join(installRoot, "current")), current);
  assert.equal((await readdir(join(installRoot, "releases"))).length, 1);
});
