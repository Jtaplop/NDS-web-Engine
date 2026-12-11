"""Move binary data and text editor for Pokemon Gen 5 (a/0/2/1 and a/0/0/2)."""

from __future__ import annotations

import struct
from typing import Any

from .gen5_text import TextFile
from .narc import NARCArchive
from .nds_rom import NDSRom

NARC_MOVES = "a/0/2/1"
NARC_TEXT = "a/0/0/2"

TEXT_BANK_TYPES = 199
TEXT_BANK_MOVE_DESC = 202
TEXT_BANK_MOVE_NAMES = 203

MOVE_RECORD_SIZE = 36

MOVE_CATEGORIES: list[dict[str, Any]] = [
    {"id": 0, "name": "Estado"},
    {"id": 1, "name": "Físico"},
    {"id": 2, "name": "Especial"},
]

MOVE_TARGETS: list[dict[str, Any]] = [
    {"id": 0, "name": "Un objetivo"},
    {"id": 1, "name": "Especial / Variable"},
    {"id": 2, "name": "Aliado"},
    {"id": 3, "name": "Rivales adyacentes"},
    {"id": 4, "name": "Todos excepto el usuario"},
    {"id": 5, "name": "Dos rivales"},
    {"id": 6, "name": "Equipo aliado"},
    {"id": 7, "name": "Usuario"},
    {"id": 8, "name": "Todos en el campo"},
    {"id": 9, "name": "Rival aleatorio"},
    {"id": 10, "name": "Todo el campo"},
    {"id": 11, "name": "Equipo rival"},
    {"id": 12, "name": "Usuario o aliado"},
]

MOVE_STAT_NAMES: list[dict[str, Any]] = [
    {"id": 0, "name": "Ninguno"},
    {"id": 1, "name": "Ataque"},
    {"id": 2, "name": "Defensa"},
    {"id": 3, "name": "Velocidad"},
    {"id": 4, "name": "At. Esp."},
    {"id": 5, "name": "Def. Esp."},
    {"id": 6, "name": "Precisión"},
    {"id": 7, "name": "Evasión"},
]

MOVE_FLAG_BITS: list[dict[str, Any]] = [
    {"bit": 0, "name": "Contacto"},
    {"bit": 1, "name": "Turno de carga"},
    {"bit": 2, "name": "Turno de recarga"},
    {"bit": 3, "name": "Afectado por Protección"},
    {"bit": 4, "name": "Reflejado por Capa Mágica"},
    {"bit": 5, "name": "Robable por Robo"},
    {"bit": 6, "name": "Copiable por Espejo"},
    {"bit": 7, "name": "Movimiento de puños"},
    {"bit": 8, "name": "Movimiento de sonido"},
    {"bit": 9, "name": "Bloqueado por Gravedad"},
    {"bit": 10, "name": "Descongela al usuario"},
    {"bit": 11, "name": "Alcance triple"},
    {"bit": 12, "name": "Curación"},
    {"bit": 13, "name": "Ignora Sustituto"},
]

_CATEGORY_MAP = {c["id"]: c["name"] for c in MOVE_CATEGORIES}


def _safe_text(strings: list[str], index: int, fallback: str = "") -> str:
    if 0 <= index < len(strings):
        return strings[index]
    return fallback


