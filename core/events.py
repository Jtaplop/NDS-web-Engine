"""Gen 5 BW1 Overworld Events parser (a/1/2/5): warps, NPC spawns, triggers, and signposts."""

from __future__ import annotations

import struct
from typing import Any

from .maps import MAP_HEADER_SIZE, MapsStore
from .narc import NARCArchive
from .nds_rom import NDSRom
from .profiles import BW1_PROFILE, RomProfile


class EventsStore:
    """Parse per-zone overworld events (warps, NPCs, triggers) from a/1/2/5."""

    def __init__(
        self,
        rom: NDSRom,
        maps_store: MapsStore,
        profile: RomProfile = BW1_PROFILE,
        narc_cache: dict[str, NARCArchive] | None = None,
    ) -> None:
        self.rom = rom
        self.maps_store = maps_store
        self.profile = profile
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else maps_store.narc_cache

        self._raw_cache: dict[int, dict[str, Any]] = {}
        self._resolved_cache: dict[int, dict[str, Any]] = {}
        self._header_events_ids: list[int] | None = None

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
        npcs: list[dict[str, Any]] = []
        for i in range(n_npc):
            if pos + 36 > len(raw):
                break
            rec = struct.unpack_from("<18H", raw, pos)
            pos += 36
            gx = rec[14]
            gy = rec[15]
            npcs.append(
                {
                    "id": rec[0],
                    "sprite_id": rec[1],
                    "movement_type": rec[2],
                    "flag": rec[4],
                    "script_id": rec[5],
                    "facing": rec[6],  # 0=north, 1=south, 2=west, 3=east
                    "x": gx,
                    "y": gy,
                    "elevation": rec[16],
                    "matrix_x": gx // 32,
                    "matrix_y": gy // 32,
                    "local_x": gx % 32,
                    "local_y": gy % 32,
                }
            )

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

                # Resolve destination chunk_id in dest_matrix_id
                try:
                    _hh, mw, mh, cids, _hids = self.maps_store._parse_raw_matrix(dest_matrix_id)
                    if 0 <= dest_mx < mw and 0 <= dest_my < mh:
                        dest_chunk_id = cids[dest_my * mw + dest_mx]
                    if dest_chunk_id is None:
                        for c in cids:
                            if c is not None:
                                dest_chunk_id = c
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
