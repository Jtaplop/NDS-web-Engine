"""Gen 5 BW1 Overworld Events parser (a/1/2/5): warps, NPC spawns, palettes, triggers, and dialogues."""

from __future__ import annotations

from collections import Counter
import re
import struct
from typing import Any

from .btx0 import BTX0File
from .cache_manager import DiskCacheManager
from .gen5_text import TextFile
from .maps import MAP_HEADER_SIZE, MapsStore
from .narc import NARCArchive
from .nds_rom import NDSRom
from .profiles import BW1_PROFILE, RomProfile

# Arriving at a warp faces away from the direction used to enter it.
_WARP_ARRIVAL_FACING = {1: "north", 2: "south", 3: "west", 4: "east"}

_CMD_TAG_RE = re.compile(r"\{CMD:([0-9A-Fa-f]{4})(?::[^}]*)?\}")
_ANY_TAG_RE = re.compile(r"\{(?:CMD|U):[^}]*\}")
_WHITESPACE_RE = re.compile(r"\s+")
_PUNCT_ONLY_RE = re.compile(r"^[\W_¡!¿?.,;:…\-]+$", re.UNICODE)

# Deterministic curated Gen 5 overworld fallback palettes (always valid #RRGGBB)
_FALLBACK_PALETTES: tuple[dict[str, str], ...] = (
    {"hair": "#2E3A59", "top": "#2D6CDF", "bottom": "#333A4A", "skin": "#F2C59B"},
    {"hair": "#E6C75A", "top": "#57A84A", "bottom": "#E88B3A", "skin": "#F5CCA4"},
    {"hair": "#8C582B", "top": "#D94E4E", "bottom": "#425B84", "skin": "#F0C298"},
    {"hair": "#3B2F2F", "top": "#F2F4F8", "bottom": "#4C6A92", "skin": "#EBB88D"},
    {"hair": "#B86B35", "top": "#3CA39B", "bottom": "#3A4454", "skin": "#F2C59B"},
    {"hair": "#4E3A63", "top": "#E07A38", "bottom": "#2E3B4E", "skin": "#F4C9A1"},
    {"hair": "#262B34", "top": "#C44569", "bottom": "#303952", "skin": "#E8B78C"},
    {"hair": "#9C6D3B", "top": "#4A8FE7", "bottom": "#576574", "skin": "#F2C59B"},
)


def _rgb_hex(rgb: tuple[int, int, int]) -> str:
    return f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"


def _is_skin_rgb(r: int, g: int, b: int) -> bool:
    return r >= 175 and 115 <= g <= r - 8 and 75 <= b <= g - 4 and (r - b) >= 24


def _color_dist_sq(a: tuple[int, int, int], b: tuple[int, int, int]) -> int:
    dr = a[0] - b[0]
    dg = a[1] - b[1]
    db = a[2] - b[2]
    return dr * dr + dg * dg + db * db


def _clean_dialogue_line(raw_text: str) -> str:
    """Convert raw Gen 5 decrypted text with {CMD:...} tags into clean Spanish dialogue."""
    if not raw_text:
        return ""

    def _replace_cmd(match: re.Match[str]) -> str:
        cmd = match.group(1).upper()
        if cmd == "0100":
            return "Entrenador"
        if cmd == "0101":
            return "Pokémon"
        if cmd == "0103":
            return "ese tipo"
        if cmd in ("0108", "0109"):
            return "objeto"
        if cmd in ("BE00", "BE01", "BE02", "FF00"):
            return " "
        return ""

    text = _CMD_TAG_RE.sub(_replace_cmd, raw_text)
    text = _ANY_TAG_RE.sub("", text)
    text = text.replace("\r", " ").replace("\n", " ")
    text = _WHITESPACE_RE.sub(" ", text).strip()
    # Fix accidental double punctuation or space before punctuation from stripped tags
    text = re.sub(r"\s+([,.;:!?])", r"\1", text)
    return text


