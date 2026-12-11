"""Nintendo DS BMD0 (MDL0) 3D model, SBC bytecode, and GX Display List parser."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
import math
import struct
from typing import Any

from .btx0 import _parse_3d_info_dict

# NDS GX FIFO command parameter counts (number of 32-bit words following the command).
_GX_PARAM_COUNTS: dict[int, int] = {
    0x00: 0,   # NOP
    0x10: 1,   # MTX_MODE
    0x11: 0,   # MTX_PUSH
    0x12: 1,   # MTX_POP
    0x13: 1,   # MTX_STORE
    0x14: 1,   # MTX_RESTORE
    0x15: 0,   # MTX_IDENTITY
    0x16: 16,  # MTX_LOAD_4x4
    0x17: 12,  # MTX_LOAD_4x3
    0x18: 16,  # MTX_MULT_4x4
    0x19: 12,  # MTX_MULT_4x3
    0x1A: 9,   # MTX_MULT_3x3
    0x1B: 3,   # MTX_SCALE
    0x1C: 3,   # MTX_TRANS
    0x20: 1,   # COLOR
    0x21: 1,   # NORMAL
    0x22: 1,   # TEXCOORD
    0x23: 2,   # VTX_16
    0x24: 1,   # VTX_10
    0x25: 1,   # VTX_XY
    0x26: 1,   # VTX_XZ
    0x27: 1,   # VTX_YZ
    0x28: 1,   # VTX_DIFF
    0x29: 1,   # POLYGON_ATTR
    0x2A: 1,   # TEXIMAGE_PARAM
    0x2B: 1,   # TEXPLTT_BASE
    0x30: 1,   # DIF_AMB
    0x31: 1,   # SPE_EMI
    0x32: 1,   # LIGHT_VECTOR
    0x33: 1,   # LIGHT_COLOR
    0x34: 32,  # SHININESS
    0x40: 1,   # BEGIN_VTXS
    0x41: 0,   # END_VTXS
    0x50: 1,   # SWAP_BUFFERS
    0x60: 1,   # VIEWPORT
    0x70: 3,   # BOX_TEST
    0x71: 2,   # POS_TEST
    0x72: 1,   # VEC_TEST
}


def _s16(val: int) -> int:
    val &= 0xFFFF
    return val - 0x10000 if (val & 0x8000) else val


def _s10(val: int) -> int:
    val &= 0x3FF
    return val - 0x400 if (val & 0x200) else val


def _s32(val: int) -> int:
    val &= 0xFFFFFFFF
    return val - 0x100000000 if (val & 0x80000000) else val


def _mat4_identity() -> list[list[float]]:
    return [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]


def _mat4_mul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    out = [[0.0, 0.0, 0.0, 0.0] for _ in range(4)]
    for i in range(4):
        ai0, ai1, ai2, ai3 = a[i]
        out[i][0] = ai0 * b[0][0] + ai1 * b[1][0] + ai2 * b[2][0] + ai3 * b[3][0]
        out[i][1] = ai0 * b[0][1] + ai1 * b[1][1] + ai2 * b[2][1] + ai3 * b[3][1]
        out[i][2] = ai0 * b[0][2] + ai1 * b[1][2] + ai2 * b[2][2] + ai3 * b[3][2]
        out[i][3] = ai0 * b[0][3] + ai1 * b[1][3] + ai2 * b[2][3] + ai3 * b[3][3]
    return out


def _mat4_transform_point(m: list[list[float]], x: float, y: float, z: float) -> tuple[float, float, float]:
    """Transform row vector [x, y, z, 1] by 4x4 row-major NDS matrix."""
    return (
        x * m[0][0] + y * m[1][0] + z * m[2][0] + m[3][0],
        x * m[0][1] + y * m[1][1] + z * m[2][1] + m[3][1],
        x * m[0][2] + y * m[1][2] + z * m[2][2] + m[3][2],
    )


def _mat4_transform_normal(m: list[list[float]], nx: float, ny: float, nz: float) -> tuple[float, float, float]:
    """Transform direction/normal row vector [nx, ny, nz] by upper 3x3 of NDS matrix and normalize."""
    tx = nx * m[0][0] + ny * m[1][0] + nz * m[2][0]
    ty = nx * m[0][1] + ny * m[1][1] + nz * m[2][1]
    tz = nx * m[0][2] + ny * m[1][2] + nz * m[2][2]
    length = math.sqrt(tx * tx + ty * ty + tz * tz)
    if length < 1e-6:
        return (0.0, 1.0, 0.0)
    inv = 1.0 / length
    return (round(tx * inv, 4), round(ty * inv, 4), round(tz * inv, 4))


def _compute_face_normal(
    pa: tuple[float, float, float],
    pb: tuple[float, float, float],
    pc: tuple[float, float, float],
) -> tuple[float, float, float]:
    """Compute unit geometric face normal for triangle (pa, pb, pc)."""
    abx = pb[0] - pa[0]
    aby = pb[1] - pa[1]
    abz = pb[2] - pa[2]
    acx = pc[0] - pa[0]
    acy = pc[1] - pa[1]
    acz = pc[2] - pa[2]
    nx = aby * acz - abz * acy
    ny = abz * acx - abx * acz
    nz = abx * acy - aby * acx
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    if length < 1e-7:
        return (0.0, 1.0, 0.0)
    inv = 1.0 / length
    return (round(nx * inv, 4), round(ny * inv, 4), round(nz * inv, 4))


def _cull_mode_name(cull_bits: int) -> str:
    """Map NDS POLY_ATTR bits 6..7 (bit6=draw back, bit7=draw front) to WebGL cull mode string."""
    bits = cull_bits & 0x03
    if bits == 2:
        return "back"   # Front surface drawn, back surface culled
    if bits == 1:
        return "front"  # Back surface drawn, front surface culled
    return "none"       # Both surfaces drawn (3) or fallback (0)


def _parse_node_matrix(buf: memoryview, off: int) -> list[list[float]]:
    """Decode NNSG3dResNodeData local SRT transform into a 4x4 row-major matrix."""
    if off + 4 > len(buf):
        raise ValueError(f"Truncated MDL0 node transform at 0x{off:X}")
    flag, m00_raw = struct.unpack_from("<Hh", buf, off)
    p = off + 4

    tx = ty = tz = 0.0
    if not (flag & 0x0001):  # TRANS_ZERO == 0
        if p + 12 > len(buf):
            raise ValueError(f"Truncated MDL0 node translation at 0x{p:X}")
        tx, ty, tz = (v / 4096.0 for v in struct.unpack_from("<3i", buf, p))
        p += 12

    rot = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    if not (flag & 0x0002):  # ROT_ZERO == 0
        if flag & 0x0008:  # ROT_PIVOT
            if p + 4 > len(buf):
                raise ValueError(f"Truncated MDL0 pivot rotation at 0x{p:X}")
            a_raw, b_raw = struct.unpack_from("<2h", buf, p)
            p += 4
            a = a_raw / 4096.0
            b = b_raw / 4096.0
            piv_idx = (flag >> 4) & 0x0F
            one = -1.0 if (flag & 0x0100) else 1.0
            c = -b if (flag & 0x0200) else b
            d = -a if (flag & 0x0400) else a
            pr = min(2, piv_idx // 3)
            pc = piv_idx % 3
            rot = [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]
            rot[pr][pc] = one
            rows = [r for r in range(3) if r != pr]
            cols = [col for col in range(3) if col != pc]
            rot[rows[0]][cols[0]] = a
            rot[rows[0]][cols[1]] = b
            rot[rows[1]][cols[0]] = c
            rot[rows[1]][cols[1]] = d
        else:
            if p + 16 > len(buf):
                raise ValueError(f"Truncated MDL0 3x3 rotation at 0x{p:X}")
            vals = [v / 4096.0 for v in struct.unpack_from("<8h", buf, p)]
            p += 16
            rot = [
                [m00_raw / 4096.0, vals[0], vals[1]],
                [vals[2], vals[3], vals[4]],
                [vals[5], vals[6], vals[7]],
            ]

    sx = sy = sz = 1.0
    if not (flag & 0x0004):  # SCALE_ONE == 0
        if p + 12 > len(buf):
            raise ValueError(f"Truncated MDL0 node scale at 0x{p:X}")
        sx, sy, sz = (v / 4096.0 for v in struct.unpack_from("<3i", buf, p))
        p += 24  # scale (12B) + inv_scale (12B)

    return [
        [rot[0][0] * sx, rot[0][1] * sx, rot[0][2] * sx, 0.0],
        [rot[1][0] * sy, rot[1][1] * sy, rot[1][2] * sy, 0.0],
        [rot[2][0] * sz, rot[2][1] * sz, rot[2][2] * sz, 0.0],
        [tx, ty, tz, 1.0],
    ]


@dataclass
class BMD0Material:
    """Decoded NNSG3dResMatData material parameters and pairing info."""

    index: int
    name: str
    tex_name: str | None
    pal_name: str | None
    orig_w: int
    orig_h: int
    mag_w: float
    mag_h: float
    poly_attr: int
    alpha: int
    cull_mode: int
    light_mask: int
    tex_image_param: int
    repeat_s: bool
    repeat_t: bool
    flip_s: bool
    flip_t: bool
    tex_gen_mode: int
    flag: int
    scale_s: float
    scale_t: float
    rot_sin: float
    rot_cos: float
    trans_s: float
    trans_t: float
    has_tex_mtx: bool
    diffuse_rgb: tuple[float, float, float]
    set_diffuse_as_vtx: bool

    def transform_uv(self, s_texels: float, t_texels: float) -> tuple[float, float]:
        """Convert GX texel coords (s, t) into normalized UV coordinates."""
        u = s_texels / self.orig_w if self.orig_w > 0 else s_texels
        v = t_texels / self.orig_h if self.orig_h > 0 else t_texels
        if self.tex_gen_mode == 1 and self.has_tex_mtx:
            ru = u * self.rot_cos - v * self.rot_sin
            rv = u * self.rot_sin + v * self.rot_cos
            u = ru * self.scale_s + self.trans_s
            v = rv * self.scale_t + self.trans_t
        return u, v

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "name": self.name,
            "tex_name": self.tex_name,
            "pal_name": self.pal_name,
            "orig_w": self.orig_w,
            "orig_h": self.orig_h,
            "alpha": round(self.alpha / 31.0, 3),
            "alpha_raw": self.alpha,
            "cull_mode": self.cull_mode,
            "light_mask": self.light_mask,
            "repeat_s": self.repeat_s,
            "repeat_t": self.repeat_t,
            "flip_s": self.flip_s,
            "flip_t": self.flip_t,
            "tex_gen_mode": self.tex_gen_mode,
            "scale_s": round(self.scale_s, 4),
            "scale_t": round(self.scale_t, 4),
            "trans_s": round(self.trans_s, 4),
            "trans_t": round(self.trans_t, 4),
        }


def _parse_materials(
    buf: memoryview,
    mat_base: int,
) -> list[BMD0Material]:
    """Parse MDL0 material dictionary and texture/palette pairing tables."""
    if mat_base + 8 > len(buf):
        raise ValueError("Truncated MDL0 material section header")
    tex_pair_off, pal_pair_off = struct.unpack_from("<HH", buf, mat_base)
    mat_entries = _parse_3d_info_dict(buf, mat_base + 4)

    mat_to_tex: dict[int, str] = {}
    if tex_pair_off > 0 and mat_base + tex_pair_off + 4 <= len(buf):
        tex_pairs = _parse_3d_info_dict(buf, mat_base + tex_pair_off)
        for eb, tname in tex_pairs:
            if len(eb) >= 4:
                off_pair, n_bound, _flag = struct.unpack_from("<HBB", eb, 0)
                start = mat_base + off_pair
                end = min(len(buf), start + n_bound)
                for mid in buf[start:end]:
                    mat_to_tex.setdefault(int(mid), tname)

    mat_to_pal: dict[int, str] = {}
    if pal_pair_off > 0 and mat_base + pal_pair_off + 4 <= len(buf):
        pal_pairs = _parse_3d_info_dict(buf, mat_base + pal_pair_off)
        for eb, pname in pal_pairs:
            if len(eb) >= 4:
                off_pair, n_bound, _flag = struct.unpack_from("<HBB", eb, 0)
                start = mat_base + off_pair
                end = min(len(buf), start + n_bound)
                for mid in buf[start:end]:
                    mat_to_pal.setdefault(int(mid), pname)

    materials: list[BMD0Material] = []
    for idx, (eb, mname) in enumerate(mat_entries):
        if len(eb) < 4:
            raise ValueError(f"Material dict entry {idx} too short")
        moff = struct.unpack_from("<I", eb, 0)[0]
        ma = mat_base + moff
        if ma + 44 > len(buf):
            raise ValueError(f"Truncated material {idx} ({mname!r}) at 0x{ma:X}")
        (
            _tag,
            size,
            diff_amb,
            _spec_emi,
            poly_attr,
            _poly_mask,
            tex_param,
            _tex_mask,
            _tex_pal,
            flag,
            orig_w,
            orig_h,
            mag_w_fx,
            mag_h_fx,
        ) = struct.unpack_from("<HHIIIIIIHHHHii", buf, ma)

        scale_s = scale_t = 1.0
        rot_sin = 0.0
        rot_cos = 1.0
        trans_s = trans_t = 0.0
        has_tex_mtx = False
        p = ma + 44
        mat_end = min(len(buf), ma + size)

        if not (flag & 0x0002) and p + 8 <= mat_end:  # TEXMTX_SCALEONE == 0
            ss_fx, st_fx = struct.unpack_from("<ii", buf, p)
            scale_s = ss_fx / 4096.0
            scale_t = st_fx / 4096.0
            p += 8
            has_tex_mtx = True
        if not (flag & 0x0004) and p + 4 <= mat_end:  # TEXMTX_ROTZERO == 0
            rs_fx, rc_fx = struct.unpack_from("<hh", buf, p)
            rot_sin = rs_fx / 4096.0
            rot_cos = rc_fx / 4096.0
            p += 4
            has_tex_mtx = True
        if not (flag & 0x0008) and p + 8 <= mat_end:  # TEXMTX_TRANSZERO == 0
            ts_fx, tt_fx = struct.unpack_from("<ii", buf, p)
            trans_s = ts_fx / 4096.0
            trans_t = tt_fx / 4096.0
            p += 8
            has_tex_mtx = True

        dif = diff_amb & 0x7FFF
        diffuse_rgb = (
            round((dif & 0x1F) / 31.0, 3),
            round(((dif >> 5) & 0x1F) / 31.0, 3),
            round(((dif >> 10) & 0x1F) / 31.0, 3),
        )

        materials.append(
            BMD0Material(
                index=idx,
                name=mname,
                tex_name=mat_to_tex.get(idx),
                pal_name=mat_to_pal.get(idx),
                orig_w=orig_w,
                orig_h=orig_h,
                mag_w=mag_w_fx / 4096.0,
                mag_h=mag_h_fx / 4096.0,
                poly_attr=poly_attr,
                alpha=(poly_attr >> 16) & 0x1F,
                cull_mode=(poly_attr >> 6) & 0x03,
                light_mask=poly_attr & 0x0F,
                tex_image_param=tex_param,
                repeat_s=bool((tex_param >> 16) & 1),
                repeat_t=bool((tex_param >> 17) & 1),
                flip_s=bool((tex_param >> 18) & 1),
                flip_t=bool((tex_param >> 19) & 1),
                tex_gen_mode=(tex_param >> 30) & 0x03,
                flag=flag,
                scale_s=scale_s,
                scale_t=scale_t,
                rot_sin=rot_sin,
                rot_cos=rot_cos,
                trans_s=trans_s,
                trans_t=trans_t,
                has_tex_mtx=has_tex_mtx,
                diffuse_rgb=diffuse_rgb,
                set_diffuse_as_vtx=bool(diff_amb & 0x8000),
            )
        )
    return materials


class _BatchAccumulator:
    """Indexed triangle batch accumulator with per-batch vertex & normal deduplication."""

    def __init__(self, material: BMD0Material) -> None:
        self.material = material
        self.positions: list[float] = []
        self.normals: list[float] = []
        self.uvs: list[float] = []
        self.colors: list[float] = []
        self.indices: list[int] = []
        self.has_gx_normals: bool = False
        self._vert_map: dict[tuple[float, ...], int] = {}

    def _add_vertex(
        self,
        vert: tuple[float, float, float, float, float, float, float, float],
        normal: tuple[float, float, float],
    ) -> int:
        px, py, pz, u, v, r, g, b = vert
        nx, ny, nz = normal
        key = (px, py, pz, nx, ny, nz, u, v, r, g, b)
        idx = self._vert_map.get(key)
        if idx is not None:
            return idx
        idx = len(self.positions) // 3
        self._vert_map[key] = idx
        self.positions.extend((px, py, pz))
        self.normals.extend((nx, ny, nz))
        self.uvs.extend((u, v))
        self.colors.extend((r, g, b))
        return idx

    def _emit_tri(
        self,
        va: tuple[tuple[float, float, float, float, float, float, float, float], tuple[float, float, float] | None],
        vb: tuple[tuple[float, float, float, float, float, float, float, float], tuple[float, float, float] | None],
        vc: tuple[tuple[float, float, float, float, float, float, float, float], tuple[float, float, float] | None],
    ) -> None:
        v0, n0 = va
        v1, n1 = vb
        v2, n2 = vc
        p0 = (v0[0], v0[1], v0[2])
        p1 = (v1[0], v1[1], v1[2])
        p2 = (v2[0], v2[1], v2[2])
        if p0 == p1 or p1 == p2 or p0 == p2:
            return
        if n0 is None or n1 is None or n2 is None:
            fn = _compute_face_normal(p0, p1, p2)
            n0 = n0 if n0 is not None else fn
            n1 = n1 if n1 is not None else fn
            n2 = n2 if n2 is not None else fn
        ia = self._add_vertex(v0, n0)
        ib = self._add_vertex(v1, n1)
        ic = self._add_vertex(v2, n2)
        if ia == ib or ib == ic or ia == ic:
            return
        self.indices.extend((ia, ib, ic))

    def emit_primitive(
        self,
        mode: int,
        verts: list[
            tuple[
                tuple[float, float, float, float, float, float, float, float],
                tuple[float, float, float] | None,
            ]
        ],
    ) -> None:
        n = len(verts)
        if n < 3:
            return
        if mode == 0:  # TRIANGLES
            for i in range(0, n - 2, 3):
                self._emit_tri(verts[i], verts[i + 1], verts[i + 2])
        elif mode == 1:  # QUADS
            for i in range(0, n - 3, 4):
                self._emit_tri(verts[i], verts[i + 1], verts[i + 2])
                self._emit_tri(verts[i], verts[i + 2], verts[i + 3])
        elif mode == 2:  # TRIANGLE_STRIP
            for i in range(2, n):
                if (i & 1) == 0:
                    self._emit_tri(verts[i - 2], verts[i - 1], verts[i])
                else:
                    self._emit_tri(verts[i - 1], verts[i - 2], verts[i])
        elif mode == 3:  # QUAD_STRIP
            for i in range(2, n - 1, 2):
                self._emit_tri(verts[i - 2], verts[i - 1], verts[i + 1])
                self._emit_tri(verts[i - 2], verts[i + 1], verts[i])

    def to_dict(self) -> dict[str, Any]:
        mat = self.material
        v_count = len(self.positions) // 3
        tri_count = len(self.indices) // 3
        return {
            "mat_index": mat.index,
            "material_name": mat.name,
            "tex_name": mat.tex_name,
            "pal_name": mat.pal_name,
            "alpha": round(mat.alpha / 31.0, 3),
            "alpha_raw": mat.alpha,
            "repeat_s": mat.repeat_s,
            "repeat_t": mat.repeat_t,
            "flip_s": mat.flip_s,
            "flip_t": mat.flip_t,
            "orig_w": mat.orig_w,
            "orig_h": mat.orig_h,
            "cull_mode": _cull_mode_name(mat.cull_mode),
            "cull_bits": mat.cull_mode,
            "has_gx_normals": self.has_gx_normals,
            "vertex_count": v_count,
            "triangle_count": tri_count,
            "positions": self.positions,
            "normals": self.normals,
            "uvs": self.uvs,
            "colors": self.colors,
            "indices": self.indices,
        }


def _decode_gx_display_list(
    dl: memoryview,
    mat: BMD0Material,
    cur_mtx: list[list[float]],
    pos_scale: float,
    batch: _BatchAccumulator,
) -> None:
    """Execute an NDS GX display list and append triangles into `batch`."""
    vx = vy = vz = 0.0
    st_s = st_t = 0.0
    cr = cg = cb = 1.0
    cur_normal: tuple[float, float, float] | None = None
    prim_mode: int | None = None
    prim_verts: list[
        tuple[
            tuple[float, float, float, float, float, float, float, float],
            tuple[float, float, float] | None,
        ]
    ] = []

    local_mtx = cur_mtx
    local_stack: list[list[list[float]]] = []
    dp = 0
    dl_len = len(dl)

    while dp + 4 <= dl_len:
        packed = struct.unpack_from("<I", dl, dp)[0]
        dp += 4
        for shift in (0, 8, 16, 24):
            op = (packed >> shift) & 0xFF
            cnt = _GX_PARAM_COUNTS.get(op)
            if cnt is None:
                raise ValueError(f"Unsupported NDS GX display list opcode 0x{op:02X}")
            if dp + cnt * 4 > dl_len:
                raise ValueError(
                    f"Truncated GX command 0x{op:02X} (needs {cnt} words at 0x{dp:X})"
                )
            params = struct.unpack_from(f"<{cnt}I", dl, dp) if cnt else ()
            dp += cnt * 4

            if op == 0x00:
                continue
            if op == 0x40:  # BEGIN_VTXS
                prim_mode = params[0] & 0x03
                prim_verts = []
            elif op == 0x41:  # END_VTXS
                if prim_mode is not None and prim_verts:
                    batch.emit_primitive(prim_mode, prim_verts)
                prim_mode = None
                prim_verts = []
            elif op == 0x20:  # COLOR (RGB555)
                c = params[0] & 0x7FFF
                cr = round((c & 0x1F) / 31.0, 3)
                cg = round(((c >> 5) & 0x1F) / 31.0, 3)
                cb = round(((c >> 10) & 0x1F) / 31.0, 3)
            elif op == 0x21:  # NORMAL (3 x 10-bit signed 1.9 fixed-point)
                raw_nx = _s10(params[0] & 0x3FF) / 512.0
                raw_ny = _s10((params[0] >> 10) & 0x3FF) / 512.0
                raw_nz = _s10((params[0] >> 20) & 0x3FF) / 512.0
                cur_normal = _mat4_transform_normal(local_mtx, raw_nx, raw_ny, raw_nz)
                batch.has_gx_normals = True
            elif op == 0x22:  # TEXCOORD (s12.4, s12.4)
                st_s = _s16(params[0] & 0xFFFF) / 16.0
                st_t = _s16((params[0] >> 16) & 0xFFFF) / 16.0
            elif op in (0x23, 0x24, 0x25, 0x26, 0x27, 0x28):
                if op == 0x23:  # VTX_16
                    vx = _s16(params[0] & 0xFFFF) / 4096.0
                    vy = _s16((params[0] >> 16) & 0xFFFF) / 4096.0
                    vz = _s16(params[1] & 0xFFFF) / 4096.0
                elif op == 0x24:  # VTX_10
                    vx = _s10(params[0] & 0x3FF) / 64.0
                    vy = _s10((params[0] >> 10) & 0x3FF) / 64.0
                    vz = _s10((params[0] >> 20) & 0x3FF) / 64.0
                elif op == 0x25:  # VTX_XY
                    vx = _s16(params[0] & 0xFFFF) / 4096.0
                    vy = _s16((params[0] >> 16) & 0xFFFF) / 4096.0
                elif op == 0x26:  # VTX_XZ
                    vx = _s16(params[0] & 0xFFFF) / 4096.0
                    vz = _s16((params[0] >> 16) & 0xFFFF) / 4096.0
                elif op == 0x27:  # VTX_YZ
                    vy = _s16(params[0] & 0xFFFF) / 4096.0
                    vz = _s16((params[0] >> 16) & 0xFFFF) / 4096.0
                elif op == 0x28:  # VTX_DIFF
                    vx += _s10(params[0] & 0x3FF) / 4096.0
                    vy += _s10((params[0] >> 10) & 0x3FF) / 4096.0
                    vz += _s10((params[0] >> 20) & 0x3FF) / 4096.0

                px, py, pz = _mat4_transform_point(
                    local_mtx, vx * pos_scale, vy * pos_scale, vz * pos_scale
                )
                u, v = mat.transform_uv(st_s, st_t)
                vert = (
                    round(px, 4),
                    round(py, 4),
                    round(pz, 4),
                    round(u, 4),
                    round(v, 4),
                    cr,
                    cg,
                    cb,
                )
                if prim_mode is not None:
                    prim_verts.append((vert, cur_normal))
            elif op == 0x11:  # MTX_PUSH
                local_stack.append([row[:] for row in local_mtx])
            elif op == 0x12:  # MTX_POP
                offset = _s32(params[0]) & 0x3F
                if offset >= 32:
                    offset -= 64
                if local_stack:
                    target = max(0, len(local_stack) - max(1, offset))
                    local_mtx = local_stack[target]
                    del local_stack[target:]
            elif op == 0x15:  # MTX_IDENTITY
                local_mtx = _mat4_identity()
            elif op == 0x16:  # MTX_LOAD_4x4
                vals = [_s32(w) / 4096.0 for w in params]
                local_mtx = [vals[0:4], vals[4:8], vals[8:12], vals[12:16]]
            elif op == 0x17:  # MTX_LOAD_4x3
                vals = [_s32(w) / 4096.0 for w in params]
                local_mtx = [
                    [vals[0], vals[1], vals[2], 0.0],
                    [vals[3], vals[4], vals[5], 0.0],
                    [vals[6], vals[7], vals[8], 0.0],
                    [vals[9], vals[10], vals[11], 1.0],
                ]
            elif op == 0x18:  # MTX_MULT_4x4
                vals = [_s32(w) / 4096.0 for w in params]
                mul = [vals[0:4], vals[4:8], vals[8:12], vals[12:16]]
                local_mtx = _mat4_mul(mul, local_mtx)
            elif op == 0x19:  # MTX_MULT_4x3
                vals = [_s32(w) / 4096.0 for w in params]
                mul = [
                    [vals[0], vals[1], vals[2], 0.0],
                    [vals[3], vals[4], vals[5], 0.0],
                    [vals[6], vals[7], vals[8], 0.0],
                    [vals[9], vals[10], vals[11], 1.0],
                ]
                local_mtx = _mat4_mul(mul, local_mtx)
            elif op == 0x1B:  # MTX_SCALE
                sx, sy, sz = (_s32(w) / 4096.0 for w in params)
                mul = [
                    [sx, 0.0, 0.0, 0.0],
                    [0.0, sy, 0.0, 0.0],
                    [0.0, 0.0, sz, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ]
                local_mtx = _mat4_mul(mul, local_mtx)
            elif op == 0x1C:  # MTX_TRANS
                tx, ty, tz = (_s32(w) / 4096.0 for w in params)
                mul = [
                    [1.0, 0.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0, 0.0],
                    [0.0, 0.0, 1.0, 0.0],
                    [tx, ty, tz, 1.0],
                ]
                local_mtx = _mat4_mul(mul, local_mtx)


def _parse_single_model(buf: memoryview, m_abs: int, model_name: str) -> dict[str, Any]:
    """Decode one MDL0 model entry into material batches and bounding box."""
    if m_abs + 0x40 > len(buf):
        raise ValueError(f"Truncated MDL0 model header for {model_name!r}")

    _m_sz, sbc_off, mat_off, shp_off, _evp_off = struct.unpack_from("<5I", buf, m_abs)
    pos_scale_fx, inv_pos_scale_fx = struct.unpack_from("<ii", buf, m_abs + 0x1C)
    pos_scale = pos_scale_fx / 4096.0
    inv_pos_scale = inv_pos_scale_fx / 4096.0

    # 1. Node hierarchy matrices
    node_base = m_abs + 0x40
    node_entries = _parse_3d_info_dict(buf, node_base)
    node_mtxs: list[list[list[float]]] = []
    for eb, _nname in node_entries:
        noff = struct.unpack_from("<I", eb, 0)[0]
        node_mtxs.append(_parse_node_matrix(buf, node_base + noff))

    # 2. Materials + texture/palette pairings
    materials = _parse_materials(buf, m_abs + mat_off)

    # 3. Shapes (Display Lists)
    shp_base = m_abs + shp_off
    shp_entries = _parse_3d_info_dict(buf, shp_base)
    shape_dls: list[memoryview] = []
    for eb, sname in shp_entries:
        soff = struct.unpack_from("<I", eb, 0)[0]
        sa = shp_base + soff
        if sa + 16 > len(buf):
            raise ValueError(f"Truncated shape header {sname!r}")
        _tag, _sz, _flag, dl_off, dl_sz = struct.unpack_from("<HHIII", buf, sa)
        dl_start = sa + dl_off
        dl_end = dl_start + dl_sz
        if dl_end > len(buf):
            raise ValueError(f"Truncated display list for shape {sname!r}")
        shape_dls.append(buf[dl_start:dl_end])

    # 4. Walk SBC bytecode
    sbc = buf[m_abs + sbc_off : m_abs + mat_off]
    mtx_stack = [_mat4_identity() for _ in range(32)]
    cur_mtx = _mat4_identity()
    cur_scale = 1.0
    cur_mat = 0
    node_visible = True
    batches_by_mat: dict[int, _BatchAccumulator] = {}

    sp = 0
    sbc_len = len(sbc)
    while sp < sbc_len:
        op = sbc[sp]
        base_op = op & 0x1F
        flg = op >> 5

        if base_op == 0x00:  # NOP
            sp += 1
        elif base_op == 0x01:  # RET
            break
        elif base_op == 0x02:  # NODE (nodeID, visible)
            if sp + 3 > sbc_len:
                break
            node_visible = bool(sbc[sp + 2])
            sp += 3
        elif base_op == 0x03:  # MTX (mtxIdx)
            if sp + 2 > sbc_len:
                break
            cur_mtx = mtx_stack[sbc[sp + 1] & 31]
            sp += 2
        elif base_op == 0x04:  # MAT (matID)
            if sp + 2 > sbc_len:
                break
            cur_mat = sbc[sp + 1]
            sp += 2
        elif base_op == 0x05:  # SHP (shpID)
            if sp + 2 > sbc_len:
                break
            shp_id = sbc[sp + 1]
            sp += 2
            if not node_visible:
                continue
            if not (0 <= cur_mat < len(materials)) or not (0 <= shp_id < len(shape_dls)):
                continue
            batch = batches_by_mat.get(cur_mat)
            if batch is None:
                batch = _BatchAccumulator(materials[cur_mat])
                batches_by_mat[cur_mat] = batch
            _decode_gx_display_list(
                shape_dls[shp_id], materials[cur_mat], cur_mtx, cur_scale, batch
            )
        elif base_op == 0x06:  # NODEDESC (nodeID, parentID, flags [, destMtx] [, srcMtx])
            if sp + 4 > sbc_len:
                break
            nid = sbc[sp + 1]
            sp += 4
            dest: int | None = None
            src: int | None = None
            if flg & 1:
                if sp >= sbc_len:
                    break
                dest = sbc[sp]
                sp += 1
            if flg & 2:
                if sp >= sbc_len:
                    break
                src = sbc[sp]
                sp += 1
            base_m = mtx_stack[src & 31] if src is not None else cur_mtx
            local_m = node_mtxs[nid] if 0 <= nid < len(node_mtxs) else _mat4_identity()
            cur_mtx = _mat4_mul(local_m, base_m)
            if dest is not None:
                mtx_stack[dest & 31] = cur_mtx
        elif base_op in (0x07, 0x08):  # BB / BBY (nodeID [, destMtx] [, srcMtx])
            if sp + 2 > sbc_len:
                break
            nid = sbc[sp + 1]
            sp += 2
            dest = None
            src = None
            if flg & 1:
                if sp >= sbc_len:
                    break
                dest = sbc[sp]
                sp += 1
            if flg & 2:
                if sp >= sbc_len:
                    break
                src = sbc[sp]
                sp += 1
            base_m = mtx_stack[src & 31] if src is not None else cur_mtx
            local_m = node_mtxs[nid] if 0 <= nid < len(node_mtxs) else _mat4_identity()
            combined = _mat4_mul(local_m, base_m)
            # Keep world translation for static 3D editor display with upright identity axes.
            tx, ty, tz = combined[3][0], combined[3][1], combined[3][2]
            cur_mtx = [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [tx, ty, tz, 1.0],
            ]
            if dest is not None:
                mtx_stack[dest & 31] = cur_mtx
        elif base_op == 0x09:  # NODEMIX (destMtx, numBlend, [mtxIdx, nodeID, ratio] * N)
            if sp + 3 > sbc_len:
                break
            dest = sbc[sp + 1]
            n_blend = sbc[sp + 2]
            sp += 3
            blended = [[0.0, 0.0, 0.0, 0.0] for _ in range(4)]
            for _ in range(n_blend):
                if sp + 3 > sbc_len:
                    break
                mtx_i = sbc[sp] & 31
                ratio = sbc[sp + 2] / 256.0
                sp += 3
                src_m = mtx_stack[mtx_i]
                for r in range(4):
                    for c in range(4):
                        blended[r][c] += src_m[r][c] * ratio
            blended[3][3] = 1.0
            cur_mtx = blended
            mtx_stack[dest & 31] = cur_mtx
        elif base_op == 0x0A:  # CALLDL
            sp += 9
        elif base_op == 0x0B:  # POSSCALE
            cur_scale = inv_pos_scale if (flg & 1) else pos_scale
            sp += 1
        elif base_op in (0x0C, 0x0D):  # ENVMAP / PRJMAP
            sp += 3
        else:
            raise ValueError(f"Unsupported SBC opcode 0x{op:02X} at offset {sp}")

    batches = [
        batches_by_mat[mid].to_dict()
        for mid in sorted(batches_by_mat)
        if batches_by_mat[mid].indices
    ]

    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")
    total_verts = 0
    total_tris = 0
    for b in batches:
        pos = b["positions"]
        total_verts += b["vertex_count"]
        total_tris += b["triangle_count"]
        for i in range(0, len(pos), 3):
            x, y, z = pos[i], pos[i + 1], pos[i + 2]
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            if z < min_z:
                min_z = z
            if z > max_z:
                max_z = z

    if total_verts == 0:
        min_x = max_x = min_y = max_y = min_z = max_z = 0.0

    return {
        "name": model_name,
        "pos_scale": pos_scale,
        "materials": [m.to_dict() for m in materials],
        "batches": batches,
        "bounds": {
            "min_x": round(min_x, 4),
            "max_x": round(max_x, 4),
            "min_y": round(min_y, 4),
            "max_y": round(max_y, 4),
            "min_z": round(min_z, 4),
            "max_z": round(max_z, 4),
        },
        "tile_mapping": {
            "origin_x": -256.0,
            "origin_z": -256.0,
            "tile_size": 16.0,
        },
        "vertex_count": total_verts,
        "triangle_count": total_tris,
    }


_NON_SOLID_BATCH_TOKENS: tuple[str, ...] = (
    "kage", "shadow", "water", "mizu", "umi", "ike", "shore", "zanami",
    "ki0", "grass", "kusa", "hana", "leaf", "tree", "plant_tex4", "thicket",
    "hikari", "kira", "biri", "mado", "saku", "hata", "kumo",
    "r01_sp", "r01_su", "r01_au", "r01_wi",
)


def _vkey(x: float, y: float, z: float) -> tuple[float, float, float]:
    return (round(x, 2), round(y, 2), round(z, 2))


def _tri_normal_and_area(
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    p2: tuple[float, float, float],
) -> tuple[tuple[float, float, float], float]:
    abx, aby, abz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
    acx, acy, acz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
    nx = aby * acz - abz * acy
    ny = abz * acx - abx * acz
    nz = abx * acy - aby * acx
    ln = math.sqrt(nx * nx + ny * ny + nz * nz)
    if ln < 1e-7:
        return (0.0, 1.0, 0.0), 0.0
    inv = 1.0 / ln
    return (nx * inv, ny * inv, nz * inv), 0.5 * ln


def _is_architectural_solid_batch(
    batch: dict[str, Any],
    skip_tex_names: set[str] | None = None,
) -> bool:
    """Return True if a batch represents solid architectural geometry suitable for edge chamfer."""
    if batch.get("alpha", 1.0) < 0.98:
        return False
    if batch.get("cull_mode") == "none":
        return False
    if batch.get("is_foliage"):
        return False
    tex_name = (batch.get("tex_name") or "").casefold()
    if skip_tex_names and tex_name and tex_name in skip_tex_names:
        return False
    mat_low = f"{batch.get('material_name') or ''} {tex_name}".lower()
    if any(tok in mat_low for tok in _NON_SOLID_BATCH_TOKENS):
        return False
    return True


def compute_batch_bounds_center(batch: dict[str, Any]) -> list[float] | None:
    """Compute bounding-box center [cx, cy, cz] of a batch's positions."""
    pos = batch.get("positions") or ()
    if len(pos) < 3:
        return None
    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")
    for i in range(0, len(pos), 3):
        x, y, z = pos[i], pos[i + 1], pos[i + 2]
        if x < min_x:
            min_x = x
        if x > max_x:
            max_x = x
        if y < min_y:
            min_y = y
        if y > max_y:
            max_y = y
        if z < min_z:
            min_z = z
        if z > max_z:
            max_z = z
    return [
        round(0.5 * (min_x + max_x), 4),
        round(0.5 * (min_y + max_y), 4),
        round(0.5 * (min_z + max_z), 4),
    ]


