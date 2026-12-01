const fs = require("fs");
const path = require("path");
const { pool } = require("../db");

async function applySchema() {
  let client;

  try {
    const schemaPath = path.join(__dirname, "..", "database", "schema.sql");
    if (!fs.existsSync(schemaPath)) {
      throw new Error(`Schema file not found: ${schemaPath}`);
    }

    const schema = fs.readFileSync(schemaPath, "utf8");

    const statements = schema
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);

    if (statements.length === 0) {
      throw new Error("Schema file contains no SQL statements");
    }

    client = await pool.connect();
    await client.query("BEGIN");

    for (let i = 0; i < statements.length; i++) {
      try {
        await client.query(statements[i]);
        console.log(`Executed SQL statement ${i + 1}/${statements.length}`);
      } catch (error) {
        console.error(`Failed at SQL statement ${i + 1}:`);
        console.error(statements[i]);
        throw error;
      }
    }

    await client.query("COMMIT");

    console.log("\nSUCCESS: Database schema applied.");

    const result = await client.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);

    console.log("\nTables found:");
    result.rows.forEach((row) => console.log("-", row.table_name));

  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("\nROLLBACK ERROR:", rollbackError.message);
      }
    }

    console.error("\nSCHEMA ERROR:", error.message);
    if (error.code) {
      console.error("DATABASE ERROR CODE:", error.code);
    }
    process.exitCode = 1;
  } finally {
    if (client) {
      client.release();
    }
    await pool.end();
  }
}

applySchema();
