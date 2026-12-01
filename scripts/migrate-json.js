const fs = require("fs");
const path = require("path");
const { pool } = require("../db");

async function migrate() {
  const backupPath = process.argv[2];

  if (!backupPath) {
    throw new Error("Provide the JSON backup path as an argument.");
  }

  if (!fs.existsSync(backupPath)) {
    throw new Error("Backup file not found: " + backupPath);
  }

  const data = JSON.parse(fs.readFileSync(backupPath, "utf8"));

  const sellers = data.users || [];
  const buyers = data.buyers || [];
  const cars = data.cars || [];
  const inquiries = data.inquiries || [];
  const favorites = data.favs || {};

  if (sellers.length !== 1 || cars.length !== 6) {
    throw new Error("Unexpected backup contents. Expected 1 seller and 6 cars.");
  }

  if (buyers.length !== 0 || inquiries.length !== 0 ||
      Object.values(favorites).some(ids => Array.isArray(ids) && ids.length > 0)) {
    throw new Error("Backup contains buyers, inquiries, or favorites. Migration must be expanded before importing.");
  }

  const seller = sellers[0];

  if (!seller.id || !seller.email || !seller.hash) {
    throw new Error("Seller record is missing an ID, email, or password hash.");
  }

  for (const car of cars) {
    if (!car.id || !car.sellerId || !car.name ||
        !Number.isFinite(Number(car.createdAt))) {
      throw new Error("A car record is missing required migration data. Car ID: " + car.id);
    }

    if (!["available", "sold"].includes(car.status)) {
      throw new Error("Unexpected status for car ID " + car.id + ": " + car.status);
    }
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const counts = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM sellers) AS sellers,
        (SELECT COUNT(*) FROM buyers) AS buyers,
        (SELECT COUNT(*) FROM cars) AS cars,
        (SELECT COUNT(*) FROM favorites) AS favorites,
        (SELECT COUNT(*) FROM inquiries) AS inquiries;
    `);

    const existing = counts.rows[0];

    if (Object.values(existing).some(value => Number(value) !== 0)) {
      throw new Error("Destination database is not empty. Migration cancelled.");
    }

    await client.query(`
      INSERT INTO sellers
        (id, name, business, email, phone, password_hash)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [
      seller.id,
      seller.name,
      seller.business || "",
      seller.email,
      seller.phone,
      seller.hash
    ]);

    console.log("Imported seller ID:", seller.id);

    for (const car of cars) {
      await client.query(`
        INSERT INTO cars (
          id, seller_id, name, year, price, km,
          location, car_condition, car_type, transmission,
          description, images, status, views, created_at_ms
        )
        VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10,
          $11, $12::jsonb, $13, $14, $15
        )
      `, [
        car.id,
        car.sellerId,
        car.name,
        car.year,
        car.price,
        car.km || 0,
        car.loc || "Accra",
        car.cond || "Foreign used",
        car.type || "Sedan",
        car.trans || "Auto",
        car.desc || "",
        JSON.stringify(car.images || []),
        car.status,
        car.views || 0,
        Number(car.createdAt)
      ]);

      console.log("Imported car ID:", car.id);
    }

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('sellers', 'id'),
        (SELECT MAX(id) FROM sellers),
        true
      );

      SELECT setval(
        pg_get_serial_sequence('cars', 'id'),
        (SELECT MAX(id) FROM cars),
        true
      );
    `);

    await client.query("COMMIT");

    console.log("\nMIGRATION SUCCESSFUL.");
    console.log("Sellers imported:", sellers.length);
    console.log("Cars imported:", cars.length);
    console.log("Buyers imported: 0");
    console.log("Inquiries imported: 0");
    console.log("Favorites imported: 0");

  } catch (error) {
    await client.query("ROLLBACK");
    console.error("\nMIGRATION FAILED:", error.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch(async error => {
  console.error("MIGRATION ERROR:", error.message);
  await pool.end();
  process.exitCode = 1;
});
