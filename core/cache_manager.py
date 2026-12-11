"""Two-level L1 RAM LRU + L2 Disk Cache Manager for immutable ROM-derived assets."""

from __future__ import annotations

from collections import OrderedDict
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import threading
from typing import Any
import zlib

from .nds_rom import NDSRom

CACHE_VERSION = "native_px_v1"
_DEFAULT_CACHE_BASE = Path(__file__).resolve().parent.parent / ".cache"
_UNSAFE_CHARS_RE = re.compile(r"[^A-Za-z0-9._-]+")


def compute_rom_id(rom: NDSRom) -> str:
    """Compute a fast deterministic ROM identifier from header bytes and file size."""
    hdr = bytes(rom.header[:0x200])
    crc = zlib.crc32(hdr) & 0xFFFFFFFF
    digest = hashlib.sha1(hdr + struct.pack("<Q", rom.rom_size)).hexdigest()[:10]
    code = re.sub(r"[^A-Za-z0-9]", "", rom.game_code) or "NDS"
    return f"{code}_{crc:08x}_{digest}"


def _sanitize_segment(name: str) -> str:
    cleaned = _UNSAFE_CHARS_RE.sub("_", str(name)).strip("._")
    if not cleaned:
        cleaned = "item"
    if len(cleaned) > 96 or cleaned != name:
        suffix = hashlib.sha1(name.encode("utf-8")).hexdigest()[:10]
        cleaned = f"{cleaned[:72]}_{suffix}"
    return cleaned


class DiskCacheManager:
    """Thread-safe L1 RAM LRU + L2 persistent disk cache keyed by ROM id & version."""

    def __init__(
        self,
        rom_id: str,
        cache_base_dir: str | Path | None = None,
        version: str = CACHE_VERSION,
        max_l1_entries: int = 2048,
        max_l1_bytes: int = 128 * 1024 * 1024,
    ) -> None:
        self.rom_id = _sanitize_segment(rom_id)
        self.version = _sanitize_segment(version)
        base = Path(cache_base_dir) if cache_base_dir is not None else _DEFAULT_CACHE_BASE
        self.root_dir = base / self.rom_id / self.version
        self.max_l1_entries = max(16, int(max_l1_entries))
        self.max_l1_bytes = max(1024 * 1024, int(max_l1_bytes))

        self._lock = threading.RLock()
        self._l1: OrderedDict[tuple[str, str, str], bytes] = OrderedDict()
        self._l1_bytes = 0
        self._cat_dirs: dict[str, str] = {}

        self.root_dir.mkdir(parents=True, exist_ok=True)
        self._root_str = str(self.root_dir)

    def _cat_dir(self, category: str, create: bool = False) -> str:
        cdir = self._cat_dirs.get(category)
        if cdir is None:
            cdir = os.path.join(self._root_str, _sanitize_segment(category))
            if create:
                os.makedirs(cdir, exist_ok=True)
                self._cat_dirs[category] = cdir
        return cdir

    def _disk_path(self, category: str, key: str, ext: str, create_dir: bool = False) -> str:
        cdir = self._cat_dir(category, create=create_dir)
        fname = f"{_sanitize_segment(key)}.{ext}"
        return os.path.join(cdir, fname)

    def _l1_get(self, l1_key: tuple[str, str, str]) -> bytes | None:
        with self._lock:
            val = self._l1.get(l1_key)
            if val is not None:
                self._l1.move_to_end(l1_key)
            return val

    def _l1_put(self, l1_key: tuple[str, str, str], data: bytes) -> None:
        size = len(data)
        if size > self.max_l1_bytes // 2:
            return
        with self._lock:
            prev = self._l1.pop(l1_key, None)
            if prev is not None:
                self._l1_bytes -= len(prev)
            self._l1[l1_key] = data
            self._l1_bytes += size
            while (
                len(self._l1) > self.max_l1_entries
                or self._l1_bytes > self.max_l1_bytes
            ) and self._l1:
                _, evicted = self._l1.popitem(last=False)
                self._l1_bytes -= len(evicted)

    def _write_disk(self, category: str, key: str, ext: str, data: bytes) -> None:
        with self._lock:
            path = self._disk_path(category, key, ext, create_dir=True)
            parent = os.path.dirname(path)
            tmp_path = os.path.join(parent, f".{os.path.basename(path)}.{os.getpid()}.{threading.get_ident()}.tmp")
            with open(tmp_path, "wb") as f:
                f.write(data)
            os.replace(tmp_path, path)

    def _read_disk(self, path: str) -> bytes | None:
        try:
            with open(path, "rb") as f:
                return f.read()
        except FileNotFoundError:
            return None
        except OSError:
            return None

    def get_bytes(self, category: str, key: str) -> bytes | None:
        """Retrieve cached bytes from L1 RAM LRU or L2 disk."""
        l1_key = (category, key, "bin")
        cached = self._l1_get(l1_key)
        if cached is not None:
            return cached
        disk_data = self._read_disk(self._disk_path(category, key, "bin"))
        if disk_data is not None:
            self._l1_put(l1_key, disk_data)
        return disk_data

    def put_bytes(self, category: str, key: str, data: bytes) -> None:
        """Store bytes into both L1 RAM LRU and L2 disk cache."""
        raw = bytes(data)
        l1_key = (category, key, "bin")
        self._l1_put(l1_key, raw)
        self._write_disk(category, key, "bin", raw)

    def get_json(self, category: str, key: str) -> Any | None:
        """Retrieve a JSON-deserialized object from L1 RAM LRU or L2 disk."""
        l1_key = (category, key, "json")
        cached = self._l1_get(l1_key)
        if cached is None:
            cached = self._read_disk(self._disk_path(category, key, "json"))
            if cached is not None:
                self._l1_put(l1_key, cached)
        if cached is None:
            return None
        return json.loads(cached.decode("utf-8"))

    def put_json(self, category: str, key: str, obj: Any) -> None:
        """Serialize `obj` to compact UTF-8 JSON and store in L1 + L2 cache."""
        raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        l1_key = (category, key, "json")
        self._l1_put(l1_key, raw)
        self._write_disk(category, key, "json", raw)

    def make_etag(self, category: str, key: str) -> str:
        """Return a deterministic HTTP ETag derived from ROM id, version, and resource key."""
        tag_hash = hashlib.sha1(f"{self.rom_id}:{self.version}:{category}:{key}".encode("utf-8")).hexdigest()[:16]
        return f'"{self.rom_id}-{self.version}-{tag_hash}"'