class MovesStore:
    """High-level reader/writer for Gen 5 moves (a/0/2/1) and move texts."""

    def __init__(
        self,
        rom: NDSRom,
        narc_cache: dict[str, NARCArchive] | None = None,
    ) -> None:
        self.rom = rom
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else {}

    def _get_narc(self, path: str) -> NARCArchive:
        if path not in self.narc_cache:
            self.narc_cache[path] = self.rom.get_narc(path)
        return self.narc_cache[path]

    def _get_text_bank(self, bank_id: int) -> TextFile:
        text_narc = self._get_narc(NARC_TEXT)
        return TextFile.from_bytes(text_narc[bank_id])

    def _save_text_bank(self, bank_id: int, text_file: TextFile) -> None:
        text_narc = self._get_narc(NARC_TEXT)
        text_narc[bank_id] = text_file.to_bytes()

    def _validate_move_id(self, move_id: int) -> None:
        moves_narc = self._get_narc(NARC_MOVES)
        if not (0 <= move_id < len(moves_narc)):
            raise ValueError(f"move_id must be in 0..{len(moves_narc) - 1}, got {move_id}")

    def _parse_move(self, data: bytes) -> dict[str, Any]:
        if len(data) < MOVE_RECORD_SIZE:
            raise ValueError(f"Move record shorter than {MOVE_RECORD_SIZE} bytes: {len(data)}")

        move_type, quality, category, power, accuracy, pp, priority, hits = struct.unpack_from(
            "<BBBBBBbB", data, 0x00
        )
        (
            status,
            status_chance,
            status_duration,
            min_turns,
            max_turns,
            crit_stage,
            flinch,
            effect_id,
            recoil,
            heal,
            target,
        ) = struct.unpack_from("<HBBBBBBHbbB", data, 0x08)
        (
            stat1,
            stat2,
            stat3,
            stat1_delta,
            stat2_delta,
            stat3_delta,
            stat1_chance,
            stat2_chance,
            stat3_chance,
        ) = struct.unpack_from("<BBBbbbBBB", data, 0x15)
        flags = struct.unpack_from("<I", data, 0x20)[0]

        return {
            "type": move_type,
            "quality": quality,
            "category": category,
            "power": power,
            "accuracy": accuracy,
            "pp": pp,
            "priority": priority,
            "hits": hits,
            "min_hits": hits & 0x0F,
            "max_hits": (hits >> 4) & 0x0F,
            "status": status,
            "status_chance": status_chance,
            "status_duration": status_duration,
            "min_turns": min_turns,
            "max_turns": max_turns,
            "crit_stage": crit_stage,
            "flinch": flinch,
            "effect_id": effect_id,
            "recoil": recoil,
            "heal": heal,
            "target": target,
            "stat1": stat1,
            "stat2": stat2,
            "stat3": stat3,
            "stat1_delta": stat1_delta,
            "stat2_delta": stat2_delta,
            "stat3_delta": stat3_delta,
            "stat1_chance": stat1_chance,
            "stat2_chance": stat2_chance,
            "stat3_chance": stat3_chance,
            "flags": flags,
        }

    def get_metadata(self) -> dict[str, Any]:
        """Return Spanish lookup tables for move types, categories, targets, stats, and flags."""
        types = self._get_text_bank(TEXT_BANK_TYPES).strings
        return {
            "types": [{"id": i, "name": name} for i, name in enumerate(types)],
            "categories": MOVE_CATEGORIES,
            "targets": MOVE_TARGETS,
            "stats": MOVE_STAT_NAMES,
            "flags": MOVE_FLAG_BITS,
        }

    def list_moves(self) -> list[dict[str, Any]]:
        """Return summary entries for all moves (1..559)."""
        moves_narc = self._get_narc(NARC_MOVES)
        move_names = self._get_text_bank(TEXT_BANK_MOVE_NAMES).strings
        type_names = self._get_text_bank(TEXT_BANK_TYPES).strings

        result: list[dict[str, Any]] = []
        for mid in range(1, len(moves_narc)):
            data = moves_narc[mid]
            move_type, _qual, category, power, accuracy, pp, priority, _hits = struct.unpack_from(
                "<BBBBBBbB", data, 0x00
            )
            result.append(
                {
                    "id": mid,
                    "name": _safe_text(move_names, mid, f"Move #{mid}"),
                    "type": move_type,
                    "type_name": _safe_text(type_names, move_type),
                    "category": category,
                    "category_name": _CATEGORY_MAP.get(category, f"#{category}"),
                    "power": power,
                    "accuracy": accuracy,
                    "pp": pp,
                    "priority": priority,
                }
            )
        return result

    def get_move(self, move_id: int) -> dict[str, Any]:
        """Return complete binary fields, name, description, and metadata for a move."""
        self._validate_move_id(move_id)
        moves_narc = self._get_narc(NARC_MOVES)
        move_names = self._get_text_bank(TEXT_BANK_MOVE_NAMES).strings
        move_descs = self._get_text_bank(TEXT_BANK_MOVE_DESC).strings
        type_names = self._get_text_bank(TEXT_BANK_TYPES).strings

        parsed = self._parse_move(moves_narc[move_id])
        return {
            "id": move_id,
            "name": _safe_text(move_names, move_id, f"Move #{move_id}"),
            "description": _safe_text(move_descs, move_id),
            "type_name": _safe_text(type_names, parsed["type"]),
            "category_name": _CATEGORY_MAP.get(parsed["category"], f"#{parsed['category']}"),
            **parsed,
            "metadata": self.get_metadata(),
        }

    def update_move(self, move_id: int, payload: dict[str, Any]) -> dict[str, Any]:
        """Patch binary move record and/or move name/description, preserving unknown bytes."""
        self._validate_move_id(move_id)
        moves_narc = self._get_narc(NARC_MOVES)
        buf = bytearray(moves_narc[move_id])

        u8_fields = {
            "type": 0x00,
            "quality": 0x01,
            "category": 0x02,
            "power": 0x03,
            "accuracy": 0x04,
            "pp": 0x05,
            "hits": 0x07,
            "status_chance": 0x0A,
            "status_duration": 0x0B,
            "min_turns": 0x0C,
            "max_turns": 0x0D,
            "crit_stage": 0x0E,
            "flinch": 0x0F,
            "target": 0x14,
            "stat1": 0x15,
            "stat2": 0x16,
            "stat3": 0x17,
            "stat1_chance": 0x1B,
            "stat2_chance": 0x1C,
            "stat3_chance": 0x1D,
        }
        i8_fields = {
            "priority": 0x06,
            "recoil": 0x12,
            "heal": 0x13,
            "stat1_delta": 0x18,
            "stat2_delta": 0x19,
            "stat3_delta": 0x1A,
        }
        u16_fields = {
            "status": 0x08,
            "effect_id": 0x10,
        }

        for key, offset in u8_fields.items():
            if key in payload and payload[key] is not None:
                val = int(payload[key])
                if not (0 <= val <= 255):
                    raise ValueError(f"{key} out of u8 range (0..255): {val}")
                buf[offset] = val

        if "hits" not in payload and ("min_hits" in payload or "max_hits" in payload):
            cur_hits = buf[0x07]
            lo = int(payload.get("min_hits", cur_hits & 0x0F)) & 0x0F
            hi = int(payload.get("max_hits", (cur_hits >> 4) & 0x0F)) & 0x0F
            buf[0x07] = (hi << 4) | lo

        for key, offset in i8_fields.items():
            if key in payload and payload[key] is not None:
                val = int(payload[key])
                if not (-128 <= val <= 127):
                    raise ValueError(f"{key} out of i8 range (-128..127): {val}")
                struct.pack_into("<b", buf, offset, val)

        for key, offset in u16_fields.items():
            if key in payload and payload[key] is not None:
                val = int(payload[key])
                if not (0 <= val <= 65535):
                    raise ValueError(f"{key} out of u16 range (0..65535): {val}")
                struct.pack_into("<H", buf, offset, val)

        if "flags" in payload and payload["flags"] is not None:
            val = int(payload["flags"])
            if not (0 <= val <= 0xFFFFFFFF):
                raise ValueError(f"flags out of u32 range: {val}")
            struct.pack_into("<I", buf, 0x20, val)

        moves_narc[move_id] = bytes(buf)

        if "name" in payload and payload["name"] is not None:
            tf = self._get_text_bank(TEXT_BANK_MOVE_NAMES)
            if move_id < len(tf):
                tf[move_id] = str(payload["name"])
                self._save_text_bank(TEXT_BANK_MOVE_NAMES, tf)

        if "description" in payload and payload["description"] is not None:
            tf = self._get_text_bank(TEXT_BANK_MOVE_DESC)
            if move_id < len(tf):
                tf[move_id] = str(payload["description"])
                self._save_text_bank(TEXT_BANK_MOVE_DESC, tf)

        return self.get_move(move_id)
