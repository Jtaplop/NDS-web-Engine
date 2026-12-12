"""Gen 5 BW1 Wild Encounters (a/1/2/6) and Battle Combatant Builder (stats + learnset moves)."""

from __future__ import annotations

import random
import struct
from typing import Any

from .maps import MAP_HEADER_SIZE, MapsStore
from .moves import MovesStore
from .narc import NARCArchive
from .nds_rom import NDSRom
from .pokemon import PokemonStore
from .profiles import BW1_PROFILE, RomProfile

ENCOUNTERS_NARC = "a/1/2/6"
SEASON_BLOCK_SIZE = 232

_GRASS_WEIGHTS: tuple[int, ...] = (20, 20, 10, 10, 10, 10, 5, 5, 4, 4, 1, 1)
_WATER_WEIGHTS: tuple[int, ...] = (60, 30, 5, 4, 1)
_BATTLE_STATS = {1: "atk", 2: "def_", 3: "spa", 4: "spd", 5: "spe"}

_TERRAIN_TABLES: tuple[tuple[str, int, int, tuple[int, ...]], ...] = (
    ("grass", 8, 12, _GRASS_WEIGHTS),
    ("dark_grass", 56, 12, _GRASS_WEIGHTS),
    ("rustling_grass", 104, 12, _GRASS_WEIGHTS),
    ("surf", 152, 5, _WATER_WEIGHTS),
    ("rippling_surf", 172, 5, _WATER_WEIGHTS),
    ("fishing", 192, 5, _WATER_WEIGHTS),
    ("rippling_fishing", 212, 5, _WATER_WEIGHTS),
)


