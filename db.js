require("dotenv").config();

const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing from .env");
}

const connectionUrl = new URL(process.env.DATABASE_URL);
const sslMode = connectionUrl.searchParams.get("sslmode");

if (["prefer", "require", "verify-ca"].includes(sslMode)) {
  connectionUrl.searchParams.set("sslmode", "verify-full");
}

const pool = new Pool({
  connectionString: connectionUrl.toString(),
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
  query_timeout: 30000,
  statement_timeout: 30000
});

pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL pool error:", err.message);
});

async function testConnection() {
  const result = await pool.query(
    "SELECT NOW() AS server_time, current_database() AS database_name"
  );

  return result.rows[0];
}

module.exports = {
  pool,
  testConnection
};
