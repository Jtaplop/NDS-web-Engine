"""Nintendo DS BTX0 (TEX0) texture archive parser, renderer, and editor."""

from __future__ import annotations

import math
import struct
from collections import Counter
from dataclasses import dataclass
from typing import Any

try:
    import numpy as np
    _HAS_NUMPY = True
except ImportError:  # pragma: no cover - pure-Python fallback
    np = None  # type: ignore[assignment]
    _HAS_NUMPY = False

from .png_codec import decode_png, encode_rgba_png
from .sprites import rgba_to_rgb555, rgb555_to_rgba

_TINY_DARK_PNG: bytes | None = None

_NON_EMISSIVE_NAME_TOKENS: tuple[str, ...] = (
    "kage", "shadow", "mizu", "water", "umi", "ike", "shore", "zanami", "river",
    "yane", "roof", "gake", "suna", "jimen", "grass", "kusa", "ki0", "hana",
    "ue_grass", "michi", "road", "kaidan", "dansa", "plant", "thicket", "fhyuka",
    "fhkabe", "kabe", "carpet", "table", "shelf", "stair", "dust", "sink", "ref",
    "chushion", "kazami", "sandbag", "cone", "rock", "searock", "hata", "flag",
    "minato", "tc", "bp", "court", "park", "bay", "line", "gate", "door", "sign",
    "poster", "ship", "kumo",
)
_WINDOW_LAMP_NAME_TOKENS: tuple[str, ...] = (
    "mado", "win", "hikari", "lamp", "slamp", "light", "spotlight", "neon",
    "fire", "deniwa", "denki",
)
_NON_FOLIAGE_NAME_TOKENS: tuple[str, ...] = (
    "kage", "shadow", "mado", "win", "mizu", "water", "gake", "michi", "mic",
    "road", "kabe", "yane", "hata", "flag", "sign", "poster", "ship", "ramp",
    "slamp", "lamp", "light", "hikari", "deniwa", "biri", "fuku", "banner",
)

TEX_FORMAT_NAMES: dict[int, str] = {
    1: "A3I5",
    2: "2bpp",
    3: "4bpp",
    4: "8bpp",
    5: "4x4",
    6: "A5I3",
    7: "RGBA5551",
}

_FORMAT_BPP: dict[int, int] = {
    1: 8,
    2: 2,
    3: 4,
    4: 8,
    5: 2,
    6: 8,
    7: 16,
}

_FORMAT_MAX_COLORS: dict[int, int] = {
    1: 32,
    2: 4,
    3: 16,
    4: 256,
    6: 8,
}


def _rgba_to_hex(rgba: tuple[int, int, int, int]) -> str:
    return f"#{rgba[0]:02X}{rgba[1]:02X}{rgba[2]:02X}"


def _snap555(r: int, g: int, b: int) -> tuple[int, int, int]:
    """Snap 8-bit RGB to NDS 5-bit channel grid matching rgb555_to_rgba."""
    r5 = (r >> 3) & 0x1F
    g5 = (g >> 3) & 0x1F
    b5 = (b >> 3) & 0x1F
    return ((r5 << 3) | (r5 >> 2), (g5 << 3) | (g5 >> 2), (b5 << 3) | (b5 >> 2))


def _resize_rgba_nearest(
    pixels: list[tuple[int, int, int, int]],
    src_w: int,
    src_h: int,
    dst_w: int,
    dst_h: int,
) -> list[tuple[int, int, int, int]]:
    if src_w == dst_w and src_h == dst_h:
        return pixels
    out: list[tuple[int, int, int, int]] = []
    for y in range(dst_h):
        sy = (y * src_h) // dst_h
        row_off = sy * src_w
        for x in range(dst_w):
            sx = (x * src_w) // dst_w
            out.append(pixels[row_off + sx])
    return out


def _nearest_rgb_index(
    rgb: tuple[int, int, int],
    palette_rgb: list[tuple[int, int, int]],
    start_index: int = 0,
) -> int:
    r, g, b = rgb
    best_idx = start_index
    best_dist = 1 << 30
    for idx in range(start_index, len(palette_rgb)):
        pr, pg, pb = palette_rgb[idx]
        dr = r - pr
        dg = g - pg
        db = b - pb
        dist = dr * dr + dg * dg + db * db
        if dist < best_dist:
            best_dist = dist
            best_idx = idx
            if dist == 0:
                break
    return best_idx


def _quantize_rgba_to_palette(
    pixels_rgba: list[tuple[int, int, int, int]],
    max_colors: int,
    reserve_transparent_zero: bool,
    ignore_fully_transparent_for_counts: bool = False,
) -> tuple[list[int], list[tuple[int, int, int, int]]]:
    """Quantize RGBA pixels to <= max_colors RGB555 colors via median-cut + k-means."""
    if max_colors <= 0:
        raise ValueError(f"max_colors must be positive, got {max_colors}")

    opaque_slots = max_colors - 1 if reserve_transparent_zero else max_colors
    if opaque_slots <= 0:
        pal = [(0, 0, 0, 0)]
        return [0] * len(pixels_rgba), pal

    counts: Counter[tuple[int, int, int]] = Counter()
    for r, g, b, a in pixels_rgba:
        if reserve_transparent_zero and a < 128:
            continue
        if ignore_fully_transparent_for_counts and a == 0:
            continue
        counts[_snap555(r, g, b)] += 1

    if not counts:
        if reserve_transparent_zero:
            pal = [(0, 0, 0, 0)] + [(0, 0, 0, 255)] * opaque_slots
            return [0] * len(pixels_rgba), pal
        for r, g, b, _a in pixels_rgba:
            counts[_snap555(r, g, b)] += 1
        if not counts:
            pal = [(0, 0, 0, 255)] * max_colors
            return [0] * len(pixels_rgba), pal

    if len(counts) <= opaque_slots:
        centers = [c for c, _ in counts.most_common()]
    else:
        buckets: list[list[tuple[tuple[int, int, int], int]]] = [list(counts.items())]
        while len(buckets) < opaque_slots:
            best_bi = -1
            best_axis = 0
            best_score = -1
            for bi, bkt in enumerate(buckets):
                if len(bkt) <= 1:
                    continue
                rs = [c[0] for c, _ in bkt]
                gs = [c[1] for c, _ in bkt]
                bs = [c[2] for c, _ in bkt]
                ranges = (max(rs) - min(rs), max(gs) - min(gs), max(bs) - min(bs))
                axis = max(range(3), key=lambda ax: ranges[ax])
                if ranges[axis] == 0:
                    continue
                weight = sum(cnt for _, cnt in bkt)
                score = ranges[axis] * weight
                if score > best_score:
                    best_score = score
                    best_bi = bi
                    best_axis = axis
            if best_bi < 0:
                break
            bkt = buckets.pop(best_bi)
            bkt.sort(key=lambda item: item[0][best_axis])
            total_w = sum(cnt for _, cnt in bkt)
            half_w = total_w / 2.0
            acc = 0
            split_idx = 1
            for idx in range(len(bkt) - 1):
                acc += bkt[idx][1]
                if acc >= half_w:
                    split_idx = idx + 1
                    break
            buckets.append(bkt[:split_idx])
            buckets.append(bkt[split_idx:])

        centers = []
        for bkt in buckets:
            tw = sum(cnt for _, cnt in bkt)
            sr = round(sum(c[0] * cnt for c, cnt in bkt) / tw)
            sg = round(sum(c[1] * cnt for c, cnt in bkt) / tw)
            sb = round(sum(c[2] * cnt for c, cnt in bkt) / tw)
            centers.append(_snap555(sr, sg, sb))

        unique_items = list(counts.items())
        for _ in range(2):
            acc_r = [0] * len(centers)
            acc_g = [0] * len(centers)
            acc_b = [0] * len(centers)
            acc_w = [0] * len(centers)
            for (r, g, b), cnt in unique_items:
                best_k = 0
                best_d = 1 << 30
                for k, (cr, cg, cb) in enumerate(centers):
                    d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2
                    if d < best_d:
                        best_d = d
                        best_k = k
                        if d == 0:
                            break
                acc_r[best_k] += r * cnt
                acc_g[best_k] += g * cnt
                acc_b[best_k] += b * cnt
                acc_w[best_k] += cnt
            for k in range(len(centers)):
                if acc_w[k] > 0:
                    centers[k] = _snap555(
                        round(acc_r[k] / acc_w[k]),
                        round(acc_g[k] / acc_w[k]),
                        round(acc_b[k] / acc_w[k]),
                    )

    if reserve_transparent_zero:
        pal: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)]
        pal.extend((r, g, b, 255) for r, g, b in centers)
    else:
        pal = [(r, g, b, 255) for r, g, b in centers]
    while len(pal) < max_colors:
        pal.append((0, 0, 0, 255))

    pal_rgb = [(c[0], c[1], c[2]) for c in pal]
    start_idx = 1 if reserve_transparent_zero else 0
    cache: dict[tuple[int, int, int], int] = {}
    indices = [0] * len(pixels_rgba)
    for i, (r, g, b, a) in enumerate(pixels_rgba):
        if reserve_transparent_zero and a < 128:
            continue
        snapped = _snap555(r, g, b)
        idx = cache.get(snapped)
        if idx is None:
            idx = _nearest_rgb_index(snapped, pal_rgb, start_index=start_idx)
            cache[snapped] = idx
        indices[i] = idx

    return indices, pal


