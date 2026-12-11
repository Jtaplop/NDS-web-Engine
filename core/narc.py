"""Nintendo DS NARC (Nitro Archive) parser and builder."""

from __future__ import annotations

import struct

_DEFAULT_BTNF = b"BTNF\x10\x00\x00\x00\x04\x00\x00\x00\x00\x00\x01\x00"


class NARCArchive:
    """In-memory representation of a Nintendo DS NARC archive."""

    def __init__(self, files: list[bytes] | None = None, btnf_chunk: bytes | None = None) -> None:
        self.files: list[bytes] = list(files) if files is not None else []
        self.btnf_chunk: bytes = btnf_chunk if btnf_chunk is not None else _DEFAULT_BTNF

    @classmethod
    def from_bytes(cls, data: bytes | bytearray | memoryview) -> NARCArchive:
        """Parse a NARC archive from raw bytes."""
        buf = memoryview(data)
        if len(buf) < 16 or bytes(buf[:4]) != b"NARC":
            raise ValueError("Invalid NARC header magic")

        bom, version, _file_size, header_size, num_chunks = struct.unpack_from("<HHIHH", buf, 4)
        if bom != 0xFFFE:
            raise ValueError(f"Unexpected NARC BOM: 0x{bom:04X}")
        if version != 0x0100:
            raise ValueError(f"Unsupported NARC version: 0x{version:04X}")

        pos = header_size
        btaf_chunk: bytes | None = None
        btnf_chunk: bytes = _DEFAULT_BTNF
        gmif_chunk: memoryview | None = None

        for _ in range(num_chunks):
            if pos + 8 > len(buf):
                raise ValueError("Truncated NARC chunk header")
            chunk_magic = bytes(buf[pos : pos + 4])
            chunk_size = struct.unpack_from("<I", buf, pos + 4)[0]
            if pos + chunk_size > len(buf):
                raise ValueError(f"Truncated NARC chunk {chunk_magic!r}")

            if chunk_magic == b"BTAF":
                btaf_chunk = bytes(buf[pos : pos + chunk_size])
            elif chunk_magic == b"BTNF":
                btnf_chunk = bytes(buf[pos : pos + chunk_size])
            elif chunk_magic == b"GMIF":
                gmif_chunk = buf[pos : pos + chunk_size]
            pos += chunk_size

        if btaf_chunk is None or gmif_chunk is None:
            raise ValueError("NARC archive missing required BTAF or GMIF chunk")

        num_files = struct.unpack_from("<I", btaf_chunk, 8)[0]
        files: list[bytes] = []
        gmif_data_off = 8
        for idx in range(num_files):
            start, end = struct.unpack_from("<II", btaf_chunk, 12 + idx * 8)
            files.append(bytes(gmif_chunk[gmif_data_off + start : gmif_data_off + end]))

        return cls(files=files, btnf_chunk=btnf_chunk)

    def to_bytes(self) -> bytes:
        """Serialize the NARC archive back to bytes with 4-byte 0xFF padding in GMIF."""
        num_files = len(self.files)
        btaf_entries = bytearray(num_files * 8)
        gmif_body = bytearray()

        offset = 0
        for idx, item in enumerate(self.files):
            start = offset
            end = start + len(item)
            struct.pack_into("<II", btaf_entries, idx * 8, start, end)
            gmif_body.extend(item)
            pad = (-len(item)) & 3
            if pad:
                gmif_body.extend(b"\xFF" * pad)
            offset = end + pad

        btaf_size = 12 + len(btaf_entries)
        btaf_chunk = b"BTAF" + struct.pack("<II", btaf_size, num_files) + btaf_entries

        btnf_chunk = self.btnf_chunk
        gmif_size = 8 + len(gmif_body)
        gmif_chunk = b"GMIF" + struct.pack("<I", gmif_size) + gmif_body

        total_size = 16 + len(btaf_chunk) + len(btnf_chunk) + len(gmif_chunk)
        header = struct.pack("<4sHHIHH", b"NARC", 0xFFFE, 0x0100, total_size, 16, 3)
        return header + btaf_chunk + btnf_chunk + gmif_chunk

    def __len__(self) -> int:
        return len(self.files)

    def __getitem__(self, index: int) -> bytes:
        return self.files[index]

    def __setitem__(self, index: int, value: bytes) -> None:
        self.files[index] = value
