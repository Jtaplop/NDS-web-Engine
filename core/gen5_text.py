"""Pokemon Gen 5 (Black/White/B2/W2) encrypted text bank parser and encoder."""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass

_TAG_RE = re.compile(r"\{(CMD|U):([^}]*)\}")


@dataclass
class TextEntry:
    """Single entry in a Gen 5 text bank."""

    text: str
    flags: int = 0
    compressed: bool = False
    seed: int | None = None


def _decrypt_code_units(raw_words: list[int]) -> tuple[list[int], int]:
    """Decrypt encrypted u16 code units; returns (decrypted_words, initial_seed)."""
    if not raw_words:
        return [], 0
    key = raw_words[-1] ^ 0xFFFF
    dec = [0] * len(raw_words)
    for k in range(len(raw_words) - 1, -1, -1):
        dec[k] = raw_words[k] ^ key
        if k > 0:
            key = ((key >> 3) | (key << 13)) & 0xFFFF
    return dec, key


def _encrypt_code_units(dec_words: list[int], seed: int) -> list[int]:
    """Encrypt u16 code units (must end with 0xFFFF) using the forward key rotation."""
    key = seed & 0xFFFF
    raw = [0] * len(dec_words)
    for k, word in enumerate(dec_words):
        raw[k] = word ^ key
        key = ((key << 3) | (key >> 13)) & 0xFFFF
    return raw


def _decompress_f100(dec_words: list[int]) -> list[int]:
    """Unpack 9-bit characters from a 0xF100-prefixed compressed code unit list."""
    chars: list[int] = []
    container = 0
    bits = 0
    for word in dec_words[1:]:
        container |= word << bits
        bits += 16
        while bits >= 9:
            ch = container & 0x1FF
            container >>= 9
            bits -= 9
            if ch == 0x1FF:
                return chars
            chars.append(ch)
    return chars


def _compress_f100(chars: list[int]) -> list[int]:
    """Pack 9-bit characters (< 0x1FF) into a 0xF100-prefixed code unit list."""
    words = [0xF100]
    container = 0
    bits = 0
    for ch in chars:
        container |= (ch & 0x1FF) << bits
        bits += 9
        while bits >= 16:
            words.append(container & 0xFFFF)
            container >>= 16
            bits -= 16
    if bits > 0:
        rem = 16 - bits
        if rem >= 9:
            container |= 0x1FF << bits
        else:
            container |= ((1 << rem) - 1) << bits
        words.append(container & 0xFFFF)
    words.append(0xFFFF)
    return words


def _is_special_char(code: int) -> bool:
    return (
        code < 0x20
        or code == 0x7F
        or code in (0x7B, 0x7D)
        or (0xD800 <= code <= 0xF8FF)
        or code >= 0xFFF0
    )


def _decode_entry(dec_words: list[int]) -> tuple[str, bool]:
    """Decode decrypted u16 code units to a human-readable string with control tags."""
    if not dec_words:
        return "", False

    if dec_words[0] == 0xF100:
        chars = _decompress_f100(dec_words)
        parts: list[str] = []
        for ch in chars:
            if _is_special_char(ch):
                parts.append(f"{{U:{ch:04X}}}")
            else:
                parts.append(chr(ch))
        return "".join(parts), True

    parts = []
    k = 0
    n = len(dec_words)
    while k < n:
        c = dec_words[k]
        if c == 0xFFFF:
            break
        if c == 0xFFFE:
            parts.append("\n")
            k += 1
        elif c == 0xF000:
            if k + 2 >= n:
                parts.append(f"{{U:{c:04X}}}")
                k += 1
                continue
            cmd = dec_words[k + 1]
            argc = dec_words[k + 2]
            params = dec_words[k + 3 : k + 3 + argc]
            if argc == 0:
                parts.append(f"{{CMD:{cmd:04X}}}")
            else:
                param_str = ",".join(f"{p:04X}" for p in params)
                parts.append(f"{{CMD:{cmd:04X}:{param_str}}}")
            k += 3 + len(params)
        elif _is_special_char(c):
            parts.append(f"{{U:{c:04X}}}")
            k += 1
        else:
            parts.append(chr(c))
            k += 1

    return "".join(parts), False


