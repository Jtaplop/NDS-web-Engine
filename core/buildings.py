"""Gen 5 BW1 3D building models (AB containers in a/2/2/9 & a/2/3/0) and BTX0 textures (a/1/7/6 & a/1/7/7)."""

from __future__ import annotations

import struct
from typing import Any

from .bmd0 import apply_edge_chamfer_to_bmd, compute_batch_bounds_center, parse_bmd0
from .btx0 import BTX0File
from .maps import _match_btx_palette, _match_btx_texture
from .narc import NARCArchive
from .nds_rom import NDSRom
from .profiles import BW1_PROFILE, RomProfile

_FOLIAGE_MODEL_TOKENS: tuple[str, ...] = (
    "plant", "thicket", "tree", "bush", "shrub", "hana", "flower",
    "ki0", "leaf", "r01_sp", "r01_su", "r01_au", "r01_wi",
)


def _is_foliage_prop_or_tex(model_name: str, tex_name: str) -> bool:
    combined = f"{model_name} {tex_name}".lower()
    return any(tok in combined for tok in _FOLIAGE_MODEL_TOKENS)


class BuildingStore:
    """Resolve Gen 5 sec-2 building model_ids to real BMD0 3D meshes and BTX0 textures."""

    def __init__(
        self,
        rom: NDSRom,
        profile: RomProfile = BW1_PROFILE,
        narc_cache: dict[str, NARCArchive] | None = None,
    ) -> None:
        self.rom = rom
        self.profile = profile
        self.narc_cache: dict[str, NARCArchive] = narc_cache if narc_cache is not None else {}

        self._area_raw: bytes | None = None
        # (is_interior) -> dict[model_id, tuple[pack_id, sub_idx]]
        self._global_index: dict[bool, dict[int, tuple[int, int]]] = {}
        # (is_interior, pack_id) -> dict[model_id, sub_idx]
        self._pack_index: dict[tuple[bool, int], dict[int, int]] = {}
        # (is_interior, pack_id) -> BTX0File
        self._btx_cache: dict[tuple[bool, int], BTX0File] = {}
        # (model_id, is_interior, pack_id) -> parsed mesh3d dict
        self._mesh_cache: dict[tuple[int, bool, int | None], dict[str, Any]] = {}

    def _get_narc(self, path: str) -> NARCArchive:
        norm = path.lstrip("/")
        narc = self.narc_cache.get(norm)
        if narc is None:
            narc = self.rom.get_narc(norm)
            self.narc_cache[norm] = narc
        return narc

    def get_area_info(self, area_id: int) -> dict[str, Any]:
        """Read 10-byte Area Data entry from a/0/1/3[area_id] -> pack_id & is_interior."""
        if self._area_raw is None:
            self._area_raw = self.rom.read_file(self.profile.area_data_path)
        count = len(self._area_raw) // 10
        if not (0 <= area_id < count):
            return {"area_id": area_id, "pack_id": 0, "map_texture_id": area_id, "is_interior": False}
        off = area_id * 10
        pack_id, map_tex_id, _u2, _u3, flags = struct.unpack_from("<5H", self._area_raw, off)
        # Byte 6 of the 10-byte area record is 0 for indoor/interior areas (a/2/3/0) and 1 for exterior areas (a/2/2/9)
        is_interior = self._area_raw[off + 6] == 0
        return {
            "area_id": area_id,
            "pack_id": pack_id,
            "map_texture_id": map_tex_id,
            "is_interior": is_interior,
            "flags": flags,
        }

    def resolve_building_placement(
        self,
        model_id: int,
        is_interior: bool = False,
        preferred_pack_id: int | None = None,
    ) -> tuple[bool, int]:
        """Resolve exact (is_interior, pack_id) containing `model_id` and its matching BTX0 textures."""
        res_int, res_pack, _sub_idx = self._resolve_model(
            model_id, is_interior=is_interior, pack_id=preferred_pack_id
        )
        return res_int, res_pack

    def _get_ab_narc(self, is_interior: bool) -> NARCArchive:
        path = self.profile.int_buildings_narc if is_interior else self.profile.ext_buildings_narc
        return self._get_narc(path)

    def _get_tex_narc(self, is_interior: bool) -> NARCArchive:
        path = (
            self.profile.int_building_textures_narc
            if is_interior
            else self.profile.ext_building_textures_narc
        )
        return self._get_narc(path)

    def _index_pack(self, is_interior: bool, pack_id: int) -> dict[int, int]:
        key = (is_interior, pack_id)
        cached = self._pack_index.get(key)
        if cached is not None:
            return cached

        narc = self._get_ab_narc(is_interior)
        mapping: dict[int, int] = {}
        if 0 <= pack_id < len(narc):
            raw = narc[pack_id]
            if len(raw) >= 8 and raw[:2] == b"AB":
                cnt = struct.unpack_from("<H", raw, 2)[0]
                half = cnt // 2
                if half > 0 and 4 + (cnt + 1) * 4 <= len(raw):
                    offs = struct.unpack_from(f"<{cnt + 1}I", raw, 4)
                    for si in range(half):
                        s0, s1 = offs[si], offs[si + 1]
                        if s1 - s0 >= 4 and s1 <= len(raw):
                            full_id = struct.unpack_from("<I", raw, s0)[0]
                            low_id = full_id & 0xFFFF
                            # Prefer exact non-door entries (upper 16 bits == 0) over door variants
                            if low_id not in mapping or (full_id >> 16) == 0:
                                mapping[low_id] = si
                            if full_id != low_id and full_id not in mapping:
                                mapping[full_id] = si
        self._pack_index[key] = mapping
        return mapping

    def _ensure_global_index(self, is_interior: bool) -> dict[int, tuple[int, int]]:
        idx = self._global_index.get(is_interior)
        if idx is not None:
            return idx
        narc = self._get_ab_narc(is_interior)
        idx = {}
        for pack_id in range(len(narc)):
            pmap = self._index_pack(is_interior, pack_id)
            for mid, si in pmap.items():
                if mid not in idx:
                    idx[mid] = (pack_id, si)
        self._global_index[is_interior] = idx
        return idx

    def _resolve_model(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
    ) -> tuple[bool, int, int]:
        """Resolve (model_id, is_interior, pack_id) -> (resolved_is_interior, resolved_pack_id, sub_idx)."""
        if pack_id is not None:
            pmap = self._index_pack(is_interior, pack_id)
            if model_id in pmap:
                return is_interior, pack_id, pmap[model_id]

        gmap = self._ensure_global_index(is_interior)
        if model_id in gmap:
            pid, si = gmap[model_id]
            return is_interior, pid, si

        # Fallback: check opposite exterior/interior archive
        other = not is_interior
        gmap_other = self._ensure_global_index(other)
        if model_id in gmap_other:
            pid, si = gmap_other[model_id]
            return other, pid, si

        raise KeyError(f"Building model_id={model_id} not found (is_interior={is_interior}, pack_id={pack_id})")

    def _extract_bmd0_bytes(self, is_interior: bool, pack_id: int, sub_idx: int) -> bytes:
        narc = self._get_ab_narc(is_interior)
        raw = narc[pack_id]
        cnt = struct.unpack_from("<H", raw, 2)[0]
        half = cnt // 2
        offs = struct.unpack_from(f"<{cnt + 1}I", raw, 4)
        bmd_idx = half + sub_idx
        return bytes(raw[offs[bmd_idx] : offs[bmd_idx + 1]])

    def _get_pack_btx(self, is_interior: bool, pack_id: int) -> BTX0File | None:
        key = (is_interior, pack_id)
        if key in self._btx_cache:
            return self._btx_cache[key]
        tex_narc = self._get_tex_narc(is_interior)
        if 0 <= pack_id < len(tex_narc):
            raw = tex_narc[pack_id]
            if len(raw) >= 16 and raw[:4] == b"BTX0":
                btx = BTX0File.from_bytes(raw)
                self._btx_cache[key] = btx
                return btx
        return None

    def _resolve_btx_for_model(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
    ) -> tuple[bool, int, bytes, dict[str, Any], BTX0File | None, bool]:
        res_int, res_pack, sub_idx = self._resolve_model(model_id, is_interior=is_interior, pack_id=pack_id)
        bmd_bytes = self._extract_bmd0_bytes(res_int, res_pack, sub_idx)
        if bmd_bytes[:4] != b"BMD0":
            raise ValueError(f"Building model_id={model_id} pack={res_pack} sub={sub_idx} is not BMD0")

        bmd = parse_bmd0(bmd_bytes, chamfer=False)
        btx: BTX0File | None = None
        uses_embedded_tex = False

        if bmd.get("has_embedded_tex0"):
            tex0_off = bmd["embedded_tex0_offset"]
            if tex0_off is not None and tex0_off < len(bmd_bytes):
                tex0_slice = bmd_bytes[tex0_off:]
                wrapped = (
                    b"BTX0"
                    + struct.pack("<HHIHHI", 0xFEFF, 1, 20 + len(tex0_slice), 16, 1, 20)
                    + tex0_slice
                )
                btx = BTX0File.from_bytes(wrapped)
                uses_embedded_tex = True

        if btx is None:
            btx = self._get_pack_btx(res_int, res_pack)

        return res_int, res_pack, bmd_bytes, bmd, btx, uses_embedded_tex

    def get_building_mesh3d(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
        foliage_hint: bool = False,
        apply_chamfer: bool = False,
    ) -> dict[str, Any]:
        """Parse a Gen 5 3D building BMD0 mesh and bind its BTX0 textures."""
        cache_key = (model_id, bool(is_interior), pack_id, bool(foliage_hint), bool(apply_chamfer))
        cached = self._mesh_cache.get(cache_key)
        if cached is not None:
            return cached

        res_int, res_pack, _bmd_bytes, bmd, btx, uses_embedded_tex = self._resolve_btx_for_model(
            model_id, is_interior=is_interior, pack_id=pack_id
        )

        non_solid_tex_names: set[str] = set()
        batch_semantics: list[tuple[Any, int | None, dict[str, Any] | None, bool]] = []
        model_name = bmd["model_name"]

        for batch in bmd["batches"]:
            tex_obj = None
            pal_idx = None
            sem = None
            is_fol = False
            if btx is not None:
                tex_obj = _match_btx_texture(batch["tex_name"], batch["material_name"], btx)
                if tex_obj is not None:
                    pal_idx = _match_btx_palette(batch["pal_name"], tex_obj, btx)
                    sem = btx.analyze_texture_semantics(tex_obj.index, pal_index=pal_idx)
                    is_fol = bool(sem["is_foliage_color"]) or (
                        bool(sem["is_vegetation_hue"])
                        and (foliage_hint or _is_foliage_prop_or_tex(model_name, tex_obj.name))
                    )
                    if is_fol or sem["zero_alpha_frac"] >= 0.40:
                        if batch.get("tex_name"):
                            non_solid_tex_names.add(batch["tex_name"].casefold())
                        non_solid_tex_names.add(tex_obj.name.casefold())
            batch_semantics.append((tex_obj, pal_idx, sem, is_fol))

        if apply_chamfer:
            apply_edge_chamfer_to_bmd(bmd, skip_tex_names=non_solid_tex_names)

        textures_out: list[dict[str, Any]] = []
        seen_tex_keys: set[str] = set()
        batches_out: list[dict[str, Any]] = []
        matched_batches = 0

        for batch, (tex_obj, pal_idx, sem, is_fol) in zip(bmd["batches"], batch_semantics):
            tex_key: str | None = None
            if tex_obj is not None and sem is not None:
                matched_batches += 1
                rs = bool(batch["repeat_s"])
                rt = bool(batch["repeat_t"])
                fs = bool(batch["flip_s"])
                ft = bool(batch["flip_t"])
                pal_tag = str(pal_idx) if pal_idx is not None else "none"
                tex_key = f"b{model_id}_t{tex_obj.index}_p{pal_tag}_r{int(rs)}{int(rt)}_f{int(fs)}{int(ft)}"
                if tex_key not in seen_tex_keys:
                    seen_tex_keys.add(tex_key)
                    url = (
                        f"/api/building/{model_id}/tex/{tex_obj.index}.png"
                        f"?pack={res_pack}&interior={int(res_int)}&scale=1"
                    )
                    if pal_idx is not None:
                        url += f"&pal_index={pal_idx}"
                    has_emissive = bool(sem["has_emissive"])
                    textures_out.append(
                        {
                            "tex_key": tex_key,
                            "tex_index": tex_obj.index,
                            "pal_index": pal_idx,
                            "name": tex_obj.name,
                            "width": tex_obj.width,
                            "height": tex_obj.height,
                            "repeat_s": rs,
                            "repeat_t": rt,
                            "flip_s": fs,
                            "flip_t": ft,
                            "url": url,
                            "hd_url": f"{url}&hd=1",
                            "normal_url": f"{url}&map=normal",
                            "emissive_url": f"{url}&map=emissive" if has_emissive else None,
                            "has_emissive": has_emissive,
                            "alpha_mode": sem["alpha_mode"],
                            "is_foliage_tex": bool(sem["is_foliage_color"] or is_fol),
                        }
                    )

            foliage_center = compute_batch_bounds_center(batch) if is_fol else None
            batches_out.append(
                {
                    "material_name": batch["material_name"],
                    "tex_name": batch["tex_name"],
                    "tex_key": tex_key,
                    "alpha": batch["alpha"],
                    "cull_mode": batch["cull_mode"],
                    "cull_bits": batch.get("cull_bits", 2),
                    "has_gx_normals": batch.get("has_gx_normals", False),
                    "is_foliage": is_fol,
                    "foliage_center": foliage_center,
                    "vertex_count": batch["vertex_count"],
                    "triangle_count": batch["triangle_count"],
                    "positions": batch["positions"],
                    "normals": batch["normals"],
                    "uvs": batch["uvs"],
                    "colors": batch["colors"],
                    "indices": batch["indices"],
                }
            )

        result = {
            "model_id": model_id,
            "pack_id": res_pack,
            "is_interior": res_int,
            "uses_embedded_tex": uses_embedded_tex,
            "model_name": bmd["model_name"],
            "vertex_count": bmd["vertex_count"],
            "triangle_count": bmd["triangle_count"],
            "matched_batches": matched_batches,
            "total_batches": len(batches_out),
            "bounds": bmd["bounds"],
            "textures": textures_out,
            "batches": batches_out,
        }
        self._mesh_cache[cache_key] = result
        return result

    def _get_required_btx(
        self,
        model_id: int,
        is_interior: bool = False,
        pack_id: int | None = None,
    ) -> BTX0File:
        _ri, _rp, _bytes, _bmd, btx, _emb = self._resolve_btx_for_model(
            model_id, is_interior=is_interior, pack_id=pack_id
        )
        if btx is None:
            raise FileNotFoundError(f"No BTX0 texture archive found for building model_id={model_id}")
        return btx

    def render_building_texture_png(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render a building BTX0 (or embedded TEX0) texture to RGBA PNG bytes."""
        btx = self._get_required_btx(model_id, is_interior=is_interior, pack_id=pack_id)
        return btx.render_texture_png(tex_index, pal_index=pal_index, scale=scale)

    def render_building_texture_hd_png(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 2,
    ) -> bytes:
        """Render a CIELAB bilateral filtered HD building texture PNG."""
        btx = self._get_required_btx(model_id, is_interior=is_interior, pack_id=pack_id)
        return btx.render_texture_hd_png(tex_index, pal_index=pal_index, scale=scale)

    def render_building_texture_normal_png(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render a tangent-space normal map PNG for a building texture."""
        btx = self._get_required_btx(model_id, is_interior=is_interior, pack_id=pack_id)
        return btx.render_texture_normal_png(tex_index, pal_index=pal_index, scale=scale)

    def render_building_texture_emissive_with_flag(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 1,
    ) -> tuple[bytes, bool]:
        """Render a night emissive mask PNG plus `has_emissive` flag for a building texture."""
        btx = self._get_required_btx(model_id, is_interior=is_interior, pack_id=pack_id)
        return btx.render_texture_emissive_with_flag(tex_index, pal_index=pal_index, scale=scale)

    def render_building_texture_emissive_png(
        self,
        model_id: int,
        tex_index: int,
        pal_index: int | None = None,
        is_interior: bool = False,
        pack_id: int | None = None,
        scale: int = 1,
    ) -> bytes:
        """Render a night emissive mask PNG for a building texture."""
        btx = self._get_required_btx(model_id, is_interior=is_interior, pack_id=pack_id)
        return btx.render_texture_emissive_png(tex_index, pal_index=pal_index, scale=scale)
