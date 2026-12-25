/**
 * A small D1 stand-in for tests: node:sqlite with every migration applied, exposing
 * the prepare/bind/first/all/run/batch API the Worker uses.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

class Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Statement(this.db, this.sql, params);
  }
  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (!row) return null;
    return column ? row[column] : { ...row };
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })), success: true };
  }
  async run() {
    const info = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
}

/** Creates an in-memory database with migrations/*.sql applied. */
export function createD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of fs.readdirSync(path.join(root, "migrations")).sort()) {
    db.exec(fs.readFileSync(path.join(root, "migrations", file), "utf8"));
  }
  return {
    raw: db,
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql) {
      db.exec(sql);
    },
  };
}

/** In-memory R2 bucket with get/head/put. */
export function createR2() {
  const objects = new Map();
  const object = (key, entry, withBody) => ({
    key,
    size: entry.data.length,
    httpEtag: `"${entry.etag}"`,
    etag: entry.etag,
    httpMetadata: entry.httpMetadata,
    writeHttpMetadata(headers) {
      if (entry.httpMetadata?.contentType) headers.set("Content-Type", entry.httpMetadata.contentType);
    },
    ...(withBody ? { body: new Blob([entry.data]).stream() } : {}),
  });
  return {
    objects,
    async put(key, data, { httpMetadata } = {}) {
      const bytes = new Uint8Array(data);
      objects.set(key, { data: bytes, httpMetadata, etag: `e${bytes.length}-${key.length}` });
    },
    async get(key) {
      return objects.has(key) ? object(key, objects.get(key), true) : null;
    },
    async head(key) {
      return objects.has(key) ? object(key, objects.get(key), false) : null;
    },
    async list({ prefix = "" } = {}) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      return { objects: keys.map((k) => object(k, objects.get(k), false)), truncated: false };
    },
    async delete(keys) {
      for (const k of [].concat(keys)) objects.delete(k);
    },
  };
}

/** Static assets binding that serves files from the repository. */
export const repoAssets = {
  async fetch(url) {
    const file = path.join(root, decodeURIComponent(new URL(url).pathname));
    if (!file.startsWith(root) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(file));
  },
};

/** PNG header bytes for a size (padded so the importer's byte-size check passes). */
export function png(width, height, pad = 20_000) {
  const bytes = new Uint8Array(33 + pad);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

/** Inserts a user with a session; returns the Cookie header value. */
export async function signIn(db, { id = "admin1", handle = "admin", isAdmin = true } = {}) {
  const now = Date.now();
  await db.prepare("INSERT INTO users (id, handle, name, is_admin, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, handle, handle, isAdmin ? 1 : 0, now).run();
  const token = `token-${id}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  const hashed = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await db.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(hashed, id, now, now + 86_400_000).run();
  return `bw_session=${token}`;
}
