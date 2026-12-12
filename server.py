"""HD 3D NDS Pokemon Web Runner - Local HTTP Server & Cached ROM REST API."""

from __future__ import annotations

import argparse
import array
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import struct
import sys
import threading
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse
import webbrowser

from core.buildings import BuildingStore
from core.cache_manager import DiskCacheManager, compute_rom_id
from core.encounters import EncountersStore
from core.events import EventsStore
from core.maps import MapsStore
from core.moves import MovesStore
from core.narc import NARCArchive
from core.nds_rom import NDSRom
from core.overworld_sprites import OverworldSpritesStore
from core.pokemon import PokemonStore
from core.profiles import RomProfile, detect_rom_profile, read_rom_header_info
from core.scripts import ScriptsStore
from core.sprites import SpritesStore

ROOT_DIR = Path(__file__).resolve().parent
WEB_DIR = ROOT_DIR / "web"
CONFIG_PATH = ROOT_DIR / "config.json"

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")

_SAMPLE_PARTY_SPEC: tuple[tuple[int, int, float], ...] = (
    (495, 12, 1.00),  # Snivy
    (498, 12, 0.92),  # Tepig
    (501, 12, 1.00),  # Oshawott
    (506, 10, 0.85),  # Lillipup
    (519, 11, 1.00),  # Pidove
    (522, 13, 0.78),  # Blitzle
)

_FEATURED_PLACES: tuple[dict[str, Any], ...] = (
    {
        "id": "pueblo_arcilla",
        "name": "Pueblo Arcilla",
        "category": "Pueblo",
        "chunk_id": 0,
        "header_id": 389,
        "matrix_id": 0,
        "mx": 24,
        "my": 23,
        "tile_x": 15,
        "tile_y": 15,
    },
    {
        "id": "ruta_1_hierba",
        "name": "Ruta 1 (Hierba)",
        "category": "Ruta",
        "chunk_id": 3,
        "header_id": 317,
        "matrix_id": 0,
        "mx": 24,
        "my": 22,
        "tile_x": 20,
        "tile_y": 19,
    },
    {
        "id": "ciudad_gres",
        "name": "Ciudad Gres",
        "category": "Ciudad",
        "chunk_id": 11,
        "header_id": 6,
        "matrix_id": 0,
        "mx": 23,
        "my": 18,
        "tile_x": 17,
        "tile_y": 16,
    },
    {
        "id": "ciudad_porcelana",
        "name": "Ciudad Porcelana",
        "category": "Ciudad",
        "chunk_id": 115,
        "header_id": 37,
        "matrix_id": 8,
        "mx": 0,
        "my": 0,
        "tile_x": 16,
        "tile_y": 16,
    },
    {
        "id": "ciudad_mayolica",
        "name": "Ciudad Mayólica",
        "category": "Ciudad",
        "chunk_id": 38,
        "header_id": 62,
        "matrix_id": 0,
        "mx": 12,
        "my": 13,
        "tile_x": 16,
        "tile_y": 21,
    },
    {
        "id": "cueva_electrorroca",
        "name": "Cueva Electrorroca",
        "category": "Cueva",
        "chunk_id": 300,
        "header_id": 195,
        "matrix_id": 23,
        "mx": 0,
        "my": 0,
        "tile_x": 16,
        "tile_y": 15,
    },
    {
        "id": "ruta_13",
        "name": "Ruta 13",
        "category": "Ruta",
        "chunk_id": 85,
        "header_id": 370,
        "matrix_id": 0,
        "mx": 21,
        "my": 5,
        "tile_x": 16,
        "tile_y": 15,
    },
)

