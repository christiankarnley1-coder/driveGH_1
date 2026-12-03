const express = require("express");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { pool, testConnection } = require("./db");
const { uploadImage, deleteImage } = require("./services/cloudinary");

const {
  router: adminAuthRouter,
  adminAuth,
  requireAdminRole
} = require("./admin-auth");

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
app.use("/api/admin", adminAuthRouter);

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

const sellerCarFromRow = row => ({
  ...carFromRow(row),
  moderationStatus: row.moderation_status,
  moderationReason: row.moderation_reason || null,
  moderatedAt: row.moderated_at
    ? new Date(row.moderated_at).toISOString()
    : null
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
  let payload;

  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    payload = jwt.verify(token, SECRET);

    if (
      payload.role !== "seller" ||
      !Number.isSafeInteger(payload.id) ||
      payload.id < 1
    ) {
      return res.status(401).json({
        error: "Please log in as a seller."
      });
    }
  } catch {
    return res.status(401).json({
      error: "Please log in as a seller."
    });
  }

  const result = await pool.query(
    `SELECT id, name, business, email, phone,
            account_status, suspended_until, suspension_reason
     FROM sellers
     WHERE id = $1`,
    [payload.id]
  );

  if (!result.rowCount) {
    return res.status(401).json({
      error: "Please log in as a seller."
    });
  }

  const user = result.rows[0];

  if (user.account_status === "banned") {
    return res.status(403).json({
      error: "This seller account has been permanently banned."
    });
  }

  if (user.account_status === "suspended") {
    const suspensionExpired =
      user.suspended_until &&
      new Date(user.suspended_until).getTime() <= Date.now();

    if (!suspensionExpired) {
      return res.status(403).json({
        error: "This seller account is suspended.",
        reason: user.suspension_reason
      });
    }

    await pool.query(
      `UPDATE sellers
       SET account_status = 'active',
           suspension_reason = NULL,
           suspended_at = NULL,
           suspended_until = NULL
       WHERE id = $1 AND account_status = 'suspended'
         AND suspended_until <= NOW()`,
      [payload.id]
    );
  }

  req.user = user;
  next();
});

