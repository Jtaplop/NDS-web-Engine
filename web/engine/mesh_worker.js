/**
 * mesh_worker.js — Off-Main-Thread PFM1 Binary Mesh Fetcher & Zero-Copy Parser
 *
 * Protocol (PFM1 v1, 4-byte aligned, little-endian):
 *   Header (16 bytes):
 *     [0..3]   magic           "PFM1" (0x50 0x46 0x4D 0x31)
 *     [4..7]   version         u32 (1)
 *     [8..11]  json_meta_len   u32 (multiple of 4)
 *     [12..15] binary_blob_len u32 (multiple of 4)
 *   Body:
 *     [16 .. 16 + json_meta_len)              UTF-8 JSON metadata
 *     [16 + json_meta_len .. end)             Contiguous Float32/Uint16/Uint32 buffers
 *
 * Posts back { id, ok: true, mesh } with [buffer] in the Transferable list so
 * all Float32Array/Uint16Array/Uint32Array views arrive on the main thread with zero copy.
 */

const textDecoder = new TextDecoder('utf-8');

function parsePFM1(buffer) {
  if (!buffer || buffer.byteLength < 16) {
    throw new Error('PFM1 buffer too small');
  }

  const view = new DataView(buffer);
  const m0 = view.getUint8(0);
  const m1 = view.getUint8(1);
  const m2 = view.getUint8(2);
  const m3 = view.getUint8(3);
  if (m0 !== 0x50 || m1 !== 0x46 || m2 !== 0x4d || m3 !== 0x31) {
    throw new Error('Invalid PFM1 magic header');
  }

  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Unsupported PFM1 version: ${version}`);
  }

  const metaLen = view.getUint32(8, true);
  const blobLen = view.getUint32(12, true);
  const blobStart = 16 + metaLen;
  if (blobStart + blobLen > buffer.byteLength) {
    throw new Error('Truncated PFM1 payload');
  }

  const metaBytes = new Uint8Array(buffer, 16, metaLen);
  const mesh = JSON.parse(textDecoder.decode(metaBytes));

  if (Array.isArray(mesh.batches)) {
    for (let i = 0; i < mesh.batches.length; i++) {
      const batch = mesh.batches[i];
      const bufs = batch.buffers;
      if (bufs) {
        if (bufs.positions && bufs.positions.count > 0) {
          batch.positions = new Float32Array(buffer, blobStart + bufs.positions.offset, bufs.positions.count);
        } else {
          batch.positions = new Float32Array(0);
        }

        if (bufs.normals && bufs.normals.count > 0) {
          batch.normals = new Float32Array(buffer, blobStart + bufs.normals.offset, bufs.normals.count);
        }

        if (bufs.uvs && bufs.uvs.count > 0) {
          batch.uvs = new Float32Array(buffer, blobStart + bufs.uvs.offset, bufs.uvs.count);
        }

        if (bufs.colors && bufs.colors.count > 0) {
          batch.colors = new Float32Array(buffer, blobStart + bufs.colors.offset, bufs.colors.count);
        }

        if (bufs.indices && bufs.indices.count > 0) {
          if (bufs.indices.type === 'u32') {
            batch.indices = new Uint32Array(buffer, blobStart + bufs.indices.offset, bufs.indices.count);
          } else {
            batch.indices = new Uint16Array(buffer, blobStart + bufs.indices.offset, bufs.indices.count);
          }
        } else {
          batch.indices = new Uint16Array(0);
        }

        delete batch.buffers;
      }
    }
  }

  return mesh;
}

self.onmessage = async (event) => {
  const { id, url } = event.data || {};
  if (id === undefined || !url) return;

  try {
    const res = await fetch(url);
    if (!res.ok) {
      self.postMessage({
        id,
        ok: false,
        status: res.status,
        error: `HTTP ${res.status} for ${url}`,
      });
      return;
    }

    const buffer = await res.arrayBuffer();
    const mesh = parsePFM1(buffer);
    self.postMessage({ id, ok: true, mesh }, [buffer]);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      status: 0,
      error: err && err.message ? err.message : String(err),
    });
  }
};
