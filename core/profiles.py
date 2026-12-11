"""Declarative NDS Pokémon ROM profile registry and game_code auto-detector."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from .nds_rom import NDSRom


@dataclass(frozen=True)
class RomProfile:
    """Declarative NARC/path layout and spawn configuration for an NDS Pokémon ROM."""

    profile_id: str
    generation: int
    family: str
    display_name: str
    supported: bool
    game_codes: tuple[str, ...]
    # Map & world NARCs
    map_headers_narc: str
    area_data_path: str
    matrices_narc: str
    chunks_narc: str
    textures_narc: str
    system_text_narc: str
    location_names_bank: int
    # Events & 3D buildings NARCs
    events_narc: str
    ext_buildings_narc: str
    ext_building_textures_narc: str
    int_buildings_narc: str
    int_building_textures_narc: str
    # Pokemon / sprites NARCs
    pokemon_personal_narc: str
    pokemon_sprites_narc: str
    # Dialogue & overworld NPC sprite NARCs + open-world flag defaults
    dialogue_text_narc: str
    overworld_sprites_table_narc: str
    overworld_sprites_narc: str
    default_world_flags: tuple[int, ...]
    # Default spawn in overworld
    start_chunk_id: int
    start_header_id: int
    start_matrix_id: int
    start_matrix_x: int
    start_matrix_y: int
    start_tile_x: int
    start_tile_y: int
    start_location_label: str

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["game_codes"] = list(self.game_codes)
        data["default_world_flags"] = list(self.default_world_flags)
        return data


BW1_PROFILE = RomProfile(
    profile_id="gen5_bw1",
    generation=5,
    family="bw1",
    display_name="Pokémon Black / White (Gen 5 BW1)",
    supported=True,
    game_codes=(
        "IRAS", "IRBS",  # Spain (White / Black)
        "IRAO", "IRBO",  # USA/EU English
        "IRAJ", "IRBJ",  # Japan
        "IRAF", "IRBF",  # France
        "IRAD", "IRBD",  # Germany
        "IRAI", "IRBI",  # Italy
        "IRAK", "IRBK",  # Korea
    ),
    map_headers_narc="a/0/1/2",
    area_data_path="a/0/1/3",
    matrices_narc="a/0/0/9",
    chunks_narc="a/0/0/8",
    textures_narc="a/0/1/4",
    system_text_narc="a/0/0/2",
    location_names_bank=89,
    events_narc="a/1/2/5",
    ext_buildings_narc="a/2/2/9",
    ext_building_textures_narc="a/1/7/6",
    int_buildings_narc="a/2/3/0",
    int_building_textures_narc="a/1/7/7",
    pokemon_personal_narc="a/0/1/6",
    pokemon_sprites_narc="a/0/0/4",
    dialogue_text_narc="a/0/0/3",
    overworld_sprites_table_narc="a/0/4/8",
    overworld_sprites_narc="a/0/4/9",
    default_world_flags=(),
    start_chunk_id=0,
    start_header_id=389,
    start_matrix_id=0,
    start_matrix_x=24,
    start_matrix_y=23,
    start_tile_x=15,
    start_tile_y=15,
    start_location_label="Pueblo Arcilla",
)

# Clean extensible stub for Pokémon Black 2 / White 2
BW2_STUB_PROFILE = RomProfile(
    profile_id="gen5_bw2",
    generation=5,
    family="bw2",
    display_name="Pokémon Black 2 / White 2 (Gen 5 BW2 - Stub)",
    supported=False,
    game_codes=(
        "IREO", "IRDO",  # USA/EU English
        "IRES", "IRDS",  # Spain
        "IREJ", "IRDJ",  # Japan
        "IREF", "IRDF",  # France
        "IRED", "IRDD",  # Germany
        "IREI", "IRDI",  # Italy
    ),
    map_headers_narc="a/0/1/2",
    area_data_path="a/0/1/3",
    matrices_narc="a/0/0/9",
    chunks_narc="a/0/0/8",
    textures_narc="a/0/1/4",
    system_text_narc="a/0/0/2",
    location_names_bank=109,
    events_narc="a/1/2/6",
    ext_buildings_narc="a/2/2/5",
    ext_building_textures_narc="a/1/7/4",
    int_buildings_narc="a/2/2/6",
    int_building_textures_narc="a/1/7/5",
    pokemon_personal_narc="a/0/1/6",
    pokemon_sprites_narc="a/0/0/4",
    dialogue_text_narc="a/0/0/3",
    overworld_sprites_table_narc="a/0/4/8",
    overworld_sprites_narc="a/0/4/9",
    default_world_flags=(),
    start_chunk_id=0,
    start_header_id=0,
    start_matrix_id=0,
    start_matrix_x=0,
    start_matrix_y=0,
    start_tile_x=16,
    start_tile_y=16,
    start_location_label="Aspertia City",
)

# Clean extensible stub for Gen 4 (Platinum / HGSS)
GEN4_STUB_PROFILE = RomProfile(
    profile_id="gen4_ds",
    generation=4,
    family="gen4",
    display_name="Pokémon Platinum / HGSS (Gen 4 - Stub)",
    supported=False,
    game_codes=(
        "CPUS", "CPUE", "CPUJ", "CPUF", "CPUD", "CPUI",  # Platinum
        "IPKS", "IPKE", "IPKJ",  # SoulSilver
        "IPGS", "IPGE", "IPGJ",  # HeartGold
    ),
    map_headers_narc="fielddata/maptable/mapname.bin",
    area_data_path="fielddata/areadata/area_data.narc",
    matrices_narc="fielddata/mapmatrix/map_matrix.narc",
    chunks_narc="fielddata/land_data/land_data.narc",
    textures_narc="fielddata/areadata/area_map_tex/map_tex_set.narc",
    system_text_narc="msgdata/pl_msg.narc",
    location_names_bank=433,
    events_narc="fielddata/eventdata/zone_event.narc",
    ext_buildings_narc="fielddata/build_model/build_model.narc",
    ext_building_textures_narc="fielddata/areadata/area_build_model/areabm_texset.narc",
    int_buildings_narc="fielddata/build_model/build_model.narc",
    int_building_textures_narc="fielddata/areadata/area_build_model/areabm_texset.narc",
    pokemon_personal_narc="poketool/personal/pl_personal.narc",
    pokemon_sprites_narc="poketool/pokegra/pl_pokegra.narc",
    dialogue_text_narc="msgdata/pl_msg.narc",
    overworld_sprites_table_narc="",
    overworld_sprites_narc="",
    default_world_flags=(),
    start_chunk_id=0,
    start_header_id=0,
    start_matrix_id=0,
    start_matrix_x=0,
    start_matrix_y=0,
    start_tile_x=16,
    start_tile_y=16,
    start_location_label="Twinleaf Town",
)

ALL_PROFILES: tuple[RomProfile, ...] = (
    BW1_PROFILE,
    BW2_STUB_PROFILE,
    GEN4_STUB_PROFILE,
)


def read_rom_header_info(rom: NDSRom) -> dict[str, str]:
    """Extract clean ASCII title, 4-char game_code, and 2-char maker_code from NDS header."""
    title = bytes(rom.header[0x00:0x0C]).split(b"\x00", 1)[0].decode("ascii", errors="replace").strip()
    game_code = bytes(rom.header[0x0C:0x10]).decode("ascii", errors="replace").strip()
    maker_code = bytes(rom.header[0x10:0x12]).decode("ascii", errors="replace").strip()
    return {
        "title": title,
        "game_code": game_code,
        "maker_code": maker_code,
    }


def detect_rom_profile(rom: NDSRom) -> RomProfile:
    """Auto-detect the best matching RomProfile from the NDS ROM header game_code."""
    info = read_rom_header_info(rom)
    code = info["game_code"].upper()

    for prof in ALL_PROFILES:
        if code in prof.game_codes:
            return prof

    # Prefix fallback matching
    if len(code) == 4 and code.startswith("IR"):
        if code[2] in ("A", "B"):
            return BW1_PROFILE
        if code[2] in ("D", "E"):
            return BW2_STUB_PROFILE
    if len(code) == 4 and (code.startswith("CPU") or code.startswith("IPK") or code.startswith("IPG")):
        return GEN4_STUB_PROFILE

    # Default fallback to BW1 if the BW1 map headers NARC exists in NitroFS
    if BW1_PROFILE.map_headers_narc in rom.path_to_id:
        return BW1_PROFILE

    raise ValueError(f"Unsupported NDS ROM game_code={code!r} (title={info['title']!r})")