const buyerAuth = asyncHandler(async (req, res, next) => {
  let payload;

  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    payload = jwt.verify(token, SECRET);

    if (
      payload.role !== "buyer" ||
      !Number.isSafeInteger(payload.id) ||
      payload.id < 1
    ) {
      return res.status(401).json({
        error: "Please log in to continue.",
        login: true
      });
    }
  } catch {
    return res.status(401).json({
      error: "Please log in to continue.",
      login: true
    });
  }

  const result = await pool.query(
    `SELECT id, name, email, phone, bio, avatar, avatar_public_id,
            account_status, suspended_until, suspension_reason
     FROM buyers
     WHERE id = $1`,
    [payload.id]
  );

  if (!result.rowCount) {
    return res.status(401).json({
      error: "Please log in to continue.",
      login: true
    });
  }

  const buyer = result.rows[0];

  if (buyer.account_status === "banned") {
    return res.status(403).json({
      error: "This buyer account has been permanently banned."
    });
  }

  if (buyer.account_status === "suspended") {
    const suspensionExpired =
      buyer.suspended_until &&
      new Date(buyer.suspended_until).getTime() <= Date.now();

    if (!suspensionExpired) {
      return res.status(403).json({
        error: "This buyer account is suspended.",
        reason: buyer.suspension_reason
      });
    }

    await pool.query(
      `UPDATE buyers
       SET account_status = 'active',
           suspension_reason = NULL,
           suspended_at = NULL,
           suspended_until = NULL
       WHERE id = $1 AND account_status = 'suspended'
         AND suspended_until <= NOW()`,
      [payload.id]
    );
  }

  req.buyer = buyer;
  next();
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
    `SELECT id, name, business, email, phone, password_hash,
            account_status, suspension_reason, suspended_until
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

  if (user.account_status === "banned") {
    return res.status(403).json({
      error: "Your seller account has been permanently banned."
    });
  }

  if (user.account_status === "suspended") {
    const suspensionExpired =
      user.suspended_until &&
      new Date(user.suspended_until).getTime() <= Date.now();

    if (!suspensionExpired) {
      return res.status(403).json({
        error: "Your seller account is suspended.",
        reason: user.suspension_reason,
        suspended_until: user.suspended_until
      });
    }

    await pool.query(
      `UPDATE sellers
       SET account_status = 'active',
           suspension_reason = NULL,
           suspended_at = NULL,
           suspended_until = NULL
       WHERE id = $1
         AND account_status = 'suspended'
         AND suspended_until <= NOW()`,
      [user.id]
    );
  }

  res.json({ token: sign(user), user: safeUser(user) });
}));


app.get("/api/seller/me", sellerAuth, (req, res) => {
  res.json(safeUser(req.user));
});

// Public car browsing - approved vehicles only
app.get("/api/cars", asyncHandler(async (req, res) => {
  const { q = "", loc = "", max = "", cond = "", type = "", sort = "new" } = req.query;

  // Never expose unapproved vehicles publicly.
  const conditions = [
  "c.moderation_status = 'approved'",
  "s.account_status = 'active'"
];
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

  const where = `WHERE ${conditions.join(" AND ")}`;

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

// Individual public vehicle - approved vehicles only
app.get("/api/cars/:id", asyncHandler(async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(404).json({ error: "Car not found" });
  }

  const result = await pool.query(
    `UPDATE cars AS c
     SET views = c.views + 1
     FROM sellers AS s
     WHERE c.id = $1
       AND c.seller_id = s.id
       AND c.moderation_status = 'approved'
       AND s.account_status = 'active'
     RETURNING c.*, s.name AS seller_name, s.business, s.phone AS seller_phone`,
    [id]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: "Car not found" });
  }

  res.json(publicCarFromRow(result.rows[0]));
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
    `SELECT id, name, email, phone, bio, avatar, avatar_public_id,
            password_hash, account_status, suspension_reason, suspended_until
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

  if (buyer.account_status === "banned") {
    return res.status(403).json({
      error: "Your buyer account has been permanently banned."
    });
  }

  if (buyer.account_status === "suspended") {
    const suspensionExpired =
      buyer.suspended_until &&
      new Date(buyer.suspended_until).getTime() <= Date.now();

    if (!suspensionExpired) {
      return res.status(403).json({
        error: "Your buyer account is suspended.",
        reason: buyer.suspension_reason,
        suspended_until: buyer.suspended_until
      });
    }

    await pool.query(
      `UPDATE buyers
       SET account_status = 'active',
           suspension_reason = NULL,
           suspended_at = NULL,
           suspended_until = NULL
       WHERE id = $1
         AND account_status = 'suspended'
         AND suspended_until <= NOW()`,
      [buyer.id]
    );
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

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const now = Date.now();

    const inquiryResult = await client.query(
      `INSERT INTO inquiries
        (car_id, seller_id, buyer_id, car_name, buyer_name, buyer_phone, message, created_at_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        car.id,
        car.seller_id,
        req.buyer.id,
        `${car.name} ${car.year}`,
        req.buyer.name,
        req.buyer.phone,
        message,
        now
      ]
    );

    const conversationResult = await client.query(
      `INSERT INTO conversations
        (car_id, seller_id, buyer_id, car_name, created_at_ms, updated_at_ms)
       VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (car_id, buyer_id)
       DO UPDATE SET updated_at_ms = EXCLUDED.updated_at_ms
       RETURNING id`,
      [
        car.id,
        car.seller_id,
        req.buyer.id,
        `${car.name} ${car.year}`,
        now
      ]
    );

    await client.query(
      `INSERT INTO messages
        (conversation_id, sender_type, sender_id, body, created_at_ms, legacy_inquiry_id)
       VALUES ($1, 'buyer', $2, $3, $4, $5)`,
      [
        conversationResult.rows[0].id,
        req.buyer.id,
        message,
        now,
        inquiryResult.rows[0].id
      ]
    );

    await client.query(
      `UPDATE conversations
       SET updated_at_ms = $1
       WHERE id = $2`,
      [now, conversationResult.rows[0].id]
    );

    await client.query("COMMIT");

    emit("inquiry", { sellerId: Number(car.seller_id) });

    res.json({
      ok: true,
      conversationId: Number(conversationResult.rows[0].id)
    });

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));


// Seller listings
app.get("/api/seller/cars", sellerAuth, asyncHandler(async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM cars WHERE seller_id = $1 ORDER BY created_at_ms DESC",
    [req.user.id]
  );

res.json(result.rows.map(sellerCarFromRow));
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


// ==========================================
// PRIVATE CHAT API
// ==========================================

async function listChatConversations(role, userId) {
  const isBuyer = role === "buyer";
  const ownerColumn = isBuyer ? "buyer_id" : "seller_id";

  const result = await pool.query(
    `SELECT
       c.id,
       c.car_id,
       c.car_name,
       c.updated_at_ms,
       other.name AS contact_name,
       other.phone AS contact_phone,
       ${isBuyer ? "NULL::text" : "other.avatar"} AS contact_avatar,
       latest.body AS latest_message,
       latest.created_at_ms AS latest_message_at,
       COALESCE(unread.count, 0)::int AS unread_count
     FROM conversations c
     LEFT JOIN ${isBuyer ? "sellers" : "buyers"} other
       ON other.id = c.${isBuyer ? "seller_id" : "buyer_id"}
     LEFT JOIN LATERAL (
       SELECT body, created_at_ms
       FROM messages
       WHERE conversation_id = c.id
       ORDER BY created_at_ms DESC, id DESC
       LIMIT 1
     ) latest ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS count
       FROM messages
       WHERE conversation_id = c.id
         AND sender_type <> $2
         AND read_at_ms IS NULL
     ) unread ON true
     WHERE c.${ownerColumn} = $1
     ORDER BY c.updated_at_ms DESC`,
    [userId, role]
  );

  return result.rows.map(row => ({
    id: Number(row.id),
    carId: row.car_id === null ? null : Number(row.car_id),
    carName: row.car_name,
    updatedAt: Number(row.updated_at_ms),
    contactName: row.contact_name || "Unknown",
    contactPhone: row.contact_phone || "",
    contactAvatar: row.contact_avatar || "",
    latestMessage: row.latest_message || "",
    latestMessageAt: row.latest_message_at === null
      ? null
      : Number(row.latest_message_at),
    unreadCount: Number(row.unread_count)
  }));
}

// Buyer inbox
app.get("/api/buyer/conversations", buyerAuth, asyncHandler(async (req, res) => {
  res.json(await listChatConversations("buyer", req.buyer.id));
}));

// Seller inbox
app.get("/api/seller/conversations", sellerAuth, asyncHandler(async (req, res) => {
  res.json(await listChatConversations("seller", req.user.id));
}));

async function loadConversationMessages(role, userId, conversationId) {
  const ownerColumn = role === "buyer" ? "buyer_id" : "seller_id";

  const conversation = await pool.query(
    `SELECT id, car_name
     FROM conversations
     WHERE id = $1 AND ${ownerColumn} = $2`,
    [conversationId, userId]
  );

  if (!conversation.rowCount) return null;

  await pool.query(
    `UPDATE messages
     SET read_at_ms = $1
     WHERE conversation_id = $2
       AND sender_type <> $3
       AND read_at_ms IS NULL`,
    [Date.now(), conversationId, role]
  );

  const result = await pool.query(
    `SELECT id, sender_type, sender_id, body,
            created_at_ms, read_at_ms
     FROM messages
     WHERE conversation_id = $1
     ORDER BY created_at_ms ASC, id ASC`,
    [conversationId]
  );

  return {
    conversation: {
      id: Number(conversation.rows[0].id),
      carName: conversation.rows[0].car_name
    },
    messages: result.rows.map(row => ({
      id: Number(row.id),
      senderType: row.sender_type,
      senderId: Number(row.sender_id),
      body: row.body,
      createdAt: Number(row.created_at_ms),
      readAt: row.read_at_ms === null ? null : Number(row.read_at_ms)
    }))
  };
}

// Buyer conversation history
app.get("/api/buyer/conversations/:id/messages", buyerAuth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ error: "Invalid conversation." });
  }

  const data = await loadConversationMessages("buyer", req.buyer.id, id);

  if (!data) return res.status(404).json({ error: "Conversation not found." });

  res.json(data);
}));

// Seller conversation history
app.get("/api/seller/conversations/:id/messages", sellerAuth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ error: "Invalid conversation." });
  }

  const data = await loadConversationMessages("seller", req.user.id, id);

  if (!data) return res.status(404).json({ error: "Conversation not found." });

  res.json(data);
}));

async function sendChatMessage(role, userId, conversationId, body) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const ownerColumn = role === "buyer" ? "buyer_id" : "seller_id";

    const conversation = await client.query(
      `SELECT id
       FROM conversations
       WHERE id = $1 AND ${ownerColumn} = $2
       FOR UPDATE`,
      [conversationId, userId]
    );

    if (!conversation.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }

    const now = Date.now();

    const inserted = await client.query(
      `INSERT INTO messages
         (conversation_id, sender_type, sender_id, body, created_at_ms)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, sender_type, sender_id, body, created_at_ms, read_at_ms`,
      [conversationId, role, userId, body, now]
    );

    await client.query(
      `UPDATE conversations
       SET updated_at_ms = $1
       WHERE id = $2`,
      [now, conversationId]
    );

    await client.query("COMMIT");

    const row = inserted.rows[0];

    return {
      id: Number(row.id),
      senderType: row.sender_type,
      senderId: Number(row.sender_id),
      body: row.body,
      createdAt: Number(row.created_at_ms),
      readAt: null
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Buyer sends a message
app.post("/api/buyer/conversations/:id/messages", buyerAuth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const rawMessage = req.body?.message;

if (typeof rawMessage !== "string") {
  return res.status(400).json({ error: "Message must be text." });
}

const body = rawMessage.trim();

if (!body) {
  return res.status(400).json({ error: "Please write a message." });
}

if (body.length > 600) {
  return res.status(400).json({ error: "Message cannot exceed 600 characters." });
}
  if (!body) {
    return res.status(400).json({ error: "Please write a message." });
  }

  const message = await sendChatMessage("buyer", req.buyer.id, id, body);

  if (!message) return res.status(404).json({ error: "Conversation not found." });

  res.json({ ok: true, message });
}));

// Seller sends a message
app.post("/api/seller/conversations/:id/messages", sellerAuth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const body = str(req.body?.message, 600);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ error: "Invalid conversation." });
  }

  if (!body) {
    return res.status(400).json({ error: "Please write a message." });
  }

  const message = await sendChatMessage("seller", req.user.id, id, body);

  if (!message) return res.status(404).json({ error: "Conversation not found." });

  res.json({ ok: true, message });
}));

// ==========================================
// END PRIVATE CHAT API
// ==========================================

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

    const car = sellerCarFromRow(result.rows[0]);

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

// ==========================================
// ADMIN VEHICLE MODERATION - READ API
// ==========================================

// List vehicles by moderation status
app.get(
  "/api/admin/vehicles",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const validStatuses = [
      "pending",
      "approved",
      "rejected",
      "removed"
    ];

    const status = req.query.status || "pending";
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);

    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        error: "Invalid moderation status."
      });
    }

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      return res.status(400).json({
        error: "Invalid pagination values."
      });
    }

    const result = await pool.query(
      `SELECT
          c.*,
          s.name AS seller_name,
          s.business AS seller_business,
          s.email AS seller_email,
          s.phone AS seller_phone
       FROM cars c
       LEFT JOIN sellers s ON s.id = c.seller_id
       WHERE c.moderation_status = $1
       ORDER BY c.created_at_ms DESC
       LIMIT $2 OFFSET $3`,
      [status, limit, offset]
    );

    res.json({
      status,
      vehicles: result.rows,
      pagination: {
        limit,
        offset,
        returned: result.rowCount
      }
    });
  })
);

// Exact vehicle moderation statistics
app.get(
  "/api/admin/vehicles/summary",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT moderation_status, COUNT(*)::int AS count
       FROM cars
       GROUP BY moderation_status`
    );

    const counts = {
      pending: 0,
      approved: 0,
      rejected: 0,
      removed: 0
    };

    for (const row of result.rows) {
      if (Object.prototype.hasOwnProperty.call(counts, row.moderation_status)) {
        counts[row.moderation_status] = row.count;
      }
    }

    res.json({
      total: Object.values(counts).reduce((sum, count) => sum + count, 0),
      ...counts
    });
  })
);

