"""Pure-Python PNG encoder, decoder, and 16-color RGB555 quantizer (stdlib only)."""

from __future__ import annotations

import struct
import zlib
from collections import Counter

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _make_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type)
    crc = zlib.crc32(data, crc) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _rgba_to_bytes(width: int, height: int, rgba_data: bytes | bytearray | memoryview | list[tuple[int, int, int, int]]) -> bytes:
    if isinstance(rgba_data, (bytes, bytearray, memoryview)):
        raw = bytes(rgba_data)
        expected = width * height * 4
        if len(raw) != expected:
            raise ValueError(f"Expected {expected} RGBA bytes, got {len(raw)}")
        return raw
    expected_px = width * height
    if len(rgba_data) != expected_px:
        raise ValueError(f"Expected {expected_px} pixels, got {len(rgba_data)}")
    out = bytearray(expected_px * 4)
    pos = 0
    for r, g, b, a in rgba_data:
        out[pos] = r & 0xFF
        out[pos + 1] = g & 0xFF
        out[pos + 2] = b & 0xFF
        out[pos + 3] = a & 0xFF
        pos += 4
    return bytes(out)


def encode_rgba_png(
    width: int,
    height: int,
    rgba_bytes: bytes | bytearray | memoryview | list[tuple[int, int, int, int]],
) -> bytes:
    """Encode an RGBA image (color type 6, 8-bit) to PNG bytes."""
    if width <= 0 or height <= 0:
        raise ValueError("Image dimensions must be positive")
    raw = _rgba_to_bytes(width, height, rgba_bytes)
    stride = width * 4
    scanlines = bytearray((stride + 1) * height)
    dst = 0
    for y in range(height):
        scanlines[dst] = 0  # Filter None
        src = y * stride
        scanlines[dst + 1 : dst + 1 + stride] = raw[src : src + stride]
        dst += 1 + stride

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(scanlines), 6)
    return (
        _PNG_SIGNATURE
        + _make_chunk(b"IHDR", ihdr)
        + _make_chunk(b"IDAT", idat)
        + _make_chunk(b"IEND", b"")
    )


def encode_indexed_png(
    width: int,
    height: int,
    indices: list[int] | bytes | bytearray,
    palette_rgba: list[tuple[int, int, int, int]],
) -> bytes:
    """Encode an 8-bit indexed PNG (color type 3) with PLTE and tRNS chunks."""
    if width <= 0 or height <= 0:
        raise ValueError("Image dimensions must be positive")
    if len(indices) != width * height:
        raise ValueError(f"Expected {width * height} indices, got {len(indices)}")
    if not (1 <= len(palette_rgba) <= 256):
        raise ValueError("Palette must have between 1 and 256 entries")

    idx_bytes = bytes(indices) if isinstance(indices, (bytes, bytearray)) else bytes(i & 0xFF for i in indices)
    scanlines = bytearray((width + 1) * height)
    dst = 0
    for y in range(height):
        scanlines[dst] = 0
        src = y * width
        scanlines[dst + 1 : dst + 1 + width] = idx_bytes[src : src + width]
        dst += 1 + width

    plte = bytearray(len(palette_rgba) * 3)
    alphas: list[int] = []
    last_trans = -1
    for i, (r, g, b, a) in enumerate(palette_rgba):
        plte[i * 3] = r & 0xFF
        plte[i * 3 + 1] = g & 0xFF
        plte[i * 3 + 2] = b & 0xFF
        a8 = a & 0xFF
        alphas.append(a8)
        if a8 < 255:
            last_trans = i

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0)
    chunks = [_PNG_SIGNATURE, _make_chunk(b"IHDR", ihdr), _make_chunk(b"PLTE", bytes(plte))]
    if last_trans >= 0:
        chunks.append(_make_chunk(b"tRNS", bytes(alphas[: last_trans + 1])))
    chunks.append(_make_chunk(b"IDAT", zlib.compress(bytes(scanlines), 6)))
    chunks.append(_make_chunk(b"IEND", b""))
    return b"".join(chunks)


