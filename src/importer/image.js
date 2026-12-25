/**
 * @fileoverview JPEG/PNG header parsing (port of image_info in
 * scripts/bordawax_import/covers.py) and content-hashed R2 cover keys. Plain
 * JavaScript with no dependencies, shared by the Worker and scripts/migrate_catalog.mjs.
 */

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Returns { ext, width, height } for JPEG/PNG bytes, or { ext: null, width: 0, height: 0 }.
 * @param {Uint8Array} data
 * @returns {{ ext: ".jpg" | ".png" | null, width: number, height: number }}
 */
export function imageInfo(data) {
  const u16 = (i) => (data[i] << 8) | data[i + 1];
  const u32 = (i) => ((data[i] << 24) >>> 0) + (data[i + 1] << 16) + (data[i + 2] << 8) + data[i + 3];
  if (data.length >= 24 && PNG_SIGNATURE.every((b, i) => data[i] === b)) {
    return { ext: ".png", width: u32(16), height: u32(20) };
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = data[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const length = u16(i + 2);
      if (SOF_MARKERS.has(marker)) return { ext: ".jpg", width: u16(i + 7), height: u16(i + 5) };
      i += 2 + length;
    }
    return { ext: ".jpg", width: 0, height: 0 };
  }
  return { ext: null, width: 0, height: 0 };
}

/** MIME type for a cover extension. */
export function coverContentType(ext) {
  return ext === ".png" ? "image/png" : "image/jpeg";
}

/**
 * R2 key for cover bytes: "covers/<first 16 hex of SHA-256>.<ext>". Same bytes, same key,
 * so a key never changes content and can be cached forever.
 * @param {Uint8Array} data
 * @param {string} ext ".jpg" or ".png"
 * @returns {Promise<string>}
 */
export async function coverKey(data, ext) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const hex = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `covers/${hex}${ext}`;
}