// Inspect an individual vehicle
app.get(
  "/api/admin/vehicles/:id",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(404).json({
        error: "Vehicle not found."
      });
    }

    const result = await pool.query(
      `SELECT
          c.*,
          s.name AS seller_name,
          s.business AS seller_business,
          s.email AS seller_email,
          s.phone AS seller_phone,
          s.account_status AS seller_account_status
       FROM cars c
       LEFT JOIN sellers s ON s.id = c.seller_id
       WHERE c.id = $1`,
      [id]
    );

    if (!result.rowCount) {
      return res.status(404).json({
        error: "Vehicle not found."
      });
    }

    res.json({
      vehicle: result.rows[0]
    });
  })
);

// ==========================================
// ADMIN VEHICLE MODERATION - WRITE API
// ==========================================

// Shared transactional moderation function
async function applyVehicleModeration(req, id, options) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Lock the vehicle to prevent conflicting moderation decisions.
    const currentResult = await client.query(
      `SELECT id, name, seller_id, moderation_status
       FROM cars
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    if (!currentResult.rowCount) {
      await client.query("ROLLBACK");
      return {
        status: 404,
        error: "Vehicle not found."
      };
    }

    const current = currentResult.rows[0];

    // Enforce valid state transitions.
    if (!options.allowedStatuses.includes(current.moderation_status)) {
      await client.query("ROLLBACK");

      return {
        status: 409,
        error: `Vehicle cannot be ${options.actionLabel} from its current status.`
      };
    }

    const updated = await client.query(
      `UPDATE cars
       SET moderation_status = $1,
           moderation_reason = $2,
           moderated_by = $3,
           moderated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [
        options.newStatus,
        options.moderationReason,
        req.admin.id,
        id
      ]
    );

    // Audit record is part of the same transaction.
    await client.query(
      `INSERT INTO admin_audit_logs
       (
         admin_id,
         action,
         target_type,
         target_id,
         reason,
         details,
         ip_address
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        req.admin.id,
        options.action,
        "vehicle",
        id,
        options.auditReason,
        JSON.stringify({
          vehicle_name: current.name,
          seller_id: Number(current.seller_id),
          previous_status: current.moderation_status,
          new_status: options.newStatus
        }),
        req.ip || null
      ]
    );

    await client.query("COMMIT");

    return {
      vehicle: updated.rows[0]
    };

  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Moderation rollback failed:", rollbackError.message);
    }

    throw error;

  } finally {
    client.release();
  }
}


// Approve a pending vehicle
app.post(
  "/api/admin/vehicles/:id/approve",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        error: "Invalid vehicle ID."
      });
    }

    const suppliedReason = String(req.body?.reason || "").trim();

    if (suppliedReason.length > 500) {
      return res.status(400).json({
        error: "Approval reason cannot exceed 500 characters."
      });
    }

    const result = await applyVehicleModeration(req, id, {
      allowedStatuses: ["pending"],
      newStatus: "approved",
      moderationReason: suppliedReason || null,
      auditReason: suppliedReason || "Approved after review.",
      action: "vehicle.approved",
      actionLabel: "approved"
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error
      });
    }

    emit("cars");

    res.json({
      ok: true,
      message: "Vehicle approved successfully.",
      vehicle: result.vehicle
    });
  })
);


// Reject a pending vehicle
app.post(
  "/api/admin/vehicles/:id/reject",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || "").trim();

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        error: "Invalid vehicle ID."
      });
    }

    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({
        error: "Rejection reason must be between 5 and 500 characters."
      });
    }

    const result = await applyVehicleModeration(req, id, {
      allowedStatuses: ["pending"],
      newStatus: "rejected",
      moderationReason: reason,
      auditReason: reason,
      action: "vehicle.rejected",
      actionLabel: "rejected"
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error
      });
    }

    emit("cars");

    res.json({
      ok: true,
      message: "Vehicle rejected successfully.",
      vehicle: result.vehicle
    });
  })
);

// Remove a vehicle from the marketplace
app.post(
  "/api/admin/vehicles/:id/remove",
  adminAuth,
  requireAdminRole("super_admin", "admin"),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || "").trim();

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        error: "Invalid vehicle ID."
      });
    }

    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({
        error: "Removal reason must be between 5 and 500 characters."
      });
    }

    const result = await applyVehicleModeration(req, id, {
      allowedStatuses: ["pending", "approved", "rejected"],
      newStatus: "removed",
      moderationReason: reason,
      auditReason: reason,
      action: "vehicle.removed",
      actionLabel: "removed"
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error
      });
    }

    emit("cars");

    res.json({
      ok: true,
      message: "Vehicle removed successfully.",
      vehicle: result.vehicle
    });
  })
);

// ==========================================
// ADMIN USER MANAGEMENT - READ API
// ==========================================

// Account summary statistics
app.get(
  "/api/admin/users/summary",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT 'buyer' AS user_type,
             account_status,
             COUNT(*)::int AS count
      FROM buyers
      GROUP BY account_status

      UNION ALL

      SELECT 'seller' AS user_type,
             account_status,
             COUNT(*)::int AS count
      FROM sellers
      GROUP BY account_status
    `);

    const summary = {
      buyers: { active: 0, suspended: 0, banned: 0, total: 0 },
      sellers: { active: 0, suspended: 0, banned: 0, total: 0 }
    };

    for (const row of result.rows) {
      const group = row.user_type === "buyer"
    ? summary.buyers
    : row.user_type === "seller"
    ? summary.sellers
    : null;

      if (group && Object.prototype.hasOwnProperty.call(group, row.account_status)) {
        group[row.account_status] = row.count;
        group.total += row.count;
      }
    }

    summary.total = summary.buyers.total + summary.sellers.total;

    res.json(summary);
  })
);


