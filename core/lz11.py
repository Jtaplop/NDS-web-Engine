"""Nintendo DS LZ10 (0x10) and LZ11 (0x11) compression and decompression."""

from __future__ import annotations

import struct
from collections import defaultdict, deque

_LZ11_MAX_WINDOW = 0x1000  # 4096 bytes
_LZ11_MAX_LEN = 0x10110    # 65808 bytes (16-bit + 0x111)
_MAX_CHAIN = 24


def decompress(data: bytes | bytearray | memoryview) -> bytes:
    """Decompress Nintendo LZ10 (0x10) or LZ11 (0x11) data."""
    buf = memoryview(data)
    if len(buf) < 4:
        raise ValueError("Compressed stream too short for header")

    magic = buf[0]
    if magic not in (0x10, 0x11):
        raise ValueError(f"Unsupported compression magic: 0x{magic:02X}")

    out_size = buf[1] | (buf[2] << 8) | (buf[3] << 16)
    pos = 4
    if magic == 0x11 and out_size == 0:
        if len(buf) < 8:
            raise ValueError("Truncated LZ11 extended size header")
        out_size = struct.unpack_from("<I", buf, 4)[0]
        pos = 8

    out = bytearray()
    out_append = out.append
    n = len(buf)

    if magic == 0x10:
        while len(out) < out_size:
            if pos >= n:
                raise ValueError("Unexpected end of LZ10 stream")
            flags = buf[pos]
            pos += 1
            for bit in range(8):
                if len(out) >= out_size:
                    break
                if flags & (0x80 >> bit):
                    if pos + 2 > n:
                        raise ValueError("Truncated LZ10 match token")
                    b1 = buf[pos]
                    b2 = buf[pos + 1]
                    pos += 2
                    length = (b1 >> 4) + 3
                    disp = (((b1 & 0x0F) << 8) | b2) + 1
                    src = len(out) - disp
                    if src < 0:
                        raise ValueError("Invalid LZ10 back-reference")
                    remaining = out_size - len(out)
                    if length > remaining:
                        length = remaining
                    for _ in range(length):
                        out_append(out[src])
                        src += 1
                else:
                    if pos >= n:
                        raise ValueError("Truncated LZ10 literal")
                    out_append(buf[pos])
                    pos += 1
    else:
        while len(out) < out_size:
            if pos >= n:
                raise ValueError("Unexpected end of LZ11 stream")
            flags = buf[pos]
            pos += 1
            for bit in range(8):
                if len(out) >= out_size:
                    break
                if flags & (0x80 >> bit):
                    if pos >= n:
                        raise ValueError("Truncated LZ11 match token")
                    b1 = buf[pos]
                    pos += 1
                    top = b1 >> 4
                    if top == 0:
                        if pos + 2 > n:
                            raise ValueError("Truncated LZ11 3-byte match token")
                        b2 = buf[pos]
                        b3 = buf[pos + 1]
                        pos += 2
                        length = (((b1 & 0x0F) << 4) | (b2 >> 4)) + 0x11
                        disp = (((b2 & 0x0F) << 8) | b3) + 1
                    elif top == 1:
                        if pos + 3 > n:
                            raise ValueError("Truncated LZ11 4-byte match token")
                        b2 = buf[pos]
                        b3 = buf[pos + 1]
                        b4 = buf[pos + 2]
                        pos += 3
                        length = (((b1 & 0x0F) << 12) | (b2 << 4) | (b3 >> 4)) + 0x111
                        disp = (((b3 & 0x0F) << 8) | b4) + 1
                    else:
                        if pos >= n:
                            raise ValueError("Truncated LZ11 2-byte match token")
                        b2 = buf[pos]
                        pos += 1
                        length = top + 1
                        disp = (((b1 & 0x0F) << 8) | b2) + 1

                    src = len(out) - disp
                    if src < 0:
                        raise ValueError("Invalid LZ11 back-reference")
                    remaining = out_size - len(out)
                    if length > remaining:
                        length = remaining
                    for _ in range(length):
                        out_append(out[src])
                        src += 1
                else:
                    if pos >= n:
                        raise ValueError("Truncated LZ11 literal")
                    out_append(buf[pos])
                    pos += 1

    return bytes(out)


def compress_lz11(data: bytes | bytearray | memoryview) -> bytes:
    """Compress raw bytes into Nintendo LZ11 (0x11) format using fast hash-chain matching."""
    raw = bytes(data)
    size = len(raw)
    out = bytearray()

    if 0 < size <= 0xFFFFFF:
        out.extend((
            0x11,
            size & 0xFF,
            (size >> 8) & 0xFF,
            (size >> 16) & 0xFF,
        ))
    else:
        out.extend(b"\x11\x00\x00\x00")
        out.extend(struct.pack("<I", size))

    if size == 0:
        return bytes(out)

    chains: dict[bytes, deque[int]] = defaultdict(lambda: deque(maxlen=_MAX_CHAIN))
    i = 0

    while i < size:
        flag_pos = len(out)
        out.append(0)
        flags = 0

        for bit in range(8):
            if i >= size:
                break

            best_len = 0
            best_disp = 0
            max_len = min(_LZ11_MAX_LEN, size - i)

            if max_len >= 3:
                # Fast path for RLE runs (disp == 1)
                if i > 0 and raw[i] == raw[i - 1] == raw[i + 1] == raw[i + 2]:
                    b = raw[i]
                    run = 3
                    while run < max_len and raw[i + run] == b:
                        run += 1
                    best_len = run
                    best_disp = 1

                if best_len < max_len:
                    key = raw[i : i + 3]
                    candidates = chains.get(key)
                    if candidates:
                        min_pos = max(0, i - _LZ11_MAX_WINDOW)
                        for pos in reversed(candidates):
                            if pos < min_pos:
                                break
                            # Quick check on current best_len boundary before scanning
                            if best_len >= 3 and raw[pos + best_len] != raw[i + best_len]:
                                continue
                            match_len = 3
                            while match_len < max_len and raw[pos + match_len] == raw[i + match_len]:
                                match_len += 1
                            if match_len > best_len:
                                best_len = match_len
                                best_disp = i - pos
                                if best_len == max_len:
                                    break

            if best_len >= 3:
                flags |= 0x80 >> bit
                disp_m1 = best_disp - 1
                if best_len <= 16:
                    out.append(((best_len - 1) << 4) | (disp_m1 >> 8))
                    out.append(disp_m1 & 0xFF)
                elif best_len <= 272:
                    adj = best_len - 0x11
                    out.append((adj >> 4) & 0x0F)
                    out.append(((adj & 0x0F) << 4) | (disp_m1 >> 8))
                    out.append(disp_m1 & 0xFF)
                else:
                    adj = best_len - 0x111
                    out.append(0x10 | ((adj >> 12) & 0x0F))
                    out.append((adj >> 4) & 0xFF)
                    out.append(((adj & 0x0F) << 4) | (disp_m1 >> 8))
                    out.append(disp_m1 & 0xFF)

                # Index skipped positions (skip excess interior indexing on long RLE runs)
                step_limit = min(best_len, 32)
                for k in range(step_limit):
                    idx = i + k
                    if idx + 3 <= size:
                        chains[raw[idx : idx + 3]].append(idx)
                i += best_len
            else:
                out.append(raw[i])
                if i + 3 <= size:
                    chains[raw[i : i + 3]].append(i)
                i += 1

        out[flag_pos] = flags

    return bytes(out)
