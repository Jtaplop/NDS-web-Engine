"""Nintendo DS BMD0 (MDL0) 3D model, SBC bytecode, and GX Display List parser."""

from __future__ import annotations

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
        if n0 is None or n1 is None or n2 is None:
            fn = _compute_face_normal((v0[0], v0[1], v0[2]), (v1[0], v1[1], v1[2]), (v2[0], v2[1], v2[2]))
            n0 = n0 if n0 is not None else fn
            n1 = n1 if n1 is not None else fn
            n2 = n2 if n2 is not None else fn
        ia = self._add_vertex(v0, n0)
        ib = self._add_vertex(v1, n1)
        ic = self._add_vertex(v2, n2)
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


def parse_bmd0(data: bytes | bytearray | memoryview) -> dict[str, Any]:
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

    return {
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
