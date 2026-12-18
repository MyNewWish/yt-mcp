// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { Media } from "../../shared/domain";

/** A media file's thumbnail, or a plain tile saying what kind of file it was. */
export function MediaTile({ media, size = 64 }: { media: Pick<Media, "kind" | "thumbnailUrl" | "filename">; size?: number }) {
  if (media.thumbnailUrl) {
    return <img src={media.thumbnailUrl} alt="" width={size} height={size} className="border-line flex-none rounded-lg border object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span
      aria-hidden="true"
      className="bg-soft text-accent flex flex-none items-center justify-center rounded-lg text-xs font-semibold"
      style={{ width: size, height: size }}
      title={media.filename}
    >
      {media.kind === "video" ? "▶ Video" : "Image"}
    </span>
  );
}
