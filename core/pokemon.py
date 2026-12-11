"""Pokemon personal stats, level-up learnsets, evolutions, and text editor for Gen 5."""

from __future__ import annotations

import struct
from typing import Any

from .gen5_text import TextFile
from .narc import NARCArchive
from .nds_rom import NDSRom

NARC_PERSONAL = "a/0/1/6"
NARC_LEARNSETS = "a/0/1/8"
NARC_EVOLUTIONS = "a/0/1/9"
NARC_TEXT = "a/0/0/2"

TEXT_BANK_ITEMS = 54
TEXT_BANK_SPECIES = 70
TEXT_BANK_ABILITIES = 182
TEXT_BANK_TYPES = 199
TEXT_BANK_MOVE_NAMES = 203
TEXT_BANK_POKEDEX_DESC = 236
TEXT_BANK_POKEDEX_CATEGORY = 260

# Entry 0 in a/0/1/6 is a 56-byte dummy; 1..649 are base species, 650..667 are alt forms,
# and entry 668 is a 1300-byte Unova Dex index table (not a Pokemon record).
MAX_SPECIES_ID = 649
MAX_EDITABLE_ID = 667
MAX_EVOLUTION_SLOTS = 7

FORM_NAMES: dict[int, str] = {
    650: "Deoxys (Ataque)",
    651: "Deoxys (Defensa)",
    652: "Deoxys (Velocidad)",
    653: "Wormadam (Arena)",
    654: "Wormadam (Basura)",
    655: "Shaymin (Cielo)",
    656: "Giratina (Origen)",
    657: "Rotom (Calor)",
    658: "Rotom (Lavado)",
    659: "Rotom (Frío)",
    660: "Rotom (Ventilador)",
    661: "Rotom (Corte)",
    662: "Castform (Sol)",
    663: "Castform (Lluvia)",
    664: "Castform (Nieve)",
    665: "Basculin (Raya Azul)",
    666: "Darmanitan (Daruma)",
    667: "Meloetta (Danza)",
}

GROWTH_RATES: list[dict[str, Any]] = [
    {"id": 0, "name": "Normal (1.000.000)"},
    {"id": 1, "name": "Errático (600.000)"},
    {"id": 2, "name": "Fluctuante (1.640.000)"},
    {"id": 3, "name": "Parabólico (1.059.860)"},
    {"id": 4, "name": "Rápido (800.000)"},
    {"id": 5, "name": "Lento (1.250.000)"},
]

EGG_GROUPS: list[dict[str, Any]] = [
    {"id": 0, "name": "Ninguno"},
    {"id": 1, "name": "Monstruo"},
    {"id": 2, "name": "Agua 1"},
    {"id": 3, "name": "Bicho"},
    {"id": 4, "name": "Volador"},
    {"id": 5, "name": "Campo"},
    {"id": 6, "name": "Hada"},
    {"id": 7, "name": "Planta"},
    {"id": 8, "name": "Humanoide"},
    {"id": 9, "name": "Agua 3"},
    {"id": 10, "name": "Mineral"},
    {"id": 11, "name": "Amorfo"},
    {"id": 12, "name": "Agua 2"},
    {"id": 13, "name": "Ditto"},
    {"id": 14, "name": "Dragón"},
    {"id": 15, "name": "Desconocido"},
]

