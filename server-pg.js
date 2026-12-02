const express = require("express");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { pool, testConnection } = require("./db");
const { uploadImage, deleteImage } = require("./services/cloudinary");

require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must exist and contain at least 32 characters.");
}

const SECRET = process.env.JWT_SECRET;
const UP = path.join(__dirname, "uploads");

fs.mkdirSync(UP, { recursive: true });

// Security headers
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        imgSrc: ["'self'", "data:", "https://res.cloudinary.com"],
      },
    },
  })
);

// Request body handling
app.use(express.json({ limit: "25mb" }));

// Static files
app.use("/uploads", express.static(UP));
app.use(express.static(path.join(__dirname, "public")));

// Login protection: maximum 10 unsuccessful attempts per IP every 15 minutes
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    error: "Too many login attempts. Please try again later."
  }
});

// Registration protection: maximum 5 attempts per IP every hour
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many registration attempts. Please try again later."
  }
});

// Upload protection: maximum 10 upload requests per IP every 15 minutes
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many upload requests. Please try again later."
  }
});

const clients = new Set();

const emit = (type, extra = {}) => {
  clients.forEach(client => {
    client.write(`data: ${JSON.stringify({ type, ...extra })}\n\n`);
  });
};

const str = (value, max = 200) =>
  String(value ?? "").trim().slice(0, max);

const num = value => Number(value) || 0;

const sign = (user, role = "seller") =>
  jwt.sign({ id: Number(user.id), role }, SECRET, { expiresIn: "7d" });

const safeUser = user => ({
  id: Number(user.id),
  name: user.name,
  business: user.business,
  email: user.email,
  phone: user.phone
});

const safeBuyer = buyer => ({
  id: Number(buyer.id),
  name: buyer.name,
  email: buyer.email,
  phone: buyer.phone,
  bio: buyer.bio || "",
  avatar: buyer.avatar || ""
});

const saveImgs = async (images, folder = "drivegh/cars") => {
  if (images === undefined || images === null) {
    return [];
  }

  if (!Array.isArray(images)) {
    throw new Error("Images must be provided as an array.");
  }

  if (images.length > 6) {
    throw new Error("You can upload a maximum of 6 images.");
  }

  const uploaded = [];

  try {
    for (const data of images) {
      if (typeof data !== "string") {
        throw new Error("Invalid image data.");
      }

      const upload = await uploadImage(data, folder);

      uploaded.push({
        url: upload.secure_url,
        publicId: upload.public_id
      });
    }

    return uploaded;
  } catch (error) {
    await Promise.allSettled(
      uploaded.map(image => deleteImage(image.publicId))
    );

    throw error;
  }
};
const removeLocalImage = async image => {
  if (image && typeof image === "object" && image.publicId) {
    return deleteImage(image.publicId);
  }

  if (typeof image === "string" && image.startsWith("/uploads/")) {
    const filename = path.basename(image);

    return new Promise(resolve => {
      fs.unlink(path.join(UP, filename), () => resolve());
    });
  }
};
const carFromRow = row => ({
  id: Number(row.id),
  sellerId: Number(row.seller_id),
  name: row.name,
  year: Number(row.year),
  price: Number(row.price),
  km: Number(row.km),
  loc: row.location,
  cond: row.car_condition,
  type: row.car_type,
  trans: row.transmission,
  desc: row.description,
  images: Array.isArray(row.images)
  ? row.images
      .map(image => typeof image === "string" ? image : image?.url)
      .filter(Boolean)
  : [],
  status: row.status,
  views: Number(row.views),
  createdAt: Number(row.created_at_ms)
});

const publicCarFromRow = row => ({
  ...carFromRow(row),
  seller: {
    name: row.business || row.seller_name,
    phone: row.seller_phone
  }
});

const asyncHandler = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const sellerAuth = asyncHandler(async (req, res, next) => {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const payload = jwt.verify(token, SECRET);

    if (payload.role !== "seller") throw new Error("Invalid role");

    const result = await pool.query(
      "SELECT id, name, business, email, phone FROM sellers WHERE id = $1",
      [payload.id]
    );

    if (!result.rowCount) throw new Error("Seller not found");

    req.user = result.rows[0];
    next();
  } catch {
    res.status(401).json({ error: "Please log in as a seller." });
  }
});

