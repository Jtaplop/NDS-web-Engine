"""Gen 5 BW1 Script Container parser (a/0/5/7) -> exact per-NPC dialogue mapping."""

from __future__ import annotations

import struct
from typing import Any

from .events import _PUNCT_ONLY_RE, _clean_dialogue_line
from .gen5_text import TextFile
from .maps import MapsStore
from .narc import NARCArchive
from .nds_rom import NDSRom
from .profiles import BW1_PROFILE, RomProfile

SCRIPTS_NARC = "a/0/5/7"
_SCRIPT_TABLE_END = 0xFD13

_VALID_MSG_TYPES = frozenset({0x0000, 0x0001, 0x0002, 0x0004, 0x0400, 0x0401, 0x0402, 0x0404})
_VALID_POST_PLAIN_OPS = frozenset({0x0032, 0x003F, 0x003E, 0x001E, 0x0002, 0x0030, 0x0047, 0x0064})
_VALID_POST_BOARD_OPS = frozenset({0x0044, 0x0032, 0x003F, 0x0030, 0x0002})
_VALID_POST_SYS_OPS = frozenset({0x0032, 0x003F, 0x003E, 0x0030, 0x0002, 0x0047})


def parse_script_offset_table(raw: bytes | bytearray | memoryview) -> list[int]:
    """Parse a BW1 script container header: relative i32 offsets terminated by 0xFD13."""
    pos = 0
    offsets: list[int] = []
    n = len(raw)
    while pos + 2 <= n:
        if struct.unpack_from("<H", raw, pos)[0] == _SCRIPT_TABLE_END:
            break
        if pos + 4 > n:
            break
        rel = struct.unpack_from("<i", raw, pos)[0]
        pos += 4
        abs_off = pos + rel
        offsets.append(abs_off)
    return offsets


def extract_script_message_ids(
    raw: bytes | bytearray | memoryview,
    start: int,
    end: int,
    num_msgs: int,
) -> list[int]:
    """Scan a BW1 script bytecode slice [start, end) for Gen 5 text-display opcodes."""
    if num_msgs <= 0 or start < 0 or start >= len(raw):
        return []
    limit = min(end, len(raw))
    pos = start
    msg_ids: list[int] = []
    seen: set[int] = set()

    def _add(mid: int) -> None:
        if 0 <= mid < num_msgs and mid not in seen:
            seen.add(mid)
            msg_ids.append(mid)

    while pos + 4 <= limit:
        op = struct.unpack_from("<H", raw, pos)[0]

        # Standard BW1 script epilogue: ReleaseAll (0x0030) + Unlock (0x002F) + End (0x0002)
        if op == 0x0030 and pos + 6 <= limit:
            op2, op3 = struct.unpack_from("<HH", raw, pos + 2)
            if op2 == 0x002F and op3 == 0x0002:
                if msg_ids:
                    break
                pos += 6
                continue

        # 0x003D: NPCMessage(u16 type, u16 msg_id, u16 unk1, u16 unk2)
        if op == 0x003D and pos + 10 <= limit:
            mtype, mid, u1, u2 = struct.unpack_from("<4H", raw, pos + 2)
            if mtype in _VALID_MSG_TYPES and mid < num_msgs and u1 <= 0x10 and u2 <= 0x10:
                _add(mid)
                pos += 10
                continue

        # 0x003C: Message(u16 type, u16 msg_id, u16 npc_id, u16 pos, u16 unk)
        if op == 0x003C and pos + 12 <= limit:
            mtype, mid, _npc, mpos, unk = struct.unpack_from("<5H", raw, pos + 2)
            if mtype in _VALID_MSG_TYPES and mid < num_msgs and mpos <= 0x10 and unk <= 0x10:
                _add(mid)
                pos += 12
                continue

        # 0x0038: PlainMessage(u16 msg_id, u8 box_pos)
        if op == 0x0038 and pos + 5 <= limit:
            mid = struct.unpack_from("<H", raw, pos + 2)[0]
            bpos = raw[pos + 4]
            nxt = struct.unpack_from("<H", raw, pos + 5)[0] if pos + 7 <= limit else 0x0002
            if mid < num_msgs and bpos <= 4 and nxt in _VALID_POST_PLAIN_OPS:
                _add(mid)
                pos += 5
                continue

        # 0x0043: BoardMessage / Signpost(u16 msg_id, u16 type)
        if op == 0x0043 and pos + 6 <= limit:
            mid, btype = struct.unpack_from("<HH", raw, pos + 2)
            nxt = struct.unpack_from("<H", raw, pos + 6)[0] if pos + 8 <= limit else 0x0044
            if mid < num_msgs and btype <= 6 and nxt in _VALID_POST_BOARD_OPS:
                _add(mid)
                pos += 6
                continue

        # 0x0034: SystemMessage(u16 msg_id, u16 type)
        if op == 0x0034 and pos + 6 <= limit:
            mid, stype = struct.unpack_from("<HH", raw, pos + 2)
            nxt = struct.unpack_from("<H", raw, pos + 6)[0] if pos + 8 <= limit else 0x0032
            if mid < num_msgs and stype <= 6 and nxt in _VALID_POST_SYS_OPS:
                _add(mid)
                pos += 6
                continue

        pos += 1

    return msg_ids


