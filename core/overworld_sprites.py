"""Gen 5 NDS Overworld Sprite table (a/0/4/8) & BTX0 sheet extractor (a/0/4/9).

Decodes authentic Nintendo DS overworld character, NPC, prop, and Pokémon sprites
into normalized crisp pixel-art 96x128 RGBA PNG sprite sheets (3 cols x 4 rows
of 32x32 frames):
  Row 0 (y=  0.. 31): South (idle, step1, step2)
  Row 1 (y= 32.. 63): North (idle, step1, step2)
  Row 2 (y= 64.. 95): West  (idle, step1, step2)
  Row 3 (y= 96..127): East  (idle, step1, step2)
"""

from __future__ import annotations

import struct
from typing import Any

from .btx0 import BTX0File
from .cache_manager import DiskCacheManager
from .narc import NARCArchive
from .nds_rom import NDSRom
from .png_codec import encode_rgba_png
from .profiles import BW1_PROFILE, RomProfile

FRAME_W = 32
FRAME_H = 32
SHEET_COLS = 3
SHEET_ROWS = 4
SHEET_W = FRAME_W * SHEET_COLS  # 96
SHEET_H = FRAME_H * SHEET_ROWS  # 128

# Verified on Pokémon White (Spain, IRAS) a/0/4/8 + a/0/4/9:
#   sprite_id 0 -> empty/player sentinel (file_idx 0, BMD0)
#   sprite_id 1 -> Male protagonist Hilbert / Lucho (file_idx 6, t4x4hero, 32 frames)
#   sprite_id 4 -> Female protagonist Hilda / Liza  (file_idx 9, t4x4hero, 32 frames)
DEFAULT_PLAYER_SPRITE_ID = 1
FEMALE_PLAYER_SPRITE_ID = 4

_RECORD_SIZE = 28


def _decode_frame_rgba_trans0(
    btx: BTX0File,
    tex_index: int,
    pal_index: int = 0,
) -> tuple[int, int, bytearray]:
    """Decode a single BTX0 texture to a flat RGBA bytearray with index-0 forced transparent.

    In Gen 5 overworld sprites, palette index 0 is always the chroma-key background
    even on sprites whose TEXIMAGE_PARAM color0_transparent bit is 0 (e.g. Cheren, sid=7).
    """
    tex = btx.textures[tex_index]
    w, h = tex.width, tex.height
    total_px = w * h

    if tex.fmt in (2, 3, 4) and btx.palettes:
        pal = btx.palettes[pal_index if 0 <= pal_index < len(btx.palettes) else 0]
        needed = 4 if tex.fmt == 2 else (16 if tex.fmt == 3 else 256)
        pal_colors = btx._read_palette_window(pal, needed)
        data_start = btx.tex_data_start + tex.tex_offset
        data_end = data_start + tex.byte_size
        if data_end > len(btx.raw):
            raise ValueError(f"Truncated texel data for overworld texture {tex_index} ({tex.name!r})")
        tex_bytes = memoryview(btx.raw)[data_start:data_end]
        out = bytearray(total_px * 4)

        if tex.fmt == 3:  # 4bpp (vast majority of overworld sprites)
            for i in range(total_px):
                b = tex_bytes[i >> 1]
                idx = (b >> 4) & 0x0F if (i & 1) else (b & 0x0F)
                if idx != 0:
                    r, g, bl, _a = pal_colors[idx]
                    o = i * 4
                    out[o] = r
                    out[o + 1] = g
                    out[o + 2] = bl
                    out[o + 3] = 255
            return w, h, out

        if tex.fmt == 2:  # 2bpp
            for i in range(total_px):
                idx = (tex_bytes[i >> 2] >> ((i & 3) * 2)) & 3
                if idx != 0:
                    r, g, bl, _a = pal_colors[idx]
                    o = i * 4
                    out[o] = r
                    out[o + 1] = g
                    out[o + 2] = bl
                    out[o + 3] = 255
            return w, h, out

        # 8bpp
        for i in range(total_px):
            idx = tex_bytes[i]
            if idx != 0:
                r, g, bl, _a = pal_colors[idx]
                o = i * 4
                out[o] = r
                out[o + 1] = g
                out[o + 2] = bl
                out[o + 3] = 255
        return w, h, out

    # Fallback for A3I5, A5I3, 4x4, RGBA5551
    pixels = btx.decode_texture_rgba(tex_index, pal_index=pal_index if btx.palettes else None)
    out = bytearray(total_px * 4)
    for i, (r, g, bl, a) in enumerate(pixels):
        o = i * 4
        out[o] = r
        out[o + 1] = g
        out[o + 2] = bl
        out[o + 3] = a
    return w, h, out