const buyerAuth = asyncHandler(async (req, res, next) => {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const payload = jwt.verify(token, SECRET);

    if (payload.role !== "buyer") throw new Error("Invalid role");

    const result = await pool.query(
      "SELECT id, name, email, phone, bio, avatar, avatar_public_id FROM buyers WHERE id = $1",
      [payload.id]
    );

    if (!result.rowCount) throw new Error("Buyer not found");

    req.buyer = result.rows[0];
    next();
  } catch {
    res.status(401).json({
      error: "Please log in to continue.",
      login: true
    });
  }
});

// Live updates
app.get("/api/events", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive"
  });

  res.write("retry: 3000\n\n");
  clients.add(res);

  req.on("close", () => clients.delete(res));
});

// Seller registration
app.post("/api/seller/register", registrationLimiter, asyncHandler(async (req, res) => {
  const { name, business, email, phone, password } = req.body || {};

  if (
    !str(name) ||
    !/^\S+@\S+\.\S+$/.test(str(email)) ||
    str(phone).length < 9 ||
    str(password, 100).length < 6
  ) {
    return res.status(400).json({
      error: "Enter your name, a valid email, phone number and a password of 6+ characters."
    });
  }

  const hash = await bcrypt.hash(String(password), 10);

  try {
    const result = await pool.query(
      `INSERT INTO sellers (name, business, email, phone, password_hash)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, business, email, phone`,
      [
        str(name, 80),
        str(business, 80),
        str(email).toLowerCase(),
        str(phone, 20),
        hash
      ]
    );

    const user = result.rows[0];
    res.json({ token: sign(user), user: safeUser(user) });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "That email is already registered. Please log in."
      });
    }
    throw error;
  }
}));