def _map_rgba_to_existing_palette(
    pixels_rgba: list[tuple[int, int, int, int]],
    palette_rgba: list[tuple[int, int, int, int]],
    reserve_transparent_zero: bool,
) -> list[int]:
    if not palette_rgba:
        raise ValueError("Existing palette is empty")
    pal_rgb = [(c[0], c[1], c[2]) for c in palette_rgba]
    start_idx = 1 if (reserve_transparent_zero and len(pal_rgb) > 1) else 0
    cache: dict[tuple[int, int, int], int] = {}
    indices = [0] * len(pixels_rgba)
    for i, (r, g, b, a) in enumerate(pixels_rgba):
        if reserve_transparent_zero and a < 128:
            continue
        snapped = _snap555(r, g, b)
        idx = cache.get(snapped)
        if idx is None:
            idx = _nearest_rgb_index(snapped, pal_rgb, start_index=start_idx)
            cache[snapped] = idx
        indices[i] = idx
    return indices


def _parse_3d_info_dict(
    buf: bytes | bytearray | memoryview,
    dict_abs_off: int,
) -> list[tuple[bytes, str]]:
    """Parse an NDS NNSG3dResDict (`3D Info` dictionary) into [(entry_bytes, name), ...]."""
    if dict_abs_off + 4 > len(buf):
        raise ValueError("Truncated 3D Info dictionary header")
    count = buf[dict_abs_off + 1]
    if count == 0:
        return []
    if dict_abs_off + 8 > len(buf):
        raise ValueError("Truncated 3D Info tree header")
    tree_data_off = struct.unpack_from("<H", buf, dict_abs_off + 6)[0]
    data_hdr_off = dict_abs_off + tree_data_off
    if data_hdr_off + 4 > len(buf):
        raise ValueError("Truncated 3D Info data header")
    entry_size, _data_size = struct.unpack_from("<HH", buf, data_hdr_off)
    entries_off = data_hdr_off + 4
    names_off = entries_off + count * entry_size
    if names_off + count * 16 > len(buf):
        raise ValueError("Truncated 3D Info entries or names")

    out: list[tuple[bytes, str]] = []
    for i in range(count):
        entry = bytes(buf[entries_off + i * entry_size : entries_off + (i + 1) * entry_size])
        raw_name = bytes(buf[names_off + i * 16 : names_off + (i + 1) * 16])
        name = raw_name.split(b"\x00", 1)[0].decode("ascii", errors="replace")
        out.append((entry, name))
    return out


def _match_auto_palette(
    tex_name: str,
    tex_index: int,
    fmt: int,
    palettes: list[BTX0Palette],
    pal_by_name: dict[str, int],
) -> int | None:
    """Resolve best-effort default palette index for a texture inside a BTX0."""
    if fmt == 7 or not palettes:
        return None
    if tex_name in pal_by_name:
        return pal_by_name[tex_name]
    pl_name = f"{tex_name}_pl"
    if pl_name in pal_by_name:
        return pal_by_name[pl_name]
    if len(pl_name) > 16 and pl_name[:16] in pal_by_name:
        return pal_by_name[pl_name[:16]]

    base_name = tex_name.split(".", 1)[0]
    if f"{base_name}_pl" in pal_by_name:
        return pal_by_name[f"{base_name}_pl"]
    if base_name in pal_by_name:
        return pal_by_name[base_name]

    norm_tex = tex_name.replace("_", "").casefold()
    norm_matches = [
        p.index
        for p in palettes
        if p.name.removesuffix("_pl").replace("_", "").casefold() == norm_tex
    ]
    if len(norm_matches) == 1:
        return norm_matches[0]

    if "_" in tex_name:
        suffix = tex_name.split("_", 1)[1]
        if suffix in pal_by_name:
            return pal_by_name[suffix]
        if f"{suffix}_pl" in pal_by_name:
            return pal_by_name[f"{suffix}_pl"]

    return min(tex_index, len(palettes) - 1)


@dataclass
class BTX0Texture:
    """Metadata for a single texture entry inside a TEX0 block."""

    index: int
    name: str
    width: int
    height: int
    fmt: int
    fmt_name: str
    color0_transparent: bool
    tex_offset: int
    param: int
    extra_param: int
    byte_size: int
    auto_pal_index: int | None
    editable: bool
    repeat_s: bool
    repeat_t: bool
    flip_s: bool
    flip_t: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "name": self.name,
            "width": self.width,
            "height": self.height,
            "fmt": self.fmt,
            "fmt_name": self.fmt_name,
            "color0_transparent": self.color0_transparent,
            "tex_offset": self.tex_offset,
            "byte_size": self.byte_size,
            "auto_pal_index": self.auto_pal_index,
            "editable": self.editable,
            "repeat_s": self.repeat_s,
            "repeat_t": self.repeat_t,
            "flip_s": self.flip_s,
            "flip_t": self.flip_t,
        }


@dataclass
class BTX0Palette:
    """Metadata and decoded colors for a single palette entry inside a TEX0 block."""

    index: int
    name: str
    pal_offset: int
    flag: int
    slot_bytes: int
    max_colors: int
    colors_rgba: list[tuple[int, int, int, int]]
    hex_colors: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "name": self.name,
            "pal_offset": self.pal_offset,
            "flag": self.flag,
            "slot_bytes": self.slot_bytes,
            "max_colors": self.max_colors,
            "colors": list(self.hex_colors),
        }