def _interp_tri_attrs(
    tri_pts: tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]],
    tri_fn: tuple[float, float, float],
    tri_vidxs: tuple[int, int, int],
    uvs: list[float],
    cols: list[float],
    orig_vi: int,
    target_p: tuple[float, float, float],
) -> tuple[tuple[float, float], tuple[float, float, float]]:
    """Interpolate UV and vertex color inside a triangle using clamped barycentric coordinates."""
    p0, p1, p2 = tri_pts
    e0 = (p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])
    c_tot = (
        e0[1] * (p2[2] - p0[2]) - e0[2] * (p2[1] - p0[1]),
        e0[2] * (p2[0] - p0[0]) - e0[0] * (p2[2] - p0[2]),
        e0[0] * (p2[1] - p0[1]) - e0[1] * (p2[0] - p0[0]),
    )
    denom = c_tot[0] * tri_fn[0] + c_tot[1] * tri_fn[1] + c_tot[2] * tri_fn[2]
    if abs(denom) < 1e-6:
        return (uvs[orig_vi * 2], uvs[orig_vi * 2 + 1]), (
            cols[orig_vi * 3],
            cols[orig_vi * 3 + 1],
            cols[orig_vi * 3 + 2],
        )

    def _bary(pa: tuple[float, float, float], pb: tuple[float, float, float]) -> float:
        ex, ey, ez = pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]
        px_v, py_v, pz_v = target_p[0] - pa[0], target_p[1] - pa[1], target_p[2] - pa[2]
        cx = ey * pz_v - ez * py_v
        cy = ez * px_v - ex * pz_v
        cz = ex * py_v - ey * px_v
        return (cx * tri_fn[0] + cy * tri_fn[1] + cz * tri_fn[2]) / denom

    w2 = max(0.0, min(1.0, _bary(p0, p1)))
    w0 = max(0.0, min(1.0, _bary(p1, p2)))
    w1 = max(0.0, min(1.0, _bary(p2, p0)))
    ws = w0 + w1 + w2
    if ws < 1e-6:
        return (uvs[orig_vi * 2], uvs[orig_vi * 2 + 1]), (
            cols[orig_vi * 3],
            cols[orig_vi * 3 + 1],
            cols[orig_vi * 3 + 2],
        )
    w0 /= ws
    w1 /= ws
    w2 /= ws
    i0, i1, i2 = tri_vidxs
    u = w0 * uvs[i0 * 2] + w1 * uvs[i1 * 2] + w2 * uvs[i2 * 2]
    v = w0 * uvs[i0 * 2 + 1] + w1 * uvs[i1 * 2 + 1] + w2 * uvs[i2 * 2 + 1]
    r = w0 * cols[i0 * 3] + w1 * cols[i1 * 3] + w2 * cols[i2 * 3]
    g = w0 * cols[i0 * 3 + 1] + w1 * cols[i1 * 3 + 1] + w2 * cols[i2 * 3 + 1]
    b = w0 * cols[i0 * 3 + 2] + w1 * cols[i1 * 3 + 2] + w2 * cols[i2 * 3 + 2]
    return (u, v), (r, g, b)


