CREATE DATABASE IF NOT EXISTS dbprj2;
USE dbprj2;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Users (
  user_id INT PRIMARY KEY AUTO_INCREMENT,
  email VARCHAR(255) NOT NULL UNIQUE,
  fname VARCHAR(255) NOT NULL,
  lname VARCHAR(255) NOT NULL,
  password VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Anna Johnson (and any other staff) are rows in Admin.
CREATE TABLE IF NOT EXISTS Admin (
  user_id INT PRIMARY KEY,
  FOREIGN KEY (user_id) REFERENCES Users(user_id)
);

CREATE TABLE IF NOT EXISTS Client (
  user_id INT PRIMARY KEY,
  address VARCHAR(255) NOT NULL,
  phone_number VARCHAR(20) NOT NULL,
  credit_card VARCHAR(255) NOT NULL,
  registered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES Users(user_id)
);

-- ---------------------------------------------------------------------------
-- Catalog (products are deactivated, never deleted, so history stays valid)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ProductCatalog (
  material_id INT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(255) NOT NULL UNIQUE,
  type VARCHAR(255) NOT NULL,
  brand VARCHAR(255),
  material VARCHAR(255),
  color VARCHAR(255),
  dimensions VARCHAR(255),
  coverage_per_box DECIMAL(10,2),
  unit_price DECIMAL(10,2) NOT NULL,
  pricing_unit VARCHAR(50) NOT NULL DEFAULT 'sq ft',
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (unit_price >= 0),
  CHECK (coverage_per_box IS NULL OR coverage_per_box > 0)
);

-- ---------------------------------------------------------------------------
-- Flooring project request
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ProjectRequest (
  project_id INT PRIMARY KEY AUTO_INCREMENT,
  client_id INT NOT NULL,
  service_address VARCHAR(255) NOT NULL,
  preferred_start_date DATE NOT NULL,
  preferred_end_date DATE,
  budget DECIMAL(10,2),
  notes TEXT,
  total_area DECIMAL(10,2) NOT NULL DEFAULT 0,
  status ENUM('submitted','quoted','negotiating','accepted','rejected','canceled')
    NOT NULL DEFAULT 'submitted',
  rejection_reason TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (client_id) REFERENCES Client(user_id),
  CHECK (budget IS NULL OR budget >= 0),
  CHECK (preferred_end_date IS NULL OR preferred_end_date >= preferred_start_date)
);

CREATE TABLE IF NOT EXISTS Room (
  room_id INT PRIMARY KEY AUTO_INCREMENT,
  project_id INT NOT NULL,
  name VARCHAR(255) NOT NULL,
  length DECIMAL(10,2),
  width DECIMAL(10,2),
  area_sqft DECIMAL(10,2) NOT NULL,
  material_id INT NOT NULL,
  current_floor VARCHAR(255),
  removal_required BOOLEAN NOT NULL DEFAULT FALSE,
  installation_preference VARCHAR(255),
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id),
  FOREIGN KEY (material_id) REFERENCES ProductCatalog(material_id),
  CHECK (area_sqft > 0)
);

-- At most 5 photos per project is enforced by the API inside a transaction.
CREATE TABLE IF NOT EXISTS Photo (
  photo_id INT PRIMARY KEY AUTO_INCREMENT,
  project_id INT NOT NULL,
  photo_location VARCHAR(255) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id)
);

-- ---------------------------------------------------------------------------
-- Quotes. Every quote is a new immutable version (project_id, version_no);
-- only its status ever changes.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Quote (
  quote_id INT PRIMARY KEY AUTO_INCREMENT,
  project_id INT NOT NULL,
  version_no INT NOT NULL,
  quote_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  material_cost DECIMAL(10,2) NOT NULL,
  labor_cost DECIMAL(10,2) NOT NULL,
  other_charges DECIMAL(10,2) NOT NULL DEFAULT 0,
  total_price DECIMAL(10,2) NOT NULL,
  proposed_start_date DATE NOT NULL,
  proposed_end_date DATE,
  note TEXT,
  status ENUM('pending','countered','accepted','rejected','canceled','superseded')
    NOT NULL DEFAULT 'pending',
  accepted_at DATETIME,
  UNIQUE (project_id, version_no),
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id),
  CHECK (total_price >= 0),
  CHECK (proposed_end_date IS NULL OR proposed_end_date >= proposed_start_date)
);

CREATE TABLE IF NOT EXISTS QuoteItem (
  quote_item_id INT PRIMARY KEY AUTO_INCREMENT,
  quote_id INT NOT NULL,
  room_id INT,
  material_id INT,
  item_type ENUM('material','removal','labor','underlayment','trim','stairs',
                 'delivery','other','discount') NOT NULL,
  description VARCHAR(255),
  quantity DECIMAL(10,2),
  waste_percent DECIMAL(5,2),
  pricing_unit VARCHAR(50),
  billable_units DECIMAL(10,2),
  unit_price DECIMAL(10,2),
  amount DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (quote_id) REFERENCES Quote(quote_id),
  FOREIGN KEY (room_id) REFERENCES Room(room_id),
  FOREIGN KEY (material_id) REFERENCES ProductCatalog(material_id),
  CHECK (waste_percent IS NULL OR (waste_percent >= 0 AND waste_percent <= 100))
);

