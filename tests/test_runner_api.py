"""Automated API and ROM verification tests for the HD 3D NDS Pokemon Web Runner."""

from __future__ import annotations

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import urlopen

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import server as runner_server  # noqa: E402

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


class RunnerApiTestCase(unittest.TestCase):
    """Live HTTP verification against the real Pokemon White (Spain) ROM."""

    httpd: ThreadingHTTPServer
    thread: threading.Thread
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        cfg = runner_server._load_config()
        rom_path = cfg["rom_path"]
        cls.backend = runner_server.RunnerBackend(rom_path)
        handler_cls = runner_server._make_handler(cls.backend)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
        host, port = cls.httpd.server_address
        cls.base_url = f"http://{host}:{port}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=3.0)

    def _get_json(self, path: str) -> tuple[int, dict, dict]:
        with urlopen(f"{self.base_url}{path}", timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            return resp.status, dict(resp.headers), body

    def _get_bytes(self, path: str) -> tuple[int, dict, bytes]:
        with urlopen(f"{self.base_url}{path}", timeout=15) as resp:
            return resp.status, dict(resp.headers), resp.read()

    def test_01_status(self) -> None:
        status, _, data = self._get_json("/api/status")
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["game_code"], "IRAS")
        self.assertIn("profile", data)
        start = data["start"]
        self.assertEqual(start["chunk_id"], 0)
        self.assertEqual(start["header_id"], 389)
        self.assertEqual(start["matrix_id"], 0)
        self.assertEqual(start["matrix_x"], 24)
        self.assertEqual(start["matrix_y"], 23)
        self.assertEqual(start["tile_x"], 15)
        self.assertEqual(start["tile_y"], 15)

        featured = data.get("featured_places", [])
        self.assertGreaterEqual(len(featured), 7)
        for place in featured:
            cid = place["chunk_id"]
            hid = place["header_id"]
            _, _, chunk = self._get_json(f"/api/chunk/{cid}?header_id={hid}&mx={place['mx']}&my={place['my']}")
            tile = next(t for t in chunk["tiles"] if t["x"] == place["tile_x"] and t["y"] == place["tile_y"])
            self.assertTrue(tile["walkable"], f"Featured place {place['name']} must be walkable at ({place['tile_x']},{place['tile_y']})")

    def test_02_world_and_matrices(self) -> None:
        status, _, world = self._get_json("/api/world")
        self.assertEqual(status, 200)
        self.assertEqual(world["matrix_id"], 0)
        self.assertEqual(world["width"], 29)
        self.assertEqual(world["height"], 27)
        self.assertGreater(len(world["cells"]), 100)
        self.assertGreaterEqual(len(world["zones"]), 400)
        self.assertGreater(len(world["chunk_previews"]), 50)
        self.assertGreater(len(world["region_labels"]), 5)

        st0, _, m0 = self._get_json("/api/matrix/0")
        self.assertEqual(st0, 200)
        self.assertEqual(m0["width"], 29)
        self.assertEqual(m0["height"], 27)

        st39, _, m39 = self._get_json("/api/matrix/39")
        self.assertEqual(st39, 200)
        self.assertGreater(len(m39["cells"]), 0)

    def test_03_chunk_0_tiles_buildings_events(self) -> None:
        status, _, chunk = self._get_json("/api/chunk/0?header_id=389&mx=24&my=23")
        self.assertEqual(status, 200)
        self.assertEqual(chunk["chunk_id"], 0)
        self.assertEqual(chunk["width"], 32)
        self.assertEqual(chunk["height"], 32)
        self.assertEqual(len(chunk["tiles"]), 1024)

        spawn_tile = next(t for t in chunk["tiles"] if t["x"] == 15 and t["y"] == 15)
        self.assertTrue(spawn_tile["walkable"], "Spawn tile (15,15) in Pueblo Arcilla must be walkable")

        self.assertGreater(len(chunk["buildings"]), 0)
        self.assertIsNotNone(chunk["default_texture_id"])

        events = chunk["events"]
        self.assertEqual(events["header_id"], 389)
        self.assertGreaterEqual(len(events["warps"]), 4)
        self.assertGreaterEqual(len(events["npcs"]), 1)

        warp0 = events["warps"][0]
        self.assertGreaterEqual(warp0["dest_header_id"], 0)
        self.assertGreaterEqual(warp0["dest_matrix_id"], 0)
        self.assertGreaterEqual(warp0["dest_chunk_id"], 0)

    def test_04_chunk_0_mesh3d_and_textures(self) -> None:
        status, _, mesh = self._get_json("/api/chunk/0/mesh3d")
        self.assertEqual(status, 200)
        self.assertGreater(mesh["vertex_count"], 100)
        self.assertGreater(mesh["triangle_count"], 100)
        self.assertGreater(mesh["matched_batches"], 0)
        self.assertGreater(len(mesh["batches"]), 0)
        self.assertGreater(len(mesh["textures"]), 0)

        tex0 = mesh["textures"][0]
        self.assertTrue(tex0["url"].startswith("/api/textures/"))
        tst, headers, png = self._get_bytes(tex0["url"])
        self.assertEqual(tst, 200)
        self.assertTrue(png.startswith(PNG_SIGNATURE))
        self.assertIn("max-age", headers.get("Cache-Control", ""))

    def test_05_real_3d_buildings_exterior_and_interior(self) -> None:
        # Check Pueblo Arcilla exterior buildings (5=house, 6=lab, 69=plant) + Ruta 13 (25, 54)
        _, _, chunk0 = self._get_json("/api/chunk/0?header_id=389&mx=24&my=23")
        pack_id = chunk0["area_info"]["pack_id"]
        self.assertIsNotNone(pack_id)

        for model_id in (5, 6, 69):
            st, _, bmesh = self._get_json(f"/api/building/{model_id}/mesh3d?pack={pack_id}&interior=0")
            self.assertEqual(st, 200)
            self.assertGreater(bmesh["triangle_count"], 0, f"Building {model_id} must have >0 triangles")
            self.assertGreater(bmesh["vertex_count"], 0)
            self.assertGreater(len(bmesh["batches"]), 0)
            self.assertGreater(len(bmesh["textures"]), 0)

            tex_url = bmesh["textures"][0]["url"]
            tst, headers, png = self._get_bytes(tex_url)
            self.assertEqual(tst, 200)
            self.assertTrue(png.startswith(PNG_SIGNATURE))
            self.assertIn("max-age", headers.get("Cache-Control", ""))

        # Global fallback without pack/interior query params
        for model_id in (25, 54, 69):
            st, _, bmesh = self._get_json(f"/api/building/{model_id}/mesh3d")
            self.assertEqual(st, 200)
            self.assertGreater(bmesh["triangle_count"], 0, f"Global fallback building {model_id} must have >0 triangles")

        # Interior chunk 504 (Pueblo Arcilla warp 0 destination)
        st_c, _, chunk504 = self._get_json("/api/chunk/504?header_id=390")
        self.assertEqual(st_c, 200)
        st_m, _, mesh504 = self._get_json("/api/chunk/504/mesh3d")
        self.assertEqual(st_m, 200)
        self.assertGreater(mesh504["triangle_count"], 0)
        b0_mesh = mesh504["batches"][0]
        self.assertIn("normals", b0_mesh)
        self.assertEqual(len(b0_mesh["normals"]), len(b0_mesh["positions"]))
        self.assertIn(b0_mesh["cull_mode"], ("none", "back", "front"))

        self.assertGreaterEqual(len(chunk504["buildings"]), 10, "Chunk 504 interior must have house decorations")
        for b in chunk504["buildings"]:
            self.assertLess(b["z"], 0.0, f"Interior prop {b['model_id']} must sit inside room (z < 0), got {b['z']}")
        b0 = chunk504["buildings"][0]
        b_pack = b0.get("pack_id")
        b_int = 1 if b0.get("is_interior") else 0
        q = f"?pack={b_pack}&interior={b_int}" if b_pack is not None else f"?interior={b_int}"
        st_b, _, bmesh = self._get_json(f"/api/building/{b0['model_id']}/mesh3d{q}")
        self.assertEqual(st_b, 200)
        self.assertGreater(bmesh["triangle_count"], 0)
        self.assertIn("normals", bmesh["batches"][0])
        self.assertIn(bmesh["batches"][0]["cull_mode"], ("none", "back", "front"))

    def test_06_events_endpoint(self) -> None:
        status, _, ev = self._get_json("/api/events/389")
        self.assertEqual(status, 200)
        self.assertEqual(ev["header_id"], 389)
        self.assertGreaterEqual(len(ev["warps"]), 4)
        self.assertGreaterEqual(len(ev["npcs"]), 1)

    def test_07_pokemon_sample_and_sprites(self) -> None:
        status, _, sample = self._get_json("/api/pokemon/sample")
        self.assertEqual(status, 200)
        party = sample["party"]
        self.assertEqual(len(party), 6)
        first = party[0]
        self.assertIn("name", first)
        self.assertGreater(first["level"], 0)
        self.assertGreater(first["max_hp"], 0)
        self.assertIn("stats", first)
        self.assertGreater(first["stats"]["hp"], 0)
        self.assertGreaterEqual(len(first["moves"]), 1)
        self.assertIn("power", first["moves"][0])
        self.assertTrue(first["sprite_front_url"].startswith("/api/sprites/"))
        self.assertTrue(first["sprite_back_url"].startswith("/api/sprites/"))

        sst, _, png = self._get_bytes(first["sprite_url"])
        self.assertEqual(sst, 200)
        self.assertTrue(png.startswith(PNG_SIGNATURE))

    def test_08_encounters_and_wild_battle(self) -> None:
        # Ruta 1 (header 317), Ruta 13 (header 370), Cueva Electrorroca 1F (header 195)
        for hid in (317, 370, 195):
            st, _, enc = self._get_json(f"/api/encounters/{hid}?season=0")
            self.assertEqual(st, 200)
            self.assertGreater(len(enc["tables"]["grass"]), 0, f"Header {hid} must have grass/cave encounter slots")

            st_b, _, wild = self._get_json(f"/api/battle/wild?header_id={hid}&terrain=grass&season=0")
            self.assertEqual(st_b, 200)
            self.assertGreater(wild["species_id"], 0)
            self.assertGreater(wild["level"], 0)
            self.assertGreater(wild["max_hp"], 0)
            self.assertGreater(wild["catch_rate"], 0)
            self.assertGreaterEqual(len(wild["moves"]), 1)
            self.assertTrue(wild["sprite_front_url"].startswith("/api/sprites/"))

    def test_09_unknown_api_returns_404(self) -> None:
        with self.assertRaises(HTTPError) as ctx:
            urlopen(f"{self.base_url}/api/does_not_exist", timeout=5)
        self.assertEqual(ctx.exception.code, 404)

    def test_10_native_doorway_round_trips(self) -> None:
        # Each endpoint is (chunk, header, matrix, mx, my, tile_x, tile_y, arrival facing).
        doorways = (
            ((505, 391, 40, 0, 0, 9, 2, "west"), (504, 390, 39, 0, 0, 2, 2, "east")),
            ((504, 390, 39, 0, 0, 5, 10, "north"), (0, 389, 0, 24, 23, 14, 12, "south")),
            ((502, 392, 37, 0, 0, 5, 10, "north"), (0, 389, 0, 24, 23, 8, 21, "south")),
            ((500, 394, 35, 0, 0, 5, 10, "north"), (0, 389, 0, 24, 23, 19, 21, "south")),
            ((506, 396, 42, 0, 0, 3, 11, "north"), (0, 389, 0, 24, 23, 9, 4, "south")),
            ((514, 320, 50, 0, 0, 15, 4, "west"), (5, 397, 0, 24, 20, 0, 7, "east")),
            ((514, 320, 50, 0, 0, 1, 4, "east"), (6, 319, 0, 23, 20, 25, 7, "west")),
            ((514, 318, 50, 0, 0, 15, 4, "west"), (1, 317, 0, 23, 23, 6, 11, "east")),
            ((514, 318, 50, 0, 0, 1, 4, "east"), (23, 423, 0, 22, 23, 31, 11, "west")),
            ((489, 398, 13, 0, 0, 6, 19, "north"), (5, 397, 0, 24, 20, 28, 17, "south")),
            ((490, 399, 26, 0, 0, 6, 10, "north"), (5, 397, 0, 24, 20, 3, 20, "south")),
            ((490, 401, 26, 0, 0, 6, 10, "north"), (5, 397, 0, 24, 20, 17, 6, "south")),
            ((490, 403, 26, 0, 0, 6, 10, "north"), (5, 397, 0, 24, 20, 9, 6, "south")),
            ((491, 400, 27, 0, 0, 10, 2, "east"), (490, 399, 26, 0, 0, 8, 2, "west")),
            ((491, 402, 27, 0, 0, 10, 2, "east"), (490, 401, 26, 0, 0, 8, 2, "west")),
            ((497, 404, 32, 0, 0, 10, 2, "east"), (490, 403, 26, 0, 0, 8, 2, "west")),
            ((489, 8, 13, 0, 0, 6, 19, "north"), (10, 6, 0, 24, 18, 13, 11, "south")),
            ((490, 11, 26, 0, 0, 6, 10, "north"), (10, 6, 0, 24, 18, 21, 23, "west")),
            ((490, 13, 26, 0, 0, 6, 10, "north"), (10, 6, 0, 24, 18, 6, 22, "west")),
        )
        chunk_events = {}
        for first, second in doorways:
            for source, destination in ((first, second), (second, first)):
                chunk, header, _matrix, mx, my, x, y, _facing = source
                with self.subTest(chunk=chunk, header=header, doorway=(x, y)):
                    key = (chunk, header, mx, my)
                    if key not in chunk_events:
                        status, _, data = self._get_json(f"/api/chunk/{chunk}?header_id={header}&mx={mx}&my={my}")
                        self.assertEqual(status, 200)
                        chunk_events[key] = data["events"]
                    events = chunk_events[key]
                    self.assertEqual(events["header_id"], header)
                    warp = next((w for w in events["warps"] if (w["local_x"], w["local_y"]) == (x, y)), None)
                    self.assertIsNotNone(warp)
                    self.assertEqual(
                        (
                            warp["dest_chunk_id"], warp["dest_header_id"], warp["dest_matrix_id"],
                            warp["dest_matrix_x"], warp["dest_matrix_y"],
                            warp["dest_local_x"], warp["dest_local_y"], warp["dest_facing"],
                        ),
                        destination,
                    )

    def test_11_shared_center_npcs_and_dialogues(self) -> None:
        _, _, terracota = self._get_json("/api/chunk/489?header_id=398&mx=0&my=0")
        _, _, gres = self._get_json("/api/chunk/489?header_id=8&mx=0&my=0")
        for header, chunk in ((398, terracota), (8, gres)):
            with self.subTest(header=header):
                _, _, events = self._get_json(f"/api/events/{header}")
                self.assertEqual(chunk["headers"][0]["header_id"], header)
                self.assertEqual(chunk["events"]["header_id"], header)
                self.assertEqual(chunk["events"]["events_id"], events["events_id"])
                self.assertEqual(
                    [{k: v for k, v in n.items() if k != "dialogues"} for n in chunk["events"]["npcs"]],
                    [n for n in events["npcs"] if (n["matrix_x"], n["matrix_y"]) == (0, 0)],
                )
                self.assertTrue(chunk["zone_dialogues"])
        self.assertNotEqual(terracota["zone_dialogues"], gres["zone_dialogues"])

    def test_12_blocks_audited_floor_gaps(self) -> None:
        gaps = {489: ((4, 1), (7, 1), (10, 1)), 515: ((12, 2), (12, 3))}
        for chunk, positions in gaps.items():
            _, _, data = self._get_json(f"/api/chunk/{chunk}")
            tiles = {(t["x"], t["y"]): t for t in data["tiles"]}
            for pos in positions:
                with self.subTest(chunk=chunk, tile=pos):
                    tile = tiles[pos]
                    self.assertFalse(tile["walkable"])
                    self.assertEqual(tile["tile_kind"], "blocked")
                    self.assertEqual(tile["collision"] & 1, 1)

    def test_13_rejects_unassigned_chunk_header(self) -> None:
        with self.assertRaises(HTTPError) as ctx:
            self._get_json("/api/chunk/489?header_id=389")
        self.assertEqual(ctx.exception.code, 400)


if __name__ == "__main__":
    unittest.main(verbosity=2)
