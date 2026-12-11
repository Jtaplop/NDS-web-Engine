"""Nintendo DS ROM reader, NitroFS extractor, and safe ROM rebuilder."""

from __future__ import annotations

import os
import struct
from typing import BinaryIO

from .narc import NARCArchive

_CHUNK_SIZE = 1024 * 1024  # 1 MiB streaming buffer
_DSI_DIGEST_START = 0x0C000000
_DSI_AREA_START = 0x0C400000


def crc16_modbus(data: bytes | bytearray | memoryview) -> int:
    """Compute Nintendo DS header CRC-16 (Modbus / IBM poly 0xA001, init 0xFFFF)."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xA001
            else:
                crc >>= 1
    return crc & 0xFFFF


def _align(value: int, alignment: int = 0x200) -> int:
    mask = alignment - 1
    return (value + mask) & ~mask


def _copy_range(src: BinaryIO, dst: BinaryIO, start: int, end: int) -> None:
    src.seek(start)
    remaining = end - start
    while remaining > 0:
        chunk = src.read(min(_CHUNK_SIZE, remaining))
        if not chunk:
            raise EOFError("Unexpected EOF while copying ROM range")
        dst.write(chunk)
        remaining -= len(chunk)


def _write_padding(dst: BinaryIO, count: int, fill: int = 0xFF) -> None:
    if count <= 0:
        return
    block = bytes([fill]) * min(count, _CHUNK_SIZE)
    remaining = count
    while remaining > 0:
        step = min(remaining, len(block))
        dst.write(block[:step] if step < len(block) else block)
        remaining -= step


class NDSRom:
    """Read-only view of an NDS ROM with non-destructive NitroFS export."""

    def __init__(self, rom_path: str) -> None:
        self.rom_path = os.path.abspath(rom_path)
        if not os.path.isfile(self.rom_path):
            raise FileNotFoundError(f"ROM not found: {self.rom_path}")

        self.rom_size = os.path.getsize(self.rom_path)
        with open(self.rom_path, "rb") as f:
            self.header = bytearray(f.read(0x200))
            if len(self.header) < 0x200:
                raise ValueError("ROM file is smaller than 512-byte NDS header")

            self.fnt_off, self.fnt_size, self.fat_off, self.fat_size = struct.unpack_from(
                "<IIII", self.header, 0x40
            )
            self.ov9_off, self.ov9_size, self.ov7_off, self.ov7_size = struct.unpack_from(
                "<IIII", self.header, 0x50
            )
            self.orig_ntr_used = struct.unpack_from("<I", self.header, 0x80)[0]

            f.seek(self.fnt_off)
            self.fnt_data = f.read(self.fnt_size)
            f.seek(self.fat_off)
            fat_raw = f.read(self.fat_size)

        num_fat = self.fat_size // 8
        self.fat: list[tuple[int, int]] = [
            struct.unpack_from("<II", fat_raw, i * 8) for i in range(num_fat)
        ]

        self.path_to_id: dict[str, int] = {}
        self.id_to_path: dict[int, str] = {}
        self.nitro_first_id = self._parse_fnt()

        nitro_starts = [
            start
            for fid in range(self.nitro_first_id, len(self.fat))
            for start, end in (self.fat[fid],)
            if start != 0 or end != 0
        ]
        self.nitro_start = min(nitro_starts) if nitro_starts else 0
        nitro_ends = [
            end
            for fid in range(self.nitro_first_id, len(self.fat))
            for start, end in (self.fat[fid],)
            if start != 0 or end != 0
        ]
        self.nitro_end = max(nitro_ends) if nitro_ends else self.nitro_start

    def _parse_fnt(self) -> int:
        fnt = self.fnt_data
        if len(fnt) < 8:
            raise ValueError("FNT table too short")
        _root_sub_off, first_id, _total_dirs = struct.unpack_from("<IHH", fnt, 0)

        def walk(dir_id: int, prefix: str) -> None:
            dir_index = dir_id & 0x0FFF
            sub_off, file_id, _parent = struct.unpack_from("<IHH", fnt, dir_index * 8)
            pos = sub_off
            while pos < len(fnt):
                entry_len = fnt[pos]
                pos += 1
                if entry_len == 0:
                    break
                is_dir = bool(entry_len & 0x80)
                name_len = entry_len & 0x7F
                name = fnt[pos : pos + name_len].decode("ascii", errors="replace")
                pos += name_len
                full_path = f"{prefix}/{name}" if prefix else name
                if is_dir:
                    child_dir_id = struct.unpack_from("<H", fnt, pos)[0]
                    pos += 2
                    walk(child_dir_id, full_path)
                else:
                    self.path_to_id[full_path] = file_id
                    self.id_to_path[file_id] = full_path
                    file_id += 1

        walk(0xF000, "")
        return first_id

    @property
    def game_code(self) -> str:
        return bytes(self.header[0x0C:0x10]).decode("ascii", errors="replace")

    @property
    def game_title(self) -> str:
        return bytes(self.header[0x00:0x0C]).rstrip(b"\x00").decode("ascii", errors="replace")

    def list_files(self) -> list[str]:
        """Return all NitroFS file paths sorted by file ID."""
        return [self.id_to_path[fid] for fid in sorted(self.id_to_path)]

    def read_file(self, path: str) -> bytes:
        """Read a NitroFS file by path (e.g. 'a/0/0/4')."""
        norm = path.lstrip("/")
        if norm not in self.path_to_id:
            raise KeyError(f"File not found in NitroFS: {path!r}")
        fid = self.path_to_id[norm]
        start, end = self.fat[fid]
        with open(self.rom_path, "rb") as f:
            f.seek(start)
            return f.read(end - start)

    def get_narc(self, path: str) -> NARCArchive:
        """Read and parse a NARC archive from NitroFS."""
        return NARCArchive.from_bytes(self.read_file(path))

    def export(self, out_path: str, modified_files: dict[str, bytes]) -> dict:
        """Write a patched NDS ROM to out_path without ever modifying self.rom_path."""
        abs_out = os.path.abspath(out_path)
        if abs_out == self.rom_path:
            raise ValueError("Refusing to overwrite the original source ROM")

        normalized_mods: dict[int, bytes] = {}
        for path, payload in modified_files.items():
            norm = path.lstrip("/")
            if norm not in self.path_to_id:
                raise KeyError(f"Modified file path not found in NitroFS: {path!r}")
            normalized_mods[self.path_to_id[norm]] = bytes(payload)

        out_dir = os.path.dirname(abs_out)
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)

        # Preserve order of NitroFS files by original offset (tie-break by file_id)
        nitro_ids = list(range(self.nitro_first_id, len(self.fat)))
        nitro_ids.sort(key=lambda fid: (self.fat[fid][0], fid))

        new_fat = list(self.fat)

        with open(self.rom_path, "rb") as src, open(abs_out, "w+b") as dst:
            # Copy header, ARM9, overlays, ARM7, FNT, FAT, banner up to nitro_start
            _copy_range(src, dst, 0, self.nitro_start)
            cur_off = self.nitro_start

            for fid in nitro_ids:
                orig_start, orig_end = self.fat[fid]
                aligned_off = _align(cur_off, 0x200)
                if aligned_off > cur_off:
                    _write_padding(dst, aligned_off - cur_off, 0xFF)
                    cur_off = aligned_off

                if fid in normalized_mods:
                    data = normalized_mods[fid]
                    dst.write(data)
                    new_end = cur_off + len(data)
                else:
                    length = orig_end - orig_start
                    _copy_range(src, dst, orig_start, orig_end)
                    new_end = cur_off + length

                new_fat[fid] = (cur_off, new_end)
                cur_off = new_end

            new_nitro_end = cur_off
            aligned_nitro_end = _align(new_nitro_end, 0x200)

            dsi_collision = False
            warning: str | None = None

            if new_nitro_end <= _DSI_DIGEST_START and self.rom_size > _DSI_DIGEST_START:
                _write_padding(dst, _DSI_DIGEST_START - cur_off, 0xFF)
                _copy_range(src, dst, _DSI_DIGEST_START, self.rom_size)
            elif new_nitro_end <= _DSI_AREA_START and self.rom_size > _DSI_AREA_START:
                _write_padding(dst, _DSI_AREA_START - cur_off, 0xFF)
                _copy_range(src, dst, _DSI_AREA_START, self.rom_size)
                warning = (
                    "NitroFS grew past 0x0C000000 into DSi digest table area "
                    "(safe for standard NTR emulation, kept below 0x0C400000)."
                )
            else:
                _write_padding(dst, aligned_nitro_end - cur_off, 0xFF)
                if new_nitro_end > _DSI_AREA_START:
                    dsi_collision = True
                    warning = (
                        f"NitroFS end (0x{new_nitro_end:08X}) exceeded DSi area boundary "
                        f"0x{_DSI_AREA_START:08X}."
                    )

            # Write updated FAT
            fat_buf = bytearray(len(new_fat) * 8)
            for fid, (s, e) in enumerate(new_fat):
                struct.pack_into("<II", fat_buf, fid * 8, s, e)
            dst.seek(self.fat_off)
            dst.write(fat_buf)

            # Update header: total_used_ntr_rom_size (0x80) and header_crc (0x15E)
            hdr = bytearray(self.header)
            struct.pack_into("<I", hdr, 0x80, aligned_nitro_end)
            new_crc = crc16_modbus(hdr[:0x15E])
            struct.pack_into("<H", hdr, 0x15E, new_crc)
            dst.seek(0)
            dst.write(hdr)

        return {
            "out_path": abs_out,
            "modified_count": len(normalized_mods),
            "orig_nitro_end": self.nitro_end,
            "new_nitro_end": new_nitro_end,
            "aligned_nitro_end": aligned_nitro_end,
            "ntr_used_size": aligned_nitro_end,
            "header_crc": new_crc,
            "dsi_collision": dsi_collision,
            "warning": warning,
        }
