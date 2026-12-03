import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [tag, checksumDir, suppliedStudio, suppliedSite, ...extra] = process.argv.slice(2);
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

function httpsOrigin(value) {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash
    || parsed.pathname !== "/") throw new Error("HTTPS origin を指定してください。");
  return parsed.origin;
}

async function checksum(architecture) {
  const filename = `niho-edit-macos-${architecture}.tar.gz`;
  const [hash, source, ...rest] = (await readFile(join(checksumDir, `${filename}.sha256`), "utf8")).trim().split(/\s+/u);
  if (!/^[a-f0-9]{64}$/u.test(hash) || source !== filename || rest.length) throw new Error(`${filename} の検証値を確認してください。`);
  return hash;
}

try {
  if (!/^niho-edit-v\d+\.\d+\.\d+(?:-[a-z0-9][a-z0-9.-]*)?$/u.test(tag ?? "") || extra.length) {
    throw new Error("使用法: studio-macos-install-command.mjs <release tag> <checksum directory> <Studio origin> <公開サイト origin>");
  }
  const studio = httpsOrigin(suppliedStudio);
  const site = httpsOrigin(suppliedSite);
  const [arm64, x86_64] = await Promise.all([checksum("arm64"), checksum("x86_64")]);
  const baseUrl = `https://github.com/niho-life/niho-web/releases/download/${tag}`;
  const script = [
    'set -eu',
    'arch=$(/usr/bin/uname -m)',
    `case "$arch" in arm64) sha=${arm64} ;; x86_64) sha=${x86_64} ;; *) echo "この Mac の CPU に対応していません。" >&2; exit 1 ;; esac`,
    'tmp=$(/usr/bin/mktemp -d)',
    "trap ' /bin/rm -r -- \"$tmp\" ' EXIT",
    'archive="$tmp/niho-edit.tar.gz"',
    `/usr/bin/curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 180 ${quote(baseUrl)}/niho-edit-macos-"$arch".tar.gz -o "$archive"`,
    'printf "%s  %s\\n" "$sha" "$archive" | /usr/bin/shasum -a 256 -c -',
    '/usr/bin/tar -xzf "$archive" -C "$tmp"',
    `"$tmp/niho-edit/bin/node" "$tmp/niho-edit/install.mjs" --origin ${quote(studio)} --site-url ${quote(site)}`
  ].join("; ");
  console.log(`/bin/sh -c ${quote(script)}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
