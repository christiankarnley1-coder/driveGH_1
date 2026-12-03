
require("dotenv").config();

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const { pool } = require("./db");

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET must contain at least 32 characters.");
}

const SECRET = process.env.JWT_SECRET;
const ISSUER = "drivegh-admin";
const AUDIENCE = "drivegh-admin-api";

const router = express.Router();

const adminLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: {
        error: "Too many administrator login attempts. Try again later."
    }
});

const asyncHandler = fn => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

// Administrator login
router.post("/login", adminLoginLimiter, asyncHandler(async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (
        !email ||
        email.length > 254 ||
        !password ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        return res.status(401).json({
            error: "Wrong email or password."
        });
    }

    const result = await pool.query(`
        SELECT id, name, email, password_hash, role, account_status
        FROM admins
        WHERE email = $1
        LIMIT 1;
    `, [email]);

    const admin = result.rows[0];

    if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
        return res.status(401).json({
            error: "Wrong email or password."
        });
    }

    if (admin.account_status !== "active") {
        return res.status(403).json({
            error: "This administrator account is disabled."
        });
    }

    // Confirm the account is still active before issuing a token.
    const updated = await pool.query(`
        UPDATE admins
        SET last_login_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
          AND account_status = 'active'
        RETURNING id, name, email, role, account_status, last_login_at;
    `, [admin.id]);

    if (!updated.rowCount) {
        return res.status(403).json({
            error: "This administrator account is disabled."
        });
    }

    const currentAdmin = updated.rows[0];

    const token = jwt.sign(
        {
            id: Number(currentAdmin.id),
            role: "admin",
            tokenType: "admin"
        },
        SECRET,
        {
            expiresIn: "2h",
            algorithm: "HS256",
            issuer: ISSUER,
            audience: AUDIENCE
        }
    );

    res.json({
        token,
        admin: {
            id: Number(currentAdmin.id),
            name: currentAdmin.name,
            email: currentAdmin.email,
            role: currentAdmin.role,
            account_status: currentAdmin.account_status
        }
    });
}));

// Administrator authentication middleware
const adminAuth = asyncHandler(async (req, res, next) => {
    let payload;

    try {
        const authorization = req.headers.authorization || "";
        const match = authorization.match(/^Bearer\s+(\S+)$/i);

        if (!match) {
            throw new Error("Missing token");
        }

        payload = jwt.verify(match[1], SECRET, {
            algorithms: ["HS256"],
            issuer: ISSUER,
            audience: AUDIENCE
        });

        if (
            payload.role !== "admin" ||
            payload.tokenType !== "admin" ||
            !Number.isSafeInteger(payload.id) ||
            payload.id < 1
        ) {
            throw new Error("Invalid administrator token");
        }

    } catch {
        return res.status(401).json({
            error: "Administrator authentication required."
        });
    }

    // Database errors deliberately flow to the central error handler.
    const result = await pool.query(`
        SELECT id, name, email, role, account_status
        FROM admins
        WHERE id = $1;
    `, [payload.id]);

    if (!result.rowCount) {
        return res.status(401).json({
            error: "Administrator account not found."
        });
    }

    const admin = result.rows[0];

    if (admin.account_status !== "active") {
        return res.status(403).json({
            error: "This administrator account is disabled."
        });
    }

    req.admin = admin;
    next();
});

// Current administrator profile
router.get("/me", adminAuth, (req, res) => {
    res.json({
        admin: {
            id: Number(req.admin.id),
            name: req.admin.name,
            email: req.admin.email,
            role: req.admin.role,
            account_status: req.admin.account_status
        }
    });
});

// Exact role authorization
const requireAdminRole = (...allowedRoles) => {
    const validRoles = ["super_admin", "admin", "moderator"];

    if (
        !allowedRoles.length ||
        allowedRoles.some(role => !validRoles.includes(role))
    ) {
        throw new Error("Invalid administrator role configuration.");
    }

    return (req, res, next) => {
        if (!req.admin || !allowedRoles.includes(req.admin.role)) {
            return res.status(403).json({
                error: "You do not have permission to perform this action."
            });
        }

        next();
    };
};

module.exports = {
    router,
    adminAuth,
    requireAdminRole
};