_STORY_LOCATIONS: dict[str, dict[str, Any]] = {
    "house_2f": {
        "id": "house_2f",
        "name": "Tu Habitación (2ª Planta)",
        "category": "Interior",
        "chunk_id": 505,
        "header_id": 391,
        "matrix_id": 40,
        "mx": 0,
        "my": 0,
        "tile_x": 5,
        "tile_y": 5,
    },
    "house_1f": {
        "id": "house_1f",
        "name": "Casa del Jugador (1ª Planta)",
        "category": "Interior",
        "chunk_id": 504,
        "header_id": 390,
        "matrix_id": 39,
        "mx": 0,
        "my": 0,
        "tile_x": 6,
        "tile_y": 7,
    },
    "pueblo_arcilla": {
        "id": "pueblo_arcilla",
        "name": "Pueblo Arcilla",
        "category": "Pueblo",
        "chunk_id": 0,
        "header_id": 389,
        "matrix_id": 0,
        "mx": 24,
        "my": 23,
        "tile_x": 15,
        "tile_y": 15,
    },
    "lab_encina": {
        "id": "lab_encina",
        "name": "Laboratorio de la Prof.ª Encina",
        "category": "Interior",
        "chunk_id": 506,
        "header_id": 396,
        "matrix_id": 42,
        "mx": 0,
        "my": 0,
        "tile_x": 7,
        "tile_y": 7,
    },
    "ruta_1": {
        "id": "ruta_1",
        "name": "Ruta 1",
        "category": "Ruta",
        "chunk_id": 3,
        "header_id": 317,
        "matrix_id": 0,
        "mx": 24,
        "my": 22,
        "tile_x": 20,
        "tile_y": 19,
    },
    "pueblo_terracota": {
        "id": "pueblo_terracota",
        "name": "Pueblo Terracota",
        "category": "Pueblo",
        "chunk_id": 5,
        "header_id": 397,
        "matrix_id": 0,
        "mx": 24,
        "my": 20,
        "tile_x": 16,
        "tile_y": 16,
    },
    "pokecenter_terracota": {
        "id": "pokecenter_terracota",
        "name": "Centro Pokémon (Pueblo Terracota)",
        "category": "Interior",
        "chunk_id": 489,
        "header_id": 398,
        "matrix_id": 13,
        "mx": 0,
        "my": 0,
        "tile_x": 6,
        "tile_y": 10,
    },
    "ciudad_gres": {
        "id": "ciudad_gres",
        "name": "Ciudad Gres",
        "category": "Ciudad",
        "chunk_id": 11,
        "header_id": 6,
        "matrix_id": 0,
        "mx": 23,
        "my": 18,
        "tile_x": 17,
        "tile_y": 16,
    },
    "ciudad_porcelana": {
        "id": "ciudad_porcelana",
        "name": "Ciudad Porcelana",
        "category": "Ciudad",
        "chunk_id": 115,
        "header_id": 37,
        "matrix_id": 8,
        "mx": 0,
        "my": 0,
        "tile_x": 17,
        "tile_y": 13,
    },
    "ciudad_mayolica": {
        "id": "ciudad_mayolica",
        "name": "Ciudad Mayólica",
        "category": "Ciudad",
        "chunk_id": 38,
        "header_id": 62,
        "matrix_id": 0,
        "mx": 12,
        "my": 13,
        "tile_x": 16,
        "tile_y": 21,
    },
    "cueva_electrorroca": {
        "id": "cueva_electrorroca",
        "name": "Cueva Electrorroca",
        "category": "Cueva",
        "chunk_id": 300,
        "header_id": 195,
        "matrix_id": 23,
        "mx": 0,
        "my": 0,
        "tile_x": 16,
        "tile_y": 15,
    },
}

_RE_MATRIX = re.compile(r"^/api/matrix/(\d+)$")
_RE_CHUNK = re.compile(r"^/api/chunk/(\d+)$")
_RE_CHUNK_MESH = re.compile(r"^/api/chunk/(\d+)/mesh3d$")
_RE_BUILDING_MESH = re.compile(r"^/api/building/(\d+)/mesh3d$")
_RE_BUILDING_TEX = re.compile(r"^/api/building/(\d+)/tex/(\d+)\.png$")
_RE_TEXTURE = re.compile(r"^/api/(?:maps/)?textures/(\d+)/(\d+)\.png$")
_RE_EVENTS = re.compile(r"^/api/events/(\d+)$")
_RE_ENCOUNTERS = re.compile(r"^/api/encounters/(\d+)$")
_RE_SPRITE_PNG = re.compile(r"^/api/sprites/(\d+)/image\.png$")
_RE_OW_SPRITE_SHEET = re.compile(r"^/api/overworld-sprites/(\d+)/sheet\.png$")


def _load_config() -> dict[str, Any]:
    if CONFIG_PATH.is_file():
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {
        "rom_path": r"J:\Emuladores\Own Pokemon\Game\5596 - Pokemon - Edicion Blanca (Spain) (NDSi Enhanced) [b].nds",
        "host": "127.0.0.1",
        "port": 8780,
    }


def _parse_int_param(qs: dict[str, list[str]], key: str, default: int | None = None) -> int | None:
    vals = qs.get(key)
    if not vals or vals[0] == "":
        return default
    try:
        return int(vals[0])
    except ValueError:
        return default


def _parse_bool_param(qs: dict[str, list[str]], key: str, default: bool = False) -> bool:
    vals = qs.get(key)
    if not vals or vals[0] == "":
        return default
    return vals[0].strip().lower() in ("1", "true", "yes", "on")


_PFM1_MAGIC = b"PFM1"
_PFM1_VERSION = 1
_IS_BIG_ENDIAN = sys.byteorder != "little"


def _pack_f32(values: list[float] | None) -> bytes:
    if not values:
        return b""
    arr = array.array("f", values)
    if _IS_BIG_ENDIAN:
        arr.byteswap()
    return arr.tobytes()


def _pack_indices(values: list[int] | None, vert_count: int) -> tuple[bytes, str]:
    if not values:
        return b"", "u16"
    use_u32 = vert_count > 65535 or max(values) > 65535
    if use_u32:
        arr = array.array("I", values)
        if _IS_BIG_ENDIAN:
            arr.byteswap()
        return arr.tobytes(), "u32"
    arr = array.array("H", values)
    if _IS_BIG_ENDIAN:
        arr.byteswap()
    return arr.tobytes(), "u16"


# Mesh v2 includes native per-texture alpha modes in both JSON and PFM1 metadata.
_CHUNK_MESH_CACHE = "mesh_chunk_v2"
_BUILDING_MESH_CACHE = "mesh_bld_v2"
_BINARY_MESH_CACHE = "mesh3d_bin_v2"