class BTX0File:
    """Parser, decoder, and in-place texture/palette editor for NDS BTX0 (TEX0) files."""

    def __init__(
        self,
        raw: bytearray,
        tex0_off: int,
        tex_data_start: int,
        tex_data_size: int,
        tex4x4_data_start: int,
        tex4x4_pltt_idx_start: int,
        tex4x4_data_size: int,
        pal_data_start: int,
        pal_data_size: int,
        textures: list[BTX0Texture],
        palettes: list[BTX0Palette],
    ) -> None:
        self.raw = raw
        self.tex0_off = tex0_off
        self.tex_data_start = tex_data_start
        self.tex_data_size = tex_data_size
        self.tex4x4_data_start = tex4x4_data_start
        self.tex4x4_pltt_idx_start = tex4x4_pltt_idx_start
        self.tex4x4_data_size = tex4x4_data_size
        self.pal_data_start = pal_data_start
        self.pal_data_size = pal_data_size
        self.textures = textures
        self.palettes = palettes
        self._semantics_cache: dict[tuple[int, int | None], dict[str, Any]] = {}

    @classmethod
    def from_bytes(cls, data: bytes | bytearray | memoryview) -> BTX0File:
        """Parse a BTX0 binary buffer and extract all TEX0 texture and palette entries."""
        raw = bytearray(data)
        if len(raw) < 20 or raw[:4] != b"BTX0":
            raise ValueError("Invalid BTX0 header magic")

        bom, _version, _file_size, _hdr_size, num_blocks = struct.unpack_from("<HHIHH", raw, 4)
        if bom != 0xFEFF:
            raise ValueError(f"Unexpected BTX0 BOM: 0x{bom:04X}")
        if num_blocks < 1 or 16 + num_blocks * 4 > len(raw):
            raise ValueError("Invalid BTX0 block table")

        block_offsets = struct.unpack_from(f"<{num_blocks}I", raw, 16)
        tex0_off: int | None = None
        for blk_off in block_offsets:
            if blk_off + 0x3C <= len(raw) and raw[blk_off : blk_off + 4] == b"TEX0":
                tex0_off = blk_off
                break
        if tex0_off is None:
            raise ValueError("BTX0 archive does not contain a TEX0 block")

        tex_sz_div8, tex_info_off = struct.unpack_from("<HH", raw, tex0_off + 0x0C)
        tex_data_off = struct.unpack_from("<I", raw, tex0_off + 0x14)[0]
        tex4_sz_div8, _tex4_info_off = struct.unpack_from("<HH", raw, tex0_off + 0x1C)
        tex4_data_off, tex4_pltt_idx_off = struct.unpack_from("<II", raw, tex0_off + 0x24)
        pal_sz_div8, _pal_flag = struct.unpack_from("<HH", raw, tex0_off + 0x30)
        pal_info_off, pal_data_off = struct.unpack_from("<II", raw, tex0_off + 0x34)

        tex_data_size = tex_sz_div8 << 3
        tex4_data_size = tex4_sz_div8 << 3
        pal_data_size = pal_sz_div8 << 3

        tex_data_start = tex0_off + tex_data_off
        tex4_data_start = tex0_off + tex4_data_off
        tex4_pltt_idx_start = tex0_off + tex4_pltt_idx_off
        pal_data_start = tex0_off + pal_data_off

        # Parse palette dictionary first so textures can auto-match palettes
        pal_entries = _parse_3d_info_dict(raw, tex0_off + pal_info_off)
        raw_pals: list[tuple[int, str, int, int]] = []
        for idx, (entry_bytes, name) in enumerate(pal_entries):
            if len(entry_bytes) < 4:
                raise ValueError(f"Palette dict entry {idx} too short ({len(entry_bytes)} bytes)")
            poff_div8, pflag = struct.unpack_from("<HH", entry_bytes, 0)
            raw_pals.append((idx, name, poff_div8 << 3, pflag))

        unique_pal_offs = sorted({p[2] for p in raw_pals} | {pal_data_size})
        pal_next_off = {
            unique_pal_offs[k]: unique_pal_offs[k + 1]
            for k in range(len(unique_pal_offs) - 1)
        }

        palettes: list[BTX0Palette] = []
        pal_by_name: dict[str, int] = {}
        for idx, name, poff, pflag in raw_pals:
            next_off = pal_next_off.get(poff, pal_data_size)
            slot_bytes = max(0, min(next_off, pal_data_size) - poff)
            max_colors = slot_bytes // 2
            abs_off = pal_data_start + poff
            avail_colors = max(0, min(max_colors, (len(raw) - abs_off) // 2))
            colors_rgba: list[tuple[int, int, int, int]] = []
            if avail_colors > 0:
                vals = struct.unpack_from(f"<{avail_colors}H", raw, abs_off)
                colors_rgba = [rgb555_to_rgba(v, transparent=False) for v in vals]
            pal = BTX0Palette(
                index=idx,
                name=name,
                pal_offset=poff,
                flag=pflag,
                slot_bytes=slot_bytes,
                max_colors=max_colors,
                colors_rgba=colors_rgba,
                hex_colors=[_rgba_to_hex(c) for c in colors_rgba],
            )
            palettes.append(pal)
            pal_by_name.setdefault(name, idx)

        # Parse texture dictionary
        tex_entries = _parse_3d_info_dict(raw, tex0_off + tex_info_off)
        textures: list[BTX0Texture] = []
        for idx, (entry_bytes, name) in enumerate(tex_entries):
            if len(entry_bytes) < 8:
                raise ValueError(f"Texture dict entry {idx} too short ({len(entry_bytes)} bytes)")
            param, extra_param = struct.unpack_from("<II", entry_bytes, 0)
            tex_offset = (param & 0xFFFF) << 3
            repeat_s = bool((param >> 16) & 1)
            repeat_t = bool((param >> 17) & 1)
            flip_s = bool((param >> 18) & 1)
            flip_t = bool((param >> 19) & 1)
            # In 32-bit TEXIMAGE_PARAM, width/height live in bits 20..22 / 23..25
            # (i.e. upper 16-bit halfword >> 4 and >> 7).
            width = 8 << ((param >> 20) & 7)
            height = 8 << ((param >> 23) & 7)
            fmt = (param >> 26) & 7
            color0_transparent = bool((param >> 29) & 1)

            bpp = _FORMAT_BPP.get(fmt)
            if bpp is None:
                raise ValueError(f"Unsupported NDS texture format {fmt} at texture {idx} ({name!r})")
            byte_size = (width * height * bpp + 7) // 8
            auto_pal = _match_auto_palette(name, idx, fmt, palettes, pal_by_name)
            textures.append(
                BTX0Texture(
                    index=idx,
                    name=name,
                    width=width,
                    height=height,
                    fmt=fmt,
                    fmt_name=TEX_FORMAT_NAMES.get(fmt, f"fmt{fmt}"),
                    color0_transparent=color0_transparent,
                    tex_offset=tex_offset,
                    param=param,
                    extra_param=extra_param,
                    byte_size=byte_size,
                    auto_pal_index=auto_pal,
                    editable=(fmt in (1, 2, 3, 4, 6, 7)),
                    repeat_s=repeat_s,
                    repeat_t=repeat_t,
                    flip_s=flip_s,
                    flip_t=flip_t,
                )
            )

        return cls(
            raw=raw,
            tex0_off=tex0_off,
            tex_data_start=tex_data_start,
            tex_data_size=tex_data_size,
            tex4x4_data_start=tex4_data_start,
            tex4x4_pltt_idx_start=tex4_pltt_idx_start,
            tex4x4_data_size=tex4_data_size,
            pal_data_start=pal_data_start,
            pal_data_size=pal_data_size,
            textures=textures,
            palettes=palettes,
        )

    def to_bytes(self) -> bytes:
        """Serialize the BTX0 buffer back to bytes."""
        return bytes(self.raw)

    def _validate_tex_index(self, tex_index: int) -> BTX0Texture:
        if not (0 <= tex_index < len(self.textures)):
            raise IndexError(
                f"tex_index {tex_index} out of range (0..{len(self.textures) - 1})"
            )
        return self.textures[tex_index]

    def _resolve_palette(
        self,
        tex: BTX0Texture,
        pal_index: int | None,
    ) -> BTX0Palette:
        resolved = tex.auto_pal_index if pal_index is None else pal_index
        if resolved is None:
            raise ValueError(f"No palette available for texture {tex.index} ({tex.name!r})")
        if not (0 <= resolved < len(self.palettes)):
            raise IndexError(
                f"pal_index {resolved} out of range (0..{len(self.palettes) - 1})"
            )
        return self.palettes[resolved]

    def _read_palette_window(self, pal: BTX0Palette, needed_colors: int) -> list[tuple[int, int, int, int]]:
        """Read up to needed_colors starting at pal.pal_offset without failing on short slots."""
        abs_off = self.pal_data_start + pal.pal_offset
        max_avail = max(0, min(needed_colors, (self.pal_data_start + self.pal_data_size - abs_off) // 2))
        if abs_off + max_avail * 2 > len(self.raw):
            max_avail = max(0, (len(self.raw) - abs_off) // 2)
        if max_avail > 0:
            vals = struct.unpack_from(f"<{max_avail}H", self.raw, abs_off)
            colors = [rgb555_to_rgba(v, transparent=False) for v in vals]
        else:
            colors = []
        while len(colors) < needed_colors:
            colors.append((0, 0, 0, 255))
        return colors

    def _decode_4x4(
        self,
        tex: BTX0Texture,
        pal: BTX0Palette | None,
    ) -> list[tuple[int, int, int, int]]:
        """Decode read-only NDS Format 5 (4x4 texel compressed) to RGBA pixels."""
        w, h = tex.width, tex.height
        blocks_x = max(1, w // 4)
        blocks_y = max(1, h // 4)
        tex_off = self.tex4x4_data_start + tex.tex_offset
        idx_off = self.tex4x4_pltt_idx_start + (tex.tex_offset // 2)
        base_pal_off = pal.pal_offset if pal is not None else 0

        if tex_off + blocks_x * blocks_y * 4 > len(self.raw):
            raise ValueError(f"Truncated 4x4 texel data for texture {tex.index}")
        if idx_off + blocks_x * blocks_y * 2 > len(self.raw):
            raise ValueError(f"Truncated 4x4 palette index table for texture {tex.index}")

        def read_pal_color(byte_off: int) -> tuple[int, int, int]:
            abs_p = self.pal_data_start + base_pal_off + byte_off
            if abs_p + 2 > len(self.raw):
                return (0, 0, 0)
            val = struct.unpack_from("<H", self.raw, abs_p)[0]
            r, g, b, _ = rgb555_to_rgba(val, transparent=False)
            return (r, g, b)

        pixels: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)] * (w * h)
        for by in range(blocks_y):
            for bx in range(blocks_x):
                b_idx = by * blocks_x + bx
                texels_u32 = struct.unpack_from("<I", self.raw, tex_off + b_idx * 4)[0]
                pltt_word = struct.unpack_from("<H", self.raw, idx_off + b_idx * 2)[0]
                p_byte_off = (pltt_word & 0x3FFF) * 4
                mode = (pltt_word >> 14) & 3

                c0 = read_pal_color(p_byte_off)
                c1 = read_pal_color(p_byte_off + 2)
                if mode == 0:
                    c2 = read_pal_color(p_byte_off + 4)
                    lut = [(*c0, 255), (*c1, 255), (*c2, 255), (0, 0, 0, 0)]
                elif mode == 1:
                    c2 = ((c0[0] + c1[0]) // 2, (c0[1] + c1[1]) // 2, (c0[2] + c1[2]) // 2)
                    lut = [(*c0, 255), (*c1, 255), (*c2, 255), (0, 0, 0, 0)]
                elif mode == 2:
                    c2 = read_pal_color(p_byte_off + 4)
                    c3 = read_pal_color(p_byte_off + 6)
                    lut = [(*c0, 255), (*c1, 255), (*c2, 255), (*c3, 255)]
                else:
                    c2 = (
                        (5 * c0[0] + 3 * c1[0]) // 8,
                        (5 * c0[1] + 3 * c1[1]) // 8,
                        (5 * c0[2] + 3 * c1[2]) // 8,
                    )
                    c3 = (
                        (3 * c0[0] + 5 * c1[0]) // 8,
                        (3 * c0[1] + 5 * c1[1]) // 8,
                        (3 * c0[2] + 5 * c1[2]) // 8,
                    )
                    lut = [(*c0, 255), (*c1, 255), (*c2, 255), (*c3, 255)]

                for py in range(4):
                    y = by * 4 + py
                    if y >= h:
                        break
                    row_byte = (texels_u32 >> (py * 8)) & 0xFF
                    for px in range(4):
                        x = bx * 4 + px
                        if x >= w:
                            break
                        code = (row_byte >> (px * 2)) & 3
                        pixels[y * w + x] = lut[code]
        return pixels

    def decode_texture_rgba(
        self,
        tex_index: int,
        pal_index: int | None = None,
    ) -> list[tuple[int, int, int, int]]:
        """Decode a texture to a flat row-major list of (r, g, b, a) tuples."""
        tex = self._validate_tex_index(tex_index)
        total_px = tex.width * tex.height

        if tex.fmt == 5:
            pal = self._resolve_palette(tex, pal_index) if self.palettes else None
            return self._decode_4x4(tex, pal)

        data_start = self.tex_data_start + tex.tex_offset
        data_end = data_start + tex.byte_size
        if data_end > len(self.raw):
            raise ValueError(f"Truncated texel data for texture {tex.index} ({tex.name!r})")
        tex_bytes = memoryview(self.raw)[data_start:data_end]

        if tex.fmt == 7:
            vals = struct.unpack_from(f"<{total_px}H", tex_bytes, 0)
            return [rgb555_to_rgba(v, transparent=((v & 0x8000) == 0)) for v in vals]

        pal = self._resolve_palette(tex, pal_index)
        needed = _FORMAT_MAX_COLORS[tex.fmt]
        pal_colors = self._read_palette_window(pal, needed)
        pixels: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)] * total_px

        if tex.fmt == 1:  # A3I5
            for i in range(total_px):
                b = tex_bytes[i]
                idx = b & 0x1F
                a8 = ((b >> 5) & 7) * 255 // 7
                r, g, bl, _ = pal_colors[idx]
                pixels[i] = (r, g, bl, a8)
        elif tex.fmt == 6:  # A5I3
            for i in range(total_px):
                b = tex_bytes[i]
                idx = b & 7
                a8 = ((b >> 3) & 0x1F) * 255 // 31
                r, g, bl, _ = pal_colors[idx]
                pixels[i] = (r, g, bl, a8)
        elif tex.fmt == 2:  # 2bpp
            c0_trans = tex.color0_transparent
            for i in range(total_px):
                idx = (tex_bytes[i >> 2] >> ((i & 3) * 2)) & 3
                if c0_trans and idx == 0:
                    pixels[i] = (0, 0, 0, 0)
                else:
                    pixels[i] = pal_colors[idx]
        elif tex.fmt == 3:  # 4bpp
            c0_trans = tex.color0_transparent
            for i in range(total_px):
                b = tex_bytes[i >> 1]
                idx = (b >> 4) & 0x0F if (i & 1) else (b & 0x0F)
                if c0_trans and idx == 0:
                    pixels[i] = (0, 0, 0, 0)
                else:
                    pixels[i] = pal_colors[idx]
        elif tex.fmt == 4:  # 8bpp
            c0_trans = tex.color0_transparent
            for i in range(total_px):
                idx = tex_bytes[i]
                if c0_trans and idx == 0:
                    pixels[i] = (0, 0, 0, 0)
                else:
                    pixels[i] = pal_colors[idx]
        else:
            raise ValueError(f"Unsupported texture format {tex.fmt}")

        return pixels

    def render_texture_png(
        self,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render a texture from this BTX0 as RGBA PNG bytes."""
        if not (1 <= scale <= 16):
            raise ValueError(f"scale must be between 1 and 16, got {scale}")
        tex = self._validate_tex_index(tex_index)
        pixels = self.decode_texture_rgba(tex_index, pal_index=pal_index)
        w, h = tex.width, tex.height
        if scale > 1:
            pixels = _resize_rgba_nearest(pixels, w, h, w * scale, h * scale)
            w *= scale
            h *= scale
        return encode_rgba_png(w, h, pixels)

    @staticmethod
    def _tiny_dark_png() -> bytes:
        global _TINY_DARK_PNG
        if _TINY_DARK_PNG is None:
            _TINY_DARK_PNG = encode_rgba_png(1, 1, b"\x00\x00\x00\xff")
        return _TINY_DARK_PNG

    @staticmethod
    def _wrap_coord(idx: int, limit: int, repeat: bool, flip: bool) -> int:
        if 0 <= idx < limit:
            return idx
        if not repeat:
            return 0 if idx < 0 else limit - 1
        if not flip:
            return idx % limit
        period = limit * 2
        m = idx % period
        return m if m < limit else (period - 1 - m)

    @staticmethod
    def _rgb_to_lab_py(r: int, g: int, b: int) -> tuple[float, float, float]:
        def lin(c: float) -> float:
            return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

        rl, gl, bl = lin(r / 255.0), lin(g / 255.0), lin(b / 255.0)
        x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047
        y = (0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl) / 1.00000
        z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883
        eps = 0.008856451679
        kappa = 7.787037037
        c16 = 16.0 / 116.0

        def f(t: float) -> float:
            return t ** (1.0 / 3.0) if t > eps else kappa * t + c16

        fx, fy, fz = f(x), f(y), f(z)
        return (116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))

    @staticmethod
    def _rgb_to_hsv_py(r: int, g: int, b: int) -> tuple[float, float, float]:
        rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
        mx = max(rf, gf, bf)
        mn = min(rf, gf, bf)
        d = mx - mn
        sat = d / mx if mx > 1e-5 else 0.0
        if d <= 1e-5:
            h = 0.0
        elif mx == rf:
            h = 60.0 * (((gf - bf) / d) % 6.0)
        elif mx == gf:
            h = 60.0 * ((bf - rf) / d + 2.0)
        else:
            h = 60.0 * ((rf - gf) / d + 4.0)
        return h, sat, mx

    def _decode_rgba_array(
        self,
        tex_index: int,
        pal_index: int | None = None,
    ) -> tuple[BTX0Texture, Any]:
        tex = self._validate_tex_index(tex_index)
        pixels = self.decode_texture_rgba(tex_index, pal_index=pal_index)
        if _HAS_NUMPY:
            arr = np.asarray(pixels, dtype=np.uint8).reshape((tex.height, tex.width, 4))
            return tex, arr
        return tex, pixels

    def _compute_semantics_and_emissive(
        self,
        tex_index: int,
        pal_index: int | None = None,
    ) -> tuple[dict[str, Any], bytes | None]:
        tex = self._validate_tex_index(tex_index)
        resolved_pal = tex.auto_pal_index if (pal_index is None and tex.fmt != 7) else pal_index
        cache_key = (tex_index, resolved_pal)

        nl = tex.name.lower()
        is_excluded_fol = any(tok in nl for tok in _NON_FOLIAGE_NAME_TOKENS)
        is_excluded_em = any(tok in nl for tok in _NON_EMISSIVE_NAME_TOKENS)
        is_explicit_light = any(tok in nl for tok in _WINDOW_LAMP_NAME_TOKENS)
        is_window = ("mado" in nl) or ("win" in nl)

        if _HAS_NUMPY:
            _, rgba = self._decode_rgba_array(tex_index, pal_index=resolved_pal)
            h_px, w_px, _ = rgba.shape
            total = h_px * w_px
            rgb = rgba[..., :3]
            alp = rgba[..., 3]
            rf = rgb[..., 0].astype(np.float32) / 255.0
            gf = rgb[..., 1].astype(np.float32) / 255.0
            bf = rgb[..., 2].astype(np.float32) / 255.0
            mx = np.maximum(np.maximum(rf, gf), bf)
            mn = np.minimum(np.minimum(rf, gf), bf)
            d = mx - mn
            sat = np.where(mx > 1e-5, d / np.maximum(mx, 1e-5), 0.0)
            hue = np.zeros_like(mx)
            nz = d > 1e-5
            r_dom = nz & (mx == rf)
            g_dom = nz & (mx == gf) & (~r_dom)
            b_dom = nz & (~r_dom) & (~g_dom)
            hue[r_dom] = 60.0 * (((gf[r_dom] - bf[r_dom]) / d[r_dom]) % 6.0)
            hue[g_dom] = 60.0 * (((bf[g_dom] - rf[g_dom]) / d[g_dom]) + 2.0)
            hue[b_dom] = 60.0 * (((rf[b_dom] - gf[b_dom]) / d[b_dom]) + 4.0)
            lum = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf

            zero_frac = float(np.count_nonzero(alp == 0)) / max(1, total)
            partial_alpha = bool(np.any((alp > 0) & (alp < 255)))
            has_cutout = zero_frac >= 0.08
            opq = alp >= 128
            n_opq = int(np.count_nonzero(opq))

            is_foliage_color = False
            is_vegetation_hue = False
            if n_opq > 0 and not is_excluded_fol:
                green_mask = opq & (sat >= 0.24) & (mx >= 0.18) & (hue >= 52.0) & (hue <= 172.0)
                autumn_mask = opq & (sat >= 0.38) & (mx >= 0.45) & ((hue <= 58.0) | (hue >= 325.0))
                blossom_pink_mask = opq & (sat >= 0.22) & (mx >= 0.55) & (hue >= 285.0) & (hue <= 355.0)
                petal_mask = opq & (mx >= 0.70) & ((sat <= 0.22) | (hue >= 285.0) | (hue <= 58.0))

                green_frac = float(np.count_nonzero(green_mask)) / n_opq
                autumn_frac = float(np.count_nonzero(autumn_mask)) / n_opq
                pink_frac = float(np.count_nonzero(blossom_pink_mask)) / n_opq
                petal_frac = float(np.count_nonzero(petal_mask)) / n_opq

                if green_frac >= 0.55:
                    is_vegetation_hue = True
                if has_cutout:
                    if green_frac >= 0.45:
                        is_foliage_color = True
                    elif zero_frac >= 0.20 and (autumn_frac >= 0.45 or pink_frac >= 0.45):
                        is_foliage_color = True
                    elif zero_frac >= 0.25 and green_frac >= 0.18 and (green_frac + petal_frac) >= 0.55:
                        is_foliage_color = True

            has_emissive = False
            em_rgba = np.zeros_like(rgba)
            if (not is_excluded_em) or is_explicit_light:
                non_zero_a = alp > 0
                warm_glow = non_zero_a & (lum >= 0.72) & (sat >= 0.35) & (hue >= 18.0) & (hue <= 65.0)
                cyan_glow = non_zero_a & (mx >= 0.62) & (sat >= 0.45) & (hue >= 175.0) & (hue <= 220.0)
                if is_explicit_light:
                    if is_window:
                        win_mask = non_zero_a & (lum >= 0.62)
                        if np.any(win_mask):
                            has_emissive = True
                            scale_l = np.clip((lum - 0.35) / 0.65, 0.25, 1.0)
                            em_rgba[win_mask, 0] = np.clip(np.rint(255.0 * scale_l[win_mask]), 0, 255).astype(np.uint8)
                            em_rgba[win_mask, 1] = np.clip(np.rint(204.0 * scale_l[win_mask]), 0, 255).astype(np.uint8)
                            em_rgba[win_mask, 2] = np.clip(np.rint(110.0 * scale_l[win_mask]), 0, 255).astype(np.uint8)
                            em_rgba[win_mask, 3] = 255
                    else:
                        lit_mask = warm_glow | cyan_glow | (
                            non_zero_a & (lum >= 0.62) & ((alp < 255) | (sat >= 0.30) | ("light" in nl) | ("lamp" in nl))
                        )
                        if np.any(lit_mask):
                            has_emissive = True
                            a_scale = np.where(alp < 255, np.maximum(alp.astype(np.float32) / 255.0, 0.35), 1.0)
                            em_rgba[lit_mask, 0] = np.clip(np.rint(rgb[lit_mask, 0] * a_scale[lit_mask]), 0, 255).astype(np.uint8)
                            em_rgba[lit_mask, 1] = np.clip(np.rint(rgb[lit_mask, 1] * a_scale[lit_mask]), 0, 255).astype(np.uint8)
                            em_rgba[lit_mask, 2] = np.clip(np.rint(rgb[lit_mask, 2] * a_scale[lit_mask]), 0, 255).astype(np.uint8)
                            em_rgba[lit_mask, 3] = 255
                else:
                    n_nz = max(1, int(np.count_nonzero(non_zero_a)))
                    n_warm = int(np.count_nonzero(warm_glow))
                    n_cyan = int(np.count_nonzero(cyan_glow))
                    lum_nz = lum[non_zero_a]
                    min_lum = float(np.min(lum_nz)) if len(lum_nz) else 1.0
                    if n_warm >= 4 and (n_warm / n_nz) <= 0.40 and min_lum < 0.42:
                        has_emissive = True
                        em_rgba[warm_glow, :3] = rgb[warm_glow]
                        em_rgba[warm_glow, 3] = 255
                    elif (
                        n_cyan >= 8
                        and (n_cyan / n_nz) <= 0.45
                        and min_lum < 0.45
                        and any(tok in nl for tok in ("yuka", "cave", "d6", "ele", "pc", "tv"))
                    ):
                        has_emissive = True
                        em_rgba[cyan_glow, :3] = rgb[cyan_glow]
                        em_rgba[cyan_glow, 3] = 255

            em_raw = em_rgba.tobytes() if has_emissive else None
        else:  # pragma: no cover - pure-Python fallback
            pixels = self.decode_texture_rgba(tex_index, pal_index=resolved_pal)
            total = len(pixels)
            zero_cnt = sum(1 for _r, _g, _b, a in pixels if a == 0)
            partial_alpha = any(0 < a < 255 for _r, _g, _b, a in pixels)
            zero_frac = zero_cnt / max(1, total)
            has_cutout = zero_frac >= 0.08
            opq_pxs = [(r, g, b, a) for r, g, b, a in pixels if a >= 128]
            n_opq = len(opq_pxs)

            is_foliage_color = False
            is_vegetation_hue = False
            if n_opq > 0 and not is_excluded_fol:
                g_cnt = au_cnt = pk_cnt = pt_cnt = 0
                for r, g, b, _a in opq_pxs:
                    h_v, s_v, v_v = self._rgb_to_hsv_py(r, g, b)
                    if s_v >= 0.24 and v_v >= 0.18 and 52.0 <= h_v <= 172.0:
                        g_cnt += 1
                    if s_v >= 0.38 and v_v >= 0.45 and (h_v <= 58.0 or h_v >= 325.0):
                        au_cnt += 1
                    if s_v >= 0.22 and v_v >= 0.55 and 285.0 <= h_v <= 355.0:
                        pk_cnt += 1
                    if v_v >= 0.70 and (s_v <= 0.22 or h_v >= 285.0 or h_v <= 58.0):
                        pt_cnt += 1
                gf, af, pf, ptf = g_cnt / n_opq, au_cnt / n_opq, pk_cnt / n_opq, pt_cnt / n_opq
                if gf >= 0.55:
                    is_vegetation_hue = True
                if has_cutout:
                    if gf >= 0.45 or (zero_frac >= 0.20 and (af >= 0.45 or pf >= 0.45)) or (
                        zero_frac >= 0.25 and gf >= 0.18 and (gf + ptf) >= 0.55
                    ):
                        is_foliage_color = True

            has_emissive = False
            em_buf = bytearray(total * 4)
            if (not is_excluded_em) or is_explicit_light:
                nz_cnt = warm_cnt = cyan_cnt = 0
                min_lum = 1.0
                for i, (r, g, b, a) in enumerate(pixels):
                    if a <= 0:
                        continue
                    nz_cnt += 1
                    h_v, s_v, v_v = self._rgb_to_hsv_py(r, g, b)
                    lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
                    if lum < min_lum:
                        min_lum = lum
                    is_w = lum >= 0.72 and s_v >= 0.35 and 18.0 <= h_v <= 65.0
                    is_c = v_v >= 0.62 and s_v >= 0.45 and 175.0 <= h_v <= 220.0
                    if is_w:
                        warm_cnt += 1
                    if is_c:
                        cyan_cnt += 1
                    if is_explicit_light:
                        if is_window and lum >= 0.62:
                            has_emissive = True
                            sc = max(0.25, min(1.0, (lum - 0.35) / 0.65))
                            em_buf[i * 4 : i * 4 + 4] = bytes((round(255 * sc), round(204 * sc), round(110 * sc), 255))
                        elif not is_window and (is_w or is_c or (lum >= 0.62 and (a < 255 or s_v >= 0.30 or "light" in nl or "lamp" in nl))):
                            has_emissive = True
                            asc = max(0.35, a / 255.0) if a < 255 else 1.0
                            em_buf[i * 4 : i * 4 + 4] = bytes((round(r * asc), round(g * asc), round(b * asc), 255))
                if not is_explicit_light:
                    n_nz = max(1, nz_cnt)
                    allow_c = any(tok in nl for tok in ("yuka", "cave", "d6", "ele", "pc", "tv"))
                    if (warm_cnt >= 4 and warm_cnt / n_nz <= 0.40 and min_lum < 0.42) or (
                        allow_c and cyan_cnt >= 8 and cyan_cnt / n_nz <= 0.45 and min_lum < 0.45
                    ):
                        for i, (r, g, b, a) in enumerate(pixels):
                            if a <= 0:
                                continue
                            h_v, s_v, v_v = self._rgb_to_hsv_py(r, g, b)
                            lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
                            if (warm_cnt >= 4 and lum >= 0.72 and s_v >= 0.35 and 18.0 <= h_v <= 65.0) or (
                                allow_c and cyan_cnt >= 8 and v_v >= 0.62 and s_v >= 0.45 and 175.0 <= h_v <= 220.0
                            ):
                                has_emissive = True
                                em_buf[i * 4 : i * 4 + 4] = bytes((r, g, b, 255))
            em_raw = bytes(em_buf) if has_emissive else None

        meta = {
            "alpha_mode": "translucent" if partial_alpha else ("cutout" if zero_frac else "opaque"),
            "has_emissive": bool(has_emissive),
            "is_foliage_color": bool(is_foliage_color),
            "is_vegetation_hue": bool(is_vegetation_hue),
            "has_cutout_alpha": bool(has_cutout),
            "zero_alpha_frac": round(zero_frac, 4),
        }
        self._semantics_cache[cache_key] = meta
        return meta, em_raw

    def analyze_texture_semantics(
        self,
        tex_index: int,
        pal_index: int | None = None,
    ) -> dict[str, Any]:
        """Compute deterministic emissive and foliage color classification hints for a texture."""
        tex = self._validate_tex_index(tex_index)
        resolved_pal = tex.auto_pal_index if (pal_index is None and tex.fmt != 7) else pal_index
        cached = self._semantics_cache.get((tex_index, resolved_pal))
        if cached is not None:
            return cached
        meta, _ = self._compute_semantics_and_emissive(tex_index, pal_index=resolved_pal)
        return meta

    def render_texture_hd_png(
        self,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 2,
    ) -> bytes:
        """Render an edge-preserving CIELAB bilateral filtered texture PNG (zero UV/alpha bleed)."""
        if not (1 <= scale <= 4):
            raise ValueError(f"scale must be between 1 and 4, got {scale}")
        tex = self._validate_tex_index(tex_index)
        w, h = tex.width, tex.height

        if _HAS_NUMPY:
            _, rgba = self._decode_rgba_array(tex_index, pal_index=pal_index)
            c = rgba[..., :3].astype(np.float32) / 255.0
            lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
            r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
            x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
            y = (0.2126729 * r + 0.7151522 * g + 0.0721750 * b) / 1.00000
            z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883
            eps, kappa, c16 = 0.008856451679, 7.787037037, 16.0 / 116.0
            fx = np.where(x > eps, np.cbrt(np.maximum(x, 0.0)), kappa * x + c16)
            fy = np.where(y > eps, np.cbrt(np.maximum(y, 0.0)), kappa * y + c16)
            fz = np.where(z > eps, np.cbrt(np.maximum(z, 0.0)), kappa * z + c16)
            lab = np.stack((116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)), axis=-1)

            mode_y = "reflect" if (tex.repeat_t and tex.flip_t) else ("wrap" if tex.repeat_t else "edge")
            mode_x = "reflect" if (tex.repeat_s and tex.flip_s) else ("wrap" if tex.repeat_s else "edge")

            def pad2d(arr: np.ndarray) -> np.ndarray:
                if arr.ndim == 2:
                    t_pad = np.pad(arr, ((1, 1), (0, 0)), mode=mode_y)
                    return np.pad(t_pad, ((0, 0), (1, 1)), mode=mode_x)
                t_pad = np.pad(arr, ((1, 1), (0, 0), (0, 0)), mode=mode_y)
                return np.pad(t_pad, ((0, 0), (1, 1), (0, 0)), mode=mode_x)

            rgb_f = rgba[..., :3].astype(np.float32)
            alpha = rgba[..., 3]
            lab_p = pad2d(lab)
            rgb_p = pad2d(rgb_f)
            alp_p = pad2d(alpha)

            de2_thresh = 18.0 * 18.0
            inv_2sr2 = 1.0 / (2.0 * 10.0 * 10.0)
            inv_2ss2 = 1.0 / (2.0 * 0.65 * 0.65)
            opaque_center = alpha > 0
            cutout_center = alpha == 255

            if scale == 1:
                acc_rgb = np.zeros((h, w, 3), dtype=np.float32)
                acc_w = np.zeros((h, w), dtype=np.float32)
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        w_sp = math.exp(-(dx * dx + dy * dy) * inv_2ss2)
                        n_lab = lab_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                        n_rgb = rgb_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                        n_alp = alp_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                        de2 = np.sum((n_lab - lab) ** 2, axis=-1)
                        valid = (de2 <= de2_thresh) & (n_alp > 0) & ((~cutout_center) | (n_alp >= 128))
                        wt = np.where(valid, w_sp * np.exp(-de2 * inv_2sr2), 0.0)
                        acc_rgb += n_rgb * wt[..., None]
                        acc_w += wt
                out_rgb = np.where((acc_w > 1e-6)[..., None], acc_rgb / np.maximum(acc_w, 1e-6)[..., None], rgb_f)
                out_rgb = np.where(opaque_center[..., None], out_rgb, 0.0)
                out_rgba = np.empty((h, w, 4), dtype=np.uint8)
                out_rgba[..., :3] = np.clip(np.rint(out_rgb), 0, 255).astype(np.uint8)
                out_rgba[..., 3] = alpha
                return encode_rgba_png(w, h, out_rgba.tobytes())

            out_rgba = np.zeros((h * scale, w * scale, 4), dtype=np.uint8)
            for oy in range(scale):
                sub_y = (oy + 0.5) / scale - 0.5
                for ox in range(scale):
                    sub_x = (ox + 0.5) / scale - 0.5
                    acc_rgb = np.zeros((h, w, 3), dtype=np.float32)
                    acc_w = np.zeros((h, w), dtype=np.float32)
                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            w_sp = math.exp(-((dx - sub_x) ** 2 + (dy - sub_y) ** 2) * inv_2ss2)
                            n_lab = lab_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                            n_rgb = rgb_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                            n_alp = alp_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                            de2 = np.sum((n_lab - lab) ** 2, axis=-1)
                            valid = (de2 <= de2_thresh) & (n_alp > 0) & ((~cutout_center) | (n_alp >= 128))
                            wt = np.where(valid, w_sp * np.exp(-de2 * inv_2sr2), 0.0)
                            acc_rgb += n_rgb * wt[..., None]
                            acc_w += wt
                    sub_rgb = np.where((acc_w > 1e-6)[..., None], acc_rgb / np.maximum(acc_w, 1e-6)[..., None], rgb_f)
                    sub_rgb = np.where(opaque_center[..., None], sub_rgb, 0.0)
                    out_rgba[oy::scale, ox::scale, :3] = np.clip(np.rint(sub_rgb), 0, 255).astype(np.uint8)
                    out_rgba[oy::scale, ox::scale, 3] = alpha
            return encode_rgba_png(w * scale, h * scale, out_rgba.tobytes())

        # Pure-Python fallback
        pixels = self.decode_texture_rgba(tex_index, pal_index=pal_index)
        labs = [self._rgb_to_lab_py(r, g, b) for r, g, b, _a in pixels]
        de2_thresh = 324.0
        inv_2sr2 = 1.0 / 200.0
        inv_2ss2 = 1.0 / (2.0 * 0.65 * 0.65)
        dst_w, dst_h = w * scale, h * scale
        out = bytearray(dst_w * dst_h * 4)
        for y in range(h):
            for x in range(w):
                ci = y * w + x
                r0, g0, b0, a0 = pixels[ci]
                if a0 == 0:
                    continue
                l0, la0, lb0 = labs[ci]
                for oy in range(scale):
                    sub_y = 0.0 if scale == 1 else (oy + 0.5) / scale - 0.5
                    for ox in range(scale):
                        sub_x = 0.0 if scale == 1 else (ox + 0.5) / scale - 0.5
                        ar = ag = ab = aw = 0.0
                        for dy in (-1, 0, 1):
                            ny_i = self._wrap_coord(y + dy, h, tex.repeat_t, tex.flip_t)
                            for dx in (-1, 0, 1):
                                nx_i = self._wrap_coord(x + dx, w, tex.repeat_s, tex.flip_s)
                                ni = ny_i * w + nx_i
                                nr, ng, nb, na = pixels[ni]
                                if na == 0 or (a0 == 255 and na < 128):
                                    continue
                                nl_v, nla, nlb = labs[ni]
                                de2 = (nl_v - l0) ** 2 + (nla - la0) ** 2 + (nlb - lb0) ** 2
                                if de2 > de2_thresh:
                                    continue
                                wt = math.exp(-((dx - sub_x) ** 2 + (dy - sub_y) ** 2) * inv_2ss2 - de2 * inv_2sr2)
                                ar += nr * wt
                                ag += ng * wt
                                ab += nb * wt
                                aw += wt
                        if aw > 1e-6:
                            rr, gg, bb = round(ar / aw), round(ag / aw), round(ab / aw)
                        else:
                            rr, gg, bb = r0, g0, b0
                        di = ((y * scale + oy) * dst_w + (x * scale + ox)) * 4
                        out[di : di + 4] = bytes((max(0, min(255, rr)), max(0, min(255, gg)), max(0, min(255, bb)), a0))
        return encode_rgba_png(dst_w, dst_h, bytes(out))

    def render_texture_normal_png(
        self,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
        strength: float = 0.30,
    ) -> bytes:
        """Derive a soft tangent-space normal map via 3x3 Scharr gradient on perceptual luminance."""
        if not (1 <= scale <= 4):
            raise ValueError(f"scale must be between 1 and 4, got {scale}")
        tex = self._validate_tex_index(tex_index)
        w, h = tex.width, tex.height

        if _HAS_NUMPY:
            _, rgba = self._decode_rgba_array(tex_index, pal_index=pal_index)
            luma = (0.2126 * rgba[..., 0] + 0.7152 * rgba[..., 1] + 0.0722 * rgba[..., 2]).astype(np.float32) / 255.0
            alp = rgba[..., 3]
            mode_y = "reflect" if (tex.repeat_t and tex.flip_t) else ("wrap" if tex.repeat_t else "edge")
            mode_x = "reflect" if (tex.repeat_s and tex.flip_s) else ("wrap" if tex.repeat_s else "edge")
            luma_p = np.pad(np.pad(luma, ((1, 1), (0, 0)), mode=mode_y), ((0, 0), (1, 1)), mode=mode_x)
            alp_p = np.pad(np.pad(alp, ((1, 1), (0, 0)), mode=mode_y), ((0, 0), (1, 1)), mode=mode_x)

            def nbr(dy: int, dx: int) -> np.ndarray:
                nl = luma_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                na = alp_p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w]
                return np.where(na > 0, nl, luma)

            tl, tc, tr = nbr(-1, -1), nbr(-1, 0), nbr(-1, 1)
            ml, mr = nbr(0, -1), nbr(0, 1)
            bl, bc, br = nbr(1, -1), nbr(1, 0), nbr(1, 1)

            gx = (3.0 * (tr - tl) + 10.0 * (mr - ml) + 3.0 * (br - bl)) / 16.0
            gy = (3.0 * (bl - tl) + 10.0 * (bc - tc) + 3.0 * (br - tr)) / 16.0

            nx = -gx * strength
            ny = -gy * strength
            nz = np.ones_like(nx)
            inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
            nx *= inv_len
            ny *= inv_len
            nz *= inv_len

            out = np.empty((h, w, 4), dtype=np.uint8)
            out[..., 0] = np.clip(np.rint((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
            out[..., 1] = np.clip(np.rint((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
            out[..., 2] = np.clip(np.rint((nz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
            out[..., 3] = 255
            if scale > 1:
                out = np.repeat(np.repeat(out, scale, axis=0), scale, axis=1)
            return encode_rgba_png(w * scale, h * scale, out.tobytes())

        # Pure-Python fallback
        pixels = self.decode_texture_rgba(tex_index, pal_index=pal_index)
        lumas = [(0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0 for r, g, b, _a in pixels]
        norm_px: list[tuple[int, int, int, int]] = [(128, 128, 255, 255)] * (w * h)
        for y in range(h):
            for x in range(w):
                cl = lumas[y * w + x]
                def nval(dy: int, dx: int) -> float:
                    ny_i = self._wrap_coord(y + dy, h, tex.repeat_t, tex.flip_t)
                    nx_i = self._wrap_coord(x + dx, w, tex.repeat_s, tex.flip_s)
                    idx_n = ny_i * w + nx_i
                    return lumas[idx_n] if pixels[idx_n][3] > 0 else cl

                tl, tc, tr = nval(-1, -1), nval(-1, 0), nval(-1, 1)
                ml, mr = nval(0, -1), nval(0, 1)
                bl, bc, br = nval(1, -1), nval(1, 0), nval(1, 1)
                gx = (3.0 * (tr - tl) + 10.0 * (mr - ml) + 3.0 * (br - bl)) / 16.0
                gy = (3.0 * (bl - tl) + 10.0 * (bc - tc) + 3.0 * (br - tr)) / 16.0
                vx, vy, vz = -gx * strength, -gy * strength, 1.0
                inv = 1.0 / math.sqrt(vx * vx + vy * vy + vz * vz)
                norm_px[y * w + x] = (
                    max(0, min(255, round((vx * inv * 0.5 + 0.5) * 255.0))),
                    max(0, min(255, round((vy * inv * 0.5 + 0.5) * 255.0))),
                    max(0, min(255, round((vz * inv * 0.5 + 0.5) * 255.0))),
                    255,
                )
        if scale > 1:
            norm_px = _resize_rgba_nearest(norm_px, w, h, w * scale, h * scale)
        return encode_rgba_png(w * scale, h * scale, norm_px)

    def render_texture_emissive_with_flag(
        self,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
    ) -> tuple[bytes, bool]:
        """Render a night emissive mask PNG plus `has_emissive` flag (1x1 black PNG if False)."""
        if not (1 <= scale <= 4):
            raise ValueError(f"scale must be between 1 and 4, got {scale}")
        tex = self._validate_tex_index(tex_index)
        meta, em_raw = self._compute_semantics_and_emissive(tex_index, pal_index=pal_index)
        if not meta["has_emissive"] or em_raw is None:
            return self._tiny_dark_png(), False
        w, h = tex.width, tex.height
        if scale > 1:
            if _HAS_NUMPY:
                arr = np.frombuffer(em_raw, dtype=np.uint8).reshape((h, w, 4))
                arr = np.repeat(np.repeat(arr, scale, axis=0), scale, axis=1)
                return encode_rgba_png(w * scale, h * scale, arr.tobytes()), True
            pxs = [(em_raw[i], em_raw[i + 1], em_raw[i + 2], em_raw[i + 3]) for i in range(0, len(em_raw), 4)]
            pxs = _resize_rgba_nearest(pxs, w, h, w * scale, h * scale)
            return encode_rgba_png(w * scale, h * scale, pxs), True
        return encode_rgba_png(w, h, em_raw), True

    def render_texture_emissive_png(
        self,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render night emissive mask PNG (returns tiny 1x1 dark PNG when non-emissive)."""
        png_bytes, _has_em = self.render_texture_emissive_with_flag(
            tex_index, pal_index=pal_index, scale=scale
        )
        return png_bytes

    def _write_palette_slot(
        self,
        pal: BTX0Palette,
        new_colors: list[tuple[int, int, int, int]],
    ) -> list[str]:
        """Write RGB555 colors into pal's slot in-place and sync matching BTX0Palette entries."""
        slot_colors = pal.slot_bytes // 2
        write_count = min(len(new_colors), slot_colors)
        abs_off = self.pal_data_start + pal.pal_offset
        if abs_off + write_count * 2 > len(self.raw):
            raise ValueError(f"Palette {pal.index} ({pal.name!r}) exceeds BTX0 bounds")

        u16_vals = [rgba_to_rgb555(r, g, b) for r, g, b, _a in new_colors[:write_count]]
        struct.pack_into(f"<{write_count}H", self.raw, abs_off, *u16_vals)

        updated_rgba = [
            rgb555_to_rgba(v, transparent=False)
            for v in struct.unpack_from(f"<{slot_colors}H", self.raw, abs_off)
        ]
        updated_hex = [_rgba_to_hex(c) for c in updated_rgba]
        for entry in self.palettes:
            if entry.pal_offset == pal.pal_offset:
                entry.colors_rgba = list(updated_rgba[: entry.max_colors])
                entry.hex_colors = list(updated_hex[: entry.max_colors])
        return updated_hex

    def replace_texture_from_png(
        self,
        tex_index: int,
        png_bytes: bytes,
        pal_index: int | None = None,
        update_palette: bool = True,
    ) -> dict[str, Any]:
        """Replace a texture (and optionally its bound palette) in-place from PNG bytes."""
        tex = self._validate_tex_index(tex_index)
        if not tex.editable:
            raise ValueError(
                f"Texture {tex.index} ({tex.name!r}) uses read-only format {tex.fmt_name}"
            )

        src_w, src_h, rgba_pixels = decode_png(png_bytes)
        resized_from: list[int] | None = None
        if src_w != tex.width or src_h != tex.height:
            resized_from = [src_w, src_h]
            rgba_pixels = _resize_rgba_nearest(rgba_pixels, src_w, src_h, tex.width, tex.height)

        data_start = self.tex_data_start + tex.tex_offset
        if data_start + tex.byte_size > len(self.raw):
            raise ValueError(f"Texture {tex.index} ({tex.name!r}) exceeds BTX0 bounds")

        total_px = tex.width * tex.height

        if tex.fmt == 7:
            vals = [
                rgba_to_rgb555(r, g, b) | (0x8000 if a >= 128 else 0)
                for r, g, b, a in rgba_pixels
            ]
            struct.pack_into(f"<{total_px}H", self.raw, data_start, *vals)
            return {
                "tex_index": tex.index,
                "name": tex.name,
                "width": tex.width,
                "height": tex.height,
                "fmt": tex.fmt,
                "fmt_name": tex.fmt_name,
                "resized_from": resized_from,
                "pal_index": None,
                "pal_name": None,
                "update_palette": False,
                "palette": [],
            }

        pal = self._resolve_palette(tex, pal_index)
        fmt_max_colors = _FORMAT_MAX_COLORS[tex.fmt]
        if pal.max_colors <= 0:
            raise ValueError(f"Palette {pal.index} ({pal.name!r}) has empty slot")
        max_colors = min(fmt_max_colors, pal.max_colors)
        reserve_zero = tex.color0_transparent if tex.fmt in (2, 3, 4) else False

        if update_palette:
            indices, new_pal = _quantize_rgba_to_palette(
                rgba_pixels,
                max_colors=max_colors,
                reserve_transparent_zero=reserve_zero,
                ignore_fully_transparent_for_counts=(tex.fmt in (1, 6)),
            )
            hex_pal = self._write_palette_slot(pal, new_pal)
        else:
            existing = pal.colors_rgba[:max_colors]
            indices = _map_rgba_to_existing_palette(
                rgba_pixels,
                existing,
                reserve_transparent_zero=reserve_zero,
            )
            hex_pal = list(pal.hex_colors)

        if tex.fmt == 1:  # A3I5
            packed = bytearray(total_px)
            for i, (_r, _g, _b, a) in enumerate(rgba_pixels):
                a3 = ((a * 7) + 127) // 255
                packed[i] = ((a3 & 7) << 5) | (indices[i] & 0x1F)
        elif tex.fmt == 6:  # A5I3
            packed = bytearray(total_px)
            for i, (_r, _g, _b, a) in enumerate(rgba_pixels):
                a5 = ((a * 31) + 127) // 255
                packed[i] = ((a5 & 0x1F) << 3) | (indices[i] & 7)
        elif tex.fmt == 2:  # 2bpp
            packed = bytearray(tex.byte_size)
            for i, idx_val in enumerate(indices):
                packed[i >> 2] |= (idx_val & 3) << ((i & 3) * 2)
        elif tex.fmt == 3:  # 4bpp
            packed = bytearray(tex.byte_size)
            for i, idx_val in enumerate(indices):
                if i & 1:
                    packed[i >> 1] |= (idx_val & 0x0F) << 4
                else:
                    packed[i >> 1] |= idx_val & 0x0F
        elif tex.fmt == 4:  # 8bpp
            packed = bytearray(idx_val & 0xFF for idx_val in indices)
        else:
            raise ValueError(f"Unsupported editable texture format {tex.fmt}")

        self.raw[data_start : data_start + tex.byte_size] = packed
        self._semantics_cache.clear()

        return {
            "tex_index": tex.index,
            "name": tex.name,
            "width": tex.width,
            "height": tex.height,
            "fmt": tex.fmt,
            "fmt_name": tex.fmt_name,
            "resized_from": resized_from,
            "pal_index": pal.index,
            "pal_name": pal.name,
            "update_palette": update_palette,
            "palette": hex_pal,
        }

    def to_summary_dict(self) -> dict[str, Any]:
        """Return JSON-serializable summary of textures and palettes."""
        return {
            "textures": [t.to_dict() for t in self.textures],
            "palettes": [p.to_dict() for p in self.palettes],
        }