class ScriptsStore:
    """Parse BW1 script containers (a/0/5/7) and map NPC script_ids to exact ROM dialogues."""

    def __init__(
        self,
        rom: NDSRom,
        maps_store: MapsStore,
        profile: RomProfile = BW1_PROFILE,
        narc_cache: dict[str, NARCArchive] | None = None,
        scripts_narc_path: str = SCRIPTS_NARC,
    ) -> None:
        self.rom = rom
        self.maps_store = maps_store
        self.profile = profile
        self.narc_cache: dict[str, NARCArchive] = (
            narc_cache if narc_cache is not None else maps_store.narc_cache
        )
        self.scripts_narc_path = scripts_narc_path

        self._script_table_cache: dict[int, tuple[bytes, list[int], list[int]]] = {}
        self._text_bank_cache: dict[int, list[str]] = {}
        self._npc_dialogue_cache: dict[tuple[int, int], list[str]] = {}

    def _get_narc(self, path: str) -> NARCArchive:
        norm = path.lstrip("/")
        narc = self.narc_cache.get(norm)
        if narc is None:
            narc = self.rom.get_narc(norm)
            self.narc_cache[norm] = narc
        return narc

    def _get_script_container(self, script_file_id: int) -> tuple[bytes, list[int], list[int]] | None:
        cached = self._script_table_cache.get(script_file_id)
        if cached is not None:
            return cached
        if self.scripts_narc_path not in self.rom.path_to_id:
            return None
        sc_narc = self._get_narc(self.scripts_narc_path)
        if not (0 <= script_file_id < len(sc_narc)):
            return None
        raw = sc_narc[script_file_id]
        offsets = parse_script_offset_table(raw)
        sorted_offs = sorted(set(offsets))
        entry = (raw, offsets, sorted_offs)
        self._script_table_cache[script_file_id] = entry
        return entry

    def _get_text_bank(self, text_bank_id: int) -> list[str]:
        cached = self._text_bank_cache.get(text_bank_id)
        if cached is not None:
            return cached
        dlg_path = self.profile.dialogue_text_narc
        if not dlg_path or dlg_path not in self.rom.path_to_id:
            self._text_bank_cache[text_bank_id] = []
            return []
        dlg_narc = self._get_narc(dlg_path)
        if not (0 <= text_bank_id < len(dlg_narc)):
            self._text_bank_cache[text_bank_id] = []
            return []
        try:
            strings = TextFile.from_bytes(dlg_narc[text_bank_id]).strings
        except Exception:
            strings = []
        self._text_bank_cache[text_bank_id] = strings
        return strings

    def get_npc_dialogues(self, header_id: int, script_id: int) -> list[str]:
        """Return exact Spanish dialogue lines from a/0/0/3[header.text_bank_id] for (header_id, script_id)."""
        key = (header_id, script_id)
        cached = self._npc_dialogue_cache.get(key)
        if cached is not None:
            return list(cached)

        if script_id <= 0:
            self._npc_dialogue_cache[key] = []
            return []

        headers = self.maps_store._get_headers()
        if not (0 <= header_id < len(headers)):
            self._npc_dialogue_cache[key] = []
            return []

        hdr = headers[header_id]
        script_file_id = hdr.get("script_id")
        text_bank_id = hdr.get("text_bank_id")
        if script_file_id is None or text_bank_id is None:
            self._npc_dialogue_cache[key] = []
            return []

        container = self._get_script_container(script_file_id)
        if container is None:
            self._npc_dialogue_cache[key] = []
            return []

        raw, offsets, sorted_offs = container
        idx = script_id - 1
        if not (0 <= idx < len(offsets)):
            self._npc_dialogue_cache[key] = []
            return []

        start_off = offsets[idx]
        if not (0 <= start_off < len(raw)):
            self._npc_dialogue_cache[key] = []
            return []

        # Slice ends at the next distinct script entry offset (or end of file)
        try:
            next_idx = sorted_offs.index(start_off) + 1
            end_off = sorted_offs[next_idx] if next_idx < len(sorted_offs) else len(raw)
        except ValueError:
            end_off = len(raw)

        bank_strings = self._get_text_bank(text_bank_id)
        if not bank_strings:
            self._npc_dialogue_cache[key] = []
            return []

        msg_ids = extract_script_message_ids(raw, start_off, end_off, len(bank_strings))
        lines: list[str] = []
        seen: set[str] = set()
        for mid in msg_ids:
            cleaned = _clean_dialogue_line(bank_strings[mid])
            if not cleaned or _PUNCT_ONLY_RE.match(cleaned):
                continue
            if cleaned not in seen:
                seen.add(cleaned)
                lines.append(cleaned)

        self._npc_dialogue_cache[key] = lines
        return list(lines)

    def get_header_script_summary(self, header_id: int) -> dict[str, Any]:
        """Diagnostic summary of script table entries and mapped dialogues for a header."""
        headers = self.maps_store._get_headers()
        if not (0 <= header_id < len(headers)):
            return {"header_id": header_id, "script_count": 0, "scripts": {}}
        hdr = headers[header_id]
        container = self._get_script_container(hdr["script_id"])
        if container is None:
            return {"header_id": header_id, "script_count": 0, "scripts": {}}
        _raw, offsets, _sorted = container
        scripts_map: dict[int, list[str]] = {}
        for sid in range(1, len(offsets) + 1):
            lines = self.get_npc_dialogues(header_id, sid)
            if lines:
                scripts_map[sid] = lines
        return {
            "header_id": header_id,
            "script_file_id": hdr["script_id"],
            "text_bank_id": hdr["text_bank_id"],
            "script_count": len(offsets),
            "scripts": scripts_map,
        }
