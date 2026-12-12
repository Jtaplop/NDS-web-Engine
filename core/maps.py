"""Pokemon Black/White overworld maps, matrices, chunks, and BTX0 texture store."""

from __future__ import annotations

from collections import Counter
import math
import struct
from typing import Any

from .bmd0 import apply_edge_chamfer_to_bmd, compute_batch_bounds_center, parse_bmd0
from .btx0 import BTX0File
from .cache_manager import DiskCacheManager
from .gen5_text import TextFile
from .narc import NARCArchive
from .nds_rom import NDSRom

MAP_HEADERS_NARC = "a/0/1/2"
MATRICES_NARC = "a/0/0/9"
CHUNKS_NARC = "a/0/0/8"
TEXTURES_NARC = "a/0/1/4"
SYSTEM_TEXT_NARC = "a/0/0/2"

LOCATION_NAMES_BANK = 89
MAP_HEADER_SIZE = 48
_INVALID_ID = 0xFFFFFFFF

# Collision corrections for holes in the Spanish White interior geometry.
_IRAS_FLOOR_GAPS = {
    489: {(4, 1), (7, 1), (10, 1)},
    515: {(12, 2), (12, 3)},
}

_WALKABLE_COLLISION_LOW = frozenset(
    {0x00, 0x02, 0x08, 0x0C, 0x10, 0x24, 0x40, 0x44, 0x80, 0x84, 0x88, 0x8C, 0xC0}
)

_TALL_GRASS_BEHAVIORS = frozenset({0x02, 0x04, 0x06, 0x07, 0x0B})
_WATER_BEHAVIORS = frozenset({0x3D, 0x3F, 0x43, 0x94, 0x95, 0x96, 0x97})
_WATER_COLLISION_LOW = frozenset({0x16, 0x56})
_LEDGE_BEHAVIORS = frozenset(
    {0x38, 0x39, 0x3A, 0x3B, 0x44, 0x45, 0x46, 0x47, 0x72, 0x73, 0x74, 0x75}
)

_DUNGEON_KEYWORDS = (
    "cueva",
    "monte",
    "calle victoria",
    "castillo",
    "torre",
    "ruinas",
    "boquete",
    "santuario",
    "alm.",
    "gruta",
    "túnel",
    "submarinas",
)


def _is_tile_water(collision: int, behavior: int) -> bool:
    col_lo = collision & 0xFF
    if (col_lo & 0x01) != 0:
        return False
    return col_lo in _WATER_COLLISION_LOW or behavior in _WATER_BEHAVIORS


def _is_tile_tall_grass(collision: int, behavior: int) -> bool:
    if behavior == 0x03:
        return False
    col_lo = collision & 0xFF
    if (col_lo & 0x01) != 0:
        return False
    return col_lo == 0x24 or behavior in _TALL_GRASS_BEHAVIORS


def _classify_tile_kind(collision: int, behavior: int) -> str:
    col_lo = collision & 0xFF
    if 0x60 <= behavior <= 0x6F:
        return "door"
    if behavior in _LEDGE_BEHAVIORS:
        return "ledge"
    if (col_lo & 0x01) != 0 or (col_lo == 0x00 and behavior == 0x01):
        return "blocked"
    if _is_tile_water(collision, behavior):
        return "water"
    if _is_tile_tall_grass(collision, behavior):
        return "tall_grass"
    if col_lo == 0x10 or behavior == 0x17:
        return "shallow_water"
    if behavior == 0x03:
        return "path"
    if col_lo in _WALKABLE_COLLISION_LOW:
        return "walkable"
    return "blocked"


def _is_tile_walkable(collision: int, behavior: int) -> bool:
    col_lo = collision & 0xFF
    if (col_lo & 0x01) != 0:
        return False
    if col_lo == 0x00 and behavior == 0x01:
        return False
    if _is_tile_water(collision, behavior):
        return False
    if _is_tile_tall_grass(collision, behavior):
        return True
    return col_lo in _WALKABLE_COLLISION_LOW


def _categorize_map(map_type: int, matrix_id: int, location_name: str) -> str:
    name_low = location_name.strip().casefold()
    if map_type in (5, 15, 20) or "liga pokémon" in name_low:
        return "Liga Pokémon"
    if name_low.startswith("puente ") or map_type in (1, 11, 13, 18):
        return "Puente"
    if name_low.startswith("ruta ") and map_type != 16:
        return "Ruta"
    if name_low.startswith("ciudad ") and (matrix_id == 0 or map_type in (0, 2, 4, 10)):
        return "Ciudad"
    if name_low.startswith("pueblo ") and (matrix_id == 0 or map_type == 0):
        return "Pueblo"
    if map_type != 14 and any(kw in name_low for kw in _DUNGEON_KEYWORDS):
        return "Cueva / Mazmorra"
    if matrix_id == 0 and map_type in (0, 19):
        return "Exterior"
    if map_type in (14, 16):
        return "Interior"
    return "Zona"


def _parse_chunk_sections(raw: bytes | bytearray | memoryview) -> tuple[bytes, int, tuple[int, ...]]:
    if len(raw) < 8:
        raise ValueError(f"Map chunk data too short ({len(raw)} bytes)")
    magic = bytes(raw[:4])
    num_sections = struct.unpack_from("<H", raw, 2)[0]
    hdr_end = 4 + (num_sections + 1) * 4
    if num_sections < 1 or hdr_end > len(raw):
        raise ValueError(f"Invalid map chunk section table (magic={magic!r}, nsec={num_sections})")
    offsets = struct.unpack_from(f"<{num_sections + 1}I", raw, 4)
    if offsets[-1] > len(raw):
        raise ValueError(f"Truncated map chunk (expected {offsets[-1]} bytes, got {len(raw)})")
    return magic, num_sections, offsets


def _parse_buildings_section(sec_bytes: bytes | bytearray | memoryview) -> list[dict[str, Any]]:
    if len(sec_bytes) < 4:
        return []
    count = struct.unpack_from("<I", sec_bytes, 0)[0]
    if count == 0 or 4 + count * 16 > len(sec_bytes):
        return []
    buildings: list[dict[str, Any]] = []
    for idx in range(count):
        off = 4 + idx * 16
        fx_x, fx_y, fx_z, rotation = struct.unpack_from("<iiiH", sec_bytes, off)
        # Bytes 14..15 hold the 16-bit big-endian building/prop model_id (supports IDs >= 256 like rock_02=258, r01=295)
        model_id = (sec_bytes[off + 14] << 8) | sec_bytes[off + 15]
        # NDS sec 2 stores +Z = North, whereas BMD0 sec 0 3D space & 32x32 tile grid use +Z = South (-fx_z)
        buildings.append(
            {
                "index": idx,
                "model_id": model_id,
                "flags": 0,
                "x": round(fx_x / 65536.0, 4),
                "y": round(fx_y / 65536.0, 4),
                "z": round(-fx_z / 65536.0, 4),
                "raw_z": round(fx_z / 65536.0, 4),
                "rotation": rotation,
                "rotation_deg": round((rotation / 65536.0) * 360.0, 2),
            }
        )
    return buildings


