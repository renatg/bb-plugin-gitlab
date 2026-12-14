import type { ServiceImage, TagKind } from "./types";

const IMAGE_LINE = /^\s*image:\s*(?:&[^\s]+\s+)?["']?(?![&#*])((?:\{\{[^}]*\}\}|[^\s"'{}])+)/;

function decomposeImage(full: string): ServiceImage {
  const colonIdx = full.lastIndexOf(":");
  const hasTag = colonIdx > full.lastIndexOf("/");
  const tag = hasTag ? full.slice(colonIdx + 1) : "";
  const path = hasTag ? full.slice(0, colonIdx) : full;
  const slashIdx = path.indexOf("/");
  const registry = slashIdx === -1 ? path : path.slice(0, slashIdx);
  const repository = slashIdx === -1 ? path : path.slice(slashIdx + 1);
  return { registry, repository, tag, full };
}

export function parseImages(yamlText: string): ServiceImage[] {
  const out: ServiceImage[] = [];
  for (const line of yamlText.split(/\r?\n/)) {
    const match = line.match(IMAGE_LINE);
    if (!match) continue;
    out.push(decomposeImage(match[1]));
  }
  return out;
}

export function decomposeTag(tag: string): TagKind {
  if (!tag) return "unknown";
  if (/^[0-9a-f]{7,40}$/i.test(tag)) return "sha";
  if (tag === "latest" || tag.endsWith("-latest")) return "latest";
  if (/^v?\d+(\.\d+)+/.test(tag)) return "semver";
  return "unknown";
}