EVOLUTION_METHODS: list[dict[str, Any]] = [
    {"id": 0, "name": "Ninguna", "param_type": "none"},
    {"id": 1, "name": "Amistad", "param_type": "none"},
    {"id": 2, "name": "Amistad (día)", "param_type": "none"},
    {"id": 3, "name": "Amistad (noche)", "param_type": "none"},
    {"id": 4, "name": "Nivel", "param_type": "level"},
    {"id": 5, "name": "Intercambio", "param_type": "none"},
    {"id": 6, "name": "Intercambio con objeto", "param_type": "item"},
    {"id": 7, "name": "Intercambio por especie", "param_type": "none"},
    {"id": 8, "name": "Usar piedra / objeto", "param_type": "item"},
    {"id": 9, "name": "Nivel (Ataque > Defensa)", "param_type": "level"},
    {"id": 10, "name": "Nivel (Ataque = Defensa)", "param_type": "level"},
    {"id": 11, "name": "Nivel (Ataque < Defensa)", "param_type": "level"},
    {"id": 12, "name": "Nivel (personalidad alta)", "param_type": "level"},
    {"id": 13, "name": "Nivel (personalidad baja)", "param_type": "level"},
    {"id": 14, "name": "Nivel (Ninjask)", "param_type": "level"},
    {"id": 15, "name": "Nivel con espacio (Shedinja)", "param_type": "level"},
    {"id": 16, "name": "Belleza", "param_type": "value"},
    {"id": 17, "name": "Objeto (Macho)", "param_type": "item"},
    {"id": 18, "name": "Objeto (Hembra)", "param_type": "item"},
    {"id": 19, "name": "Nivel con objeto (día)", "param_type": "item"},
    {"id": 20, "name": "Nivel con objeto (noche)", "param_type": "item"},
    {"id": 21, "name": "Nivel con movimiento", "param_type": "move"},
    {"id": 22, "name": "Nivel con Pokémon en equipo", "param_type": "species"},
    {"id": 23, "name": "Nivel (Macho)", "param_type": "level"},
    {"id": 24, "name": "Nivel (Hembra)", "param_type": "level"},
    {"id": 25, "name": "Nivel en zona magnética", "param_type": "none"},
    {"id": 26, "name": "Nivel junto a Roca Musgo", "param_type": "none"},
    {"id": 27, "name": "Nivel junto a Roca Hielo", "param_type": "none"},
]

_EV_STAT_ORDER = ("hp", "atk", "def_", "spe", "spa", "spd")


def _decode_ev_yield(raw_ev: int) -> dict[str, int]:
    return {
        stat: (raw_ev >> (idx * 2)) & 0x3
        for idx, stat in enumerate(_EV_STAT_ORDER)
    }


def _encode_ev_yield(detail: dict[str, Any], base_raw: int = 0) -> int:
    value = base_raw & 0xF000  # preserve bits 12..15
    for idx, stat in enumerate(_EV_STAT_ORDER):
        amt = int(detail.get(stat, (base_raw >> (idx * 2)) & 0x3)) & 0x3
        value |= amt << (idx * 2)
    return value & 0xFFFF


def _safe_text(strings: list[str], index: int, fallback: str = "") -> str:
    if 0 <= index < len(strings):
        return strings[index]
    return fallback


