"""Pokemon Black/White sprite (a/0/0/4) NCGR + NCLR codecs and store."""

from __future__ import annotations

import struct

from .lz11 import compress_lz11, decompress
from .narc import NARCArchive
from .nds_rom import NDSRom
from .png_codec import decode_png, encode_rgba_png, quantize_to_16_colors

SPRITES_NARC_PATH = "a/0/0/4"
SLOT_STRIDE = 20

# Relative file offsets inside each 20-entry species/form slot in a/0/0/4
_VIEW_OFFSETS: dict[tuple[str, bool], int] = {
    ("front", False): 0,
    ("front", True): 1,
    ("front_sheet", False): 2,
    ("front_sheet", True): 3,
    ("back", False): 9,
    ("back", True): 10,
    ("back_sheet", False): 11,
    ("back_sheet", True): 12,
}

# Gen 5 96x96 static battle sprites are split into 4 OAM-aligned 8x8 tile blocks:
# (pixel_origin_x, pixel_origin_y, tiles_wide, tiles_high, starting_tile_index)
_OAM_96X96_BLOCKS: tuple[tuple[int, int, int, int, int], ...] = (
    (0, 0, 8, 8, 0),      # 64x64 top-left   (tiles 0..63)
    (64, 0, 4, 8, 64),    # 32x64 top-right  (tiles 64..95)
    (0, 64, 8, 4, 96),    # 64x32 bottom-left(tiles 96..127)
    (64, 64, 4, 4, 128),  # 32x32 bottom-right(tiles 128..143)
)


def rgb555_to_rgba(val: int, transparent: bool = False) -> tuple[int, int, int, int]:
    """Convert a 15-bit NDS BGR555 color value to an 8-bit RGBA tuple."""
    r5 = val & 0x1F
    g5 = (val >> 5) & 0x1F
    b5 = (val >> 10) & 0x1F
    r = (r5 << 3) | (r5 >> 2)
    g = (g5 << 3) | (g5 >> 2)
    b = (b5 << 3) | (b5 >> 2)
    return (r, g, b, 0 if transparent else 255)


def rgba_to_rgb555(r: int, g: int, b: int) -> int:
    """Convert 8-bit RGB channels to a 15-bit NDS BGR555 integer."""
    return ((r >> 3) & 0x1F) | (((g >> 3) & 0x1F) << 5) | (((b >> 3) & 0x1F) << 10)


def _rgba_to_hex(rgba: tuple[int, int, int, int]) -> str:
    return f"#{rgba[0]:02X}{rgba[1]:02X}{rgba[2]:02X}"


def _parse_hex_color(color: str) -> tuple[int, int, int]:
    text = color.strip()
    if text.startswith("#"):
        text = text[1:]
    if len(text) != 6:
        raise ValueError(f"Invalid hex color {color!r}; expected #RRGGBB")
    try:
        r = int(text[0:2], 16)
        g = int(text[2:4], 16)
        b = int(text[4:6], 16)
    except ValueError as exc:
        raise ValueError(f"Invalid hex color {color!r}; expected #RRGGBB") from exc
    return (r, g, b)


def _maybe_decompress(data: bytes) -> tuple[bytes, bool]:
    if not data:
        return b"", False
    if data[:4] in (b"RGCN", b"RLCN"):
        return data, False
    if data[0] in (0x10, 0x11):
        return decompress(data), True
    return data, False