def _flip_rgba_h(rgba: bytearray, w: int, h: int) -> bytearray:
    """Horizontally mirror an RGBA buffer of size (w, h)."""
    out = bytearray(len(rgba))
    row_bytes = w * 4
    for y in range(h):
        src_row = y * row_bytes
        dst_row = src_row
        for x in range(w):
            si = src_row + x * 4
            di = dst_row + (w - 1 - x) * 4
            out[di : di + 4] = rgba[si : si + 4]
    return out


def _normalize_frame_to_cell(
    rgba: bytearray,
    w: int,
    h: int,
    cell_w: int = FRAME_W,
    cell_h: int = FRAME_H,
) -> bytearray:
    """Normalize any decoded frame to an exact (cell_w x cell_h) RGBA buffer, bottom-centered."""
    if w == cell_w and h == cell_h:
        return rgba

    out = bytearray(cell_w * cell_h * 4)

    if w <= cell_w and h <= cell_h:
        dx = (cell_w - w) // 2
        dy = cell_h - h
        for y in range(h):
            src_off = y * w * 4
            dst_off = ((dy + y) * cell_w + dx) * 4
            out[dst_off : dst_off + w * 4] = rgba[src_off : src_off + w * 4]
        return out

    # Larger than cell (e.g. 64x64 Pokemon/NPCs): check tight opaque bounding box first.
    min_x, min_y = w, h
    max_x, max_y = -1, -1
    for y in range(h):
        row_off = y * w * 4
        for x in range(w):
            if rgba[row_off + x * 4 + 3] > 0:
                if x < min_x:
                    min_x = x
                if x > max_x:
                    max_x = x
                if y < min_y:
                    min_y = y
                if y > max_y:
                    max_y = y

    if max_x < min_x or max_y < min_y:
        return out  # fully transparent

    bw = max_x - min_x + 1
    bh = max_y - min_y + 1

    if bw <= cell_w and bh <= cell_h:
        # Fits cleanly at 1:1 native pixel resolution! Bottom-center in cell.
        dx = (cell_w - bw) // 2
        dy = cell_h - bh
        for y in range(bh):
            src_off = ((min_y + y) * w + min_x) * 4
            dst_off = ((dy + y) * cell_w + dx) * 4
            out[dst_off : dst_off + bw * 4] = rgba[src_off : src_off + bw * 4]
        return out

    # Nearest-neighbor downscale preserving aspect ratio, bottom-centered
    scale = min(cell_w / bw, cell_h / bh)
    dst_w = max(1, min(cell_w, int(round(bw * scale))))
    dst_h = max(1, min(cell_h, int(round(bh * scale))))
    dx = (cell_w - dst_w) // 2
    dy = cell_h - dst_h
    for y in range(dst_h):
        sy = min_y + (y * bh) // dst_h
        for x in range(dst_w):
            sx = min_x + (x * bw) // dst_w
            si = (sy * w + sx) * 4
            di = ((dy + y) * cell_w + (dx + x)) * 4
            out[di : di + 4] = rgba[si : si + 4]
    return out


def _select_frame_plan(num_textures: int) -> list[list[tuple[int, bool]]]:
    """Return a 4-row x 3-col plan of (tex_index, flip_h) for [South, North, West, East].

    In Gen 5 BW1 a/0/4/9 BTX0 archives, directions are stored in N/S/W(/E) order:
      - 12+ frames (t4x4hero=32, t4x4nflip=12, t4x4x14=14, t4x4x20=20, t4x4x22=22, t4x4cycle=16):
          N=[0,1,2], S=[3,4,5], W=[6,7,8], E=[9,10,11]
      - 8 frames (t4x4pokenflip):
          N=[0,1,0], S=[2,3,2], W=[4,5,4], E=[6,7,6]
      - 7 or 9 frames (t4x4flip=7, t4x4pcwoman=9):
          N=[0,1,hflip(1)], S=[2,3,hflip(3)], W=[4,5,6], E=[hflip(4),hflip(5),hflip(6)]
      - 6 frames (t4x4pokeflip, t8x8pokeflip):
          N=[0,1,0], S=[2,3,2], W=[4,5,4], E=[hflip(4),hflip(5),hflip(4)]
      - 4 frames (t4x4swim, t4x4spider, t4x4cutinhero):
          N=[0,0,0], S=[1,1,1], W=[2,2,2], E=[3,3,3]
      - 1 frame (t4x4xocell, static props):
          all 12 cells = (0, False)
    """
    if num_textures >= 12:
        return [
            [(3, False), (4, False), (5, False)],   # Row 0: South
            [(0, False), (1, False), (2, False)],   # Row 1: North
            [(6, False), (7, False), (8, False)],   # Row 2: West
            [(9, False), (10, False), (11, False)], # Row 3: East
        ]
    if num_textures == 8:
        return [
            [(2, False), (3, False), (2, False)],   # Row 0: South
            [(0, False), (1, False), (0, False)],   # Row 1: North
            [(4, False), (5, False), (4, False)],   # Row 2: West
            [(6, False), (7, False), (6, False)],   # Row 3: East
        ]
    if num_textures in (7, 9):
        return [
            [(2, False), (3, False), (3, True)],    # Row 0: South
            [(0, False), (1, False), (1, True)],    # Row 1: North
            [(4, False), (5, False), (6, False)],   # Row 2: West
            [(4, True), (5, True), (6, True)],      # Row 3: East
        ]
    if num_textures == 6:
        return [
            [(2, False), (3, False), (2, False)],   # Row 0: South
            [(0, False), (1, False), (0, False)],   # Row 1: North
            [(4, False), (5, False), (4, False)],   # Row 2: West
            [(4, True), (5, True), (4, True)],      # Row 3: East
        ]
    if num_textures == 4:
        return [
            [(1, False), (1, False), (1, False)],   # Row 0: South
            [(0, False), (0, False), (0, False)],   # Row 1: North
            [(2, False), (2, False), (2, False)],   # Row 2: West
            [(3, False), (3, False), (3, False)],   # Row 3: East
        ]
    if num_textures == 1:
        return [[(0, False), (0, False), (0, False)] for _ in range(4)]

    # Generic fallback for rare counts (e.g. 2, 3, 5, 10, 11)
    if num_textures >= 2:
        row = [(0, False), (1, False), (0, False)]
        return [list(row) for _ in range(4)]
    raise ValueError("BTX0 contains no textures")


