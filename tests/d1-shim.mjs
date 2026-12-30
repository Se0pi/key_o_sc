// Cloudflare D1 로컬 에뮬레이션 (Node 22 내장 node:sqlite 사용)
// 테스트와 로컬 개발 서버(tests/dev-server.mjs)에서만 쓰입니다.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

function norm(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

export function createD1(dbPath = ':memory:') {
  const sqlite = new DatabaseSync(dbPath);

  function makeStmt(sql) {
    let bound = [];
    const stmt = {
      bind(...args) {
        bound = args.map(norm);
        return stmt;
      },
      async first(col) {
        const row = sqlite.prepare(sql).get(...bound);
        if (row === undefined) return null;
        return col ? row[col] : { ...row };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...bound);
        return {
          success: true,
          meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
        };
      },
      async all() {
        const rows = sqlite.prepare(sql).all(...bound).map((r) => ({ ...r }));
        return { success: true, results: rows, meta: { changes: 0 } };
      },
    };
    return stmt;
  }

  const db = {
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    _sqlite: sqlite,
  };
  return db;
}

export function applySchema(db, schemaPath) {
  db._sqlite.exec(fs.readFileSync(schemaPath, 'utf8'));
}