def compute_gen5_stats(base_stats: dict[str, Any], level: int, iv: int = 15) -> dict[str, int]:
    """Compute Gen 5 Pokémon stats at `level` from base stats (neutral nature, uniform IV)."""
    lv = max(1, min(100, int(level)))
    hp_base = int(base_stats.get("hp", 50))
    hp = ((2 * hp_base + iv) * lv) // 100 + lv + 10

    def _other(key: str, alt_key: str | None = None) -> int:
        val = base_stats.get(key)
        if val is None and alt_key is not None:
            val = base_stats.get(alt_key)
        b = int(val if val is not None else 50)
        return max(5, ((2 * b + iv) * lv) // 100 + 5)

    return {
        "hp": hp,
        "atk": _other("atk"),
        "def_": _other("def_", "def"),
        "spa": _other("spa"),
        "spd": _other("spd"),
        "spe": _other("spe"),
    }


class EncountersStore:
    """Parse BW1 wild encounter tables (a/1/2/6) and build full Gen 5 battle combatants."""

    def __init__(
        self,
        rom: NDSRom,
        maps_store: MapsStore,
        pokemon_store: PokemonStore,
        moves_store: MovesStore,
        profile: RomProfile = BW1_PROFILE,
        narc_cache: dict[str, NARCArchive] | None = None,
    ) -> None:
        self.rom = rom
        self.maps_store = maps_store
        self.pokemon_store = pokemon_store
        self.moves_store = moves_store
        self.profile = profile
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else maps_store.narc_cache

        self._header_enc_ids: list[int] | None = None
        self._type_names: dict[int, str] | None = None
        self._move_cache: dict[int, dict[str, Any]] = {}
        self._pokemon_cache: dict[int, dict[str, Any]] = {}

    def _get_narc(self, path: str) -> NARCArchive:
        norm = path.lstrip("/")
        narc = self.narc_cache.get(norm)
        if narc is None:
            narc = self.rom.get_narc(norm)
            self.narc_cache[norm] = narc
        return narc

    def _get_type_names(self) -> dict[int, str]:
        if self._type_names is None:
            meta = self.pokemon_store.get_metadata()
            self._type_names = {int(t["id"]): str(t["name"]) for t in meta.get("types", [])}
        return self._type_names

    def _get_pokemon_cached(self, species_id: int) -> dict[str, Any]:
        cached = self._pokemon_cache.get(species_id)
        if cached is None:
            cached = self.pokemon_store.get_pokemon(species_id)
            self._pokemon_cache[species_id] = cached
        return cached

    def _get_move_cached(self, move_id: int) -> dict[str, Any]:
        cached = self._move_cache.get(move_id)
        if cached is None:
            m = self.moves_store.get_move(move_id)
            type_names = self._get_type_names()
            cached = {
                "id": int(m["id"]),
                "name": str(m["name"]),
                "type": int(m["type"]),
                "type_name": type_names.get(int(m["type"]), str(m.get("type_name", "Normal"))),
                "category": int(m["category"]),
                "category_name": str(m.get("category_name", "Físico")),
                "power": int(m["power"]),
                "accuracy": int(m["accuracy"]),
                "pp": int(m["pp"]),
                "max_pp": int(m["pp"]),
                "priority": int(m.get("priority", 0)),
            }
            if m["category"] == 0 and m["quality"] == 2:  # Pure stat-stage move
                cached["target"] = m["target"]
                cached["stat_changes"] = [
                    {"stat": _BATTLE_STATS[m[f"stat{i}"]], "stages": m[f"stat{i}_delta"]}
                    for i in (1, 2, 3)
                    if m[f"stat{i}"] in _BATTLE_STATS and m[f"stat{i}_delta"]
                ]
            self._move_cache[move_id] = cached
        return dict(cached)

    def _get_header_encounter_id(self, header_id: int) -> int | None:
        if self._header_enc_ids is None:
            hdr_raw = self._get_narc(self.profile.map_headers_narc)[0]
            count = len(hdr_raw) // MAP_HEADER_SIZE
            self._header_enc_ids = [
                struct.unpack_from("<H", hdr_raw, hid * MAP_HEADER_SIZE + 0x14)[0]
                for hid in range(count)
            ]
        if 0 <= header_id < len(self._header_enc_ids):
            eid = self._header_enc_ids[header_id]
            return None if eid == 0xFFFF else eid
        return None

    def _resolve_encounter_source(self, header_id: int) -> tuple[int, int, str, bool]:
        """Return (resolved_header_id, encounter_id, zone_name, is_fallback)."""
        headers = self.maps_store._get_headers()
        enc_narc = self._get_narc(ENCOUNTERS_NARC)
        hdr = headers[header_id] if 0 <= header_id < len(headers) else None
        zone_name = hdr["location_name"] if hdr is not None else f"Zona #{header_id}"

        eid = self._get_header_encounter_id(header_id)
        if eid is not None and 0 <= eid < len(enc_narc):
            return header_id, eid, zone_name, False

        # Try another header with the exact same location_name (e.g. Cueva Electrorroca entrance H194 -> 1F H195)
        if hdr is not None:
            for other in headers:
                ohid = other["header_id"]
                if other["location_name"] == zone_name:
                    oeid = self._get_header_encounter_id(ohid)
                    if oeid is not None and 0 <= oeid < len(enc_narc):
                        return ohid, oeid, zone_name, True

        # Final fallback: Ruta 1 (header 317 -> encounter_id 77)
        fallback_hid = 317
        fallback_eid = self._get_header_encounter_id(fallback_hid)
        if fallback_eid is None or not (0 <= fallback_eid < len(enc_narc)):
            fallback_eid = 0
        return fallback_hid, fallback_eid, zone_name, True

    def get_zone_encounters(self, header_id: int, season: int = 0) -> dict[str, Any]:
        """Return parsed wild encounter slots for `header_id` and `season` (0..3)."""
        res_hid, eid, zone_name, is_fallback = self._resolve_encounter_source(header_id)
        enc_narc = self._get_narc(ENCOUNTERS_NARC)
        raw = enc_narc[eid]

        num_seasons = max(1, len(raw) // SEASON_BLOCK_SIZE)
        season_idx = max(0, min(num_seasons - 1, int(season)))
        base_off = season_idx * SEASON_BLOCK_SIZE
        block = memoryview(raw)[base_off : base_off + SEASON_BLOCK_SIZE]

        rates = {
            "grass": block[0],
            "dark_grass": block[1],
            "rustling_grass": block[2],
            "surf": block[3],
            "rippling_surf": block[4],
            "fishing": block[5],
            "rippling_fishing": block[6],
        }

        tables: dict[str, list[dict[str, Any]]] = {}
        for tname, rel_off, slot_count, weights in _TERRAIN_TABLES:
            slots: list[dict[str, Any]] = []
            for idx in range(slot_count):
                sp_form, min_lv, max_lv = struct.unpack_from("<HBB", block, rel_off + idx * 4)
                species_id = sp_form & 0x7FF
                form_id = (sp_form >> 11) & 0x1F
                if species_id <= 0 or species_id > 649:
                    continue
                p_info = self._get_pokemon_cached(species_id)
                slots.append(
                    {
                        "slot": idx,
                        "species_id": species_id,
                        "form_id": form_id,
                        "name": p_info["name"],
                        "min_level": min_lv,
                        "max_level": max_lv,
                        "weight": weights[idx],
                    }
                )
            tables[tname] = slots

        return {
            "header_id": header_id,
            "resolved_header_id": res_hid,
            "encounter_id": eid,
            "zone_name": zone_name,
            "season": season_idx,
            "has_seasonal_tables": num_seasons >= 4,
            "is_fallback": is_fallback,
            "rates": rates,
            "tables": tables,
        }

    def build_pokemon_combatant(
        self,
        species_id: int,
        level: int,
        hp_ratio: float = 1.0,
    ) -> dict[str, Any]:
        """Build a full Gen 5 combatant dict with real ROM stats, types, sprites, and up to 4 moves."""
        p = self._get_pokemon_cached(species_id)
        type_names = self._get_type_names()
        stats = compute_gen5_stats(p.get("base_stats") or p, level)
        max_hp = stats["hp"]
        cur_hp = max(1, min(max_hp, int(round(max_hp * hp_ratio))))

        t1 = int(p.get("type1", 0))
        t2 = int(p.get("type2", t1))
        type_ids = [t1] if t2 == t1 else [t1, t2]
        types = [type_names.get(tid, f"Tipo {tid}") for tid in type_ids]

        # Select up to 4 latest moves learned at or below `level` (deduplicated)
        learnset = p.get("learnset") or []
        eligible = [entry for entry in learnset if int(entry.get("level", 1)) <= level]
        if not eligible and learnset:
            eligible = learnset[:2]

        selected_ids: list[int] = []
        seen_ids: set[int] = set()
        for entry in reversed(eligible):
            mid = int(entry["move_id"])
            if mid not in seen_ids:
                seen_ids.add(mid)
                selected_ids.append(mid)
                if len(selected_ids) >= 4:
                    break
        selected_ids.reverse()

        moves = [self._get_move_cached(mid) for mid in selected_ids]
        # Ensure at least one damaging move if all learned moves are status (fallback Tackle = 33)
        if not moves or all(m["power"] == 0 for m in moves):
            tackle = self._get_move_cached(33)
            if len(moves) < 4:
                moves.insert(0, tackle)
            else:
                moves[0] = tackle

        return {
            "species_id": species_id,
            "name": str(p["name"]),
            "level": int(level),
            "type_ids": type_ids,
            "types": types,
            "stats": stats,
            "max_hp": max_hp,
            "hp": cur_hp,
            "catch_rate": int(p.get("catch_rate", 45)),
            "base_exp": int(p.get("base_exp", 64)),
            "moves": moves,
            "sprite_front_url": f"/api/sprites/{species_id}/image.png?view=front&scale=3",
            "sprite_back_url": f"/api/sprites/{species_id}/image.png?view=back&scale=3",
            "sprite_url": f"/api/sprites/{species_id}/image.png?view=front&scale=2",
        }

    def roll_wild_pokemon(
        self,
        header_id: int,
        terrain: str = "grass",
        season: int = 0,
    ) -> dict[str, Any]:
        """Roll a weighted random wild Pokémon from `header_id` and build its combatant data."""
        enc = self.get_zone_encounters(header_id, season=season)
        tables = enc["tables"]
        slots = tables.get(terrain) or []
        resolved_terrain = terrain
        if not slots:
            for fallback_t in ("grass", "dark_grass", "surf", "rustling_grass", "fishing"):
                if tables.get(fallback_t):
                    slots = tables[fallback_t]
                    resolved_terrain = fallback_t
                    break

        if not slots:
            # Ultimate safety fallback: Patrat Lv.3
            combatant = self.build_pokemon_combatant(504, 3)
        else:
            weights = [max(1, int(s["weight"])) for s in slots]
            picked = random.choices(slots, weights=weights, k=1)[0]
            lo = max(1, int(picked["min_level"]))
            hi = max(lo, int(picked["max_level"]))
            lv = random.randint(lo, hi)
            combatant = self.build_pokemon_combatant(int(picked["species_id"]), lv)

        return {
            **combatant,
            "header_id": header_id,
            "encounter_id": enc["encounter_id"],
            "zone_name": enc["zone_name"],
            "terrain": resolved_terrain,
            "season": enc["season"],
            "is_fallback": enc["is_fallback"],
        }