def _find_nclr_ttlp(buf: bytes) -> tuple[int, int]:
    """Return (color_table_offset, color_count) inside an RLCN (NCLR) buffer."""
    if len(buf) < 0x28 or buf[:4] != b"RLCN":
        raise ValueError("Invalid RLCN (NCLR) header")
    header_size, num_chunks = struct.unpack_from("<HH", buf, 12)
    pos = header_size
    for _ in range(num_chunks):
        if pos + 8 > len(buf):
            break
        magic = buf[pos : pos + 4]
        chunk_size = struct.unpack_from("<I", buf, pos + 4)[0]
        if magic == b"TTLP":
            if pos + 0x18 > len(buf):
                raise ValueError("Truncated TTLP chunk in NCLR")
            pal_size, data_off = struct.unpack_from("<II", buf, pos + 0x10)
            color_off = pos + 8 + data_off
            color_count = min(16, pal_size // 2)
            if color_off + color_count * 2 > len(buf):
                raise ValueError("Truncated palette data in TTLP chunk")
            return color_off, color_count
        pos += chunk_size
    raise ValueError("NCLR missing TTLP chunk")


def parse_nclr(data: bytes) -> list[tuple[int, int, int, int]]:
    """Parse an NCLR (RLCN) palette into 16 RGBA tuples (index 0 transparent)."""
    raw, _ = _maybe_decompress(data)
    color_off, color_count = _find_nclr_ttlp(raw)
    values = struct.unpack_from(f"<{color_count}H", raw, color_off)
    palette = [rgb555_to_rgba(val, transparent=(i == 0)) for i, val in enumerate(values)]
    while len(palette) < 16:
        palette.append((0, 0, 0, 0 if not palette else 255))
    return palette


def build_nclr(template: bytes, palette: list[tuple[int, int, int, int]]) -> bytes:
    """Update the 16 RGB555 colors in an NCLR template, preserving its RLCN/TTLP headers."""
    if len(palette) != 16:
        raise ValueError(f"Expected 16 palette colors, got {len(palette)}")
    raw, was_compressed = _maybe_decompress(template)
    color_off, color_count = _find_nclr_ttlp(raw)
    if color_count < 16:
        raise ValueError(f"Template NCLR only holds {color_count} colors, expected 16")
    out = bytearray(raw)
    vals = [rgba_to_rgb555(r, g, b) for r, g, b, _a in palette]
    struct.pack_into("<16H", out, color_off, *vals)
    result = bytes(out)
    return compress_lz11(result) if was_compressed else result


def _parse_ncgr_header(buf: bytes) -> tuple[int, int, int, int, int, int]:
    """Return (width, height, pixel_fmt, linear_flag, pixel_start, data_size) from RGCN bytes."""
    if len(buf) < 0x30 or buf[:4] != b"RGCN":
        raise ValueError("Invalid RGCN (NCGR) header")
    header_size, num_chunks = struct.unpack_from("<HH", buf, 12)
    pos = header_size
    for _ in range(num_chunks):
        if pos + 8 > len(buf):
            break
        magic = buf[pos : pos + 4]
        chunk_size = struct.unpack_from("<I", buf, pos + 4)[0]
        if magic == b"RAHC":
            if pos + 0x20 > len(buf):
                raise ValueError("Truncated RAHC chunk in NCGR")
            tiles_y, tiles_x = struct.unpack_from("<HH", buf, pos + 8)
            pixel_fmt, _mapping_mode, linear_flag, data_size, data_off = struct.unpack_from(
                "<IIIII", buf, pos + 12
            )
            pixel_start = pos + 8 + data_off
            if pixel_start + data_size > len(buf):
                raise ValueError("Truncated pixel data in RAHC chunk")
            return tiles_x * 8, tiles_y * 8, pixel_fmt, linear_flag, pixel_start, data_size
        pos += chunk_size
    raise ValueError("NCGR missing RAHC chunk")


def _tile_blocks(width: int, height: int) -> tuple[tuple[int, int, int, int, int], ...]:
    if width == 96 and height == 96:
        return _OAM_96X96_BLOCKS
    return ((0, 0, width // 8, height // 8, 0),)


def decode_ncgr(data: bytes) -> tuple[int, int, list[int]]:
    """Decode an NCGR (RGCN) image into (width, height, linear pixel indices)."""
    raw, _ = _maybe_decompress(data)
    width, height, pixel_fmt, linear_flag, pixel_start, data_size = _parse_ncgr_header(raw)
    px_bytes = raw[pixel_start : pixel_start + data_size]

    if pixel_fmt == 3:
        raw_indices = [0] * (len(px_bytes) * 2)
        for i, b in enumerate(px_bytes):
            raw_indices[i * 2] = b & 0x0F
            raw_indices[i * 2 + 1] = (b >> 4) & 0x0F
    elif pixel_fmt == 4:
        raw_indices = list(px_bytes)
    else:
        raise ValueError(f"Unsupported NCGR pixel format: {pixel_fmt}")

    total_pixels = width * height
    if len(raw_indices) < total_pixels:
        raise ValueError(f"NCGR has {len(raw_indices)} pixels, expected at least {total_pixels}")

    if linear_flag & 1:
        return width, height, raw_indices[:total_pixels]

    grid = [0] * total_pixels
    for ox, oy, tw, th, t_start in _tile_blocks(width, height):
        for ty in range(th):
            for tx in range(tw):
                base = (t_start + ty * tw + tx) * 64
                for py in range(8):
                    dst_row = (oy + ty * 8 + py) * width + ox + tx * 8
                    src_row = base + py * 8
                    grid[dst_row : dst_row + 8] = raw_indices[src_row : src_row + 8]
    return width, height, grid


def encode_ncgr(template: bytes, indices: list[int], width: int, height: int) -> bytes:
    """Encode linear pixel indices into an NCGR buffer matching template's layout & header."""
    raw, _ = _maybe_decompress(template)
    tpl_w, tpl_h, pixel_fmt, linear_flag, pixel_start, data_size = _parse_ncgr_header(raw)
    if width != tpl_w or height != tpl_h:
        raise ValueError(
            f"Dimensions {width}x{height} do not match template NCGR {tpl_w}x{tpl_h}"
        )
    total_pixels = width * height
    if len(indices) != total_pixels:
        raise ValueError(f"Expected {total_pixels} pixel indices, got {len(indices)}")

    if linear_flag & 1:
        packed_indices = indices
    else:
        packed_indices = [0] * total_pixels
        for ox, oy, tw, th, t_start in _tile_blocks(width, height):
            for ty in range(th):
                for tx in range(tw):
                    base = (t_start + ty * tw + tx) * 64
                    for py in range(8):
                        src_row = (oy + ty * 8 + py) * width + ox + tx * 8
                        dst_row = base + py * 8
                        packed_indices[dst_row : dst_row + 8] = indices[src_row : src_row + 8]

    out = bytearray(raw)
    if pixel_fmt == 3:
        expected_bytes = total_pixels // 2
        if data_size < expected_bytes:
            raise ValueError(f"Template RAHC data_size {data_size} < {expected_bytes}")
        for i in range(expected_bytes):
            p0 = packed_indices[i * 2] & 0x0F
            p1 = packed_indices[i * 2 + 1] & 0x0F
            out[pixel_start + i] = p0 | (p1 << 4)
    elif pixel_fmt == 4:
        if data_size < total_pixels:
            raise ValueError(f"Template RAHC data_size {data_size} < {total_pixels}")
        out[pixel_start : pixel_start + total_pixels] = bytes(v & 0xFF for v in packed_indices)
    else:
        raise ValueError(f"Unsupported NCGR pixel format: {pixel_fmt}")

    return bytes(out)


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


class SpritesStore:
    """Read, render, and edit Pokemon Black/White battle sprites in a/0/0/4."""

    def __init__(
        self,
        rom: NDSRom,
        narc_cache: dict[str, NARCArchive] | None = None,
    ) -> None:
        self.rom = rom
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else {}

    def _get_narc(self) -> NARCArchive:
        narc = self.narc_cache.get(SPRITES_NARC_PATH)
        if narc is None:
            narc = self.rom.get_narc(SPRITES_NARC_PATH)
            self.narc_cache[SPRITES_NARC_PATH] = narc
        return narc

    def _slot_base(self, species_id: int) -> tuple[NARCArchive, int]:
        narc = self._get_narc()
        max_slots = len(narc) // SLOT_STRIDE
        if species_id < 0 or species_id >= max_slots:
            raise IndexError(f"Sprite slot {species_id} out of range (0..{max_slots - 1})")
        base = species_id * SLOT_STRIDE
        if not narc[base + 18] or not narc[base + 19]:
            raise ValueError(f"Sprite slot {species_id} does not contain valid NCLR palettes")
        return narc, base

    def get_sprite_info(self, species_id: int) -> dict:
        """Return metadata, dimensions, gender variants, and normal/shiny hex palettes."""
        narc, base = self._slot_base(species_id)

        views: dict[str, dict] = {}
        for (view_name, is_female), off in _VIEW_OFFSETS.items():
            raw = narc[base + off]
            if not raw:
                continue
            dec, compressed = _maybe_decompress(raw)
            if dec[:4] != b"RGCN":
                continue
            w, h, _fmt, lin, _pstart, _dsz = _parse_ncgr_header(dec)
            key = f"{view_name}_female" if is_female else view_name
            views[key] = {
                "offset": off,
                "width": w,
                "height": h,
                "compressed": compressed,
                "compressed_size": len(raw),
                "linear": bool(lin & 1),
            }

        pal_normal = [_rgba_to_hex(c) for c in parse_nclr(narc[base + 18])]
        pal_shiny = [_rgba_to_hex(c) for c in parse_nclr(narc[base + 19])]
        primary = views.get("front") or views.get("back")
        dims = (
            {"width": primary["width"], "height": primary["height"]}
            if primary is not None
            else {"width": 96, "height": 96}
        )

        return {
            "species_id": species_id,
            "slot_base": base,
            "dimensions": dims,
            "has_female_variant": any(
                len(narc[base + off]) > 0 for off in (1, 3, 10, 12)
            ),
            "views": views,
            "palette_normal": pal_normal,
            "palette_shiny": pal_shiny,
            "note": (
                "front/back (+00/+09) are 96x96 static sprites (Pokedex, PC, summary, static fallback); "
                "front_sheet/back_sheet (+02/+11) are 256x128 texture sheets for animated battles."
            ),
        }

    def render_sprite_png(
        self,
        species_id: int,
        view: str = "front",
        shiny: bool = False,
        scale: int = 1,
        female: bool = False,
    ) -> bytes:
        """Render a sprite view from a/0/0/4 as RGBA PNG bytes."""
        if (view, female) not in _VIEW_OFFSETS:
            raise ValueError(f"Unsupported sprite view {view!r} (female={female})")
        if scale < 1 or scale > 8:
            raise ValueError(f"Scale must be between 1 and 8, got {scale}")

        narc, base = self._slot_base(species_id)
        off = _VIEW_OFFSETS[(view, female)]
        raw = narc[base + off]
        if not raw:
            raise ValueError(f"Species {species_id} has no {view} sprite (female={female})")

        width, height, indices = decode_ncgr(raw)
        pal_off = 19 if shiny else 18
        palette = parse_nclr(narc[base + pal_off])

        rgba_pixels = [palette[idx] for idx in indices]
        if scale > 1:
            rgba_pixels = _resize_rgba_nearest(
                rgba_pixels, width, height, width * scale, height * scale
            )
            width *= scale
            height *= scale

        return encode_rgba_png(width, height, rgba_pixels)

    def replace_sprite_from_png(
        self,
        species_id: int,
        view: str,
        png_bytes: bytes,
        update_palette: str = "normal",
        female: bool = False,
    ) -> dict:
        """Replace a sprite NCGR (and optionally normal/shiny NCLR) from PNG bytes."""
        if (view, female) not in _VIEW_OFFSETS:
            raise ValueError(f"Unsupported sprite view {view!r} (female={female})")
        if update_palette not in ("normal", "shiny", "none"):
            raise ValueError(
                f"update_palette must be 'normal', 'shiny', or 'none', got {update_palette!r}"
            )

        narc, base = self._slot_base(species_id)
        off = _VIEW_OFFSETS[(view, female)]
        raw_entry = narc[base + off]
        if not raw_entry:
            raise ValueError(f"Species {species_id} has no {view} slot (female={female}) to replace")

        template_dec, was_compressed = _maybe_decompress(raw_entry)
        target_w, target_h, _fmt, _lin, _ps, _ds = _parse_ncgr_header(template_dec)

        src_w, src_h, rgba_pixels = decode_png(png_bytes)
        resized_from: list[int] | None = None
        if src_w != target_w or src_h != target_h:
            resized_from = [src_w, src_h]
            rgba_pixels = _resize_rgba_nearest(rgba_pixels, src_w, src_h, target_w, target_h)

        existing_pal = parse_nclr(narc[base + 18]) if update_palette == "none" else None
        indices, new_pal = quantize_to_16_colors(
            target_w, target_h, rgba_pixels, existing_palette=existing_pal
        )

        new_ncgr = encode_ncgr(template_dec, indices, target_w, target_h)
        narc[base + off] = compress_lz11(new_ncgr) if (was_compressed or off in (0, 1, 2, 3, 9, 10, 11, 12)) else new_ncgr

        if update_palette in ("normal", "shiny"):
            pal_off = 19 if update_palette == "shiny" else 18
            narc[base + pal_off] = build_nclr(narc[base + pal_off], new_pal)

        return {
            "species_id": species_id,
            "view": view,
            "female": female,
            "width": target_w,
            "height": target_h,
            "resized_from": resized_from,
            "update_palette": update_palette,
            "compressed_size": len(narc[base + off]),
            "palette": [_rgba_to_hex(c) for c in new_pal],
        }

    def update_palette(self, species_id: int, shiny: bool, hex_colors: list[str]) -> dict:
        """Directly update the 16 colors of the normal (+18) or shiny (+19) NCLR palette."""
        if len(hex_colors) != 16:
            raise ValueError(f"Expected 16 hex colors, got {len(hex_colors)}")
        narc, base = self._slot_base(species_id)
        pal_off = 19 if shiny else 18

        rgba_palette: list[tuple[int, int, int, int]] = []
        for idx, hex_val in enumerate(hex_colors):
            r, g, b = _parse_hex_color(hex_val)
            rgba_palette.append((r, g, b, 0 if idx == 0 else 255))

        narc[base + pal_off] = build_nclr(narc[base + pal_off], rgba_palette)
        parsed = parse_nclr(narc[base + pal_off])
        return {
            "species_id": species_id,
            "shiny": shiny,
            "palette": [_rgba_to_hex(c) for c in parsed],
            "size": len(narc[base + pal_off]),
        }
