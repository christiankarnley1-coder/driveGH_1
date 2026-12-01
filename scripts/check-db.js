const { pool } = require("../db");

async function checkDatabase() {
  try {
    const result = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM sellers) AS sellers,
        (SELECT COUNT(*) FROM buyers) AS buyers,
        (SELECT COUNT(*) FROM cars) AS cars,
        (SELECT COUNT(*) FROM favorites) AS favorites,
        (SELECT COUNT(*) FROM inquiries) AS inquiries;
    `);

    console.table(result.rows);
  } catch (error) {
    console.error("DATABASE CHECK FAILED:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

checkDatabase();
