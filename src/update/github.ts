// =============================================================================
// SYNWAVE - src/update/github.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The newest release of a repository: its package, the SHA-256 it publishes and
// its signature. No token is used and nothing is trusted for coming from here:
// the signature is checked afterwards like that of an uploaded file.
import { COMPONENTS, packageName, PackageError, sha256, type Component } from "./package.ts";

const OWNER = "JuanenRac";
const TEXT_MAX = 1024 * 1024;

async function download(transport: typeof fetch, url: string, limit: number): Promise<Buffer> {
  let response: Response;
  try {
    response = await transport(url, { headers: { "User-Agent": "synwave-server" }, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new PackageError("github_unreachable");
  }
  if (response.status === 404) throw new PackageError("no_release");
  if (!response.ok || response.body === null) throw new PackageError("github_unreachable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new PackageError("too_large");
      chunks.push(chunk);
    }
  } catch (error) {
    throw error instanceof PackageError ? error : new PackageError("github_unreachable");
  }
  return Buffer.concat(chunks);
}

export interface Downloaded {
  name: string;
  archive: Buffer;
  signature: string;
}

export async function latestPackage(transport: typeof fetch, component: Component, maxBytes: number): Promise<Downloaded> {
  const repository = `${OWNER}/${COMPONENTS[component].repository}`;
  let release: { tag_name?: unknown; assets?: unknown };
  try {
    release = JSON.parse((await download(transport, `https://api.github.com/repos/${repository}/releases/latest`, TEXT_MAX)).toString("utf8")) as typeof release;
  } catch (error) {
    throw error instanceof PackageError ? error : new PackageError("github_unreachable");
  }
  const version = typeof release.tag_name === "string" ? /^v?((?:[0-9]{1,6}\.){2,3}[0-9]{1,6})$/.exec(release.tag_name)?.[1] : undefined;
  if (version === undefined) throw new PackageError("no_release");
  const name = packageName(component, version);
  const assets = Array.isArray(release.assets) ? (release.assets as { name?: unknown; browser_download_url?: unknown }[]) : [];
  // Only addresses of this repository's releases are followed.
  const address = (asset: string): string => {
    const url = assets.find((item) => item.name === asset)?.browser_download_url;
    if (typeof url !== "string" || !url.startsWith(`https://github.com/${repository}/releases/download/`)) {
      throw new PackageError("incomplete_release");
    }
    return url;
  };
  const [packageUrl, hashUrl, signatureUrl] = [address(name), address(`${name}.sha256`), address(`${name}.sig`)];
  const published = (await download(transport, hashUrl, TEXT_MAX)).toString("utf8").trim().split(/\s+/)[0];
  const signature = (await download(transport, signatureUrl, TEXT_MAX)).toString("utf8").trim();
  const archive = await download(transport, packageUrl, maxBytes);
  if (sha256(archive) !== published) throw new PackageError("bad_hash");
  return { name, archive, signature };
}
