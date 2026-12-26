CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  diet           TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens      JSONB NOT NULL DEFAULT '[]',
  default_budget INTEGER NOT NULL DEFAULT 500 CHECK (default_budget > 0),
  address        TEXT NOT NULL DEFAULT '',
  city           TEXT NOT NULL,
  lat            DOUBLE PRECISION NOT NULL,
  lng            DOUBLE PRECISION NOT NULL
);

-- Only SHA-256 hashes of bearer tokens are stored.
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('session','mcp','eval')),
  label      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS restaurants (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  city             TEXT NOT NULL,
  cuisine          TEXT NOT NULL,
  description      TEXT NOT NULL,
  description_safe TEXT NOT NULL,
  flagged          BOOLEAN NOT NULL DEFAULT false,
  lat              DOUBLE PRECISION NOT NULL,
  lng              DOUBLE PRECISION NOT NULL,
  rating           REAL NOT NULL,
  open_hours       TEXT NOT NULL,
  is_open          BOOLEAN NOT NULL,
  price_band       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city);

CREATE TABLE IF NOT EXISTS dishes (
  id            TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level   INTEGER NOT NULL,
  allergens     JSONB NOT NULL,
  price         INTEGER NOT NULL,
  prep_minutes  INTEGER NOT NULL,
  rating        REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS carts (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  constraints   JSONB NOT NULL DEFAULT '{}',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id           TEXT NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id           TEXT NOT NULL REFERENCES dishes(id),
  added_by          TEXT NOT NULL DEFAULT '',
  quantity          INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  guest_constraints JSONB,
  added_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dish_id, added_by)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash  TEXT NOT NULL,
  total      INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  revoked    BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS orders (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id      TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id    TEXT NOT NULL UNIQUE REFERENCES confirmations(id),
  status             TEXT NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total              INTEGER NOT NULL,
  eta_minutes        INTEGER NOT NULL,
  address            TEXT NOT NULL,
  placed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_transition_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id  TEXT NOT NULL,
  name     TEXT NOT NULL,
  price    INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  added_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS order_events (
  id       SERIAL PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status   TEXT NOT NULL,
  at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  state      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS group_sessions (
  code          TEXT PRIMARY KEY,
  host_user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  expires_at    TIMESTAMPTZ NOT NULL
);