def _extract_palette_from_btx(btx: BTX0File) -> dict[str, str] | None:
    """Extract {hair, top, bottom, skin} hex colors from the front-facing frame of an OW BTX0."""
    if not btx.textures:
        return None

    # Pick the front-facing frame among the first 6 textures (most skin-like pixels)
    max_probe = min(6, len(btx.textures))
    best_ti = 0
    best_skin_score = -1
    decoded_frames: dict[int, tuple[int, int, list[tuple[int, int, int, int]]]] = {}

    for ti in range(max_probe):
        tex = btx.textures[ti]
        try:
            pixels = btx.decode_texture_rgba(ti)
        except Exception:
            continue
        w, h = tex.width, tex.height
        if len(pixels) < w * h or w <= 0 or h <= 0:
            continue
        decoded_frames[ti] = (w, h, pixels)
        skin_cnt = sum(
            1 for r, g, b, a in pixels if a >= 128 and _is_skin_rgb(r, g, b)
        )
        if skin_cnt > best_skin_score:
            best_skin_score = skin_cnt
            best_ti = ti

    if best_ti not in decoded_frames:
        return None

    w, h, pixels = decoded_frames[best_ti]

    # Detect opaque chroma-key background when all 4 corners share the exact same opaque RGB
    corners = [
        pixels[0],
        pixels[w - 1],
        pixels[(h - 1) * w],
        pixels[(h - 1) * w + (w - 1)],
    ]
    bg_rgb: tuple[int, int, int] | None = None
    if all(c[3] >= 128 for c in corners):
        c0 = corners[0][:3]
        if all(c[:3] == c0 for c in corners[1:]):
            bg_rgb = c0

    def _is_fg(px: tuple[int, int, int, int]) -> bool:
        if px[3] < 128:
            return False
        if bg_rgb is not None and px[:3] == bg_rgb:
            return False
        return True

    xs: list[int] = []
    ys: list[int] = []
    for y in range(h):
        row = y * w
        for x in range(w):
            if _is_fg(pixels[row + x]):
                xs.append(x)
                ys.append(y)

    if not ys:
        return None

    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    bh = max(1, y1 - y0 + 1)

    def _band_counter(
        yr0: int,
        yr1: int,
        *,
        skin_only: bool = False,
        exclude_skin: bool = False,
        min_luma_sum: int = 80,
    ) -> Counter[tuple[int, int, int]]:
        counts: Counter[tuple[int, int, int]] = Counter()
        y_start = max(y0, yr0)
        y_end = min(y1, yr1)
        for y in range(y_start, y_end + 1):
            row = y * w
            for x in range(x0, x1 + 1):
                px = pixels[row + x]
                if not _is_fg(px):
                    continue
                r, g, b, _ = px
                if r + g + b < min_luma_sum:
                    continue
                is_sk = _is_skin_rgb(r, g, b)
                if skin_only and not is_sk:
                    continue
                if exclude_skin and is_sk:
                    continue
                counts[(r, g, b)] += 1
        return counts

    def _pick_color(
        counts: Counter[tuple[int, int, int]],
        avoid: list[tuple[int, int, int]] | None = None,
    ) -> tuple[int, int, int] | None:
        if not counts:
            return None
        ranked = counts.most_common(8)
        if avoid:
            for rgb, _ in ranked:
                if all(_color_dist_sq(rgb, a) >= 1200 for a in avoid):
                    return rgb
        return ranked[0][0]

    # 1. Skin: face band (18%..56% of sprite height)
    skin_counts = _band_counter(
        y0 + int(bh * 0.18), y0 + int(bh * 0.56), skin_only=True, min_luma_sum=120
    )
    if not skin_counts:
        skin_counts = _band_counter(y0, y1, skin_only=True, min_luma_sum=120)
    skin_rgb = _pick_color(skin_counts) or (242, 197, 155)

    # 2. Hair / hat: top 36% of sprite height
    hair_counts = _band_counter(
        y0, y0 + int(bh * 0.36), exclude_skin=True, min_luma_sum=70
    )
    if not hair_counts:
        hair_counts = _band_counter(y0, y0 + int(bh * 0.45), exclude_skin=True, min_luma_sum=40)
    hair_rgb = _pick_color(hair_counts)

    # 3. Torso / top: 44%..76% of sprite height
    top_counts = _band_counter(
        y0 + int(bh * 0.44), y0 + int(bh * 0.76), exclude_skin=True, min_luma_sum=75
    )
    if not top_counts:
        top_counts = _band_counter(y0 + int(bh * 0.35), y1, exclude_skin=True, min_luma_sum=40)
    top_rgb = _pick_color(top_counts, avoid=[hair_rgb] if hair_rgb else None)

    # 4. Bottom / pants / shoes: 72%..100% of sprite height
    bot_counts = _band_counter(
        y0 + int(bh * 0.72), y1, exclude_skin=True, min_luma_sum=65
    )
    if not bot_counts:
        bot_counts = _band_counter(y0 + int(bh * 0.65), y1, exclude_skin=True, min_luma_sum=35)
    avoid_bot = [c for c in (top_rgb,) if c is not None]
    bot_rgb = _pick_color(bot_counts, avoid=avoid_bot)

    # Overall foreground fallback if any band was empty
    all_counts = _band_counter(y0, y1, exclude_skin=True, min_luma_sum=55)
    fallback_rgb = _pick_color(all_counts) or (74, 143, 231)

    return {
        "hair": _rgb_hex(hair_rgb or fallback_rgb),
        "top": _rgb_hex(top_rgb or fallback_rgb),
        "bottom": _rgb_hex(bot_rgb or top_rgb or fallback_rgb),
        "skin": _rgb_hex(skin_rgb),
    }