def _classify_preview_tile(collision: int, behavior: int) -> str:
    if 0x60 <= behavior <= 0x6F:
        return "d"
    if behavior in _LEDGE_BEHAVIORS:
        return "l"
    if _is_tile_water(collision, behavior):
        return "a"
    if _is_tile_tall_grass(collision, behavior):
        return "g"
    if behavior == 3 or _is_tile_walkable(collision, behavior):
        return "w"
    return "."


def _build_chunk_preview(raw_chunk: bytes | bytearray | memoryview) -> str:
    """Downsample a map chunk's collision/behavior grid & buildings into an 8x8 64-char code."""
    try:
        magic, nsec, offsets = _parse_chunk_sections(raw_chunk)
    except ValueError:
        return "." * 64

    if magic not in (b"WB\x03\x00", b"GC\x04\x00", b"RD\x03\x00") or nsec < 2:
        return "." * 64

    sec1 = memoryview(raw_chunk)[offsets[1] : offsets[2]]
    if len(sec1) < 4:
        return "." * 64
    width, height = struct.unpack_from("<HH", sec1, 0)
    stride = 24 if magic == b"RD\x03\x00" else 8
    perm_rel = 16 if magic == b"RD\x03\x00" else 0
    if width <= 0 or height <= 0 or 4 + width * height * stride > len(sec1):
        return "." * 64

    bld_blocks: set[tuple[int, int]] = set()
    b_sec = memoryview(raw_chunk)[offsets[nsec - 1] : offsets[nsec]]
    for b in _parse_buildings_section(b_sec):
        gx = b["x"] + width * 0.5
        gz = b["z"] + height * 0.5
        if -0.5 <= gx <= width + 0.5 and -0.5 <= gz <= height + 0.5:
            bx = min(7, max(0, int((gx * 8.0) // width)))
            by = min(7, max(0, int((gz * 8.0) // height)))
            bld_blocks.add((bx, by))

    out: list[str] = []
    for by in range(8):
        y0 = (by * height) // 8
        y1 = max(y0 + 1, ((by + 1) * height) // 8)
        for bx in range(8):
            x0 = (bx * width) // 8
            x1 = max(x0 + 1, ((bx + 1) * width) // 8)
            has_door = False
            cnt_l = cnt_a = cnt_g = cnt_w = 0
            for y in range(y0, y1):
                row_base = 4 + y * width * stride + perm_rel
                for x in range(x0, x1):
                    _flg, _elev, beh, col = struct.unpack_from("<4H", sec1, row_base + x * stride)
                    code = _classify_preview_tile(col, beh)
                    if code == "d":
                        has_door = True
                    elif code == "l":
                        cnt_l += 1
                    elif code == "a":
                        cnt_a += 1
                    elif code == "g":
                        cnt_g += 1
                    elif code == "w":
                        cnt_w += 1

            if has_door:
                out.append("d")
            elif (bx, by) in bld_blocks:
                out.append("b")
            elif cnt_l >= 2:
                out.append("l")
            elif cnt_a >= 4 or (cnt_a >= 2 and cnt_a >= cnt_w):
                out.append("a")
            elif cnt_g >= 3:
                out.append("g")
            elif cnt_w >= 2:
                out.append("w")
            else:
                out.append(".")
    return "".join(out)


def _find_repeated_foliage_candidates(
    width: int,
    height: int,
    tiles: list[dict[str, Any]],
    buildings: list[dict[str, Any]],
) -> set[int]:
    """Identify building/prop model_ids repeated >= 3 times over non-walkable tiles with grass/open neighbors."""
    if width <= 0 or height <= 0 or not tiles or not buildings:
        return set()
    counts = Counter(b["model_id"] for b in buildings)
    repeated_ids = {mid for mid, cnt in counts.items() if cnt >= 3}
    if not repeated_ids:
        return set()

    tile_map = {(t["x"], t["y"]): t for t in tiles}
    candidates: set[int] = set()
    for mid in repeated_ids:
        insts = [b for b in buildings if b["model_id"] == mid]
        valid_non_walkable = 0
        has_open_or_grass_surround = False
        for b in insts:
            gx = int(b["x"] + width * 0.5)
            gz = int(b["z"] + height * 0.5)
            t_here = tile_map.get((gx, gz))
            if t_here is None or t_here["walkable"]:
                continue
            valid_non_walkable += 1
            for dy in (-2, -1, 0, 1, 2):
                for dx in (-2, -1, 0, 1, 2):
                    if dx == 0 and dy == 0:
                        continue
                    nt = tile_map.get((gx + dx, gz + dy))
                    if nt is None:
                        continue
                    beh = nt["behavior"]
                    if beh in (2, 3, 4, 5, 6, 7, 11, 12, 13) or nt["walkable"]:
                        if abs(dx) <= 1 and abs(dy) <= 1:
                            has_open_or_grass_surround = True
                        elif beh in (2, 3, 4, 5, 6, 7, 11, 12, 13):
                            has_open_or_grass_surround = True
        if valid_non_walkable >= 3 and has_open_or_grass_surround:
            candidates.add(mid)
    return candidates


def _match_btx_texture(tex_name: str | None, mat_name: str, btx: BTX0File):
    """Find best matching BTX0Texture for a BMD0 material."""
    candidates: list[str] = []
    if tex_name:
        candidates.append(tex_name)
    if mat_name and mat_name != tex_name:
        candidates.append(mat_name)

    for cand in candidates:
        for t in btx.textures:
            if t.name == cand:
                return t
        cand_cf = cand.casefold()
        for t in btx.textures:
            if t.name.casefold() == cand_cf:
                return t
        cand16 = cand_cf[:16]
        for t in btx.textures:
            if t.name[:16].casefold() == cand16:
                return t
    return None


def _match_btx_palette(pal_name: str | None, tex_obj, btx: BTX0File) -> int | None:
    """Find best matching BTX0Palette index for a BMD0 material & matched texture."""
    if tex_obj.fmt == 7 or not btx.palettes:
        return None
    if pal_name:
        for p in btx.palettes:
            if p.name == pal_name:
                return p.index
        pal_cf = pal_name.casefold()
        for p in btx.palettes:
            if p.name.casefold() == pal_cf:
                return p.index
        pal16 = pal_cf[:16]
        for p in btx.palettes:
            if p.name[:16].casefold() == pal16:
                return p.index
    return tex_obj.auto_pal_index


class MapsStore:
    """Read and edit Gen 5 map headers, matrices, permission chunks, and BTX0 textures."""

    def __init__(
        self,
        rom: NDSRom,
        narc_cache: dict[str, NARCArchive] | None = None,
        cache: DiskCacheManager | None = None,
    ) -> None:
        self.rom = rom
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else {}
        self.cache = cache
        self._loc_names_cache: tuple[bytes, list[str]] | None = None
        self._headers_cache: tuple[bytes, bytes, list[dict[str, Any]]] | None = None
        self._btx_cache: dict[int, tuple[bytes, BTX0File]] = {}
        self._foliage_candidate_models: set[int] = set()
        self._m0_grid_cache: tuple[bytes, int, int, list[int | None], list[int | None]] | None = None
        self._heightmap_cache: dict[int, list[float]] = {}

    def _get_narc(self, path: str) -> NARCArchive:
        norm = path.lstrip("/")
        narc = self.narc_cache.get(norm)
        if narc is None:
            narc = self.rom.get_narc(norm)
            self.narc_cache[norm] = narc
        return narc

    def _get_location_names(self) -> list[str]:
        sys_narc = self._get_narc(SYSTEM_TEXT_NARC)
        raw = sys_narc[LOCATION_NAMES_BANK]
        if self._loc_names_cache is not None and self._loc_names_cache[0] is raw:
            return self._loc_names_cache[1]
        names = TextFile.from_bytes(raw).strings
        self._loc_names_cache = (raw, names)
        return names

    def _get_headers(self) -> list[dict[str, Any]]:
        hdr_narc = self._get_narc(MAP_HEADERS_NARC)
        sys_narc = self._get_narc(SYSTEM_TEXT_NARC)
        hdr_raw = hdr_narc[0]
        loc_raw = sys_narc[LOCATION_NAMES_BANK]
        if (
            self._headers_cache is not None
            and self._headers_cache[0] is hdr_raw
            and self._headers_cache[1] is loc_raw
        ):
            return self._headers_cache[2]

        loc_names = self._get_location_names()
        num_headers = len(hdr_raw) // MAP_HEADER_SIZE
        headers: list[dict[str, Any]] = []
        for hid in range(num_headers):
            off = hid * MAP_HEADER_SIZE
            map_type = hdr_raw[off]
            area_id = hdr_raw[off + 1]
            texture_id, matrix_id, script_id, init_script_id, text_bank_id = struct.unpack_from(
                "<5H", hdr_raw, off + 2
            )
            loc_id = hdr_raw[off + 0x1A]
            loc_name = (
                loc_names[loc_id]
                if 0 <= loc_id < len(loc_names)
                else f"Zona #{loc_id}"
            )
            headers.append(
                {
                    "header_id": hid,
                    "map_type": map_type,
                    "area_id": area_id,
                    "texture_id": texture_id,
                    "matrix_id": matrix_id,
                    "script_id": script_id,
                    "init_script_id": init_script_id,
                    "text_bank_id": text_bank_id,
                    "location_name_id": loc_id,
                    "location_name": loc_name,
                    "category": _categorize_map(map_type, matrix_id, loc_name),
                }
            )
        self._headers_cache = (hdr_raw, loc_raw, headers)
        return headers

    def _parse_raw_matrix(self, matrix_id: int) -> tuple[bool, int, int, list[int | None], list[int | None]]:
        mats = self._get_narc(MATRICES_NARC)
        if not (0 <= matrix_id < len(mats)):
            raise IndexError(f"matrix_id {matrix_id} out of range (0..{len(mats) - 1})")
        raw = mats[matrix_id]
        if len(raw) < 8:
            raise ValueError(f"Matrix {matrix_id} truncated ({len(raw)} bytes)")
        has_headers_u32, width, height = struct.unpack_from("<IHH", raw, 0)
        has_headers = bool(has_headers_u32)
        count = width * height
        expected = 8 + count * (8 if has_headers else 4)
        if len(raw) < expected:
            raise ValueError(
                f"Matrix {matrix_id} expected at least {expected} bytes, got {len(raw)}"
            )
        raw_chunks = struct.unpack_from(f"<{count}I", raw, 8)
        chunk_ids: list[int | None] = [None if c == _INVALID_ID else c for c in raw_chunks]
        if has_headers:
            raw_hdrs = struct.unpack_from(f"<{count}I", raw, 8 + count * 4)
            header_ids: list[int | None] = [None if h == _INVALID_ID else h for h in raw_hdrs]
        else:
            header_ids = [None] * count
        return has_headers, width, height, chunk_ids, header_ids

    def _get_matrix0_grid(self) -> tuple[int, int, list[int | None], list[int | None]]:
        mats = self._get_narc(MATRICES_NARC)
        raw0 = mats[0]
        if self._m0_grid_cache is not None and self._m0_grid_cache[0] is raw0:
            _, w0, h0, c0, hd0 = self._m0_grid_cache
            return w0, h0, c0, hd0
        _hh, w0, h0, c0, hd0 = self._parse_raw_matrix(0)
        self._m0_grid_cache = (raw0, w0, h0, c0, hd0)
        return w0, h0, c0, hd0

    def _nearest_matrix0_texture_id(
        self,
        mx: int,
        my: int,
        w0: int,
        h0: int,
        m0_hdrs: list[int | None],
        headers: list[dict[str, Any]],
        max_radius: int = 4,
    ) -> int | None:
        if 0 <= mx < w0 and 0 <= my < h0:
            hid0 = m0_hdrs[my * w0 + mx]
            if hid0 is not None and 0 <= hid0 < len(headers):
                return headers[hid0]["texture_id"]

        for r in range(1, max_radius + 1):
            candidates: list[tuple[int, int, int, int]] = []
            for dy in range(-r, r + 1):
                ny = my + dy
                if not (0 <= ny < h0):
                    continue
                for dx in range(-r, r + 1):
                    if max(abs(dx), abs(dy)) != r:
                        continue
                    nx = mx + dx
                    if not (0 <= nx < w0):
                        continue
                    hid = m0_hdrs[ny * w0 + nx]
                    if hid is not None and 0 <= hid < len(headers):
                        candidates.append((dx * dx + dy * dy, abs(dy), abs(dx), headers[hid]["texture_id"]))
            if candidates:
                candidates.sort()
                return candidates[0][3]
        return None

    def resolve_effective_texture_id(
        self,
        chunk_id: int,
        mx: int | None = None,
        my: int | None = None,
        header_id: int | None = None,
    ) -> int | None:
        """Resolve a valid BTX0 texture_id for a chunk, inheriting from Matrix 0 neighbors for border chunks."""
        headers = self._get_headers()
        if header_id is not None and 0 <= header_id < len(headers):
            return headers[header_id]["texture_id"]

        w0, h0, m0_chunks, m0_hdrs = self._get_matrix0_grid()

        # If Matrix 0 coordinates are supplied, check that cell and expand outward (3x3, 5x5, ...)
        if mx is not None and my is not None and 0 <= mx < w0 and 0 <= my < h0:
            tid = self._nearest_matrix0_texture_id(mx, my, w0, h0, m0_hdrs, headers, max_radius=4)
            if tid is not None:
                return tid

        # Check chunk's own assigned headers across all matrices
        chunk_headers = self._find_headers_for_chunk(chunk_id)
        if chunk_headers:
            return chunk_headers[0]["texture_id"]

        # Fallback: locate any Matrix 0 cells holding chunk_id and inherit from nearest valid neighbor
        cells_with_chunk = [
            (idx % w0, idx // w0) for idx, cid in enumerate(m0_chunks) if cid == chunk_id
        ]
        if cells_with_chunk:
            for r in range(1, 5):
                ring_tids: Counter[int] = Counter()
                for cx, cy in cells_with_chunk:
                    tid = self._nearest_matrix0_texture_id(cx, cy, w0, h0, m0_hdrs, headers, max_radius=r)
                    if tid is not None:
                        ring_tids[tid] += 1
                if ring_tids:
                    # Pick most common texture_id among nearest valid neighbors (tie-break by lowest id)
                    return min(ring_tids.items(), key=lambda kv: (-kv[1], kv[0]))[0]

        return None

    def get_matrix(self, matrix_id: int) -> dict[str, Any]:
        """Parse a map matrix (a/0/0/9[matrix_id]) with chunk and header assignments."""
        has_headers, width, height, chunk_ids, header_ids = self._parse_raw_matrix(matrix_id)
        headers = self._get_headers()
        matrix_headers = [
            {
                "header_id": h["header_id"],
                "location_name": h["location_name"],
                "map_type": h["map_type"],
                "category": h["category"],
                "texture_id": h["texture_id"],
                "text_bank_id": h["text_bank_id"],
            }
            for h in headers
            if h["matrix_id"] == matrix_id
        ]
        fallback_hdr = matrix_headers[0] if len(matrix_headers) == 1 else None

        cells: list[dict[str, Any]] = []
        for idx, cid in enumerate(chunk_ids):
            x = idx % width if width > 0 else 0
            y = idx // width if width > 0 else 0
            hid = header_ids[idx]
            hdr: dict[str, Any] | None = None
            if hid is not None and 0 <= hid < len(headers):
                hdr = headers[hid]
            elif not has_headers and cid is not None and fallback_hdr is not None:
                hdr = fallback_hdr
                hid = fallback_hdr["header_id"]

            tex_id = hdr["texture_id"] if hdr is not None else None
            if tex_id is None and cid is not None and matrix_id == 0:
                tex_id = self.resolve_effective_texture_id(cid, mx=x, my=y)

            cells.append(
                {
                    "x": x,
                    "y": y,
                    "chunk_id": cid,
                    "header_id": hid,
                    "location_name": hdr["location_name"] if hdr is not None else None,
                    "texture_id": tex_id,
                }
            )

        return {
            "matrix_id": matrix_id,
            "width": width,
            "height": height,
            "has_headers": has_headers,
            "cells": cells,
            "headers": matrix_headers,
        }

    def get_world_map(self) -> dict[str, Any]:
        """Return Matrix 0 (Unova overworld grid) and deduplicated zone catalog for all 427 headers."""
        headers = self._get_headers()
        mats = self._get_narc(MATRICES_NARC)
        chunks_narc = self._get_narc(CHUNKS_NARC)
        tex_narc = self._get_narc(TEXTURES_NARC)

        has_headers, width, height, m0_chunks, m0_hdrs = self._parse_raw_matrix(0)

        cells: list[dict[str, Any]] = []
        m0_chunks_by_hdr: dict[int, list[int]] = {}
        m0_seen_by_hdr: dict[int, set[int]] = {}

        for idx, cid in enumerate(m0_chunks):
            x = idx % width
            y = idx // width
            hid = m0_hdrs[idx] if has_headers else None
            hdr = headers[hid] if (hid is not None and 0 <= hid < len(headers)) else None
            if hid is not None and cid is not None:
                seen = m0_seen_by_hdr.setdefault(hid, set())
                if cid not in seen:
                    seen.add(cid)
                    m0_chunks_by_hdr.setdefault(hid, []).append(cid)

            tex_id = hdr["texture_id"] if hdr is not None else None
            if tex_id is None and cid is not None:
                tex_id = self.resolve_effective_texture_id(cid, mx=x, my=y)

            cells.append(
                {
                    "x": x,
                    "y": y,
                    "chunk_id": cid,
                    "header_id": hid,
                    "location_name": hdr["location_name"] if hdr is not None else None,
                    "map_type": hdr["map_type"] if hdr is not None else None,
                    "category": hdr["category"] if hdr is not None else None,
                    "texture_id": tex_id,
                    "text_bank_id": hdr["text_bank_id"] if hdr is not None else None,
                }
            )

        # Precompute chunk lists for matrices referenced by non-Matrix-0 headers
        chunks_by_matrix: dict[int, list[int]] = {}
        chunks_by_hdr_in_hh: dict[int, list[int]] = {}
        seen_by_hdr_in_hh: dict[int, set[int]] = {}
        needed_matrices = {
            h["matrix_id"] for h in headers if h["header_id"] not in m0_chunks_by_hdr
        }
        for mid in needed_matrices:
            if not (0 <= mid < len(mats)):
                continue
            hh, _mw, _mh, cids, hids = self._parse_raw_matrix(mid)
            if hh:
                for cid, hid in zip(cids, hids):
                    if cid is not None and hid is not None:
                        seen_h = seen_by_hdr_in_hh.setdefault(hid, set())
                        if cid not in seen_h:
                            seen_h.add(cid)
                            chunks_by_hdr_in_hh.setdefault(hid, []).append(cid)
            else:
                uniq: list[int] = []
                seen_c: set[int] = set()
                for cid in cids:
                    if cid is not None and cid not in seen_c:
                        seen_c.add(cid)
                        uniq.append(cid)
                chunks_by_matrix[mid] = uniq

        zones: list[dict[str, Any]] = []
        for hdr in headers:
            hid = hdr["header_id"]
            in_world = hid in m0_chunks_by_hdr
            if in_world:
                cids = list(m0_chunks_by_hdr[hid])
            elif hid in chunks_by_hdr_in_hh:
                cids = list(chunks_by_hdr_in_hh[hid])
            else:
                cids = list(chunks_by_matrix.get(hdr["matrix_id"], []))
            zones.append(
                {
                    "header_id": hid,
                    "chunk_id": cids[0] if cids else None,
                    "chunk_ids": cids,
                    "chunk_count": len(cids),
                    "matrix_id": hdr["matrix_id"],
                    "texture_id": hdr["texture_id"],
                    "script_id": hdr["script_id"],
                    "text_bank_id": hdr["text_bank_id"],
                    "location_name_id": hdr["location_name_id"],
                    "location_name": hdr["location_name"],
                    "map_type": hdr["map_type"],
                    "category": hdr["category"],
                    "in_world_map": in_world,
                }
            )

        zones.sort(key=lambda z: (not z["in_world_map"], z["header_id"]))

        # Build 8x8 mini-map previews for all valid chunks present in Matrix 0
        chunk_previews: dict[str, str] = {}
        for cid in sorted({c for c in m0_chunks if c is not None}):
            if 0 <= cid < len(chunks_narc):
                chunk_previews[str(cid)] = _build_chunk_preview(chunks_narc[cid])

        # Group contiguous named cells in Matrix 0 into region bounding boxes/labels
        m0_by_hdr: dict[int, list[dict[str, Any]]] = {}
        for cell in cells:
            if cell["chunk_id"] is not None and cell["header_id"] is not None:
                m0_by_hdr.setdefault(cell["header_id"], []).append(cell)

        region_labels: list[dict[str, Any]] = []
        for hid, clist in m0_by_hdr.items():
            pts = {(c["x"], c["y"]): c for c in clist}
            visited: set[tuple[int, int]] = set()
            for start_pt in sorted(pts):
                if start_pt in visited:
                    continue
                stack = [start_pt]
                visited.add(start_pt)
                comp: list[dict[str, Any]] = []
                while stack:
                    cx_i, cy_i = stack.pop()
                    comp.append(pts[(cx_i, cy_i)])
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nb = (cx_i + dx, cy_i + dy)
                        if nb in pts and nb not in visited:
                            visited.add(nb)
                            stack.append(nb)

                xs = [c["x"] for c in comp]
                ys = [c["y"] for c in comp]
                avg_x = round(sum(xs) / len(xs), 3)
                avg_y = round(sum(ys) / len(ys), 3)
                rep = min(
                    comp,
                    key=lambda c: ((c["x"] - avg_x) ** 2 + (c["y"] - avg_y) ** 2, c["y"], c["x"]),
                )
                region_labels.append(
                    {
                        "location_name": rep["location_name"],
                        "header_id": hid,
                        "category": rep["category"],
                        "chunk_id": rep["chunk_id"],
                        "min_x": min(xs),
                        "max_x": max(xs),
                        "min_y": min(ys),
                        "max_y": max(ys),
                        "cx": avg_x,
                        "cy": avg_y,
                        "cell_count": len(comp),
                    }
                )
        region_labels.sort(key=lambda r: (r["min_y"], r["min_x"], r["header_id"]))

        return {
            "matrix_id": 0,
            "width": width,
            "height": height,
            "cells": cells,
            "zones": zones,
            "chunk_previews": chunk_previews,
            "region_labels": region_labels,
            "total_headers": len(headers),
            "total_matrices": len(mats),
            "total_chunks": len(chunks_narc),
            "total_textures": len(tex_narc),
        }

    def _find_headers_for_chunk(self, chunk_id: int) -> list[dict[str, Any]]:
        headers = self._get_headers()
        mats = self._get_narc(MATRICES_NARC)

        matched_ids: list[int] = []
        seen_ids: set[int] = set()

        # Check Matrix 0 per-cell header assignments first
        has_h0, _w0, _h0, m0_cids, m0_hids = self._parse_raw_matrix(0)
        if has_h0:
            for cid, hid in zip(m0_cids, m0_hids):
                if cid == chunk_id and hid is not None and hid not in seen_ids:
                    seen_ids.add(hid)
                    matched_ids.append(hid)

        # Check remaining matrices referenced by headers
        matrix_to_headers: dict[int, list[int]] = {}
        for hdr in headers:
            matrix_to_headers.setdefault(hdr["matrix_id"], []).append(hdr["header_id"])

        for mid, hids in matrix_to_headers.items():
            if mid == 0 or not (0 <= mid < len(mats)):
                continue
            hh, _mw, _mh, cids, m_hids = self._parse_raw_matrix(mid)
            if hh:
                for cid, hid in zip(cids, m_hids):
                    if cid == chunk_id and hid is not None and hid not in seen_ids:
                        seen_ids.add(hid)
                        matched_ids.append(hid)
            elif chunk_id in cids:
                for hid in hids:
                    if hid not in seen_ids:
                        seen_ids.add(hid)
                        matched_ids.append(hid)

        return [
            {
                "header_id": headers[hid]["header_id"],
                "location_name": headers[hid]["location_name"],
                "texture_id": headers[hid]["texture_id"],
                "matrix_id": headers[hid]["matrix_id"],
                "text_bank_id": headers[hid]["text_bank_id"],
                "map_type": headers[hid]["map_type"],
                "category": headers[hid]["category"],
            }
            for hid in matched_ids
            if 0 <= hid < len(headers)
        ]

    def _compute_chunk_heightmap(
        self,
        chunk_id: int,
        raw: bytes | bytearray | memoryview,
        offsets: tuple[int, ...],
        width: int,
        height: int,
    ) -> list[float]:
        """Project each tile center vertically against upward-facing BMD0 sec 0 triangles."""
        total = width * height
        if total <= 0:
            return []

        cached = self._heightmap_cache.get(chunk_id)
        if cached is not None and len(cached) == total:
            return cached

        cache_key = f"c_{chunk_id}_{width}x{height}"
        if self.cache is not None:
            disk_hm = self.cache.get_json("chunk_heightmaps", cache_key)
            if isinstance(disk_hm, list) and len(disk_hm) == total:
                self._heightmap_cache[chunk_id] = disk_hm
                return disk_hm

        sec0 = memoryview(raw)[offsets[0] : offsets[1]]
        try:
            bmd = parse_bmd0(sec0, chamfer=False)
        except Exception:
            zeros = [0.0] * total
            self._heightmap_cache[chunk_id] = zeros
            return zeros

        tile_size = 16.0
        origin_x = -(width * tile_size) * 0.5
        origin_z = -(height * tile_size) * 0.5
        best_y: list[float | None] = [None] * total

        for batch in bmd.get("batches") or []:
            pos = batch["positions"]
            idx = batch["indices"]
            for i in range(0, len(idx), 3):
                i0 = idx[i] * 3
                i1 = idx[i + 1] * 3
                i2 = idx[i + 2] * 3
                ax, ay, az = pos[i0], pos[i0 + 1], pos[i0 + 2]
                bx, by, bz = pos[i1], pos[i1 + 1], pos[i1 + 2]
                cx, cy, cz = pos[i2], pos[i2 + 1], pos[i2 + 2]

                # Upward-facing triangle check (ny / |n| > 0.35)
                e1x, e1y, e1z = bx - ax, by - ay, bz - az
                e2x, e2y, e2z = cx - ax, cy - ay, cz - az
                nx = e1y * e2z - e1z * e2y
                ny = e1z * e2x - e1x * e2z
                nz = e1x * e2y - e1y * e2x
                nlen = math.sqrt(nx * nx + ny * ny + nz * nz)
                if nlen < 1e-6 or (ny / nlen) <= 0.35:
                    continue

                min_x = ax if ax < bx else bx
                if cx < min_x:
                    min_x = cx
                max_x = ax if ax > bx else bx
                if cx > max_x:
                    max_x = cx
                min_z = az if az < bz else bz
                if cz < min_z:
                    min_z = cz
                max_z = az if az > bz else bz
                if cz > max_z:
                    max_z = cz

                tx0 = max(0, int(math.floor((min_x - origin_x) / tile_size - 0.5)))
                tx1 = min(width - 1, int(math.ceil((max_x - origin_x) / tile_size - 0.5)))
                tz0 = max(0, int(math.floor((min_z - origin_z) / tile_size - 0.5)))
                tz1 = min(height - 1, int(math.ceil((max_z - origin_z) / tile_size - 0.5)))
                if tx0 > tx1 or tz0 > tz1:
                    continue

                v0x, v0z = bx - ax, bz - az
                v1x, v1z = cx - ax, cz - az
                denom = v0x * v1z - v1x * v0z
                if abs(denom) < 1e-6:
                    continue
                inv_denom = 1.0 / denom

                for ty in range(tz0, tz1 + 1):
                    pz = origin_z + (ty + 0.5) * tile_size
                    v2z = pz - az
                    row_off = ty * width
                    for tx in range(tx0, tx1 + 1):
                        px = origin_x + (tx + 0.5) * tile_size
                        v2x = px - ax
                        u = (v2x * v1z - v1x * v2z) * inv_denom
                        if u < -1e-4 or u > 1.0001:
                            continue
                        v = (v0x * v2z - v2x * v0z) * inv_denom
                        if v < -1e-4 or (u + v) > 1.0001:
                            continue
                        y_val = ay + u * (by - ay) + v * (cy - ay)
                        if y_val < 200.0:
                            cell_idx = row_off + tx
                            prev = best_y[cell_idx]
                            if prev is None or y_val > prev:
                                best_y[cell_idx] = y_val

        heightmap = [round(v, 2) if v is not None else 0.0 for v in best_y]
        self._heightmap_cache[chunk_id] = heightmap
        if self.cache is not None:
            self.cache.put_json("chunk_heightmaps", cache_key, heightmap)
        return heightmap

    def get_map_chunk(self, chunk_id: int) -> dict[str, Any]:
        """Parse a map chunk (a/0/0/8[chunk_id]) into permissions tiles, buildings, and headers."""
        chunks_narc = self._get_narc(CHUNKS_NARC)
        if not (0 <= chunk_id < len(chunks_narc)):
            raise IndexError(f"chunk_id {chunk_id} out of range (0..{len(chunks_narc) - 1})")

        raw = chunks_narc[chunk_id]
        magic, nsec, offsets = _parse_chunk_sections(raw)
        magic_tag = magic[:2].decode("ascii", errors="replace")

        width = 0
        height = 0
        tiles: list[dict[str, Any]] = []
        trailing_bytes = 0
        editable = False

        if magic in (b"WB\x03\x00", b"GC\x04\x00", b"RD\x03\x00") and nsec >= 2:
            sec1 = memoryview(raw)[offsets[1] : offsets[2]]
            if len(sec1) >= 4:
                width, height = struct.unpack_from("<HH", sec1, 0)
                stride = 24 if magic == b"RD\x03\x00" else 8
                perm_rel = 16 if magic == b"RD\x03\x00" else 0
                grid_end = 4 + width * height * stride
                if width > 0 and height > 0 and grid_end <= len(sec1):
                    editable = True
                    trailing_bytes = len(sec1) - grid_end
                    heightmap = self._compute_chunk_heightmap(chunk_id, raw, offsets, width, height)
                    floor_gaps = _IRAS_FLOOR_GAPS.get(chunk_id, ()) if self.rom.game_code == "IRAS" else ()
                    tiles = []
                    for y in range(height):
                        row_off = y * width
                        for x in range(width):
                            off = 4 + (row_off + x) * stride + perm_rel
                            flags, elevation, behavior, collision = struct.unpack_from(
                                "<4H", sec1, off
                            )
                            if (x, y) in floor_gaps:
                                collision |= 0x01
                            tiles.append(
                                {
                                    "x": x,
                                    "y": y,
                                    "elevation": elevation,
                                    "ground_y": heightmap[row_off + x],
                                    "flags": flags,
                                    "behavior": behavior,
                                    "collision": collision,
                                    "walkable": _is_tile_walkable(collision, behavior),
                                    "is_tall_grass": _is_tile_tall_grass(collision, behavior),
                                    "is_water": _is_tile_water(collision, behavior),
                                    "tile_kind": _classify_tile_kind(collision, behavior),
                                }
                            )

        buildings: list[dict[str, Any]] = []
        if nsec >= 2:
            b_sec = memoryview(raw)[offsets[nsec - 1] : offsets[nsec]]
            buildings = _parse_buildings_section(b_sec)

        repeated_foliage_ids = _find_repeated_foliage_candidates(width, height, tiles, buildings)
        if repeated_foliage_ids:
            self._foliage_candidate_models.update(repeated_foliage_ids)
        for b in buildings:
            b["is_foliage_candidate"] = b["model_id"] in repeated_foliage_ids

        chunk_headers = self._find_headers_for_chunk(chunk_id)
        if chunk_headers:
            default_texture_id = chunk_headers[0]["texture_id"]
        else:
            eff_tid = self.resolve_effective_texture_id(chunk_id)
            default_texture_id = eff_tid if eff_tid is not None else 0

        return {
            "chunk_id": chunk_id,
            "magic": magic_tag,
            "num_sections": nsec,
            "width": width,
            "height": height,
            "editable": editable,
            "trailing_bytes": trailing_bytes,
            "tiles": tiles,
            "buildings": buildings,
            "foliage_candidate_model_ids": sorted(repeated_foliage_ids),
            "headers": chunk_headers,
            "default_texture_id": default_texture_id,
        }

    def update_map_chunk(self, chunk_id: int, updates: list[dict[str, Any]]) -> dict[str, Any]:
        """Patch 8-byte permission tiles inside sec 1 of a/0/0/8[chunk_id] verbatim."""
        chunks_narc = self._get_narc(CHUNKS_NARC)
        if not (0 <= chunk_id < len(chunks_narc)):
            raise IndexError(f"chunk_id {chunk_id} out of range (0..{len(chunks_narc) - 1})")

        raw = bytearray(chunks_narc[chunk_id])
        magic, nsec, offsets = _parse_chunk_sections(raw)
        if magic not in (b"WB\x03\x00", b"GC\x04\x00", b"RD\x03\x00") or nsec < 2:
            raise ValueError(
                f"Chunk {chunk_id} ({magic[:2].decode('ascii', errors='replace')}) has no editable tile grid"
            )

        sec1_start, sec1_end = offsets[1], offsets[2]
        if sec1_end - sec1_start < 4:
            raise ValueError(f"Chunk {chunk_id} sec 1 truncated")
        width, height = struct.unpack_from("<HH", raw, sec1_start)
        stride = 24 if magic == b"RD\x03\x00" else 8
        perm_rel = 16 if magic == b"RD\x03\x00" else 0
        if width <= 0 or height <= 0 or sec1_start + 4 + width * height * stride > sec1_end:
            raise ValueError(f"Chunk {chunk_id} has invalid grid dimensions {width}x{height}")

        for item in updates:
            x = int(item["x"])
            y = int(item["y"])
            if not (0 <= x < width and 0 <= y < height):
                raise IndexError(
                    f"Tile ({x}, {y}) out of range for chunk {chunk_id} ({width}x{height})"
                )
            tile_off = sec1_start + 4 + (y * width + x) * stride + perm_rel
            flags, elevation, behavior, collision = struct.unpack_from("<4H", raw, tile_off)
            if "flags" in item and item["flags"] is not None:
                flags = int(item["flags"]) & 0xFFFF
            if "elevation" in item and item["elevation"] is not None:
                elevation = int(item["elevation"]) & 0xFFFF
            if "behavior" in item and item["behavior"] is not None:
                behavior = int(item["behavior"]) & 0xFFFF
            if "collision" in item and item["collision"] is not None:
                collision = int(item["collision"]) & 0xFFFF
            struct.pack_into("<4H", raw, tile_off, flags, elevation, behavior, collision)

        chunks_narc[chunk_id] = bytes(raw)
        return self.get_map_chunk(chunk_id)

    def _get_btx0(self, texture_id: int) -> tuple[NARCArchive, BTX0File]:
        tex_narc = self._get_narc(TEXTURES_NARC)
        if not (0 <= texture_id < len(tex_narc)):
            raise IndexError(
                f"texture_id {texture_id} out of range (0..{len(tex_narc) - 1})"
            )
        raw = tex_narc[texture_id]
        cached = self._btx_cache.get(texture_id)
        if cached is not None and cached[0] is raw:
            return tex_narc, cached[1]
        btx = BTX0File.from_bytes(raw)
        self._btx_cache[texture_id] = (raw, btx)
        return tex_narc, btx

    def list_textures(self, texture_id: int) -> dict[str, Any]:
        """List all textures and palettes inside BTX0 archive a/0/1/4[texture_id]."""
        _narc, btx = self._get_btx0(texture_id)
        summary = btx.to_summary_dict()
        return {
            "texture_id": texture_id,
            "textures": summary["textures"],
            "palettes": summary["palettes"],
        }

    def render_texture_png(
        self,
        texture_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 2,
    ) -> bytes:
        """Render a single BTX0 texture entry to RGBA PNG bytes."""
        _narc, btx = self._get_btx0(texture_id)
        return btx.render_texture_png(tex_index, pal_index=pal_index, scale=scale)

    def render_texture_hd_png(
        self,
        texture_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 2,
    ) -> bytes:
        """Render a CIELAB bilateral filtered HD texture PNG."""
        _narc, btx = self._get_btx0(texture_id)
        return btx.render_texture_hd_png(tex_index, pal_index=pal_index, scale=scale)

    def render_texture_normal_png(
        self,
        texture_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render a tangent-space Sobel/Scharr normal map PNG."""
        _narc, btx = self._get_btx0(texture_id)
        return btx.render_texture_normal_png(tex_index, pal_index=pal_index, scale=scale)

    def render_texture_emissive_with_flag(
        self,
        texture_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
    ) -> tuple[bytes, bool]:
        """Render night emissive mask PNG plus `has_emissive` flag."""
        _narc, btx = self._get_btx0(texture_id)
        return btx.render_texture_emissive_with_flag(tex_index, pal_index=pal_index, scale=scale)

    def render_texture_emissive_png(
        self,
        texture_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render a night emissive mask PNG."""
        _narc, btx = self._get_btx0(texture_id)
        return btx.render_texture_emissive_png(tex_index, pal_index=pal_index, scale=scale)

    def replace_texture_png(
        self,
        texture_id: int,
        tex_index: int,
        png_bytes: bytes,
        pal_index: int | None = None,
        update_palette: bool = True,
    ) -> dict[str, Any]:
        """Replace a BTX0 texture from PNG bytes and store updated BTX0 into narc_cache['a/0/1/4']."""
        tex_narc, btx = self._get_btx0(texture_id)
        result = btx.replace_texture_from_png(
            tex_index,
            png_bytes,
            pal_index=pal_index,
            update_palette=update_palette,
        )
        updated_bytes = btx.to_bytes()
        tex_narc[texture_id] = updated_bytes
        self._btx_cache[texture_id] = (updated_bytes, btx)
        return {
            "texture_id": texture_id,
            **result,
        }

    def get_chunk_mesh3d(
        self,
        chunk_id: int,
        texture_id: int | None = None,
        apply_chamfer: bool = False,
    ) -> dict[str, Any]:
        """Parse sec 0 BMD0 3D geometry of a map chunk and bind BTX0 textures."""
        chunks_narc = self._get_narc(CHUNKS_NARC)
        if not (0 <= chunk_id < len(chunks_narc)):
            raise IndexError(f"chunk_id {chunk_id} out of range (0..{len(chunks_narc) - 1})")

        raw = chunks_narc[chunk_id]
        magic, nsec, offsets = _parse_chunk_sections(raw)
        sec0 = memoryview(raw)[offsets[0] : offsets[1]]
        bmd = parse_bmd0(sec0, chamfer=False)

        grid_w = 32
        grid_h = 32
        if magic in (b"WB\x03\x00", b"GC\x04\x00", b"RD\x03\x00") and nsec >= 2:
            sec1 = memoryview(raw)[offsets[1] : offsets[2]]
            if len(sec1) >= 4:
                gw, gh = struct.unpack_from("<HH", sec1, 0)
                if gw > 0 and gh > 0:
                    grid_w, grid_h = gw, gh

        chunk_headers = self._find_headers_for_chunk(chunk_id)
        default_texture_id = (
            chunk_headers[0]["texture_id"]
            if chunk_headers
            else self.resolve_effective_texture_id(chunk_id)
        )
        resolved_tex_id = (
            texture_id
            if texture_id is not None
            else (default_texture_id if default_texture_id is not None else self.resolve_effective_texture_id(chunk_id))
        )

        btx: BTX0File | None = None
        if texture_id is not None:
            _narc, btx = self._get_btx0(texture_id)
        elif resolved_tex_id is not None:
            tex_narc = self._get_narc(TEXTURES_NARC)
            if 0 <= resolved_tex_id < len(tex_narc):
                _narc, btx = self._get_btx0(resolved_tex_id)

        if btx is None and bmd.get("has_embedded_tex0"):
            tex0_off = bmd["embedded_tex0_offset"]
            if tex0_off is not None and tex0_off < len(sec0):
                tex0_slice = bytes(sec0[tex0_off:])
                wrapped = b"BTX0" + struct.pack("<HHIHHI", 0xFEFF, 1, 20 + len(tex0_slice), 16, 1, 20) + tex0_slice
                btx = BTX0File.from_bytes(wrapped)

        # Pre-match textures to identify foliage/cutout batches before topological edge chamfer
        non_solid_tex_names: set[str] = set()
        batch_semantics: list[tuple[Any, int | None, dict[str, Any] | None]] = []
        for batch in bmd["batches"]:
            tex_obj = None
            pal_idx = None
            sem = None
            if btx is not None:
                tex_obj = _match_btx_texture(batch["tex_name"], batch["material_name"], btx)
                if tex_obj is not None:
                    pal_idx = _match_btx_palette(batch["pal_name"], tex_obj, btx)
                    sem = btx.analyze_texture_semantics(tex_obj.index, pal_index=pal_idx)
                    if sem["is_foliage_color"] or sem["zero_alpha_frac"] >= 0.40:
                        if batch.get("tex_name"):
                            non_solid_tex_names.add(batch["tex_name"].casefold())
                        non_solid_tex_names.add(tex_obj.name.casefold())
            batch_semantics.append((tex_obj, pal_idx, sem))

        if apply_chamfer:
            apply_edge_chamfer_to_bmd(bmd, skip_tex_names=non_solid_tex_names)

        textures_out: list[dict[str, Any]] = []
        seen_tex_keys: set[str] = set()
        batches_out: list[dict[str, Any]] = []
        matched_batches = 0

        for batch, (tex_obj, pal_idx, sem) in zip(bmd["batches"], batch_semantics):
            tex_key: str | None = None
            is_foliage = False
            if tex_obj is not None and sem is not None:
                matched_batches += 1
                is_foliage = bool(sem["is_foliage_color"])
                rs = bool(batch["repeat_s"])
                rt = bool(batch["repeat_t"])
                fs = bool(batch["flip_s"])
                ft = bool(batch["flip_t"])
                pal_tag = str(pal_idx) if pal_idx is not None else "none"
                tex_key = f"t{tex_obj.index}_p{pal_tag}_r{int(rs)}{int(rt)}_f{int(fs)}{int(ft)}"
                if tex_key not in seen_tex_keys:
                    seen_tex_keys.add(tex_key)
                    url: str | None = None
                    if resolved_tex_id is not None:
                        url = f"/api/textures/{resolved_tex_id}/{tex_obj.index}.png?scale=1"
                        if pal_idx is not None:
                            url += f"&pal_index={pal_idx}"
                    has_emissive = bool(sem["has_emissive"])
                    textures_out.append(
                        {
                            "tex_key": tex_key,
                            "tex_index": tex_obj.index,
                            "pal_index": pal_idx,
                            "name": tex_obj.name,
                            "width": tex_obj.width,
                            "height": tex_obj.height,
                            "repeat_s": rs,
                            "repeat_t": rt,
                            "flip_s": fs,
                            "flip_t": ft,
                            "url": url,
                            "hd_url": f"{url}&hd=1" if url else None,
                            "normal_url": f"{url}&map=normal" if url else None,
                            "emissive_url": f"{url}&map=emissive" if (url and has_emissive) else None,
                            "has_emissive": has_emissive,
                            "alpha_mode": sem["alpha_mode"],
                            "is_foliage_tex": bool(sem["is_foliage_color"]),
                        }
                    )

            foliage_center = compute_batch_bounds_center(batch) if is_foliage else None
            batches_out.append(
                {
                    "material_name": batch["material_name"],
                    "tex_name": batch["tex_name"],
                    "tex_key": tex_key,
                    "alpha": batch["alpha"],
                    "cull_mode": batch["cull_mode"],
                    "cull_bits": batch.get("cull_bits", 2),
                    "has_gx_normals": batch.get("has_gx_normals", False),
                    "is_foliage": is_foliage,
                    "foliage_center": foliage_center,
                    "vertex_count": batch["vertex_count"],
                    "triangle_count": batch["triangle_count"],
                    "positions": batch["positions"],
                    "normals": batch["normals"],
                    "uvs": batch["uvs"],
                    "colors": batch["colors"],
                    "indices": batch["indices"],
                }
            )

        tile_size = 16.0
        tile_mapping = {
            "origin_x": -(grid_w * tile_size) * 0.5,
            "origin_z": -(grid_h * tile_size) * 0.5,
            "tile_size": tile_size,
            "grid_width": grid_w,
            "grid_height": grid_h,
        }

        return {
            "chunk_id": chunk_id,
            "texture_id": resolved_tex_id,
            "default_texture_id": default_texture_id,
            "model_name": bmd["model_name"],
            "vertex_count": bmd["vertex_count"],
            "triangle_count": bmd["triangle_count"],
            "matched_batches": matched_batches,
            "total_batches": len(batches_out),
            "bounds": bmd["bounds"],
            "tile_mapping": tile_mapping,
            "textures": textures_out,
            "batches": batches_out,
            "headers": chunk_headers,
        }