def decode_png(png_bytes: bytes | bytearray | memoryview) -> tuple[int, int, list[tuple[int, int, int, int]]]:
    """Decode a non-interlaced PNG into (width, height, list of (r, g, b, a))."""
    buf = memoryview(png_bytes)
    if len(buf) < 8 or bytes(buf[:8]) != _PNG_SIGNATURE:
        raise ValueError("Invalid PNG signature")

    pos = 8
    width = height = bit_depth = color_type = interlace = 0
    saw_ihdr = False
    plte_bytes = b""
    trns_bytes = b""
    idat_parts: list[bytes] = []

    while pos + 12 <= len(buf):
        length = struct.unpack_from(">I", buf, pos)[0]
        ctype = bytes(buf[pos + 4 : pos + 8])
        data_start = pos + 8
        data_end = data_start + length
        if data_end + 4 > len(buf):
            raise ValueError(f"Truncated PNG chunk {ctype!r}")
        cdata = bytes(buf[data_start:data_end])
        pos = data_end + 4

        if ctype == b"IHDR":
            if length != 13:
                raise ValueError("Invalid IHDR chunk length")
            width, height, bit_depth, color_type, comp, filt, interlace = struct.unpack(">IIBBBBB", cdata)
            if comp != 0 or filt != 0:
                raise ValueError("Unsupported PNG compression or filter method")
            if interlace != 0:
                raise ValueError("Interlaced PNGs are not supported")
            saw_ihdr = True
        elif ctype == b"PLTE":
            plte_bytes = cdata
        elif ctype == b"tRNS":
            trns_bytes = cdata
        elif ctype == b"IDAT":
            idat_parts.append(cdata)
        elif ctype == b"IEND":
            break

    if not saw_ihdr or not idat_parts:
        raise ValueError("PNG missing IHDR or IDAT")
    if width <= 0 or height <= 0:
        raise ValueError("Invalid PNG dimensions")

    channels_map = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    if color_type not in channels_map:
        raise ValueError(f"Unsupported PNG color type: {color_type}")
    if bit_depth not in (1, 2, 4, 8, 16):
        raise ValueError(f"Unsupported PNG bit depth: {bit_depth}")
    if color_type == 3 and bit_depth == 16:
        raise ValueError("16-bit indexed PNG is invalid")
    if color_type in (2, 4, 6) and bit_depth < 8:
        raise ValueError("Invalid bit depth for RGB/GA/RGBA PNG")

    channels = channels_map[color_type]
    bits_per_pixel = channels * bit_depth
    row_bytes = (width * bits_per_pixel + 7) // 8
    bpp = max(1, bits_per_pixel // 8)

    raw_stream = zlib.decompress(b"".join(idat_parts))
    expected_len = (row_bytes + 1) * height
    if len(raw_stream) < expected_len:
        raise ValueError("Decompressed PNG IDAT stream is truncated")

    # Unfilter scanlines
    unfiltered = bytearray(row_bytes * height)
    src_pos = 0
    for y in range(height):
        ftype = raw_stream[src_pos]
        src_pos += 1
        row_dst = y * row_bytes
        prev_dst = (y - 1) * row_bytes

        if ftype == 0:
            unfiltered[row_dst : row_dst + row_bytes] = raw_stream[src_pos : src_pos + row_bytes]
        elif ftype == 1:
            for x in range(row_bytes):
                left = unfiltered[row_dst + x - bpp] if x >= bpp else 0
                unfiltered[row_dst + x] = (raw_stream[src_pos + x] + left) & 0xFF
        elif ftype == 2:
            for x in range(row_bytes):
                up = unfiltered[prev_dst + x] if y > 0 else 0
                unfiltered[row_dst + x] = (raw_stream[src_pos + x] + up) & 0xFF
        elif ftype == 3:
            for x in range(row_bytes):
                left = unfiltered[row_dst + x - bpp] if x >= bpp else 0
                up = unfiltered[prev_dst + x] if y > 0 else 0
                unfiltered[row_dst + x] = (raw_stream[src_pos + x] + ((left + up) >> 1)) & 0xFF
        elif ftype == 4:
            for x in range(row_bytes):
                left = unfiltered[row_dst + x - bpp] if x >= bpp else 0
                up = unfiltered[prev_dst + x] if y > 0 else 0
                up_left = unfiltered[prev_dst + x - bpp] if (y > 0 and x >= bpp) else 0
                unfiltered[row_dst + x] = (
                    raw_stream[src_pos + x] + _paeth_predictor(left, up, up_left)
                ) & 0xFF
        else:
            raise ValueError(f"Unsupported PNG scanline filter type: {ftype}")
        src_pos += row_bytes

    pixels: list[tuple[int, int, int, int]] = []

    if color_type == 3:
        if len(plte_bytes) % 3 != 0 or not plte_bytes:
            raise ValueError("Invalid or missing PLTE chunk in indexed PNG")
        num_pal = len(plte_bytes) // 3
        palette: list[tuple[int, int, int, int]] = []
        for i in range(num_pal):
            a = trns_bytes[i] if i < len(trns_bytes) else 255
            palette.append((plte_bytes[i * 3], plte_bytes[i * 3 + 1], plte_bytes[i * 3 + 2], a))
        mask = (1 << bit_depth) - 1
        for y in range(height):
            row_start = y * row_bytes
            if bit_depth == 8:
                for x in range(width):
                    idx = unfiltered[row_start + x]
                    pixels.append(palette[idx] if idx < num_pal else (0, 0, 0, 255))
            else:
                per_byte = 8 // bit_depth
                for x in range(width):
                    bval = unfiltered[row_start + (x // per_byte)]
                    shift = (per_byte - 1 - (x % per_byte)) * bit_depth
                    idx = (bval >> shift) & mask
                    pixels.append(palette[idx] if idx < num_pal else (0, 0, 0, 255))

    elif color_type == 0:
        trans_gray = struct.unpack(">H", trns_bytes[:2])[0] if len(trns_bytes) >= 2 else None
        max_val = (1 << bit_depth) - 1
        for y in range(height):
            row_start = y * row_bytes
            if bit_depth == 8:
                for x in range(width):
                    g = unfiltered[row_start + x]
                    a = 0 if trans_gray is not None and g == trans_gray else 255
                    pixels.append((g, g, g, a))
            elif bit_depth == 16:
                for x in range(width):
                    val16 = struct.unpack_from(">H", unfiltered, row_start + x * 2)[0]
                    g = val16 >> 8
                    a = 0 if trans_gray is not None and val16 == trans_gray else 255
                    pixels.append((g, g, g, a))
            else:
                per_byte = 8 // bit_depth
                for x in range(width):
                    bval = unfiltered[row_start + (x // per_byte)]
                    shift = (per_byte - 1 - (x % per_byte)) * bit_depth
                    raw_g = (bval >> shift) & max_val
                    g = (raw_g * 255) // max_val
                    a = 0 if trans_gray is not None and raw_g == trans_gray else 255
                    pixels.append((g, g, g, a))

    elif color_type == 2:
        trans_rgb = struct.unpack(">HHH", trns_bytes[:6]) if len(trns_bytes) >= 6 else None
        step = 3 if bit_depth == 8 else 6
        for y in range(height):
            row_start = y * row_bytes
            for x in range(width):
                off = row_start + x * step
                if bit_depth == 8:
                    r, g, b = unfiltered[off], unfiltered[off + 1], unfiltered[off + 2]
                    a = 0 if trans_rgb == (r, g, b) else 255
                else:
                    r16, g16, b16 = struct.unpack_from(">HHH", unfiltered, off)
                    r, g, b = r16 >> 8, g16 >> 8, b16 >> 8
                    a = 0 if trans_rgb == (r16, g16, b16) else 255
                pixels.append((r, g, b, a))

    elif color_type == 4:
        step = 2 if bit_depth == 8 else 4
        for y in range(height):
            row_start = y * row_bytes
            for x in range(width):
                off = row_start + x * step
                if bit_depth == 8:
                    g, a = unfiltered[off], unfiltered[off + 1]
                else:
                    g = unfiltered[off]
                    a = unfiltered[off + 2]
                pixels.append((g, g, g, a))

    elif color_type == 6:
        step = 4 if bit_depth == 8 else 8
        for y in range(height):
            row_start = y * row_bytes
            for x in range(width):
                off = row_start + x * step
                if bit_depth == 8:
                    pixels.append((
                        unfiltered[off],
                        unfiltered[off + 1],
                        unfiltered[off + 2],
                        unfiltered[off + 3],
                    ))
                else:
                    pixels.append((
                        unfiltered[off],
                        unfiltered[off + 2],
                        unfiltered[off + 4],
                        unfiltered[off + 6],
                    ))

    return width, height, pixels


def _snap555(r: int, g: int, b: int) -> tuple[int, int, int]:
    return ((r >> 3) << 3, (g >> 3) << 3, (b >> 3) << 3)


def _nearest_palette_idx(
    rgb: tuple[int, int, int],
    palette_rgb: list[tuple[int, int, int]],
) -> int:
    r, g, b = rgb
    best_idx = 1
    best_dist = 1 << 30
    for idx in range(1, len(palette_rgb)):
        pr, pg, pb = palette_rgb[idx]
        dr = r - pr
        dg = g - pg
        db = b - pb
        dist = dr * dr + dg * dg + db * db
        if dist < best_dist:
            best_dist = dist
            best_idx = idx
            if dist == 0:
                break
    return best_idx


def quantize_to_16_colors(
    width: int,
    height: int,
    pixels_rgba: list[tuple[int, int, int, int]],
    existing_palette: list[tuple[int, int, int, int]] | None = None,
) -> tuple[list[int], list[tuple[int, int, int, int]]]:
    """Quantize RGBA pixels to a 16-color NDS RGB555 palette with index 0 transparent."""
    if len(pixels_rgba) != width * height:
        raise ValueError(f"Expected {width * height} pixels, got {len(pixels_rgba)}")

    if existing_palette is not None:
        pal: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)]
        for i in range(1, 16):
            if i < len(existing_palette):
                r, g, b, _a = existing_palette[i]
                sr, sg, sb = _snap555(r, g, b)
                pal.append((sr, sg, sb, 255))
            else:
                pal.append((0, 0, 0, 255))
        pal_rgb = [(c[0], c[1], c[2]) for c in pal]
        cache: dict[tuple[int, int, int], int] = {}
        indices = [0] * (width * height)
        for i, (r, g, b, a) in enumerate(pixels_rgba):
            if a < 128:
                continue
            key = (r, g, b)
            idx = cache.get(key)
            if idx is None:
                idx = _nearest_palette_idx(key, pal_rgb)
                cache[key] = idx
            indices[i] = idx
        return indices, pal

    # Count opaque colors snapped to RGB555
    counts: Counter[tuple[int, int, int]] = Counter()
    for r, g, b, a in pixels_rgba:
        if a >= 128:
            counts[_snap555(r, g, b)] += 1

    if not counts:
        pal = [(0, 0, 0, 0)] + [(0, 0, 0, 255)] * 15
        return [0] * (width * height), pal

    if len(counts) <= 15:
        sorted_colors = [c for c, _ in counts.most_common()]
        pal = [(0, 0, 0, 0)] + [(r, g, b, 255) for r, g, b in sorted_colors]
        while len(pal) < 16:
            pal.append((0, 0, 0, 255))
    else:
        # Weighted median-cut to 15 buckets
        buckets: list[list[tuple[tuple[int, int, int], int]]] = [list(counts.items())]
        while len(buckets) < 15:
            # Pick splittable bucket with largest weighted channel range
            best_bi = -1
            best_axis = 0
            best_score = -1
            for bi, bkt in enumerate(buckets):
                if len(bkt) <= 1:
                    continue
                rs = [c[0] for c, _ in bkt]
                gs = [c[1] for c, _ in bkt]
                bs = [c[2] for c, _ in bkt]
                ranges = (max(rs) - min(rs), max(gs) - min(gs), max(bs) - min(bs))
                axis = max(range(3), key=lambda ax: ranges[ax])
                if ranges[axis] == 0:
                    continue
                weight = sum(cnt for _, cnt in bkt)
                score = ranges[axis] * weight
                if score > best_score:
                    best_score = score
                    best_bi = bi
                    best_axis = axis
            if best_bi < 0:
                break
            bkt = buckets.pop(best_bi)
            bkt.sort(key=lambda item: item[0][best_axis])
            total_w = sum(cnt for _, cnt in bkt)
            half_w = total_w / 2
            acc = 0
            split_idx = 1
            for idx in range(len(bkt) - 1):
                acc += bkt[idx][1]
                if acc >= half_w:
                    split_idx = idx + 1
                    break
            buckets.append(bkt[:split_idx])
            buckets.append(bkt[split_idx:])

        centers: list[tuple[int, int, int]] = []
        for bkt in buckets:
            tw = sum(cnt for _, cnt in bkt)
            sr = round(sum(c[0] * cnt for c, cnt in bkt) / tw)
            sg = round(sum(c[1] * cnt for c, cnt in bkt) / tw)
            sb = round(sum(c[2] * cnt for c, cnt in bkt) / tw)
            centers.append(_snap555(sr, sg, sb))

        # 2 passes of weighted k-means refinement snapped to RGB555
        unique_items = list(counts.items())
        for _ in range(2):
            acc_r = [0] * len(centers)
            acc_g = [0] * len(centers)
            acc_b = [0] * len(centers)
            acc_w = [0] * len(centers)
            for (r, g, b), cnt in unique_items:
                best_k = 0
                best_d = 1 << 30
                for k, (cr, cg, cb) in enumerate(centers):
                    d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2
                    if d < best_d:
                        best_d = d
                        best_k = k
                acc_r[best_k] += r * cnt
                acc_g[best_k] += g * cnt
                acc_b[best_k] += b * cnt
                acc_w[best_k] += cnt
            for k in range(len(centers)):
                if acc_w[k] > 0:
                    centers[k] = _snap555(
                        round(acc_r[k] / acc_w[k]),
                        round(acc_g[k] / acc_w[k]),
                        round(acc_b[k] / acc_w[k]),
                    )

        pal = [(0, 0, 0, 0)] + [(r, g, b, 255) for r, g, b in centers]
        while len(pal) < 16:
            pal.append((0, 0, 0, 255))

    pal_rgb = [(c[0], c[1], c[2]) for c in pal]
    cache = {}
    indices = [0] * (width * height)
    for i, (r, g, b, a) in enumerate(pixels_rgba):
        if a < 128:
            continue
        snapped = _snap555(r, g, b)
        idx = cache.get(snapped)
        if idx is None:
            idx = _nearest_palette_idx(snapped, pal_rgb)
            cache[snapped] = idx
        indices[i] = idx

    return indices, pal
