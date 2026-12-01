const fs = require("fs");
const { pool } = require("../db");

async function verify() {
  const backupPath =
    "C:\\Users\\pc\\Documents\\drivegh-db-backup-20261201-133444.json";

  const backup = JSON.parse(fs.readFileSync(backupPath, "utf8"));
  const seller = backup.users[0];

  try {
    const sellerResult = await pool.query(
      "SELECT id, password_hash FROM sellers"
    );

    const carResult = await pool.query(
      "SELECT id, seller_id FROM cars ORDER BY id"
    );

    const dbSeller = sellerResult.rows[0];

    const expectedCarIds = backup.cars.map(c => Number(c.id)).sort((a, b) => a - b);
    const actualCarIds = carResult.rows.map(c => Number(c.id)).sort((a, b) => a - b);

    const idsMatch =
      JSON.stringify(expectedCarIds) === JSON.stringify(actualCarIds);

    const sellerIdMatches =
      Number(dbSeller.id) === Number(seller.id);

    const passwordHashMatches =
      dbSeller.password_hash === seller.hash;

    const allCarsBelongToSeller =
      carResult.rows.every(
        car => Number(car.seller_id) === Number(seller.id)
      );

    console.log("\nMIGRATION VERIFICATION");
    console.log("----------------------");
    console.log("Seller ID preserved:", sellerIdMatches);
    console.log("Password hash preserved:", passwordHashMatches);
    console.log("All six car IDs preserved:", idsMatch);
    console.log("All cars linked to correct seller:", allCarsBelongToSeller);

    if (
      !sellerIdMatches ||
      !passwordHashMatches ||
      !idsMatch ||
      !allCarsBelongToSeller
    ) {
      throw new Error("One or more migration checks failed.");
    }

    console.log("\nALL MIGRATION CHECKS PASSED.");
  } catch (error) {
    console.error("\nVERIFICATION FAILED:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

verify();