def _apply_edge_chamfer(
    batches: list[dict[str, Any]],
    skip_tex_names: set[str] | None = None,
    inset: float = 0.70,
    max_growth_ratio: float = 0.24,
) -> list[dict[str, Any]]:
    """Apply a conservative 1-step topological edge chamfer on architectural solid batches."""
    total_orig_tris = sum(b.get("triangle_count", 0) for b in batches)
    if total_orig_tris < 4:
        return batches

    norm_skip = {s.casefold() for s in skip_tex_names} if skip_tex_names else None
    solid_flags = [_is_architectural_solid_batch(b, norm_skip) for b in batches]
    if not any(solid_flags):
        return batches

    # Extract triangles and build a shared spatial adjacency map across all solid batches
    batch_tris: dict[int, list[tuple[tuple[int, int, int], tuple[tuple[float, float, float], ...], tuple[float, float, float], float, tuple[float, float, float]]]] = {}
    global_edge_map: dict[
        tuple[tuple[float, float, float], tuple[float, float, float]],
        list[tuple[int, int, tuple[float, float, float], tuple[float, float, float]]],
    ] = defaultdict(list)
    vkey_tris: dict[tuple[float, float, float], list[tuple[int, int]]] = defaultdict(list)
    vert_min_edge: dict[tuple[float, float, float], float] = defaultdict(lambda: 1e9)

    for bi, batch in enumerate(batches):
        if not solid_flags[bi]:
            continue
        pos = batch["positions"]
        idx = batch["indices"]
        n_tris = len(idx) // 3
        if n_tris < 2:
            solid_flags[bi] = False
            continue
        tlist = []
        for ti in range(n_tris):
            i0, i1, i2 = idx[ti * 3], idx[ti * 3 + 1], idx[ti * 3 + 2]
            p0 = (pos[i0 * 3], pos[i0 * 3 + 1], pos[i0 * 3 + 2])
            p1 = (pos[i1 * 3], pos[i1 * 3 + 1], pos[i1 * 3 + 2])
            p2 = (pos[i2 * 3], pos[i2 * 3 + 1], pos[i2 * 3 + 2])
            fn, area = _tri_normal_and_area(p0, p1, p2)
            cent = ((p0[0] + p1[0] + p2[0]) / 3.0, (p0[1] + p1[1] + p2[1]) / 3.0, (p0[2] + p1[2] + p2[2]) / 3.0)
            tlist.append(((i0, i1, i2), (p0, p1, p2), fn, area, cent))
            if area < 1e-4:
                continue
            ks = (_vkey(*p0), _vkey(*p1), _vkey(*p2))
            ps = (p0, p1, p2)
            for vk in ks:
                vkey_tris[vk].append((bi, ti))
            for e in range(3):
                ka, kb = ks[e], ks[(e + 1) % 3]
                if ka == kb:
                    continue
                elen = math.dist(ps[e], ps[(e + 1) % 3])
                if elen < vert_min_edge[ka]:
                    vert_min_edge[ka] = elen
                if elen < vert_min_edge[kb]:
                    vert_min_edge[kb] = elen
                ek = (ka, kb) if ka < kb else (kb, ka)
                pa, pb = (ps[e], ps[(e + 1) % 3]) if ka < kb else (ps[(e + 1) % 3], ps[e])
                global_edge_map[ek].append((bi, ti, pa, pb))
        batch_tris[bi] = tlist

    # Detect convex architectural hard edges (dihedral angle 75..105 deg)
    candidates: list[tuple[float, tuple[tuple[float, float, float], tuple[float, float, float]]]] = []
    for ek, adj in global_edge_map.items():
        if len(adj) != 2:
            continue
        bi0, ti0, pa, pb = adj[0]
        bi1, ti1, _, _ = adj[1]
        if bi0 == bi1 and ti0 == ti1:
            continue
        _, _, n0, a0, c0 = batch_tris[bi0][ti0]
        _, _, n1, a1, c1 = batch_tris[bi1][ti1]
        dot = max(-1.0, min(1.0, n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]))
        ang = math.degrees(math.acos(dot))
        if not (75.0 <= ang <= 105.0):
            continue
        elen = math.dist(pa, pb)
        if elen < 2.5:
            continue
        alt0 = (2.0 * a0) / elen
        alt1 = (2.0 * a1) / elen
        if alt0 < 1.2 or alt1 < 1.2:
            continue
        # Only chamfer outer convex architectural edges
        if (c1[0] - c0[0]) * n0[0] + (c1[1] - c0[1]) * n0[1] + (c1[2] - c0[2]) * n0[2] >= -1e-4:
            continue
        score = elen * min(alt0, alt1)
        candidates.append((score, ek))

    if not candidates:
        return batches

    # Cap selected edges so total triangle growth stays strictly < 25%
    eff_ratio = min(max_growth_ratio, 0.21 if total_orig_tris > 60 else 0.24)
    max_edges = max(0, int(math.floor(total_orig_tris * eff_ratio)) // 2)
    if max_edges <= 0:
        return batches

    candidates.sort(key=lambda item: -item[0])
    sel_edges = {ek for _sc, ek in candidates[:max_edges]}

    # Global connected-component union-find per vkey over UNCHAMFERED edges so no cracks ever form
    tri_comp_at_vkey: dict[tuple[tuple[float, float, float], int, int], int] = {}
    comp_tris: dict[tuple[tuple[float, float, float], int], list[tuple[int, int]]] = defaultdict(list)

    for vk, bt_list in vkey_tris.items():
        if len(bt_list) == 1:
            bti = bt_list[0]
            tri_comp_at_vkey[(vk, bti[0], bti[1])] = 0
            comp_tris[(vk, 0)].append(bti)
            continue
        parent = {bti: bti for bti in bt_list}

        def _find(x: tuple[int, int]) -> tuple[int, int]:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        def _union(a: tuple[int, int], b: tuple[int, int]) -> None:
            ra, rb = _find(a), _find(b)
            if ra != rb:
                parent[rb] = ra

        bt_set = set(bt_list)
        for ek, adj in global_edge_map.items():
            if ek[0] != vk and ek[1] != vk:
                continue
            if ek in sel_edges or len(adj) < 2:
                continue
            base_bt = (adj[0][0], adj[0][1])
            if base_bt not in bt_set:
                continue
            for other in adj[1:]:
                obt = (other[0], other[1])
                if obt in bt_set:
                    _union(base_bt, obt)

        roots: dict[tuple[int, int], int] = {}
        for bti in bt_list:
            r = _find(bti)
            cid = roots.get(r)
            if cid is None:
                cid = len(roots)
                roots[r] = cid
            tri_comp_at_vkey[(vk, bti[0], bti[1])] = cid
            comp_tris[(vk, cid)].append(bti)

    # Pre-index selected edges touching each vkey
    sel_edges_by_vkey: dict[tuple[float, float, float], list[Any]] = defaultdict(list)
    for ek in sel_edges:
        sel_edges_by_vkey[ek[0]].append(ek)
        sel_edges_by_vkey[ek[1]].append(ek)

    # Compute inward displacement per (vk, comp_id)
    comp_offset: dict[tuple[tuple[float, float, float], int], tuple[float, float, float]] = {}
    comp_normal: dict[tuple[tuple[float, float, float], int], tuple[float, float, float]] = {}

    for (vk, cid), ctlist in comp_tris.items():
        ax = ay = az = 0.0
        for bi, ti in ctlist:
            fn = batch_tris[bi][ti][2]
            ax += fn[0]
            ay += fn[1]
            az += fn[2]
        aln = math.sqrt(ax * ax + ay * ay + az * az)
        if aln < 1e-6:
            comp_offset[(vk, cid)] = (0.0, 0.0, 0.0)
            comp_normal[(vk, cid)] = (0.0, 1.0, 0.0)
            continue
        an = (ax / aln, ay / aln, az / aln)
        comp_normal[(vk, cid)] = an

        # Pin components spanning > 35 deg across unchamfered hard edges
        if any(
            batch_tris[bi][ti][2][0] * an[0]
            + batch_tris[bi][ti][2][1] * an[1]
            + batch_tris[bi][ti][2][2] * an[2]
            < 0.82
            for bi, ti in ctlist
        ):
            comp_offset[(vk, cid)] = (0.0, 0.0, 0.0)
            continue

        ctset = set(ctlist)
        dx = dy = dz = 0.0
        seen_dirs: list[tuple[float, float, float]] = []
        min_alt = 1e9
        for ek in sel_edges_by_vkey.get(vk, ()):
            adj = global_edge_map[ek]
            for bi, ti, pa, pb in adj:
                if (bi, ti) not in ctset:
                    continue
                _, _, fn, area, cent = batch_tris[bi][ti]
                elen = math.dist(pa, pb)
                if elen < 1e-6:
                    continue
                alt = (2.0 * area) / elen
                if alt < min_alt:
                    min_alt = alt
                ex, ey, ez = (pb[0] - pa[0]) / elen, (pb[1] - pa[1]) / elen, (pb[2] - pa[2]) / elen
                px_d = fn[1] * ez - fn[2] * ey
                py_d = fn[2] * ex - fn[0] * ez
                pz_d = fn[0] * ey - fn[1] * ex
                pln = math.sqrt(px_d * px_d + py_d * py_d + pz_d * pz_d)
                if pln < 1e-6:
                    continue
                px_d /= pln
                py_d /= pln
                pz_d /= pln
                midx = 0.5 * (pa[0] + pb[0])
                midy = 0.5 * (pa[1] + pb[1])
                midz = 0.5 * (pa[2] + pb[2])
                if (cent[0] - midx) * px_d + (cent[1] - midy) * py_d + (cent[2] - midz) * pz_d < 0.0:
                    px_d, py_d, pz_d = -px_d, -py_d, -pz_d
                if any(px_d * sx + py_d * sy + pz_d * sz > 0.95 for sx, sy, sz in seen_dirs):
                    continue
                seen_dirs.append((px_d, py_d, pz_d))
                dx += px_d
                dy += py_d
                dz += pz_d

        if not seen_dirs:
            comp_offset[(vk, cid)] = (0.0, 0.0, 0.0)
            continue

        step = min(inset, 0.18 * vert_min_edge[vk], 0.25 * min_alt)
        disp_x, disp_y, disp_z = dx * step, dy * step, dz * step
        disp_len = math.sqrt(disp_x * disp_x + disp_y * disp_y + disp_z * disp_z)
        max_disp = min(1.45 * inset, 0.22 * vert_min_edge[vk], 0.30 * min_alt)
        if disp_len > max_disp and disp_len > 1e-6:
            sf = max_disp / disp_len
            disp_x *= sf
            disp_y *= sf
            disp_z *= sf
        comp_offset[(vk, cid)] = (disp_x, disp_y, disp_z)

    # Prepare per-batch output buffers and vertex deduplication
    out_batches: list[dict[str, Any]] = []
    batch_bufs: dict[int, tuple[list[float], list[float], list[float], list[float], list[int], dict[tuple[float, ...], int]]] = {}
    tri_displaced: dict[tuple[int, int, tuple[float, float, float]], tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float], tuple[float, float, float], int]] = {}

    def _add_out_vert(
        bi: int,
        p: tuple[float, float, float],
        n: tuple[float, float, float],
        uv: tuple[float, float],
        col: tuple[float, float, float],
    ) -> int:
        npos, nnorm, nuv, ncol, _nidx, vcache = batch_bufs[bi]
        rp = (round(p[0], 4), round(p[1], 4), round(p[2], 4))
        rn = (round(n[0], 4), round(n[1], 4), round(n[2], 4))
        ruv = (round(uv[0], 4), round(uv[1], 4))
        rc = (round(col[0], 3), round(col[1], 3), round(col[2], 3))
        key = (*rp, *rn, *ruv, *rc)
        idx_v = vcache.get(key)
        if idx_v is not None:
            return idx_v
        idx_v = len(npos) // 3
        vcache[key] = idx_v
        npos.extend(rp)
        nnorm.extend(rn)
        nuv.extend(ruv)
        ncol.extend(rc)
        return idx_v

    for bi, batch in enumerate(batches):
        if not solid_flags[bi] or bi not in batch_tris:
            continue
        batch_bufs[bi] = ([], [], [], [], [], {})
        norm = batch["normals"]
        uvs = batch["uvs"]
        cols = batch["colors"]
        nidx = batch_bufs[bi][4]

        for ti, (vidxs, ps, fn, area, _cent) in enumerate(batch_tris[bi]):
            if area < 1e-4:
                continue
            out_vs: list[int] = []
            new_ps: list[tuple[float, float, float]] = []
            for slot in range(3):
                vi = vidxs[slot]
                p = ps[slot]
                vk = _vkey(*p)
                cid = tri_comp_at_vkey.get((vk, bi, ti), 0)
                ox, oy, oz = comp_offset.get((vk, cid), (0.0, 0.0, 0.0))
                np_p = (p[0] + ox, p[1] + oy, p[2] + oz)
                new_ps.append(np_p)
                uv_i, col_i = _interp_tri_attrs(ps, fn, vidxs, uvs, cols, vi, np_p)
                n_i = (norm[vi * 3], norm[vi * 3 + 1], norm[vi * 3 + 2])
                tri_displaced[(bi, ti, vk)] = (np_p, n_i, uv_i, col_i, cid)
                out_vs.append(_add_out_vert(bi, np_p, n_i, uv_i, col_i))
            _, n_area = _tri_normal_and_area(new_ps[0], new_ps[1], new_ps[2])
            if n_area >= 1e-5:
                nidx.extend(out_vs)

    # Emit chamfer strip quads for selected edges
    for ek in sel_edges:
        adj = global_edge_map[ek]
        bi0, ti0, _, _ = adj[0]
        bi1, ti1, _, _ = adj[1]
        ka, kb = ek
        da0 = tri_displaced.get((bi0, ti0, ka))
        db0 = tri_displaced.get((bi0, ti0, kb))
        da1 = tri_displaced.get((bi1, ti1, ka))
        db1 = tri_displaced.get((bi1, ti1, kb))
        if not (da0 and db0 and da1 and db1):
            continue
        pa0, _na0, uva0, cola0, _ = da0
        pb0, _nb0, uvb0, colb0, _ = db0
        pa1, _na1, uva1, cola1, _ = da1
        pb1, _nb1, uvb1, colb1, _ = db1
        if pa0 == pa1 and pb0 == pb1:
            continue

        fn0, a0 = batch_tris[bi0][ti0][2], batch_tris[bi0][ti0][3]
        fn1, a1 = batch_tris[bi1][ti1][2], batch_tris[bi1][ti1][3]
        ax, ay, az = fn0[0] + fn1[0], fn0[1] + fn1[1], fn0[2] + fn1[2]
        aln = math.sqrt(ax * ax + ay * ay + az * az)
        if aln < 1e-6:
            continue
        avg_n = (ax / aln, ay / aln, az / aln)

        # Assign cross-batch chamfer strip to the larger-area face's batch with single-island UVs
        target_bi = bi0 if a0 >= a1 else bi1
        if bi0 != bi1:
            if target_bi == bi0:
                uva1_use, uvb1_use, cola1_use, colb1_use = uva0, uvb0, cola0, colb0
                uva0_use, uvb0_use, cola0_use, colb0_use = uva0, uvb0, cola0, colb0
            else:
                uva0_use, uvb0_use, cola0_use, colb0_use = uva1, uvb1, cola1, colb1
                uva1_use, uvb1_use, cola1_use, colb1_use = uva1, uvb1, cola1, colb1
        else:
            uva0_use, uvb0_use, cola0_use, colb0_use = uva0, uvb0, cola0, colb0
            uva1_use, uvb1_use, cola1_use, colb1_use = uva1, uvb1, cola1, colb1

        va0 = _add_out_vert(target_bi, pa0, fn0, uva0_use, cola0_use)
        vb0 = _add_out_vert(target_bi, pb0, fn0, uvb0_use, colb0_use)
        va1 = _add_out_vert(target_bi, pa1, fn1, uva1_use, cola1_use)
        vb1 = _add_out_vert(target_bi, pb1, fn1, uvb1_use, colb1_use)
        tidx = batch_bufs[target_bi][4]

        tn, tarea = _tri_normal_and_area(pa0, pb0, pb1)
        if tarea >= 1e-5:
            if tn[0] * avg_n[0] + tn[1] * avg_n[1] + tn[2] * avg_n[2] >= 0.0:
                tidx.extend((va0, vb0, vb1))
                if _tri_normal_and_area(pa0, pb1, pa1)[1] >= 1e-5:
                    tidx.extend((va0, vb1, va1))
            else:
                tidx.extend((va0, vb1, vb0))
                if _tri_normal_and_area(pa0, pa1, pb1)[1] >= 1e-5:
                    tidx.extend((va0, va1, vb1))
        elif _tri_normal_and_area(pa0, pb0, pa1)[1] >= 1e-5:
            tn2, _ = _tri_normal_and_area(pa0, pb0, pa1)
            if tn2[0] * avg_n[0] + tn2[1] * avg_n[1] + tn2[2] * avg_n[2] >= 0.0:
                tidx.extend((va0, vb0, va1))
            else:
                tidx.extend((va0, va1, vb0))

    # Emit 3-way corner cap triangles where 3 chamfered components meet
    for vk, bt_list in vkey_tris.items():
        shifted_pts: dict[int, tuple[int, tuple[float, float, float], tuple[float, float, float], tuple[float, float], tuple[float, float, float]]] = {}
        for bi, ti in bt_list:
            d = tri_displaced.get((bi, ti, vk))
            if d is not None:
                p_d, n_d, uv_d, col_d, cid_d = d
                if cid_d not in shifted_pts:
                    shifted_pts[cid_d] = (bi, p_d, comp_normal.get((vk, cid_d), n_d), uv_d, col_d)
        if len(shifted_pts) == 3:
            items = list(shifted_pts.values())
            tbi, p0, n0, uv0, c0 = items[0]
            _b1, p1, n1, _uv1, c1 = items[1]
            _b2, p2, n2, _uv2, c2 = items[2]
            if p0 == p1 or p1 == p2 or p0 == p2:
                continue
            cn, carea = _tri_normal_and_area(p0, p1, p2)
            if carea < 1e-5:
                continue
            ax, ay, az = n0[0] + n1[0] + n2[0], n0[1] + n1[1] + n2[1], n0[2] + n1[2] + n2[2]
            aln = math.sqrt(ax * ax + ay * ay + az * az)
            if aln < 1e-6:
                continue
            avg_cn = (ax / aln, ay / aln, az / aln)
            iv0 = _add_out_vert(tbi, p0, avg_cn, uv0, c0)
            iv1 = _add_out_vert(tbi, p1, avg_cn, uv0, c1)
            iv2 = _add_out_vert(tbi, p2, avg_cn, uv0, c2)
            tidx = batch_bufs[tbi][4]
            if cn[0] * avg_cn[0] + cn[1] * avg_cn[1] + cn[2] * avg_cn[2] >= 0.0:
                tidx.extend((iv0, iv1, iv2))
            else:
                tidx.extend((iv0, iv2, iv1))

    for bi, batch in enumerate(batches):
        buf = batch_bufs.get(bi)
        if buf is None:
            out_batches.append(batch)
            continue
        npos, nnorm, nuv, ncol, nidx, _ = buf
        nb = dict(batch)
        nb["positions"] = npos
        nb["normals"] = nnorm
        nb["uvs"] = nuv
        nb["colors"] = ncol
        nb["indices"] = nidx
        nb["vertex_count"] = len(npos) // 3
        nb["triangle_count"] = len(nidx) // 3
        out_batches.append(nb)

    return out_batches


