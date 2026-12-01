# DriveGH: full-stack car marketplace

Node + Express backend, plain HTML/CSS/JS frontend, JSON-file database, live updates with Server-Sent Events.

## Run it
```bash
npm install
npm start
```
- Buyers: http://localhost:3000 (anyone can browse; a free buyer account is needed to message sellers or save cars)
- Sellers: http://localhost:3000/seller.html
- Demo seller login: `demo@drivegh.com` / `demo1234`

Set `JWT_SECRET` in production: `JWT_SECRET=something-long npm start`

### PostgreSQL schema

Copy `.env.example` to `.env`, set `DATABASE_URL`, and apply the schema:

```bash
npm run db:schema
```

## How it works
- **Buyer side:** anyone can browse, search and filter. Buyers must sign up or log in to save cars, WhatsApp the seller or send a message. Each buyer has a profile with photo, phone and a short bio, saved cars and a list of messages they sent. Sellers see the buyer's name, photo and bio with each message.
- **Seller side:** separate portal with registration and login (bcrypt passwords, JWT tokens). Sellers post cars with photos, mark them sold, delete them, and read buyer messages.
- **Live sync:** when a seller posts or sells a car, every open buyer page refreshes by itself. When a buyer sends a message, the seller's dashboard updates instantly.
- **Data:** `data/db.json`. Photos: `uploads/`.

## Before going public
Swap the JSON file for PostgreSQL, store photos in cloud storage, add HTTPS, rate limiting and email verification for sellers.