def serialize_mesh3d_pfm1(mesh_data: dict[str, Any]) -> bytes:
    """Serialize a mesh3d dict into a 4-byte-aligned PFM1 binary packet."""
    blob_parts: list[bytes] = []
    blob_offset = 0

    def _append_aligned(raw: bytes) -> int:
        nonlocal blob_offset
        off = blob_offset
        blob_parts.append(raw)
        blob_offset += len(raw)
        pad = (-blob_offset) & 3
        if pad:
            blob_parts.append(b"\x00" * pad)
            blob_offset += pad
        return off

    meta_batches: list[dict[str, Any]] = []
    for batch in mesh_data.get("batches") or []:
        positions = batch.get("positions") or []
        normals = batch.get("normals") or []
        uvs = batch.get("uvs") or []
        colors = batch.get("colors") or []
        indices = batch.get("indices") or []
        vert_count = batch.get("vertex_count") or (len(positions) // 3)

        buffers: dict[str, dict[str, Any]] = {}
        if positions:
            raw = _pack_f32(positions)
            buffers["positions"] = {"offset": _append_aligned(raw), "count": len(positions), "type": "f32"}
        if normals:
            raw = _pack_f32(normals)
            buffers["normals"] = {"offset": _append_aligned(raw), "count": len(normals), "type": "f32"}
        if uvs:
            raw = _pack_f32(uvs)
            buffers["uvs"] = {"offset": _append_aligned(raw), "count": len(uvs), "type": "f32"}
        if colors:
            raw = _pack_f32(colors)
            buffers["colors"] = {"offset": _append_aligned(raw), "count": len(colors), "type": "f32"}
        if indices:
            raw, idx_type = _pack_indices(indices, vert_count)
            buffers["indices"] = {"offset": _append_aligned(raw), "count": len(indices), "type": idx_type}

        b_meta = {
            k: v
            for k, v in batch.items()
            if k not in ("positions", "normals", "uvs", "colors", "indices")
        }
        b_meta["buffers"] = buffers
        meta_batches.append(b_meta)

    meta = {k: v for k, v in mesh_data.items() if k != "batches"}
    meta["batches"] = meta_batches

    meta_bytes = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    meta_pad = (-len(meta_bytes)) & 3
    if meta_pad:
        meta_bytes += b" " * meta_pad

    blob_bytes = b"".join(blob_parts)
    header = struct.pack("<4sIII", _PFM1_MAGIC, _PFM1_VERSION, len(meta_bytes), len(blob_bytes))
    return header + meta_bytes + blob_bytes


class RunnerBackend:
    """Thread-safe, read-only NDS ROM backend with in-memory JSON and PNG caches."""

    def __init__(self, rom_path: str) -> None:
        self.rom_path = os.path.abspath(rom_path)
        self.lock = threading.RLock()
        self.rom = NDSRom(self.rom_path)
        self.header_info = read_rom_header_info(self.rom)
        self.profile: RomProfile = detect_rom_profile(self.rom)

        self.rom_id = compute_rom_id(self.rom)
        self.cache = DiskCacheManager(self.rom_id, version="native_px_v2")
        self.narc_cache: dict[str, NARCArchive] = {}
        self.maps = MapsStore(self.rom, narc_cache=self.narc_cache, cache=self.cache)
        self.buildings = BuildingStore(self.rom, profile=self.profile, narc_cache=self.narc_cache)
        self.events = EventsStore(
            self.rom,
            self.maps,
            profile=self.profile,
            narc_cache=self.narc_cache,
            cache=self.cache,
        )
        self.scripts = ScriptsStore(
            self.rom,
            self.maps,
            profile=self.profile,
            narc_cache=self.narc_cache,
        )
        self.pokemon = PokemonStore(self.rom, narc_cache=self.narc_cache)
        self.moves = MovesStore(self.rom, narc_cache=self.narc_cache)
        self.encounters = EncountersStore(
            self.rom,
            self.maps,
            self.pokemon,
            self.moves,
            profile=self.profile,
            narc_cache=self.narc_cache,
        )
        self.sprites = SpritesStore(self.rom, narc_cache=self.narc_cache)
        self.overworld_sprites = OverworldSpritesStore(
            self.rom,
            profile=self.profile,
            narc_cache=self.narc_cache,
            cache=self.cache,
        )

        # Serialized response caches (bytes) for near-instant serving
        self._sample_pokemon_json: bytes | None = None
        self._png_cache: dict[tuple[Any, ...], bytes] = {}

    def get_status(self) -> dict[str, Any]:
        return {
            "ok": True,
            "rom_title": self.header_info["title"],
            "game_code": self.header_info["game_code"],
            "maker_code": self.header_info["maker_code"],
            "rom_filename": os.path.basename(self.rom_path),
            "profile": self.profile.to_dict(),
            "player_sprite_id": self.overworld_sprites.player_sprite_id,
            "start": {
                "chunk_id": self.profile.start_chunk_id,
                "header_id": self.profile.start_header_id,
                "matrix_id": self.profile.start_matrix_id,
                "matrix_x": self.profile.start_matrix_x,
                "matrix_y": self.profile.start_matrix_y,
                "tile_x": self.profile.start_tile_x,
                "tile_y": self.profile.start_tile_y,
                "location_name": self.profile.start_location_label,
            },
            "featured_places": list(_FEATURED_PLACES),
            "story_locations": {k: dict(v) for k, v in _STORY_LOCATIONS.items()},
        }

    def get_world_bytes(self) -> bytes:
        cached = self.cache.get_bytes("world", "world")
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes("world", "world")
            if cached is None:
                data = self.maps.get_world_map()
                cached = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                self.cache.put_bytes("world", "world", cached)
            return cached

    def get_matrix_bytes(self, matrix_id: int) -> bytes:
        key = f"m_{matrix_id}"
        cached = self.cache.get_bytes("matrix", key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes("matrix", key)
            if cached is None:
                data = self.maps.get_matrix(matrix_id)
                cached = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                self.cache.put_bytes("matrix", key, cached)
            return cached

    def get_chunk(
        self,
        chunk_id: int,
        header_id: int | None = None,
        matrix_x: int | None = None,
        matrix_y: int | None = None,
    ) -> dict[str, Any]:
        with self.lock:
            chunk = self.maps.get_map_chunk(chunk_id)
            headers = chunk.get("headers") or []
            if header_id is None:
                primary_hdr = next(iter(headers), None)
            else:
                primary_hdr = next((h for h in headers if h["header_id"] == header_id), None)
                if primary_hdr is None:
                    raise ValueError(f"Header {header_id} is not assigned to chunk {chunk_id}")
                chunk["headers"] = [primary_hdr, *(h for h in headers if h is not primary_hdr)]

            resolved_hid = primary_hdr["header_id"] if primary_hdr is not None else None
            eff_tex_id = (
                primary_hdr["texture_id"]
                if primary_hdr is not None
                else self.maps.resolve_effective_texture_id(
                    chunk_id, mx=matrix_x, my=matrix_y
                )
            )
            area_id = eff_tex_id if eff_tex_id is not None else chunk.get("default_texture_id", 0)
            area_info = self.buildings.get_area_info(area_id)

            # Enrich buildings with exact resolved pack_id, is_interior, and model_name
            enriched_buildings: list[dict[str, Any]] = []
            for b in chunk.get("buildings", []):
                eb = dict(b)
                try:
                    res_int, res_pack = self.buildings.resolve_building_placement(
                        b["model_id"],
                        is_interior=area_info["is_interior"],
                        preferred_pack_id=area_info["pack_id"],
                    )
                    eb["pack_id"] = res_pack
                    eb["is_interior"] = res_int
                except KeyError:
                    eb["pack_id"] = area_info["pack_id"]
                    eb["is_interior"] = area_info["is_interior"]
                enriched_buildings.append(eb)
            chunk["buildings"] = enriched_buildings
            chunk["area_info"] = area_info

            if resolved_hid is not None:
                raw_ev = self.events.get_chunk_events(resolved_hid, matrix_x=matrix_x, matrix_y=matrix_y)
                enriched_npcs: list[dict[str, Any]] = []
                for npc in raw_ev.get("npcs") or []:
                    npc_copy = dict(npc)
                    npc_copy["dialogues"] = self.scripts.get_npc_dialogues(resolved_hid, npc["script_id"])
                    enriched_npcs.append(npc_copy)
                chunk["events"] = {
                    "header_id": raw_ev["header_id"],
                    "events_id": raw_ev["events_id"],
                    "warps": list(raw_ev.get("warps") or []),
                    "npcs": enriched_npcs,
                    "triggers": list(raw_ev.get("triggers") or []),
                }
                chunk["zone_dialogues"] = self.events.get_zone_dialogues(resolved_hid, limit=16)
            else:
                chunk["events"] = {"header_id": None, "events_id": None, "warps": [], "npcs": [], "triggers": []}
                chunk["zone_dialogues"] = []

            return chunk

    def get_chunk_mesh3d_bytes(self, chunk_id: int, texture_id: int | None = None) -> bytes:
        key = f"c_{chunk_id}_t{texture_id}"
        cached = self.cache.get_bytes(_CHUNK_MESH_CACHE, key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes(_CHUNK_MESH_CACHE, key)
            if cached is None:
                data = self.maps.get_chunk_mesh3d(chunk_id, texture_id=texture_id)
                cached = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                self.cache.put_bytes(_CHUNK_MESH_CACHE, key, cached)
            return cached

    def get_chunk_mesh3d_etag(self, chunk_id: int, texture_id: int | None = None) -> str:
        return self.cache.make_etag(_CHUNK_MESH_CACHE, f"c_{chunk_id}_t{texture_id}")

    def get_chunk_mesh3d_bin_bytes(self, chunk_id: int, texture_id: int | None = None) -> bytes:
        key = f"c_{chunk_id}_t{texture_id}"
        cached = self.cache.get_bytes(_BINARY_MESH_CACHE, key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes(_BINARY_MESH_CACHE, key)
            if cached is None:
                data = self.maps.get_chunk_mesh3d(chunk_id, texture_id=texture_id)
                cached = serialize_mesh3d_pfm1(data)
                self.cache.put_bytes(_BINARY_MESH_CACHE, key, cached)
            return cached

    def get_chunk_mesh3d_bin_etag(self, chunk_id: int, texture_id: int | None = None) -> str:
        return self.cache.make_etag(_BINARY_MESH_CACHE, f"c_{chunk_id}_t{texture_id}")

    def get_building_mesh3d_bytes(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
        foliage_hint: bool | None = None,
    ) -> bytes:
        eff_hint = bool(foliage_hint) if foliage_hint is not None else (model_id in self.maps._foliage_candidate_models)
        key = f"b_{model_id}_i{int(bool(is_interior))}_p{pack_id}_f{int(eff_hint)}"
        cached = self.cache.get_bytes(_BUILDING_MESH_CACHE, key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes(_BUILDING_MESH_CACHE, key)
            if cached is None:
                data = self.buildings.get_building_mesh3d(
                    model_id,
                    is_interior=is_interior,
                    pack_id=pack_id,
                    foliage_hint=eff_hint,
                )
                cached = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                self.cache.put_bytes(_BUILDING_MESH_CACHE, key, cached)
            return cached

    def get_building_mesh3d_etag(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
        foliage_hint: bool | None = None,
    ) -> str:
        eff_hint = bool(foliage_hint) if foliage_hint is not None else (model_id in self.maps._foliage_candidate_models)
        return self.cache.make_etag(
            _BUILDING_MESH_CACHE, f"b_{model_id}_i{int(bool(is_interior))}_p{pack_id}_f{int(eff_hint)}"
        )

    def get_building_mesh3d_bin_bytes(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
        foliage_hint: bool | None = None,
    ) -> bytes:
        eff_hint = bool(foliage_hint) if foliage_hint is not None else (model_id in self.maps._foliage_candidate_models)
        key = f"b_{model_id}_i{int(bool(is_interior))}_p{pack_id}_f{int(eff_hint)}"
        cached = self.cache.get_bytes(_BINARY_MESH_CACHE, key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes(_BINARY_MESH_CACHE, key)
            if cached is None:
                data = self.buildings.get_building_mesh3d(
                    model_id,
                    is_interior=is_interior,
                    pack_id=pack_id,
                    foliage_hint=eff_hint,
                )
                cached = serialize_mesh3d_pfm1(data)
                self.cache.put_bytes(_BINARY_MESH_CACHE, key, cached)
            return cached

    def get_building_mesh3d_bin_etag(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
        foliage_hint: bool | None = None,
    ) -> str:
        eff_hint = bool(foliage_hint) if foliage_hint is not None else (model_id in self.maps._foliage_candidate_models)
        return self.cache.make_etag(
            _BINARY_MESH_CACHE, f"b_{model_id}_i{int(bool(is_interior))}_p{pack_id}_f{int(eff_hint)}"
        )

    @staticmethod
    def _resolve_tex_variant(hd: bool, map_type: str, scale: int | None) -> tuple[str, str, int]:
        mt = (map_type or "").strip().lower()
        if mt == "normal":
            return "tex_normal", "normal", max(1, min(4, scale or 1))
        if mt == "emissive":
            return "tex_emissive", "emissive", max(1, min(4, scale or 1))
        if mt not in ("", "albedo", "diffuse"):
            raise ValueError(f"Unsupported texture map type: {map_type!r}")
        if hd:
            eff_scale = 2 if (scale is None or scale <= 1) else max(2, min(4, scale))
            return "tex_hd", "hd", eff_scale
        return "tex", "albedo", max(1, min(4, scale or 1))

    def get_texture_png(
        self,
        tex_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
        hd: bool = False,
        map_type: str = "",
    ) -> bytes:
        category, variant, eff_scale = self._resolve_tex_variant(hd, map_type, scale)
        key = f"map_{tex_id}_{tex_index}_p{pal_index}_s{eff_scale}_{variant}"
        cached = self.cache.get_bytes(category, key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes(category, key)
            if cached is None:
                if variant == "normal":
                    cached = self.maps.render_texture_normal_png(
                        tex_id, tex_index, pal_index=pal_index, scale=eff_scale
                    )
                elif variant == "emissive":
                    cached = self.maps.render_texture_emissive_png(
                        tex_id, tex_index, pal_index=pal_index, scale=eff_scale
                    )
                elif variant == "hd":
                    cached = self.maps.render_texture_hd_png(
                        tex_id, tex_index, pal_index=pal_index, scale=eff_scale
                    )
                else:
                    cached = self.maps.render_texture_png(
                        tex_id, tex_index, pal_index=pal_index, scale=eff_scale
                    )
                self.cache.put_bytes(category, key, cached)
            return cached

    def get_texture_etag(
        self,
        tex_id: int,
        tex_index: int,
        pal_index: int | None = None,
        scale: int = 1,
        hd: bool = False,
        map_type: str = "",
    ) -> str:
        category, variant, eff_scale = self._resolve_tex_variant(hd, map_type, scale)
        key = f"map_{tex_id}_{tex_index}_p{pal_index}_s{eff_scale}_{variant}"
        return self.cache.make_etag(category, key)

    def get_building_texture_png(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 1,
        hd: bool = False,
        map_type: str = "",
    ) -> bytes:
        category, variant, eff_scale = self._resolve_tex_variant(hd, map_type, scale)
        key = f"bld_{model_id}_{tex_index}_p{pal_index}_i{int(bool(is_interior))}_pk{pack_id}_s{eff_scale}_{variant}"
        cached = self.cache.get_bytes(category, key)
        if cached is not None:
            return cached
        with self.lock:
            cached = self.cache.get_bytes(category, key)
            if cached is None:
                if variant == "normal":
                    cached = self.buildings.render_building_texture_normal_png(
                        model_id,
                        tex_index,
                        pal_index=pal_index,
                        is_interior=is_interior,
                        pack_id=pack_id,
                        scale=eff_scale,
                    )
                elif variant == "emissive":
                    cached = self.buildings.render_building_texture_emissive_png(
                        model_id,
                        tex_index,
                        pal_index=pal_index,
                        is_interior=is_interior,
                        pack_id=pack_id,
                        scale=eff_scale,
                    )
                elif variant == "hd":
                    cached = self.buildings.render_building_texture_hd_png(
                        model_id,
                        tex_index,
                        pal_index=pal_index,
                        is_interior=is_interior,
                        pack_id=pack_id,
                        scale=eff_scale,
                    )
                else:
                    cached = self.buildings.render_building_texture_png(
                        model_id,
                        tex_index,
                        pal_index=pal_index,
                        is_interior=is_interior,
                        pack_id=pack_id,
                        scale=eff_scale,
                    )
                self.cache.put_bytes(category, key, cached)
            return cached

    def get_building_texture_etag(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 1,
        hd: bool = False,
        map_type: str = "",
    ) -> str:
        category, variant, eff_scale = self._resolve_tex_variant(hd, map_type, scale)
        key = f"bld_{model_id}_{tex_index}_p{pal_index}_i{int(bool(is_interior))}_pk{pack_id}_s{eff_scale}_{variant}"
        return self.cache.make_etag(category, key)

    def get_events(self, header_id: int) -> dict[str, Any]:
        with self.lock:
            return self.events.get_zone_events(header_id)

    def get_encounters(self, header_id: int, season: int = 0) -> dict[str, Any]:
        with self.lock:
            return self.encounters.get_zone_encounters(header_id, season=season)

    def roll_wild_battle(
        self,
        header_id: int,
        terrain: str = "grass",
        season: int = 0,
    ) -> dict[str, Any]:
        with self.lock:
            return self.encounters.roll_wild_pokemon(header_id, terrain=terrain, season=season)

    def get_sample_pokemon_bytes(self) -> bytes:
        with self.lock:
            if self._sample_pokemon_json is None:
                party: list[dict[str, Any]] = []
                for slot_idx, (species_id, level, hp_ratio) in enumerate(_SAMPLE_PARTY_SPEC):
                    combatant = self.encounters.build_pokemon_combatant(
                        species_id, level, hp_ratio=hp_ratio
                    )
                    combatant["slot"] = slot_idx
                    party.append(combatant)
                payload = {"party": party}
                self._sample_pokemon_json = json.dumps(
                    payload, ensure_ascii=False, separators=(",", ":")
                ).encode("utf-8")
            return self._sample_pokemon_json

    def get_sprite_png(
        self,
        species_id: int,
        view: str = "front",
        shiny: bool = False,
        scale: int = 2,
    ) -> bytes:
        scale = max(1, min(4, scale))
        key = ("poke_sprite", species_id, view, bool(shiny), scale)
        with self.lock:
            cached = self._png_cache.get(key)
            if cached is None:
                cached = self.sprites.render_sprite_png(species_id, view=view, shiny=shiny, scale=scale)
                self._png_cache[key] = cached
            return cached

    def get_overworld_sprite_sheet_png(self, sprite_id: int, running: bool = False) -> bytes:
        cached = self.cache.get_bytes("ow_sheets", self.overworld_sprites.sheet_cache_key(sprite_id, running))
        if cached is not None:
            return cached
        with self.lock:
            return self.overworld_sprites.render_sheet_png(sprite_id, running)

    def get_overworld_sprite_sheet_etag(self, sprite_id: int, running: bool = False) -> str:
        return self.cache.make_etag("ow_sheets", self.overworld_sprites.sheet_cache_key(sprite_id, running))


def _make_handler(backend: RunnerBackend):
    class RunnerRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Keep server stdout concise
            return

        def _send_bytes(
            self,
            body: bytes,
            content_type: str,
            status: int = HTTPStatus.OK,
            cache_control: str = "no-cache",
            etag: str | None = None,
        ) -> None:
            if etag is not None:
                inm = self.headers.get("If-None-Match")
                if inm and inm.strip() == etag:
                    self.send_response(HTTPStatus.NOT_MODIFIED)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", cache_control)
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    return
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            if etag is not None:
                self.send_header("ETag", etag)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def _send_json(
            self,
            payload: Any,
            status: int = HTTPStatus.OK,
            cache_control: str = "no-cache",
        ) -> None:
            body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self._send_bytes(body, "application/json; charset=utf-8", status=status, cache_control=cache_control)

        def _send_error_json(self, status: int, message: str) -> None:
            self._send_json({"ok": False, "error": message}, status=status)

        def _serve_static(self, req_path: str) -> None:
            rel = unquote(req_path).lstrip("/")
            if not rel:
                rel = "index.html"
            target = (WEB_DIR / rel).resolve()
            try:
                target.relative_to(WEB_DIR.resolve())
            except ValueError:
                self._send_error_json(HTTPStatus.FORBIDDEN, "Forbidden path")
                return

            if target.is_dir():
                target = target / "index.html"
            if not target.is_file():
                self._send_error_json(HTTPStatus.NOT_FOUND, f"Static file not found: {rel}")
                return

            mime, _ = mimetypes.guess_type(str(target))
            if mime is None:
                mime = "application/octet-stream"
            if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
                mime = f"{mime}; charset=utf-8"

            data = target.read_bytes()
            self._send_bytes(data, mime, status=HTTPStatus.OK, cache_control="no-cache")

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            try:
                if path == "/api/status":
                    self._send_json(backend.get_status())
                    return

                if path == "/api/world":
                    self._send_bytes(
                        backend.get_world_bytes(),
                        "application/json; charset=utf-8",
                        cache_control="private, max-age=300",
                    )
                    return

                if path == "/api/pokemon/sample":
                    self._send_bytes(
                        backend.get_sample_pokemon_bytes(),
                        "application/json; charset=utf-8",
                        cache_control="private, max-age=300",
                    )
                    return

                m = _RE_MATRIX.match(path)
                if m:
                    matrix_id = int(m.group(1))
                    self._send_bytes(
                        backend.get_matrix_bytes(matrix_id),
                        "application/json; charset=utf-8",
                        cache_control="private, max-age=300",
                    )
                    return

                m = _RE_CHUNK.match(path)
                if m:
                    chunk_id = int(m.group(1))
                    hid = _parse_int_param(qs, "header_id")
                    if "header_id" in qs and hid is None:
                        raise ValueError("header_id must be an integer")
                    mx = _parse_int_param(qs, "mx")
                    my = _parse_int_param(qs, "my")
                    data = backend.get_chunk(chunk_id, header_id=hid, matrix_x=mx, matrix_y=my)
                    self._send_json(data, cache_control="private, max-age=120")
                    return

                m = _RE_CHUNK_MESH.match(path)
                if m:
                    chunk_id = int(m.group(1))
                    tex_id = _parse_int_param(qs, "texture_id")
                    fmt = (qs.get("format") or [""])[0].strip().lower()
                    if fmt == "bin":
                        body = backend.get_chunk_mesh3d_bin_bytes(chunk_id, texture_id=tex_id)
                        etag = backend.get_chunk_mesh3d_bin_etag(chunk_id, texture_id=tex_id)
                        content_type = "application/octet-stream"
                    else:
                        body = backend.get_chunk_mesh3d_bytes(chunk_id, texture_id=tex_id)
                        etag = backend.get_chunk_mesh3d_etag(chunk_id, texture_id=tex_id)
                        content_type = "application/json; charset=utf-8"
                    self._send_bytes(
                        body,
                        content_type,
                        cache_control="public, max-age=31536000, immutable",
                        etag=etag,
                    )
                    return

                m = _RE_BUILDING_MESH.match(path)
                if m:
                    model_id = int(m.group(1))
                    pack_id = _parse_int_param(qs, "pack")
                    is_int = _parse_bool_param(qs, "interior", default=False)
                    fol_param = _parse_bool_param(qs, "foliage", default=False) if "foliage" in qs else None
                    fmt = (qs.get("format") or [""])[0].strip().lower()
                    if fmt == "bin":
                        body = backend.get_building_mesh3d_bin_bytes(
                            model_id, is_interior=is_int, pack_id=pack_id, foliage_hint=fol_param
                        )
                        etag = backend.get_building_mesh3d_bin_etag(
                            model_id, is_interior=is_int, pack_id=pack_id, foliage_hint=fol_param
                        )
                        content_type = "application/octet-stream"
                    else:
                        body = backend.get_building_mesh3d_bytes(
                            model_id, is_interior=is_int, pack_id=pack_id, foliage_hint=fol_param
                        )
                        etag = backend.get_building_mesh3d_etag(
                            model_id, is_interior=is_int, pack_id=pack_id, foliage_hint=fol_param
                        )
                        content_type = "application/json; charset=utf-8"
                    self._send_bytes(
                        body,
                        content_type,
                        cache_control="public, max-age=31536000, immutable",
                        etag=etag,
                    )
                    return

                m = _RE_BUILDING_TEX.match(path)
                if m:
                    model_id = int(m.group(1))
                    tex_index = int(m.group(2))
                    pack_id = _parse_int_param(qs, "pack")
                    is_int = _parse_bool_param(qs, "interior", default=False)
                    pal_idx = _parse_int_param(qs, "pal_index")
                    scale = _parse_int_param(qs, "scale", default=1) or 1
                    hd = _parse_bool_param(qs, "hd", default=False)
                    map_type = (qs.get("map") or [""])[0]
                    png = backend.get_building_texture_png(
                        model_id,
                        tex_index,
                        pal_index=pal_idx,
                        is_interior=is_int,
                        pack_id=pack_id,
                        scale=scale,
                        hd=hd,
                        map_type=map_type,
                    )
                    etag = backend.get_building_texture_etag(
                        model_id,
                        tex_index,
                        pal_index=pal_idx,
                        is_interior=is_int,
                        pack_id=pack_id,
                        scale=scale,
                        hd=hd,
                        map_type=map_type,
                    )
                    self._send_bytes(
                        png,
                        "image/png",
                        cache_control="public, max-age=31536000, immutable",
                        etag=etag,
                    )
                    return

                m = _RE_TEXTURE.match(path)
                if m:
                    tex_id = int(m.group(1))
                    tex_index = int(m.group(2))
                    pal_idx = _parse_int_param(qs, "pal_index")
                    scale = _parse_int_param(qs, "scale", default=1) or 1
                    hd = _parse_bool_param(qs, "hd", default=False)
                    map_type = (qs.get("map") or [""])[0]
                    png = backend.get_texture_png(
                        tex_id,
                        tex_index,
                        pal_index=pal_idx,
                        scale=scale,
                        hd=hd,
                        map_type=map_type,
                    )
                    etag = backend.get_texture_etag(
                        tex_id,
                        tex_index,
                        pal_index=pal_idx,
                        scale=scale,
                        hd=hd,
                        map_type=map_type,
                    )
                    self._send_bytes(
                        png,
                        "image/png",
                        cache_control="public, max-age=31536000, immutable",
                        etag=etag,
                    )
                    return

                m = _RE_EVENTS.match(path)
                if m:
                    header_id = int(m.group(1))
                    self._send_json(backend.get_events(header_id), cache_control="private, max-age=300")
                    return

                m = _RE_ENCOUNTERS.match(path)
                if m:
                    header_id = int(m.group(1))
                    season = _parse_int_param(qs, "season", default=0) or 0
                    self._send_json(
                        backend.get_encounters(header_id, season=season),
                        cache_control="private, max-age=300",
                    )
                    return

                if path == "/api/battle/wild":
                    header_id = _parse_int_param(qs, "header_id", default=317)
                    if header_id is None:
                        header_id = 317
                    terrain = (qs.get("terrain") or ["grass"])[0]
                    season = _parse_int_param(qs, "season", default=0) or 0
                    self._send_json(
                        backend.roll_wild_battle(header_id, terrain=terrain, season=season),
                        cache_control="no-store",
                    )
                    return

                m = _RE_SPRITE_PNG.match(path)
                if m:
                    species_id = int(m.group(1))
                    view = (qs.get("view") or ["front"])[0]
                    shiny = _parse_bool_param(qs, "shiny", default=False)
                    scale = _parse_int_param(qs, "scale", default=2) or 2
                    png = backend.get_sprite_png(species_id, view=view, shiny=shiny, scale=scale)
                    self._send_bytes(png, "image/png", cache_control="private, max-age=300")
                    return

                m = _RE_OW_SPRITE_SHEET.match(path)
                if m:
                    sprite_id = int(m.group(1))
                    running = _parse_bool_param(qs, "running")
                    png = backend.get_overworld_sprite_sheet_png(sprite_id, running)
                    etag = backend.get_overworld_sprite_sheet_etag(sprite_id, running)
                    self._send_bytes(
                        png,
                        "image/png",
                        cache_control="public, max-age=31536000, immutable",
                        etag=etag,
                    )
                    return

                if path.startswith("/api/"):
                    self._send_error_json(HTTPStatus.NOT_FOUND, f"Unknown API endpoint: {path}")
                    return

                self._serve_static(path)

            except (KeyError, IndexError, FileNotFoundError) as exc:
                self._send_error_json(HTTPStatus.NOT_FOUND, str(exc))
            except ValueError as exc:
                self._send_error_json(HTTPStatus.BAD_REQUEST, str(exc))
            except Exception as exc:
                self._send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, f"{type(exc).__name__}: {exc}")

    return RunnerRequestHandler


def main() -> None:
    cfg = _load_config()
    parser = argparse.ArgumentParser(description="HD 3D NDS Pokemon Web Runner Server")
    parser.add_argument("--rom", default=cfg.get("rom_path"), help="Path to NDS ROM file")
    parser.add_argument("--host", default=cfg.get("host", "127.0.0.1"), help="Bind host")
    parser.add_argument("--port", type=int, default=int(cfg.get("port", 8780)), help="Bind port")
    parser.add_argument("--open", dest="open_browser", action="store_true", help="Open browser on start")
    parser.add_argument("--no-browser", dest="open_browser", action="store_false", help="Do not open browser")
    parser.set_defaults(open_browser=False)
    args = parser.parse_args()

    backend = RunnerBackend(args.rom)
    status = backend.get_status()
    url = f"http://{args.host}:{args.port}"
    print(
        f"[Runner] Loaded {status['rom_title']} ({status['game_code']}) "
        f"| Profile: {status['profile']['display_name']}"
    )
    print(f"[Runner] Serving HD 3D Engine at {url}")

    server = ThreadingHTTPServer((args.host, args.port), _make_handler(backend))
    if args.open_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[Runner] Shutting down.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
