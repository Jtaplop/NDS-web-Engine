"""Nintendo DS BTX0 (TEX0) texture archive parser, renderer, and editor."""

from __future__ import annotations

import struct
from collections import Counter
from dataclasses import dataclass
from typing import Any

from .png_codec import decode_png, encode_rgba_png
from .sprites import rgba_to_rgb555, rgb555_to_rgba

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
