-- MAGNET sales warehouse (Cloudflare D1 / SQLite)
-- One shared database for all CloudShop stores. Store identity is retained
-- on every document and line so reports can be filtered per store or combined.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS stores (
  store_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employees (
  employee_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sales_documents (
  document_id TEXT PRIMARY KEY,
  receipt TEXT,
  document_date TEXT NOT NULL,       -- Europe/Chisinau calendar date (YYYY-MM-DD)
  document_time TEXT,
  store_id TEXT NOT NULL DEFAULT '',
  employee_key TEXT NOT NULL DEFAULT '',
  employee_name TEXT NOT NULL DEFAULT '—',
  total REAL NOT NULL DEFAULT 0,      -- absolute document total in MDL
  is_return INTEGER NOT NULL DEFAULT 0 CHECK (is_return IN (0, 1)),
  item_quantity REAL NOT NULL DEFAULT 0,
  source_updated_at TEXT,
  raw_json TEXT,
  synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (store_id) REFERENCES stores(store_id) ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sales_documents_date
  ON sales_documents(document_date);
CREATE INDEX IF NOT EXISTS idx_sales_documents_store_date
  ON sales_documents(store_id, document_date);
CREATE INDEX IF NOT EXISTS idx_sales_documents_employee_date
  ON sales_documents(employee_key, document_date);
CREATE INDEX IF NOT EXISTS idx_sales_documents_return_date
  ON sales_documents(is_return, document_date);

CREATE TABLE IF NOT EXISTS sales_lines (
  document_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  product_name TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL DEFAULT 0,
  raw_json TEXT,
  PRIMARY KEY (document_id, line_no),
  FOREIGN KEY (document_id) REFERENCES sales_documents(document_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sales_lines_product
  ON sales_lines(product_name);
CREATE INDEX IF NOT EXISTS idx_sales_lines_document
  ON sales_lines(document_id);

-- Durable, resumable import checkpoints. The key will identify a source,
-- store scope and import stream (sales / returns) as needed.
CREATE TABLE IF NOT EXISTS sync_state (
  sync_key TEXT PRIMARY KEY,
  last_completed_date TEXT,
  cursor TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