// Seller login
app.post("/api/seller/login", loginLimiter, asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT id, name, business, email, phone, password_hash
     FROM sellers WHERE email = $1`,
    [str(req.body?.email).toLowerCase()]
  );

  const user = result.rows[0];

  if (!user || !(await bcrypt.compare(
    String(req.body?.password || ""),
    user.password_hash
  ))) {
    return res.status(401).json({ error: "Wrong email or password." });
  }

  res.json({ token: sign(user), user: safeUser(user) });
}));

app.get("/api/seller/me", sellerAuth, (req, res) => {
  res.json(safeUser(req.user));
});

// Public car browsing
app.get("/api/cars", asyncHandler(async (req, res) => {
  const { q = "", loc = "", max = "", cond = "", type = "", sort = "new" } = req.query;

  const conditions = [];
  const values = [];

  const add = (sql, value) => {
    values.push(value);
    conditions.push(sql.replace("?", `$${values.length}`));
  };

  if (q) add("c.name ILIKE ?", `%${str(q, 80)}%`);
  if (loc) add("c.location = ?", str(loc, 40));
  if (max && Number.isFinite(Number(max))) add("c.price <= ?", Number(max));
  if (cond) add("c.car_condition = ?", str(cond, 30));
  if (type) add("c.car_type = ?", str(type, 20));

  const ordering = {
    lo: "c.price ASC",
    hi: "c.price DESC",
    yr: "c.year DESC",
    new: "c.created_at_ms DESC"
  }[sort] || "c.created_at_ms DESC";

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const result = await pool.query(
    `SELECT c.*, s.name AS seller_name, s.business, s.phone AS seller_phone
     FROM cars c
     JOIN sellers s ON s.id = c.seller_id
     ${where}
     ORDER BY (c.status = 'sold') ASC, ${ordering}`,
    values
  );

  res.json(result.rows.map(publicCarFromRow));
}));

app.get("/api/cars/:id", asyncHandler(async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(404).json({ error: "Car not found" });
  }

  const result = await pool.query(
    `UPDATE cars SET views = views + 1
     WHERE id = $1
     RETURNING id`,
    [id]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: "Car not found" });
  }

  const car = await pool.query(
    `SELECT c.*, s.name AS seller_name, s.business, s.phone AS seller_phone
     FROM cars c
     JOIN sellers s ON s.id = c.seller_id
     WHERE c.id = $1`,
    [id]
  );

  res.json(publicCarFromRow(car.rows[0]));
}));

// Buyer registration
app.post("/api/buyer/register", registrationLimiter, asyncHandler(async (req, res) => {
  const { name, email, phone, password } = req.body || {};

  if (
    !str(name) ||
    !/^\S+@\S+\.\S+$/.test(str(email)) ||
    str(phone).length < 9 ||
    str(password, 100).length < 6
  ) {
    return res.status(400).json({
      error: "Enter your name, a valid email, phone number and a password of 6+ characters."
    });
  }

  const hash = await bcrypt.hash(String(password), 10);

  try {
    const result = await pool.query(
      `INSERT INTO buyers (name, email, phone, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, email, phone, bio, avatar`,
      [str(name, 80), str(email).toLowerCase(), str(phone, 20), hash]
    );

    const buyer = result.rows[0];

    res.json({
      token: sign(buyer, "buyer"),
      user: { ...safeBuyer(buyer), favs: [] }
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "That email is already registered. Please log in."
      });
    }
    throw error;
  }
}));

// Buyer login
app.post("/api/buyer/login", loginLimiter, asyncHandler(async (req, res) => {
 const result = await pool.query(
  `SELECT id, name, email, phone, bio, avatar, avatar_public_id, password_hash
   FROM buyers WHERE email = $1`,
  [str(req.body?.email).toLowerCase()]
);

  const buyer = result.rows[0];

  if (!buyer || !(await bcrypt.compare(
    String(req.body?.password || ""),
    buyer.password_hash
  ))) {
    return res.status(401).json({ error: "Wrong email or password." });
  }

  const favs = await pool.query(
    "SELECT car_id FROM favorites WHERE buyer_id = $1 ORDER BY car_id",
    [buyer.id]
  );

  res.json({
    token: sign(buyer, "buyer"),
    user: { ...safeBuyer(buyer), favs: favs.rows.map(row => Number(row.car_id)) }
  });
}));

app.get("/api/buyer/me", buyerAuth, asyncHandler(async (req, res) => {
  const favs = await pool.query(
    "SELECT car_id FROM favorites WHERE buyer_id = $1 ORDER BY car_id",
    [req.buyer.id]
  );

  res.json({
    ...safeBuyer(req.buyer),
    favs: favs.rows.map(row => Number(row.car_id))
  });
}));

app.patch("/api/buyer/me", buyerAuth, asyncHandler(async (req, res) => {
  const x = req.body || {};
  const b = req.buyer;

  const name = x.name !== undefined ? str(x.name, 80) : b.name;
  const phone = x.phone !== undefined && str(x.phone).length >= 9
    ? str(x.phone, 20) : b.phone;
  const bio = x.bio !== undefined ? str(x.bio, 300) : b.bio;

  let avatar = b.avatar || "";
  let avatarPublicId = b.avatar_public_id || null;
  let newUpload = null;

  if (x.name !== undefined && !name) {
    return res.status(400).json({ error: "Name cannot be empty." });
  }

  try {
    if (x.avatar) {
      newUpload = await uploadImage(x.avatar, "drivegh/avatars");
      avatar = newUpload.secure_url;
      avatarPublicId = newUpload.public_id;
    }

    const result = await pool.query(
      `UPDATE buyers
       SET name = $1, phone = $2, bio = $3,
           avatar = $4, avatar_public_id = $5
       WHERE id = $6
       RETURNING id, name, email, phone, bio, avatar`,
      [name, phone, bio, avatar, avatarPublicId, b.id]
    );

    if (newUpload && b.avatar_public_id) {
      await deleteImage(b.avatar_public_id).catch(error => {
        console.error("Old avatar cleanup failed:", error.message);
      });
    }

    res.json(safeBuyer(result.rows[0]));
  } catch (error) {
    if (newUpload?.public_id) {
      await deleteImage(newUpload.public_id).catch(cleanupError => {
        console.error("New avatar cleanup failed:", cleanupError.message);
      });
    }

    throw error;
  }
}));

// Buyer favorites
app.put("/api/buyer/favs/:id", buyerAuth, asyncHandler(async (req, res) => {
  const carId = Number(req.params.id);

  if (!Number.isSafeInteger(carId) || carId < 1) {
    return res.status(404).json({ error: "Car not found" });
  }

  const car = await pool.query("SELECT id FROM cars WHERE id = $1", [carId]);

  if (!car.rowCount) {
    return res.status(404).json({ error: "Car not found" });
  }

  await pool.query(
    `INSERT INTO favorites (buyer_id, car_id)
     VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [req.buyer.id, carId]
  );

  const result = await pool.query(
    "SELECT car_id FROM favorites WHERE buyer_id = $1 ORDER BY car_id",
    [req.buyer.id]
  );

  res.json(result.rows.map(row => Number(row.car_id)));
}));