class EventsStore:
    """Parse per-zone overworld events (warps, NPCs, palettes, triggers) and zone dialogues."""

    def __init__(
        self,
        rom: NDSRom,
        maps_store: MapsStore,
        profile: RomProfile = BW1_PROFILE,
        narc_cache: dict[str, NARCArchive] | None = None,
        cache: DiskCacheManager | None = None,
    ) -> None:
        self.rom = rom
        self.maps_store = maps_store
        self.profile = profile
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else maps_store.narc_cache
        self.cache = cache

        self._raw_cache: dict[int, dict[str, Any]] = {}
        self._resolved_cache: dict[int, dict[str, Any]] = {}
        self._header_events_ids: list[int] | None = None
        self._sprite_table: dict[int, int] | None = None
        self._palette_cache: dict[int, dict[str, str]] = {}
        self._dialogue_cache: dict[int, list[str]] = {}

    def _get_narc(self, path: str) -> NARCArchive:
        norm = path.lstrip("/")
        narc = self.narc_cache.get(norm)
        if narc is None:
            narc = self.rom.get_narc(norm)
            self.narc_cache[norm] = narc
        return narc

    def _get_header_events_id(self, header_id: int) -> int | None:
        if self._header_events_ids is None:
            hdr_narc = self._get_narc(self.profile.map_headers_narc)
            hdr_raw = hdr_narc[0]
            num_headers = len(hdr_raw) // MAP_HEADER_SIZE
            self._header_events_ids = [
                struct.unpack_from("<H", hdr_raw, hid * MAP_HEADER_SIZE + 22)[0]
                for hid in range(num_headers)
            ]
        if 0 <= header_id < len(self._header_events_ids):
            return self._header_events_ids[header_id]
        return None

    def _get_sprite_table(self) -> dict[int, int]:
        """Parse BW1 Overworld Sprite Info Table (a/0/4/8): sprite_id -> a/0/4/9 file_idx."""
        if self._sprite_table is not None:
            return self._sprite_table

        table: dict[int, int] = {}
        tbl_path = self.profile.overworld_sprites_table_narc
        if tbl_path and tbl_path in self.rom.path_to_id:
            try:
                tbl_narc = self._get_narc(tbl_path)
                if len(tbl_narc) > 0:
                    raw = tbl_narc[0]
                    if len(raw) >= 4:
                        count = struct.unpack_from("<I", raw, 0)[0]
                        max_recs = (len(raw) - 4) // 28
                        for i in range(min(count, max_recs)):
                            off = 4 + i * 28
                            sid = struct.unpack_from("<H", raw, off)[0]
                            fidx = struct.unpack_from("<I", raw, off + 16)[0]
                            table[sid] = fidx
            except Exception:
                pass
        self._sprite_table = table
        return table

    def get_sprite_palette(self, sprite_id: int) -> dict[str, str]:
        """Return {hair, top, bottom, skin} #RRGGBB palette for an overworld sprite_id."""
        cached = self._palette_cache.get(sprite_id)
        if cached is not None:
            return dict(cached)

        cache_key = f"spr_{sprite_id}"
        if self.cache is not None:
            disk_pal = self.cache.get_json("ow_palettes", cache_key)
            if isinstance(disk_pal, dict) and all(
                k in disk_pal for k in ("hair", "top", "bottom", "skin")
            ):
                self._palette_cache[sprite_id] = disk_pal
                return dict(disk_pal)

        palette: dict[str, str] | None = None
        spr_path = self.profile.overworld_sprites_narc
        if spr_path and spr_path in self.rom.path_to_id:
            fidx = self._get_sprite_table().get(sprite_id)
            if fidx is not None:
                try:
                    spr_narc = self._get_narc(spr_path)
                    if 0 <= fidx < len(spr_narc):
                        raw = spr_narc[fidx]
                        if len(raw) >= 16 and raw[:4] == b"BTX0":
                            btx = BTX0File.from_bytes(raw)
                            palette = _extract_palette_from_btx(btx)
                except Exception:
                    palette = None

        if palette is None:
            palette = dict(_FALLBACK_PALETTES[sprite_id % len(_FALLBACK_PALETTES)])

        self._palette_cache[sprite_id] = palette
        if self.cache is not None:
            self.cache.put_json("ow_palettes", cache_key, palette)
        return dict(palette)

    def _filter_and_dedupe_npcs(self, npcs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Apply profile.default_world_flags filter and deduplicate NPCs sharing the same (x, y) tile."""
        hidden_flags = set(self.profile.default_world_flags)
        visible: list[dict[str, Any]] = [
            n for n in npcs if n["flag"] == 0 or n["flag"] not in hidden_flags
        ]

        # Deduplicate conflicting story-duplicate NPCs sharing exact (x, y) within the same zone:
        # prefer flag == 0 first, then lowest id.
        by_tile: dict[tuple[int, int], dict[str, Any]] = {}
        order: list[tuple[int, int]] = []
        for npc in visible:
            key = (npc["x"], npc["y"])
            prev = by_tile.get(key)
            if prev is None:
                by_tile[key] = npc
                order.append(key)
            else:
                prev_rank = (0 if prev["flag"] == 0 else 1, prev["id"])
                cur_rank = (0 if npc["flag"] == 0 else 1, npc["id"])
                if cur_rank < prev_rank:
                    by_tile[key] = npc

        return [by_tile[k] for k in order]

    def _parse_raw_events(self, header_id: int) -> dict[str, Any]:
        cached = self._raw_cache.get(header_id)
        if cached is not None:
            return cached

        ev_id = self._get_header_events_id(header_id)
        ev_narc = self._get_narc(self.profile.events_narc)
        if ev_id is None or not (0 <= ev_id < len(ev_narc)):
            empty = {"header_id": header_id, "events_id": ev_id, "warps": [], "npcs": [], "triggers": []}
            self._raw_cache[header_id] = empty
            return empty

        raw = ev_narc[ev_id]
        if len(raw) < 8:
            empty = {"header_id": header_id, "events_id": ev_id, "warps": [], "npcs": [], "triggers": []}
            self._raw_cache[header_id] = empty
            return empty

        n_furn, n_npc, n_warp, n_trig = struct.unpack_from("<4B", raw, 4)
        pos = 8

        # Furniture / signposts (20 bytes each)
        pos += n_furn * 20

        # NPCs (36 bytes each = 18 uint16)
        raw_npcs: list[dict[str, Any]] = []
        for _ in range(n_npc):
            if pos + 36 > len(raw):
                break
            rec = struct.unpack_from("<18H", raw, pos)
            elev_fx32 = struct.unpack_from("<i", raw, pos + 32)[0]
            pos += 36
            gx = rec[14]
            gy = rec[15]
            sprite_id = rec[1]
            raw_npcs.append(
                {
                    "id": rec[0],
                    "sprite_id": sprite_id,
                    "movement_type": rec[2],
                    "event_type": rec[3],
                    "flag": rec[4],
                    "script_id": rec[5],
                    "facing": rec[6],  # 0=north, 1=south, 2=west, 3=east
                    "sight_range": rec[7],
                    "x_leash": rec[10],
                    "y_leash": rec[11],
                    "x": gx,
                    "y": gy,
                    "elevation_raw": rec[16],
                    "elevation": round(elev_fx32 / 65536.0, 3),
                    "matrix_x": gx // 32,
                    "matrix_y": gy // 32,
                    "local_x": gx % 32,
                    "local_y": gy % 32,
                    "palette": self.get_sprite_palette(sprite_id),
                }
            )

        npcs = self._filter_and_dedupe_npcs(raw_npcs)

        # Warps (20 bytes each = 10 uint16)
        warps: list[dict[str, Any]] = []
        for i in range(n_warp):
            if pos + 20 > len(raw):
                break
            rec = struct.unpack_from("<10H", raw, pos)
            pos += 20
            dest_header_id = rec[0]
            dest_warp_id = rec[1]
            flags = rec[2]
            gx = rec[4] // 16
            gy = rec[6] // 16
            warps.append(
                {
                    "index": i,
                    "dest_header_id": dest_header_id,
                    "dest_warp_id": dest_warp_id,
                    "contact_direction": flags & 0xFF,
                    "transition_type": (flags >> 8) & 0xFF,
                    "x": gx,
                    "y": gy,
                    "exact_x": round(rec[4] / 16.0, 2),
                    "exact_y": round(rec[6] / 16.0, 2),
                    "elevation": rec[5],
                    "width": max(1, rec[7]),
                    "height": max(1, rec[8]),
                    "matrix_x": gx // 32,
                    "matrix_y": gy // 32,
                    "local_x": gx % 32,
                    "local_y": gy % 32,
                }
            )

        # Triggers (22 bytes each = 11 uint16)
        triggers: list[dict[str, Any]] = []
        for i in range(n_trig):
            if pos + 22 > len(raw):
                break
            rec = struct.unpack_from("<11H", raw, pos)
            pos += 22
            gx = rec[5]
            gy = rec[6]
            triggers.append(
                {
                    "index": i,
                    "script_id": rec[0],
                    "x": gx,
                    "y": gy,
                    "width": max(1, rec[7]),
                    "height": max(1, rec[8]),
                    "matrix_x": gx // 32,
                    "matrix_y": gy // 32,
                    "local_x": gx % 32,
                    "local_y": gy % 32,
                }
            )

        parsed = {
            "header_id": header_id,
            "events_id": ev_id,
            "warps": warps,
            "npcs": npcs,
            "triggers": triggers,
        }
        self._raw_cache[header_id] = parsed
        return parsed

    def get_zone_dialogues(self, header_id: int, limit: int = 16) -> list[str]:
        """Return up to `limit` clean Spanish dialogue strings from a/0/0/3[header.text_bank_id]."""
        cached = self._dialogue_cache.get(header_id)
        if cached is not None:
            return list(cached[:limit])

        headers = self.maps_store._get_headers()
        if not (0 <= header_id < len(headers)):
            return []

        text_bank_id = headers[header_id].get("text_bank_id")
        dlg_path = self.profile.dialogue_text_narc
        if text_bank_id is None or not dlg_path or dlg_path not in self.rom.path_to_id:
            self._dialogue_cache[header_id] = []
            return []

        lines: list[str] = []
        seen: set[str] = set()
        try:
            dlg_narc = self._get_narc(dlg_path)
            if 0 <= text_bank_id < len(dlg_narc):
                tf = TextFile.from_bytes(dlg_narc[text_bank_id])
                for raw_s in tf.strings:
                    cleaned = _clean_dialogue_line(raw_s)
                    if len(cleaned) < 6 or _PUNCT_ONLY_RE.match(cleaned):
                        continue
                    if cleaned in seen:
                        continue
                    seen.add(cleaned)
                    lines.append(cleaned)
                    if len(lines) >= 32:
                        break
        except Exception:
            lines = []

        self._dialogue_cache[header_id] = lines
        return list(lines[:limit])

    def get_zone_events(self, header_id: int) -> dict[str, Any]:
        """Return {header_id, events_id, warps, npcs, triggers} with resolved warp destinations."""
        cached = self._resolved_cache.get(header_id)
        if cached is not None:
            return cached

        raw_ev = self._parse_raw_events(header_id)
        headers = self.maps_store._get_headers()

        resolved_warps: list[dict[str, Any]] = []
        for w in raw_ev["warps"]:
            item = dict(w)
            dhid = w["dest_header_id"]
            dw_idx = w["dest_warp_id"]

            dest_hdr = headers[dhid] if 0 <= dhid < len(headers) else None
            dest_matrix_id = dest_hdr["matrix_id"] if dest_hdr is not None else 0
            dest_location_name = dest_hdr["location_name"] if dest_hdr is not None else f"Zona #{dhid}"
            dest_category = dest_hdr["category"] if dest_hdr is not None else "Zona"

            dest_x = 0
            dest_y = 0
            dest_mx = 0
            dest_my = 0
            dest_lx = 4
            dest_ly = 4
            dest_contact_dir = 0
            dest_chunk_id: int | None = None

            if dest_hdr is not None:
                # Resolve destination warp coordinates from target header's events
                target_ev = self._parse_raw_events(dhid)
                if 0 <= dw_idx < len(target_ev["warps"]):
                    tw = target_ev["warps"][dw_idx]
                    dest_x = tw["x"]
                    dest_y = tw["y"]
                    dest_mx = tw["matrix_x"]
                    dest_my = tw["matrix_y"]
                    dest_lx = tw["local_x"]
                    dest_ly = tw["local_y"]
                    dest_contact_dir = tw["contact_direction"]

                # Resolve destination chunk_id in dest_matrix_id
                try:
                    hh, mw, mh, cids, hids = self.maps_store._parse_raw_matrix(dest_matrix_id)
                    if 0 <= dest_mx < mw and 0 <= dest_my < mh:
                        dest_chunk_id = cids[dest_my * mw + dest_mx]
                    if dest_chunk_id is None and hh:
                        for idx_c, (c, hi) in enumerate(zip(cids, hids)):
                            if hi == dhid and c is not None:
                                dest_chunk_id = c
                                dest_mx = idx_c % mw
                                dest_my = idx_c // mw
                                break
                    if dest_chunk_id is None:
                        for idx_c, c in enumerate(cids):
                            if c is not None:
                                dest_chunk_id = c
                                dest_mx = idx_c % mw
                                dest_my = idx_c // mw
                                break
                except Exception:
                    dest_chunk_id = None

            item["dest_location_name"] = dest_location_name
            item["dest_category"] = dest_category
            item["dest_matrix_id"] = dest_matrix_id
            item["dest_chunk_id"] = dest_chunk_id
            item["dest_x"] = dest_x
            item["dest_y"] = dest_y
            item["dest_matrix_x"] = dest_mx
            item["dest_matrix_y"] = dest_my
            item["dest_local_x"] = dest_lx
            item["dest_local_y"] = dest_ly
            item["dest_contact_direction"] = dest_contact_dir
            item["dest_facing"] = _WARP_ARRIVAL_FACING.get(dest_contact_dir)
            resolved_warps.append(item)

        result = {
            "header_id": header_id,
            "events_id": raw_ev["events_id"],
            "warps": resolved_warps,
            "npcs": list(raw_ev["npcs"]),
            "triggers": list(raw_ev["triggers"]),
        }
        self._resolved_cache[header_id] = result
        return result

    def get_chunk_events(
        self,
        header_id: int,
        matrix_x: int | None = None,
        matrix_y: int | None = None,
    ) -> dict[str, Any]:
        """Return events for header_id, optionally filtered to a specific Matrix cell (matrix_x, matrix_y)."""
        ev = self.get_zone_events(header_id)
        if matrix_x is None or matrix_y is None:
            return ev
        return {
            "header_id": header_id,
            "events_id": ev["events_id"],
            "warps": [w for w in ev["warps"] if w["matrix_x"] == matrix_x and w["matrix_y"] == matrix_y],
            "npcs": [n for n in ev["npcs"] if n["matrix_x"] == matrix_x and n["matrix_y"] == matrix_y],
            "triggers": [t for t in ev["triggers"] if t["matrix_x"] == matrix_x and t["matrix_y"] == matrix_y],
        }