def _encode_text(text: str, compress: bool = False) -> list[int]:
    """Encode string (with {CMD:...} and {U:...} tags) into decrypted u16 code units."""
    words: list[int] = []
    pos = 0
    can_compress = compress

    for match in _TAG_RE.finditer(text):
        literal = text[pos : match.start()]
        for ch in literal:
            if ch == "\n":
                words.append(0xFFFE)
                can_compress = False
            else:
                code = ord(ch)
                words.append(code)
                if code >= 0x1FF:
                    can_compress = False

        kind, payload = match.group(1), match.group(2)
        if kind == "CMD":
            can_compress = False
            if ":" in payload:
                cmd_hex, args_str = payload.split(":", 1)
                args = [int(a.strip(), 16) for a in args_str.split(",") if a.strip()]
            else:
                cmd_hex = payload
                args = []
            words.append(0xF000)
            words.append(int(cmd_hex.strip(), 16) & 0xFFFF)
            words.append(len(args))
            words.extend(a & 0xFFFF for a in args)
        else:  # U
            code = int(payload.strip(), 16) & 0xFFFF
            words.append(code)
            if code >= 0x1FF:
                can_compress = False

        pos = match.end()

    tail = text[pos:]
    for ch in tail:
        if ch == "\n":
            words.append(0xFFFE)
            can_compress = False
        else:
            code = ord(ch)
            words.append(code)
            if code >= 0x1FF:
                can_compress = False

    if can_compress:
        return _compress_f100(words)

    words.append(0xFFFF)
    return words


class TextFile:
    """Gen 5 text container (.msg / bank inside a/0/0/2 or a/0/0/3)."""

    def __init__(
        self,
        entries: list[TextEntry] | None = None,
        extra_sections: bytes = b"",
        num_sections: int = 1,
    ) -> None:
        self.entries: list[TextEntry] = list(entries) if entries is not None else []
        self.extra_sections: bytes = extra_sections
        self.num_sections: int = num_sections

    @property
    def strings(self) -> list[str]:
        return [e.text for e in self.entries]

    def set_string(self, index: int, value: str) -> None:
        self.entries[index].text = value

    def __len__(self) -> int:
        return len(self.entries)

    def __getitem__(self, index: int) -> str:
        return self.entries[index].text

    def __setitem__(self, index: int, value: str) -> None:
        self.entries[index].text = value

    @classmethod
    def from_bytes(cls, data: bytes | bytearray | memoryview) -> TextFile:
        """Parse a Gen 5 text bank from raw bytes."""
        buf = memoryview(data)
        if len(buf) < 16:
            raise ValueError("Text bank shorter than 16-byte header")

        num_sections, num_entries, section_size, _zero, section_offset = struct.unpack_from(
            "<HHIII", buf, 0
        )
        if section_offset + section_size > len(buf):
            raise ValueError("Text bank section exceeds buffer length")

        sec0 = buf[section_offset : section_offset + section_size]
        entries: list[TextEntry] = []

        for idx in range(num_entries):
            entry_off, char_count, flags = struct.unpack_from("<IHH", sec0, 4 + idx * 8)
            raw_words = list(struct.unpack_from(f"<{char_count}H", sec0, entry_off))
            dec_words, seed = _decrypt_code_units(raw_words)
            text, compressed = _decode_entry(dec_words)
            entries.append(
                TextEntry(text=text, flags=flags, compressed=compressed, seed=seed)
            )

        extra_sections = bytes(buf[section_offset + section_size :])
        return cls(entries=entries, extra_sections=extra_sections, num_sections=num_sections)

    def to_bytes(self) -> bytes:
        """Serialize the text bank back to encrypted Gen 5 binary format."""
        num_entries = len(self.entries)
        table_size = 4 + num_entries * 8
        entry_table = bytearray(table_size)
        string_data = bytearray()
        cur_off = table_size

        for idx, entry in enumerate(self.entries):
            dec_words = _encode_text(entry.text, compress=entry.compressed)
            seed = entry.seed if entry.seed is not None else ((0x7C89 + idx * 0x2983) & 0xFFFF)
            enc_words = _encrypt_code_units(dec_words, seed)
            char_count = len(enc_words)
            struct.pack_into("<IHH", entry_table, 4 + idx * 8, cur_off, char_count, entry.flags)
            packed = struct.pack(f"<{char_count}H", *enc_words)
            string_data.extend(packed)
            cur_off += len(packed)

        sec_len = table_size + len(string_data)
        pad = (-sec_len) & 3
        if pad:
            string_data.extend(b"\x00" * pad)
            sec_len += pad

        struct.pack_into("<I", entry_table, 0, sec_len)
        header = struct.pack("<HHIII", self.num_sections, num_entries, sec_len, 0, 16)
        return header + bytes(entry_table) + bytes(string_data) + self.extra_sections