app.delete("/api/buyer/favs/:id", buyerAuth, asyncHandler(async (req, res) => {
  const carId = Number(req.params.id);

  await pool.query(
    "DELETE FROM favorites WHERE buyer_id = $1 AND car_id = $2",
    [req.buyer.id, carId]
  );

  const result = await pool.query(
    "SELECT car_id FROM favorites WHERE buyer_id = $1 ORDER BY car_id",
    [req.buyer.id]
  );

  res.json(result.rows.map(row => Number(row.car_id)));
}));

// Buyer inquiries
app.get("/api/buyer/inquiries", buyerAuth, asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT id, car_id, seller_id, buyer_id, car_name,
            buyer_name AS name, buyer_phone AS phone,
            message, created_at_ms AS "createdAt"
     FROM inquiries
     WHERE buyer_id = $1
     ORDER BY created_at_ms DESC`,
    [req.buyer.id]
  );

  res.json(result.rows.map(row => ({
    ...row,
    id: Number(row.id),
    carId: row.car_id === null ? null : Number(row.car_id),
    sellerId: row.seller_id === null ? null : Number(row.seller_id),
    buyerId: row.buyer_id === null ? null : Number(row.buyer_id),
    createdAt: Number(row.createdAt)
  })));
}));

app.post("/api/cars/:id/inquiries", buyerAuth, asyncHandler(async (req, res) => {
  const carId = Number(req.params.id);

  const carResult = await pool.query(
    "SELECT id, seller_id, name, year, status FROM cars WHERE id = $1",
    [carId]
  );

  if (!carResult.rowCount) {
    return res.status(404).json({ error: "Car not found" });
  }

  const car = carResult.rows[0];

  if (car.status === "sold") {
    return res.status(400).json({
      error: "This car has already been sold."
    });
  }

  const message = str(req.body?.message, 600);

  if (!message) {
    return res.status(400).json({
      error: "Please write a short message."
    });
  }

  await pool.query(
    `INSERT INTO inquiries
      (car_id, seller_id, buyer_id, car_name, buyer_name, buyer_phone, message, created_at_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      car.id,
      car.seller_id,
      req.buyer.id,
      `${car.name} ${car.year}`,
      req.buyer.name,
      req.buyer.phone,
      message,
      Date.now()
    ]
  );

  emit("inquiry", { sellerId: Number(car.seller_id) });
  res.json({ ok: true });
}));

// Seller listings
app.get("/api/seller/cars", sellerAuth, asyncHandler(async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM cars WHERE seller_id = $1 ORDER BY created_at_ms DESC",
    [req.user.id]
  );

  res.json(result.rows.map(carFromRow));
}));