class OverworldSpritesStore:
    """Read-only Gen 5 overworld sprite sheet extractor backed by a/0/4/8 & a/0/4/9."""

    def __init__(
        self,
        rom: NDSRom,
        profile: RomProfile | None = None,
        narc_cache: dict[str, NARCArchive] | None = None,
        cache: DiskCacheManager | None = None,
    ) -> None:
        self.rom = rom
        self.profile = profile or BW1_PROFILE
        self._narc_cache = narc_cache if narc_cache is not None else {}
        self.cache = cache

        self._table_narc_path = self.profile.overworld_sprites_table_narc or "a/0/4/8"
        self._sprites_narc_path = self.profile.overworld_sprites_narc or "a/0/4/9"

        self._records: dict[int, dict[str, int]] = {}
        self._loaded = False
        self.player_sprite_id: int = DEFAULT_PLAYER_SPRITE_ID
        self._load_table()

    def _get_narc(self, path: str) -> NARCArchive:
        narc = self._narc_cache.get(path)
        if narc is None:
            narc = NARCArchive.from_bytes(self.rom.read_file(path))
            self._narc_cache[path] = narc
        return narc

    def _load_table(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if not self._table_narc_path or self._table_narc_path not in self.rom.path_to_id:
            return
        table_narc = self._get_narc(self._table_narc_path)
        if len(table_narc) == 0:
            return
        tbl = table_narc[0]
        if len(tbl) < 4:
            return
        count = struct.unpack_from("<I", tbl, 0)[0]
        max_recs = (len(tbl) - 4) // _RECORD_SIZE
        count = min(count, max_recs)
        for i in range(count):
            off = 4 + i * _RECORD_SIZE
            vals = struct.unpack_from("<14H", tbl, off)
            sid = vals[0]
            self._records[sid] = {
                "sprite_id": sid,
                "row_index": i,
                "file_idx": vals[8],
                "flags": vals[1],
                "anim_type": vals[4],
            }

        # Verify male protagonist sprite_id (1 = Hilbert / Lucho in BW1)
        if DEFAULT_PLAYER_SPRITE_ID in self._records:
            self.player_sprite_id = DEFAULT_PLAYER_SPRITE_ID
        elif self._records:
            self.player_sprite_id = next(iter(self._records))

    def has_sprite(self, sprite_id: int) -> bool:
        return sprite_id == 0 or sprite_id in self._records

    def _resolve_effective_id(self, sprite_id: int) -> int:
        # In BW1, sprite_id 0 is the empty/hero sentinel (file_idx=0 BMD0 boulder);
        # map it cleanly to the verified male protagonist (Hilbert/Lucho, sprite_id=1).
        if sprite_id == 0:
            return self.player_sprite_id
        if sprite_id not in self._records:
            raise KeyError(f"Overworld sprite_id {sprite_id} not found in {self._table_narc_path}")
        return sprite_id

    def _load_btx0_for_file(self, file_idx: int) -> tuple[BTX0File, bool]:
        sprites_narc = self._get_narc(self._sprites_narc_path)
        if not (0 <= file_idx < len(sprites_narc)):
            raise IndexError(f"Overworld sprite file_idx {file_idx} out of range (0..{len(sprites_narc) - 1})")
        raw = sprites_narc[file_idx]
        if len(raw) >= 4 and raw[:4] == b"BTX0":
            return BTX0File.from_bytes(raw), False
        if len(raw) >= 4 and raw[:4] == b"BMD0" and b"TEX0" in raw:
            buf = bytearray(raw)
            buf[:4] = b"BTX0"
            return BTX0File.from_bytes(buf), True
        raise ValueError(f"Overworld sprite file_idx={file_idx} has unsupported magic {bytes(raw[:4])!r}")

    def get_sprite_info(self, sprite_id: int) -> dict[str, Any]:
        eff_id = self._resolve_effective_id(sprite_id)
        rec = self._records[eff_id]
        btx, is_bmd0 = self._load_btx0_for_file(rec["file_idx"])
        t0 = btx.textures[0] if btx.textures else None
        return {
            "sprite_id": sprite_id,
            "effective_sprite_id": eff_id,
            "file_idx": rec["file_idx"],
            "is_bmd0_prop": is_bmd0,
            "num_textures": len(btx.textures),
            "texture_prefix": t0.name.split(".", 1)[0] if t0 else "",
            "native_width": t0.width if t0 else 0,
            "native_height": t0.height if t0 else 0,
            "sheet_width": SHEET_W,
            "sheet_height": SHEET_H,
            "frame_width": FRAME_W,
            "frame_height": FRAME_H,
        }

    @staticmethod
    def sheet_cache_key(sprite_id: int, running: bool = False) -> str:
        if running and sprite_id in (0, DEFAULT_PLAYER_SPRITE_ID, FEMALE_PLAYER_SPRITE_ID):
            return f"spr_{sprite_id}_run"
        return f"spr_{sprite_id}"

    def make_sheet_etag(self, sprite_id: int, running: bool = False) -> str | None:
        if self.cache is None:
            return None
        return self.cache.make_etag("ow_sheets", self.sheet_cache_key(sprite_id, running))

    def render_sheet_png(self, sprite_id: int, running: bool = False) -> bytes:
        """Render a 96x128 sheet. Only the BW protagonists have a separate running cycle."""
        cache_key = self.sheet_cache_key(sprite_id, running)
        if self.cache is not None:
            cached = self.cache.get_bytes("ow_sheets", cache_key)
            if cached is not None:
                return cached

        eff_id = self._resolve_effective_id(sprite_id)
        rec = self._records[eff_id]
        btx, is_bmd0 = self._load_btx0_for_file(rec["file_idx"])
        if not btx.textures:
            raise ValueError(f"Overworld sprite {sprite_id} (file_idx={rec['file_idx']}) has no textures")

        plan = _select_frame_plan(1 if is_bmd0 else len(btx.textures))
        if (
            running and eff_id in (DEFAULT_PLAYER_SPRITE_ID, FEMALE_PLAYER_SPRITE_ID)
            and len(btx.textures) == 32 and btx.textures[0].name.startswith("t4x4hero.")
        ):
            # t4x4hero.13–24 repeat the N/S/W/E triplets in running poses.
            plan = [[(index + 12, flip) for index, flip in row] for row in plan]

        # Decode each referenced texture index at most once
        decoded_cells: dict[tuple[int, bool], bytearray] = {}
        raw_decoded: dict[int, tuple[int, int, bytearray]] = {}

        for row in plan:
            for tex_idx, flip_h in row:
                key = (tex_idx, flip_h)
                if key in decoded_cells:
                    continue
                if tex_idx not in raw_decoded:
                    raw_decoded[tex_idx] = _decode_frame_rgba_trans0(btx, tex_idx, pal_index=0)
                fw, fh, rgba = raw_decoded[tex_idx]
                frame = _flip_rgba_h(rgba, fw, fh) if flip_h else rgba
                decoded_cells[key] = _normalize_frame_to_cell(frame, fw, fh, FRAME_W, FRAME_H)

        # Blit all 12 cells into the 96x128 RGBA sheet
        sheet = bytearray(SHEET_W * SHEET_H * 4)
        for r_idx, row in enumerate(plan):
            dst_y0 = r_idx * FRAME_H
            for c_idx, (tex_idx, flip_h) in enumerate(row):
                dst_x0 = c_idx * FRAME_W
                cell = decoded_cells[(tex_idx, flip_h)]
                for y in range(FRAME_H):
                    src_off = y * FRAME_W * 4
                    dst_off = ((dst_y0 + y) * SHEET_W + dst_x0) * 4
                    sheet[dst_off : dst_off + FRAME_W * 4] = cell[src_off : src_off + FRAME_W * 4]

        png_bytes = encode_rgba_png(SHEET_W, SHEET_H, sheet)
        if self.cache is not None:
            self.cache.put_bytes("ow_sheets", cache_key, png_bytes)
        return png_bytes