def apply_edge_chamfer_to_bmd(
    bmd: dict[str, Any],
    skip_tex_names: set[str] | None = None,
    inset: float = 0.70,
    max_growth_ratio: float = 0.24,
) -> dict[str, Any]:
    """Run `_apply_edge_chamfer` over parsed BMD0 batches and refresh vertex/triangle/bounds metadata."""
    batches = _apply_edge_chamfer(
        bmd["batches"],
        skip_tex_names=skip_tex_names,
        inset=inset,
        max_growth_ratio=max_growth_ratio,
    )
    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")
    total_verts = 0
    total_tris = 0
    for b in batches:
        pos = b["positions"]
        total_verts += b["vertex_count"]
        total_tris += b["triangle_count"]
        for i in range(0, len(pos), 3):
            x, y, z = pos[i], pos[i + 1], pos[i + 2]
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            if z < min_z:
                min_z = z
            if z > max_z:
                max_z = z
    if total_verts == 0:
        min_x = max_x = min_y = max_y = min_z = max_z = 0.0
    bmd["batches"] = batches
    bmd["vertex_count"] = total_verts
    bmd["triangle_count"] = total_tris
    bmd["bounds"] = {
        "min_x": round(min_x, 4),
        "max_x": round(max_x, 4),
        "min_y": round(min_y, 4),
        "max_y": round(max_y, 4),
        "min_z": round(min_z, 4),
        "max_z": round(max_z, 4),
    }
    return bmd