// Seller inquiries
app.get("/api/seller/inquiries", sellerAuth, asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT i.id, i.car_id, i.seller_id, i.buyer_id,
            i.car_name, i.buyer_name, i.buyer_phone,
            i.message, i.created_at_ms,
            b.name AS current_buyer_name,
            b.phone AS current_buyer_phone,
            b.avatar, b.bio
     FROM inquiries i
     LEFT JOIN buyers b ON b.id = i.buyer_id
     WHERE i.seller_id = $1
     ORDER BY i.created_at_ms DESC`,
    [req.user.id]
  );

  res.json(result.rows.map(row => ({
    id: Number(row.id),
    carId: row.car_id === null ? null : Number(row.car_id),
    sellerId: row.seller_id === null ? null : Number(row.seller_id),
    buyerId: row.buyer_id === null ? null : Number(row.buyer_id),
    carName: row.car_name,
    name: row.current_buyer_name || row.buyer_name,
    phone: row.current_buyer_phone || row.buyer_phone,
    avatar: row.avatar || "",
    bio: row.bio || "",
    message: row.message,
    createdAt: Number(row.created_at_ms)
  })));
}));

// Create car listing
app.post("/api/cars", sellerAuth, uploadLimiter, asyncHandler(async (req, res) => {
  const b = req.body || {};

  if (!str(b.name) || num(b.year) < 1980 || num(b.price) < 1000) {
    return res.status(400).json({
      error: "Add the car name, year and a price."
    });
  }

  const images = await saveImgs(b.images, "drivegh/cars");

  try {
    const result = await pool.query(
      `INSERT INTO cars
        (seller_id, name, year, price, km, location,
         car_condition, car_type, transmission, description,
         images, status, views, created_at_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'available', 0, $12)
       RETURNING *`,
      [
        req.user.id,
        str(b.name, 80),
        Math.trunc(num(b.year)),
        num(b.price),
        Math.max(0, Math.trunc(num(b.km))),
        str(b.loc, 40) || "Accra",
        str(b.cond, 30) || "Foreign used",
        str(b.type, 20) || "Sedan",
        str(b.trans, 20) || "Auto",
        str(b.desc, 1000),
        JSON.stringify(images),
        Date.now()
      ]
    );

    const car = carFromRow(result.rows[0]);

    emit("cars", { title: `${car.name} ${car.year}` });
    res.json(car);
  } catch (error) {
    await Promise.allSettled(
      images.map(image => removeLocalImage(image))
	);
	throw error;
  }
}));

// Update listing status
app.patch("/api/seller/cars/:id", sellerAuth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;

  if (!["available", "sold"].includes(status)) {
    return res.status(400).json({ error: "Invalid car status." });
  }

  const result = await pool.query(
    `UPDATE cars SET status = $1
     WHERE id = $2 AND seller_id = $3
     RETURNING *`,
    [status, id, req.user.id]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: "Not found" });
  }

  emit("cars");
  res.json(carFromRow(result.rows[0]));
}));

// Delete listing
app.delete("/api/seller/cars/:id", sellerAuth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);

  const result = await pool.query(
    `DELETE FROM cars
     WHERE id = $1 AND seller_id = $2
     RETURNING images`,
    [id, req.user.id]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: "Not found" });
  }

  const images = Array.isArray(result.rows[0].images)
    ? result.rows[0].images : [];

  await Promise.allSettled(
      images.map(image => removeLocalImage(image))
	);

  emit("cars");
  res.json({ ok: true });
}));

// Health check
app.get("/api/health", asyncHandler(async (req, res) => {
  const result = await pool.query("SELECT NOW() AS database_time");

  res.json({
    ok: true,
    database: "connected",
    time: result.rows[0].database_time
  });
}));

// Error handler
app.use((error, req, res, next) => {
  console.error("Request error:", error.message);

  if (res.headersSent) return next(error);

  res.status(500).json({
    error: "An unexpected server error occurred."
  });
});

// Start only after confirming PostgreSQL is reachable
async function start() {
  try {
    await testConnection();

    const server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`DriveGH PostgreSQL backend running on port ${PORT}`);
      console.log(`Buyer website: http://localhost:${PORT}`);
      console.log(`Seller portal: http://localhost:${PORT}/seller.html`);
    });

    const shutdown = async () => {
      console.log("Shutting down DriveGH...");
      server.close(async () => {
        await pool.end();
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error("Could not connect to PostgreSQL:", error.message);
    process.exit(1);
  }
}

start();