// Search and filter buyers or sellers
app.get(
  "/api/admin/users",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const type = req.query.type;
    const status = req.query.status || "all";
    const search = String(req.query.q || "").trim();

    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);

    const accountTables = {
      buyer: "buyers",
      seller: "sellers"
    };

    if (!Object.prototype.hasOwnProperty.call(accountTables, type)) {
      return res.status(400).json({
        error: "Account type must be buyer or seller."
      });
    }

    if (!["all", "active", "suspended", "banned"].includes(status)) {
      return res.status(400).json({
        error: "Invalid account status."
      });
    }

    if (
      search.length > 100 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      return res.status(400).json({
        error: "Invalid search or pagination values."
      });
    }

    const table = accountTables[type];
    const values = [];
    const conditions = [];

    if (status !== "all") {
      values.push(status);
      conditions.push(`account_status = $${values.length}`);
    }

    if (search) {
      values.push(`%${search}%`);
      const parameter = `$${values.length}`;

      const searchFields = type === "seller"
        ? `(name ILIKE ${parameter}
            OR business ILIKE ${parameter}
            OR email ILIKE ${parameter}
            OR phone ILIKE ${parameter})`
        : `(name ILIKE ${parameter}
            OR email ILIKE ${parameter}
            OR phone ILIKE ${parameter})`;

      conditions.push(searchFields);
    }

    const where = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM ${table}
       ${where}`,
      values
    );

    const pageValues = [...values, limit, offset];

    const selectFields = type === "seller"
      ? `id, name, business, email, phone,
         account_status, suspension_reason,
         suspended_at, suspended_until`
      : `id, name, email, phone,
         bio, avatar, account_status,
         suspension_reason, suspended_at, suspended_until`;

    const result = await pool.query(
      `SELECT ${selectFields}
       FROM ${table}
       ${where}
       ORDER BY id DESC
       LIMIT $${pageValues.length - 1}
       OFFSET $${pageValues.length}`,
      pageValues
    );

    res.json({
      type,
      status,
      users: result.rows.map(user => ({
        ...user,
        id: Number(user.id)
      })),
      pagination: {
        total: countResult.rows[0].total,
        limit,
        offset,
        returned: result.rowCount
      }
    });
  })
);


// Inspect an individual buyer or seller
app.get(
  "/api/admin/users/:type/:id",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const { type } = req.params;
    const id = Number(req.params.id);

    if (
      !["buyer", "seller"].includes(type) ||
      !Number.isSafeInteger(id) ||
      id < 1
    ) {
      return res.status(404).json({
        error: "Account not found."
      });
    }

    const table = type === "buyer" ? "buyers" : "sellers";

    const selectFields = type === "seller"
      ? `id, name, business, email, phone,
         account_status, suspension_reason,
         suspended_at, suspended_until`
      : `id, name, email, phone, bio, avatar,
         account_status, suspension_reason,
         suspended_at, suspended_until`;

    const result = await pool.query(
      `SELECT ${selectFields}
       FROM ${table}
       WHERE id = $1`,
      [id]
    );

    if (!result.rowCount) {
      return res.status(404).json({
        error: "Account not found."
      });
    }

    const user = result.rows[0];

    res.json({
      type,
      user: {
        ...user,
        id: Number(user.id)
      }
    });
  })
);

// ==========================================
// ADMIN USER MANAGEMENT - WRITE API
// ==========================================

// Shared transactional account-management function
async function applyUserAccountAction(req, type, id, options) {
  const tables = {
    buyer: "buyers",
    seller: "sellers"
  };

  const table = tables[type];

  if (!table) {
    return { status: 400, error: "Invalid account type." };
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const currentResult = await client.query(
      `SELECT id, name, email, account_status,
              suspension_reason, suspended_until
       FROM ${table}
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    if (!currentResult.rowCount) {
      await client.query("ROLLBACK");
      return { status: 404, error: "Account not found." };
    }

    const current = currentResult.rows[0];

    if (!options.allowedStatuses.includes(current.account_status)) {
      await client.query("ROLLBACK");

      return {
        status: 409,
        error: `Account cannot be ${options.actionLabel} from its current status.`
      };
    }

    const updated = await client.query(
      `UPDATE ${table}
       SET account_status = $1,
           suspension_reason = $2,
           suspended_at = $3,
           suspended_until = $4
       WHERE id = $5
       RETURNING id, name, email, account_status,
                 suspension_reason, suspended_at, suspended_until`,
      [
        options.newStatus,
        options.reason,
        options.suspendedAt,
        options.suspendedUntil,
        id
      ]
    );

    await client.query(
      `INSERT INTO admin_audit_logs
       (
         admin_id,
         action,
         target_type,
         target_id,
         reason,
         details,
         ip_address
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        req.admin.id,
        options.action,
        type,
        id,
        options.reason,
        JSON.stringify({
          name: current.name,
          email: current.email,
          previous_status: current.account_status,
          new_status: options.newStatus,
          suspended_until: options.suspendedUntil
        }),
        req.ip || null
      ]
    );

    await client.query("COMMIT");

    return { user: updated.rows[0] };

  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Account rollback failed:", rollbackError.message);
    }

    throw error;

  } finally {
    client.release();
  }
}


// Temporarily suspend a buyer or seller
app.post(
  "/api/admin/users/:type/:id/suspend",
  adminAuth,
  requireAdminRole("super_admin", "admin"),
  asyncHandler(async (req, res) => {
    const { type } = req.params;
    const id = Number(req.params.id);

    const reason = String(req.body?.reason || "").trim();
    const expiryInput = req.body?.suspended_until;
    const expiry = new Date(expiryInput);

    if (!["buyer", "seller"].includes(type) ||
        !Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        error: "Invalid account type or ID."
      });
    }

    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({
        error: "Suspension reason must be between 5 and 500 characters."
      });
    }

    if (
      !expiryInput ||
      !Number.isFinite(expiry.getTime()) ||
      expiry.getTime() <= Date.now()
    ) {
      return res.status(400).json({
        error: "Provide a valid future suspension expiry date."
      });
    }

    const result = await applyUserAccountAction(req, type, id, {
      allowedStatuses: ["active"],
      newStatus: "suspended",
      reason,
      suspendedAt: new Date(),
      suspendedUntil: expiry,
      action: "user.suspended",
      actionLabel: "suspended"
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error
      });
    }

    emit("cars");

    res.json({
      ok: true,
      message: "Account suspended successfully.",
      user: result.user
    });
  })
);


// Permanently ban a buyer or seller
app.post(
  "/api/admin/users/:type/:id/ban",
  adminAuth,
  requireAdminRole("super_admin", "admin"),
  asyncHandler(async (req, res) => {
    const { type } = req.params;
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || "").trim();

    if (!["buyer", "seller"].includes(type) ||
        !Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        error: "Invalid account type or ID."
      });
    }

    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({
        error: "Ban reason must be between 5 and 500 characters."
      });
    }

    const result = await applyUserAccountAction(req, type, id, {
      allowedStatuses: ["active", "suspended"],
      newStatus: "banned",
      reason,
      suspendedAt: new Date(),
      suspendedUntil: null,
      action: "user.banned",
      actionLabel: "banned"
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error
      });
    }

    emit("cars");

    res.json({
      ok: true,
      message: "Account permanently banned.",
      user: result.user
    });
  })
);


// Reinstate a suspended or banned account
app.post(
  "/api/admin/users/:type/:id/reinstate",
  adminAuth,
  requireAdminRole("super_admin", "admin"),
  asyncHandler(async (req, res) => {
    const { type } = req.params;
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || "").trim();

    if (!["buyer", "seller"].includes(type) ||
        !Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        error: "Invalid account type or ID."
      });
    }

    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({
        error: "Reinstatement reason must be between 5 and 500 characters."
      });
    }

    const result = await applyUserAccountAction(req, type, id, {
      allowedStatuses: ["suspended", "banned"],
      newStatus: "active",
      reason,
      suspendedAt: null,
      suspendedUntil: null,
      action: "user.reinstated",
      actionLabel: "reinstated"
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error
      });
    }

    emit("cars");

    res.json({
      ok: true,
      message: "Account reinstated successfully.",
      user: result.user
    });
  })
);

// ==========================================
// ADMIN USER MANAGEMENT - AUDIT HISTORY
// ==========================================

app.get(
  "/api/admin/users/:type/:id/history",
  adminAuth,
  requireAdminRole("super_admin", "admin", "moderator"),
  asyncHandler(async (req, res) => {
    const { type } = req.params;
    const id = Number(req.params.id);

    if (
      !["buyer", "seller"].includes(type) ||
      !Number.isSafeInteger(id) ||
      id < 1
    ) {
      return res.status(400).json({
        error: "Invalid account type or ID."
      });
    }

    const result = await pool.query(
      `SELECT
          id,
          admin_id,
          action,
          target_type,
          target_id,
          reason,
          details,
          created_at
       FROM admin_audit_logs
       WHERE target_type = $1
         AND target_id = $2
         AND action LIKE 'user.%'
       ORDER BY created_at DESC
       LIMIT 100`,
      [type, id]
    );

    res.json({
      type,
      userId: id,
      history: result.rows
    });
  })
);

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