def parse_bmd0(
    data: bytes | bytearray | memoryview,
    chamfer: bool = False,
    skip_tex_names: set[str] | None = None,
) -> dict[str, Any]:
    """Parse an NDS BMD0 binary buffer into MDL0 models, material batches, and bounds."""
    buf = memoryview(data)
    if len(buf) < 20 or bytes(buf[:4]) != b"BMD0":
        raise ValueError("Invalid BMD0 header magic")

    bom, version, file_size, header_size, num_blocks = struct.unpack_from("<HHIHH", buf, 4)
    if bom != 0xFEFF:
        raise ValueError(f"Unexpected BMD0 BOM: 0x{bom:04X}")
    if num_blocks < 1 or 16 + num_blocks * 4 > len(buf):
        raise ValueError("Invalid BMD0 block table")

    block_offsets = struct.unpack_from(f"<{num_blocks}I", buf, 16)
    mdl0_off: int | None = None
    tex0_off: int | None = None
    for bo in block_offsets:
        if bo + 8 <= len(buf):
            tag = bytes(buf[bo : bo + 4])
            if tag == b"MDL0" and mdl0_off is None:
                mdl0_off = bo
            elif tag == b"TEX0" and tex0_off is None:
                tex0_off = bo

    if mdl0_off is None:
        raise ValueError("BMD0 archive does not contain an MDL0 block")

    model_entries = _parse_3d_info_dict(buf, mdl0_off + 8)
    models: list[dict[str, Any]] = []
    for eb, model_name in model_entries:
        if len(eb) < 4:
            raise ValueError(f"MDL0 dict entry {model_name!r} too short")
        m_rel = struct.unpack_from("<I", eb, 0)[0]
        models.append(_parse_single_model(buf, mdl0_off + m_rel, model_name))

    if not models:
        raise ValueError("MDL0 block contains no models")

    primary = models[0]
    if len(models) == 1:
        merged_batches = primary["batches"]
        merged_bounds = primary["bounds"]
        merged_verts = primary["vertex_count"]
        merged_tris = primary["triangle_count"]
    else:
        merged_batches = []
        min_x = min_y = min_z = float("inf")
        max_x = max_y = max_z = float("-inf")
        merged_verts = 0
        merged_tris = 0
        for mdl in models:
            merged_batches.extend(mdl["batches"])
            merged_verts += mdl["vertex_count"]
            merged_tris += mdl["triangle_count"]
            b = mdl["bounds"]
            if mdl["vertex_count"] > 0:
                min_x = min(min_x, b["min_x"])
                max_x = max(max_x, b["max_x"])
                min_y = min(min_y, b["min_y"])
                max_y = max(max_y, b["max_y"])
                min_z = min(min_z, b["min_z"])
                max_z = max(max_z, b["max_z"])
        if merged_verts == 0:
            min_x = max_x = min_y = max_y = min_z = max_z = 0.0
        merged_bounds = {
            "min_x": round(min_x, 4),
            "max_x": round(max_x, 4),
            "min_y": round(min_y, 4),
            "max_y": round(max_y, 4),
            "min_z": round(min_z, 4),
            "max_z": round(max_z, 4),
        }

    result = {
        "version": version,
        "file_size": file_size,
        "header_size": header_size,
        "num_blocks": num_blocks,
        "has_embedded_tex0": tex0_off is not None,
        "embedded_tex0_offset": tex0_off,
        "model_name": primary["name"],
        "models": models,
        "materials": primary["materials"],
        "batches": merged_batches,
        "bounds": merged_bounds,
        "tile_mapping": primary["tile_mapping"],
        "vertex_count": merged_verts,
        "triangle_count": merged_tris,
    }
    if chamfer:
        apply_edge_chamfer_to_bmd(result, skip_tex_names=skip_tex_names)
    return result
