// A second process for the backup tests, standing in for the server: opens the SQLite directory
// argv[2] (taking its lock), makes the space argv[3], then writes until it is killed. Each
// transaction adds one row to `probe` in the landlord and in the space (n = 1, 2, 3, … with no
// gap, so a copy that holds n rows must hold exactly 1..n) and a vector to the space's vec0 table.
// Says "ready" once the first rows are in. Run with `node --import tsx`.
import { sql } from "../../src/sql.js";
import { openSqlite } from "../../src/sqlite/adapter.js";
import { VECTOR_DIMS } from "../../src/sqlite/vec.js";

const s = openSqlite(process.argv[2]!);
const space = { id: "writer", schemaName: process.argv[3]! };
s.migrateSpace(space.schemaName);
const pad = "x".repeat(2000);
await s.adapter.onLandlord((db) => db.run(sql`CREATE TABLE probe (n INTEGER PRIMARY KEY, pad TEXT)`));
await s.adapter.onSpace(space, (db) => db.run(sql`CREATE TABLE probe (n INTEGER PRIMARY KEY, pad TEXT)`));

let n = 0;
const write = async (): Promise<void> => {
  n++;
  await s.adapter.inLandlordTx((db) => db.run(sql`INSERT INTO probe VALUES (${n}, ${pad})`));
  await s.adapter.inSpaceTx(space, async (db) => {
    await db.run(sql`INSERT INTO probe VALUES (${n}, ${pad})`);
    const v = JSON.stringify(Array.from({ length: VECTOR_DIMS }, (_, i) => (i === n % VECTOR_DIMS ? 1 : 0)));
    await db.run(sql`INSERT INTO rs_embeddings_vec (rowid, embedding) VALUES (${n}, ${v})`);
  });
};

for (let i = 0; i < 20; i++) await write();
process.stdout.write("ready\n");
for (;;) {
  await write();
  // Lets the kill signal in.
  await new Promise((r) => setImmediate(r));
}