-- Append-only log of everything said during negotiation (request, quotes,
-- counterproposals, acceptance, rejection, cancellation).
CREATE TABLE IF NOT EXISTS Negotiation (
  negotiation_id INT PRIMARY KEY AUTO_INCREMENT,
  project_id INT NOT NULL,
  quote_id INT,
  author_user_id INT NOT NULL,
  author_role ENUM('client','admin') NOT NULL,
  event_type ENUM('request','quote','counterproposal','accept','reject','cancel','note')
    NOT NULL,
  message TEXT,
  proposed_budget DECIMAL(10,2),
  preferred_start_date DATE,
  preferred_end_date DATE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id),
  FOREIGN KEY (quote_id) REFERENCES Quote(quote_id),
  FOREIGN KEY (author_user_id) REFERENCES Users(user_id)
);

-- ---------------------------------------------------------------------------
-- Orders (created when a quote is accepted)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS InstallationOrder (
  installation_order_id INT PRIMARY KEY AUTO_INCREMENT,
  quote_id INT NOT NULL UNIQUE,
  project_id INT NOT NULL,
  client_id INT NOT NULL,
  service_address VARCHAR(255) NOT NULL,
  agreed_price DECIMAL(10,2) NOT NULL,
  scheduled_start_date DATE NOT NULL,
  scheduled_end_date DATE,
  actual_install_date DATE,
  completion_date DATE,
  completion_notes TEXT,
  status ENUM('scheduled','in progress','completed','canceled')
    NOT NULL DEFAULT 'scheduled',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (quote_id) REFERENCES Quote(quote_id),
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id),
  FOREIGN KEY (client_id) REFERENCES Client(user_id),
  CHECK (agreed_price >= 0)
);

-- Snapshot of each room/product agreed in the quote, plus actual usage.
CREATE TABLE IF NOT EXISTS OrderItem (
  order_item_id INT PRIMARY KEY AUTO_INCREMENT,
  installation_order_id INT NOT NULL,
  room_id INT NOT NULL,
  room_name VARCHAR(255) NOT NULL,
  material_id INT NOT NULL,
  area_sqft DECIMAL(10,2) NOT NULL,
  expected_quantity DECIMAL(10,2) NOT NULL,
  unit_price DECIMAL(10,4) NOT NULL,
  actual_quantity DECIMAL(10,2),
  FOREIGN KEY (installation_order_id) REFERENCES InstallationOrder(installation_order_id),
  FOREIGN KEY (room_id) REFERENCES Room(room_id),
  FOREIGN KEY (material_id) REFERENCES ProductCatalog(material_id),
  CHECK (actual_quantity IS NULL OR actual_quantity >= 0)
);

-- ---------------------------------------------------------------------------
-- Billing. One Bill per order; every revision is a new BillVersion.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Bill (
  bill_id INT PRIMARY KEY AUTO_INCREMENT,
  installation_order_id INT NOT NULL UNIQUE,
  client_id INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  current_version INT NOT NULL DEFAULT 1,
  status ENUM('open','disputed','paid') NOT NULL DEFAULT 'open',
  paid_at DATETIME,
  FOREIGN KEY (installation_order_id) REFERENCES InstallationOrder(installation_order_id),
  FOREIGN KEY (client_id) REFERENCES Client(user_id)
);

CREATE TABLE IF NOT EXISTS BillVersion (
  bill_version_id INT PRIMARY KEY AUTO_INCREMENT,
  bill_id INT NOT NULL,
  version_no INT NOT NULL,
  total_amount DECIMAL(10,2) NOT NULL,
  note TEXT,
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (bill_id, version_no),
  FOREIGN KEY (bill_id) REFERENCES Bill(bill_id),
  FOREIGN KEY (created_by) REFERENCES Users(user_id),
  CHECK (total_amount >= 0)
);

CREATE TABLE IF NOT EXISTS BillItem (
  bill_item_id INT PRIMARY KEY AUTO_INCREMENT,
  bill_version_id INT NOT NULL,
  item_type ENUM('quote_total','additional_material','subfloor_repair','additional_labor',
                 'upgrade','discount','credit','other') NOT NULL,
  description VARCHAR(255),
  quantity DECIMAL(10,2),
  unit_price DECIMAL(10,2),
  amount DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (bill_version_id) REFERENCES BillVersion(bill_version_id)
);

-- Append-only log of bill generation, revisions, disputes, responses and payment.
CREATE TABLE IF NOT EXISTS BillEvent (
  bill_event_id INT PRIMARY KEY AUTO_INCREMENT,
  bill_id INT NOT NULL,
  version_no INT NOT NULL,
  author_user_id INT NOT NULL,
  author_role ENUM('client','admin') NOT NULL,
  event_type ENUM('generated','revised','dispute','response','payment') NOT NULL,
  message TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (bill_id) REFERENCES Bill(bill_id),
  FOREIGN KEY (author_user_id) REFERENCES Users(user_id)
);

CREATE TABLE IF NOT EXISTS Payment (
  payment_id INT PRIMARY KEY AUTO_INCREMENT,
  bill_id INT NOT NULL,
  bill_version_id INT NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  card_last4 CHAR(4) NOT NULL,
  paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (bill_id) REFERENCES Bill(bill_id),
  FOREIGN KEY (bill_version_id) REFERENCES BillVersion(bill_version_id),
  CHECK (amount >= 0)
);