class PokemonStore:
    """High-level reader/writer for Pokemon personal stats, learnsets, evolutions, and text."""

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

    def _validate_species_id(self, species_id: int) -> None:
        personal_narc = self._get_narc(NARC_PERSONAL)
        max_id = min(MAX_EDITABLE_ID, len(personal_narc) - 1)
        if not (1 <= species_id <= max_id):
            raise ValueError(f"species_id must be in 1..{max_id}, got {species_id}")

    def _species_name(self, species_id: int, species_names: list[str]) -> str:
        if species_id in FORM_NAMES:
            return FORM_NAMES[species_id]
        if 1 <= species_id <= MAX_SPECIES_ID and species_id < len(species_names):
            return species_names[species_id]
        return f"Forma #{species_id}"

    def _parse_personal(self, data: bytes) -> dict[str, Any]:
        if len(data) < 40:
            raise ValueError(f"Personal record too short ({len(data)} bytes)")

        hp, atk, def_, spe, spa, spd = struct.unpack_from("<6B", data, 0x00)
        type1, type2 = struct.unpack_from("<2B", data, 0x06)
        catch_rate, stage, ev_yield = struct.unpack_from("<BBH", data, 0x08)
        item1, item2, item3 = struct.unpack_from("<3H", data, 0x0C)
        (
            gender_ratio,
            hatch_cycles,
            base_friendship,
            growth_rate,
            egg_group1,
            egg_group2,
            ability1,
            ability2,
            hidden_ability,
            escape_rate,
        ) = struct.unpack_from("<10B", data, 0x12)
        (
            form_stats_start,
            form_sprite,
            form_count,
            color,
            base_exp,
            height,
            weight,
        ) = struct.unpack_from("<HHBBHHH", data, 0x1C)

        tm_bytes = data[0x28:0x38] if len(data) >= 60 else b""
        tm_bits = (
            [bool((tm_bytes[i // 8] >> (i % 8)) & 1) for i in range(128)]
            if tm_bytes
            else []
        )

        return {
            "hp": hp,
            "atk": atk,
            "def_": def_,
            "spe": spe,
            "spa": spa,
            "spd": spd,
            "bst": hp + atk + def_ + spe + spa + spd,
            "type1": type1,
            "type2": type2,
            "catch_rate": catch_rate,
            "stage": stage,
            "ev_yield": ev_yield,
            "ev_yield_detail": _decode_ev_yield(ev_yield),
            "item1": item1,
            "item2": item2,
            "item3": item3,
            "gender_ratio": gender_ratio,
            "hatch_cycles": hatch_cycles,
            "base_friendship": base_friendship,
            "growth_rate": growth_rate,
            "egg_group1": egg_group1,
            "egg_group2": egg_group2,
            "ability1": ability1,
            "ability2": ability2,
            "hidden_ability": hidden_ability,
            "escape_rate": escape_rate,
            "form_stats_start": form_stats_start,
            "form_sprite": form_sprite,
            "form_count": form_count,
            "color": color,
            "base_exp": base_exp,
            "height": height,
            "weight": weight,
            "tm_hm_hex": tm_bytes.hex(),
            "tm_bits": tm_bits,
            "record_size": len(data),
        }

    def get_metadata(self) -> dict[str, Any]:
        """Return Spanish lookup tables for types, abilities, items, moves, and enums."""
        types = self._get_text_bank(TEXT_BANK_TYPES).strings
        abilities = self._get_text_bank(TEXT_BANK_ABILITIES).strings
        items = self._get_text_bank(TEXT_BANK_ITEMS).strings
        moves = self._get_text_bank(TEXT_BANK_MOVE_NAMES).strings
        species_raw = self._get_text_bank(TEXT_BANK_SPECIES).strings

        personal_narc = self._get_narc(NARC_PERSONAL)
        max_id = min(MAX_EDITABLE_ID, len(personal_narc) - 1)
        species = [
            {"id": sid, "name": self._species_name(sid, species_raw)}
            for sid in range(1, max_id + 1)
        ]

        return {
            "types": [{"id": i, "name": name} for i, name in enumerate(types)],
            "abilities": [{"id": i, "name": name} for i, name in enumerate(abilities)],
            "items": [{"id": i, "name": name} for i, name in enumerate(items)],
            "moves": [{"id": i, "name": name} for i, name in enumerate(moves)],
            "species": species,
            "growth_rates": GROWTH_RATES,
            "egg_groups": EGG_GROUPS,
            "evolution_methods": EVOLUTION_METHODS,
        }

    def list_pokemon(self, include_forms: bool = True) -> list[dict[str, Any]]:
        """Return summary entries for all editable Pokemon species (1..667)."""
        personal_narc = self._get_narc(NARC_PERSONAL)
        species_names = self._get_text_bank(TEXT_BANK_SPECIES).strings
        type_names = self._get_text_bank(TEXT_BANK_TYPES).strings

        max_id = min(MAX_EDITABLE_ID if include_forms else MAX_SPECIES_ID, len(personal_narc) - 1)
        result: list[dict[str, Any]] = []
        for sid in range(1, max_id + 1):
            data = personal_narc[sid]
            hp, atk, def_, spe, spa, spd, type1, type2 = struct.unpack_from("<8B", data, 0x00)
            form_count = data[0x20]
            result.append(
                {
                    "id": sid,
                    "name": self._species_name(sid, species_names),
                    "type1": type1,
                    "type1_name": _safe_text(type_names, type1),
                    "type2": type2,
                    "type2_name": _safe_text(type_names, type2),
                    "hp": hp,
                    "atk": atk,
                    "def_": def_,
                    "spe": spe,
                    "spa": spa,
                    "spd": spd,
                    "bst": hp + atk + def_ + spe + spa + spd,
                    "form_count": form_count,
                    "is_form": sid > MAX_SPECIES_ID,
                }
            )
        return result

    def get_pokemon(self, species_id: int) -> dict[str, Any]:
        """Return complete personal stats, learnset, evolutions, and Pokedex texts."""
        self._validate_species_id(species_id)

        personal_narc = self._get_narc(NARC_PERSONAL)
        learnsets_narc = self._get_narc(NARC_LEARNSETS)
        evolutions_narc = self._get_narc(NARC_EVOLUTIONS)

        species_names = self._get_text_bank(TEXT_BANK_SPECIES).strings
        type_names = self._get_text_bank(TEXT_BANK_TYPES).strings
        ability_names = self._get_text_bank(TEXT_BANK_ABILITIES).strings
        item_names = self._get_text_bank(TEXT_BANK_ITEMS).strings
        move_names = self._get_text_bank(TEXT_BANK_MOVE_NAMES).strings
        pokedex_descs = self._get_text_bank(TEXT_BANK_POKEDEX_DESC).strings
        pokedex_cats = self._get_text_bank(TEXT_BANK_POKEDEX_CATEGORY).strings

        parsed = self._parse_personal(personal_narc[species_id])

        # Learnset (a/0/1/8)
        learnset: list[dict[str, Any]] = []
        if species_id < len(learnsets_narc):
            ls_raw = learnsets_narc[species_id]
            for off in range(0, len(ls_raw) - 3, 4):
                move_id, level = struct.unpack_from("<HH", ls_raw, off)
                if move_id == 0xFFFF and level == 0xFFFF:
                    break
                learnset.append(
                    {
                        "level": level,
                        "move_id": move_id,
                        "move_name": _safe_text(move_names, move_id, f"Move #{move_id}"),
                    }
                )

        # Evolutions (a/0/1/9)
        evolutions: list[dict[str, Any]] = []
        if species_id < len(evolutions_narc):
            evo_raw = evolutions_narc[species_id]
            for slot in range(MAX_EVOLUTION_SLOTS):
                if slot * 6 + 6 > len(evo_raw):
                    break
                method, param, target = struct.unpack_from("<HHH", evo_raw, slot * 6)
                if method == 0 and param == 0 and target == 0:
                    continue
                evolutions.append(
                    {
                        "slot": slot,
                        "method": method,
                        "param": param,
                        "target_species": target,
                        "target_name": self._species_name(target, species_names)
                        if target
                        else "",
                    }
                )

        is_form = species_id > MAX_SPECIES_ID
        return {
            "id": species_id,
            "name": self._species_name(species_id, species_names),
            "is_form": is_form,
            "name_editable": not is_form,
            **parsed,
            "type1_name": _safe_text(type_names, parsed["type1"]),
            "type2_name": _safe_text(type_names, parsed["type2"]),
            "ability1_name": _safe_text(ability_names, parsed["ability1"]),
            "ability2_name": _safe_text(ability_names, parsed["ability2"]),
            "hidden_ability_name": _safe_text(ability_names, parsed["hidden_ability"]),
            "item1_name": _safe_text(item_names, parsed["item1"]),
            "item2_name": _safe_text(item_names, parsed["item2"]),
            "item3_name": _safe_text(item_names, parsed["item3"]),
            "pokedex_category": (
                _safe_text(pokedex_cats, species_id) if not is_form else ""
            ),
            "pokedex_description": (
                _safe_text(pokedex_descs, species_id) if not is_form else ""
            ),
            "learnset": learnset,
            "evolutions": evolutions,
            "metadata": self.get_metadata(),
        }

    def update_pokemon(self, species_id: int, payload: dict[str, Any]) -> dict[str, Any]:
        """Patch personal stats, learnset, evolutions, and/or texts for a Pokemon."""
        self._validate_species_id(species_id)

        personal_narc = self._get_narc(NARC_PERSONAL)
        buf = bytearray(personal_narc[species_id])

        u8_fields = {
            "hp": 0x00,
            "atk": 0x01,
            "def_": 0x02,
            "spe": 0x03,
            "spa": 0x04,
            "spd": 0x05,
            "type1": 0x06,
            "type2": 0x07,
            "catch_rate": 0x08,
            "stage": 0x09,
            "gender_ratio": 0x12,
            "hatch_cycles": 0x13,
            "base_friendship": 0x14,
            "growth_rate": 0x15,
            "egg_group1": 0x16,
            "egg_group2": 0x17,
            "ability1": 0x18,
            "ability2": 0x19,
            "hidden_ability": 0x1A,
            "escape_rate": 0x1B,
            "form_count": 0x20,
            "color": 0x21,
        }
        u16_fields = {
            "item1": 0x0C,
            "item2": 0x0E,
            "item3": 0x10,
            "form_stats_start": 0x1C,
            "form_sprite": 0x1E,
            "base_exp": 0x22,
            "height": 0x24,
            "weight": 0x26,
        }

        for key, offset in u8_fields.items():
            if key in payload and payload[key] is not None:
                val = int(payload[key])
                if not (0 <= val <= 255):
                    raise ValueError(f"{key} out of u8 range (0..255): {val}")
                buf[offset] = val

        for key, offset in u16_fields.items():
            if key in payload and payload[key] is not None:
                val = int(payload[key])
                if not (0 <= val <= 65535):
                    raise ValueError(f"{key} out of u16 range (0..65535): {val}")
                struct.pack_into("<H", buf, offset, val)

        if "ev_yield_detail" in payload and payload["ev_yield_detail"] is not None:
            cur_ev = struct.unpack_from("<H", buf, 0x0A)[0]
            new_ev = _encode_ev_yield(payload["ev_yield_detail"], cur_ev)
            struct.pack_into("<H", buf, 0x0A, new_ev)
        elif "ev_yield" in payload and payload["ev_yield"] is not None:
            val = int(payload["ev_yield"])
            if not (0 <= val <= 65535):
                raise ValueError(f"ev_yield out of u16 range: {val}")
            struct.pack_into("<H", buf, 0x0A, val)

        if len(buf) >= 60:
            if "tm_bits" in payload and payload["tm_bits"] is not None:
                bits = list(payload["tm_bits"])
                if len(bits) != 128:
                    raise ValueError(f"tm_bits must have 128 entries, got {len(bits)}")
                tm_bytes = bytearray(16)
                for idx, flag in enumerate(bits):
                    if flag:
                        tm_bytes[idx // 8] |= 1 << (idx % 8)
                buf[0x28:0x38] = tm_bytes
            elif "tm_hm_hex" in payload and payload["tm_hm_hex"] is not None:
                tm_bytes = bytes.fromhex(str(payload["tm_hm_hex"]).strip())
                if len(tm_bytes) != 16:
                    raise ValueError(f"tm_hm_hex must decode to 16 bytes, got {len(tm_bytes)}")
                buf[0x28:0x38] = tm_bytes

        personal_narc[species_id] = bytes(buf)

        # Learnset update
        if "learnset" in payload and payload["learnset"] is not None:
            learnsets_narc = self._get_narc(NARC_LEARNSETS)
            if species_id >= len(learnsets_narc):
                raise IndexError(f"species_id {species_id} out of learnsets range")
            entries = sorted(
                payload["learnset"],
                key=lambda item: int(item["level"]),
            )
            ls_buf = bytearray()
            for item in entries:
                move_id = int(item["move_id"])
                level = int(item["level"])
                if not (0 <= move_id <= 0xFFFE) or not (0 <= level <= 100):
                    raise ValueError(f"Invalid learnset entry: move={move_id}, level={level}")
                ls_buf.extend(struct.pack("<HH", move_id, level))
            ls_buf.extend(struct.pack("<HH", 0xFFFF, 0xFFFF))
            learnsets_narc[species_id] = bytes(ls_buf)

        # Evolutions update
        if "evolutions" in payload and payload["evolutions"] is not None:
            evolutions_narc = self._get_narc(NARC_EVOLUTIONS)
            if species_id >= len(evolutions_narc):
                raise IndexError(f"species_id {species_id} out of evolutions range")
            evo_list = list(payload["evolutions"])
            if len(evo_list) > MAX_EVOLUTION_SLOTS:
                raise ValueError(f"At most {MAX_EVOLUTION_SLOTS} evolution slots allowed")
            evo_buf = bytearray(42)
            for slot, item in enumerate(evo_list):
                method = int(item.get("method", 0))
                param = int(item.get("param", 0))
                target = int(item.get("target_species", 0))
                for name, val in (("method", method), ("param", param), ("target_species", target)):
                    if not (0 <= val <= 0xFFFF):
                        raise ValueError(f"Evolution {name} out of u16 range: {val}")
                struct.pack_into("<HHH", evo_buf, slot * 6, method, param, target)
            evolutions_narc[species_id] = bytes(evo_buf)

        # Text bank updates (species 1..649)
        if species_id <= MAX_SPECIES_ID:
            if "name" in payload and payload["name"] is not None:
                tf = self._get_text_bank(TEXT_BANK_SPECIES)
                if species_id < len(tf):
                    tf[species_id] = str(payload["name"])
                    self._save_text_bank(TEXT_BANK_SPECIES, tf)

            if "pokedex_category" in payload and payload["pokedex_category"] is not None:
                tf = self._get_text_bank(TEXT_BANK_POKEDEX_CATEGORY)
                if species_id < len(tf):
                    tf[species_id] = str(payload["pokedex_category"])
                    self._save_text_bank(TEXT_BANK_POKEDEX_CATEGORY, tf)

            if "pokedex_description" in payload and payload["pokedex_description"] is not None:
                tf = self._get_text_bank(TEXT_BANK_POKEDEX_DESC)
                if species_id < len(tf):
                    tf[species_id] = str(payload["pokedex_description"])
                    self._save_text_bank(TEXT_BANK_POKEDEX_DESC, tf)

        return self.get_pokemon(species_id)
