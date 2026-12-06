CREATE DATABASE IF NOT EXISTS dbprj2;
USE dbprj2;

CREATE TABLE IF NOT EXISTS Users (
  user_id INT PRIMARY KEY AUTO_INCREMENT,
  email VARCHAR(255),
  fname VARCHAR(255),
  lname VARCHAR(255),
  password VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS Admin (
  user_id INT PRIMARY KEY,
  FOREIGN KEY (user_id) REFERENCES Users(user_id)
);

CREATE TABLE IF NOT EXISTS Client (
  user_id INT PRIMARY KEY,
  address VARCHAR(255),
  phone_number VARCHAR(20),
  credit_card VARCHAR(255),
  FOREIGN KEY (user_id) REFERENCES Users(user_id)
);

CREATE TABLE IF NOT EXISTS ProductCatalog (
  material_id INT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(255) UNIQUE, 
  material VARCHAR(255),
  dimensions VARCHAR(255),
  color VARCHAR(255),
  description TEXT,
  type VARCHAR(255),
  coverage_per_box DECIMAL(10,2),
  unit_price DECIMAL(10,2),
  pricing_unit VARCHAR(50),
  brand VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS ProjectRequest (
  project_id INT PRIMARY KEY,
  client_id INT,
  service_address VARCHAR(255),
  service_date DATE,
  FOREIGN KEY (client_id) REFERENCES Client(user_id)
);

CREATE TABLE IF NOT EXISTS Room (
  room_id INT PRIMARY KEY AUTO_INCREMENT,
  project_id INT,
  current_floor VARCHAR(255),
  name VARCHAR(255),
  removal_required BOOLEAN,
  width DECIMAL(10,2),
  length DECIMAL(10,2),
  installation_preference VARCHAR(255),
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id)
);

CREATE TABLE IF NOT EXISTS Photo (
  photo_location VARCHAR(255) PRIMARY KEY,
  project_id INT,
  name VARCHAR(255),
  FOREIGN KEY (project_id) REFERENCES ProjectRequest(project_id)
);

CREATE TABLE IF NOT EXISTS BudgetProposal (
  budget_proposal_id INT PRIMARY KEY AUTO_INCREMENT,
  old_revision INT,
  new_revision INT,
  amount DECIMAL(10,2),
  status VARCHAR(50),
  comment TEXT
);

CREATE TABLE IF NOT EXISTS Quote (
  quote_id INT PRIMARY KEY AUTO_INCREMENT,
  budget_id INT,
  total_price DECIMAL(10,2),
  date_created DATE,
  install_date DATE,
  status VARCHAR(50),
  note TEXT,
  FOREIGN KEY (budget_id) REFERENCES BudgetProposal(budget_proposal_id)
);

CREATE TABLE IF NOT EXISTS LineItem (
  line_item_id INT PRIMARY KEY AUTO_INCREMENT,
  quote_id INT,
  charge DECIMAL(10,2),
  type VARCHAR(255),
  note TEXT,
  FOREIGN KEY (quote_id) REFERENCES Quote(quote_id)
);

CREATE TABLE IF NOT EXISTS InstallationOrder (
  installation_order_id INT PRIMARY KEY AUTO_INCREMENT,
  quote_id INT,
  actual_install_date DATE,
  completion_date DATE,
  status VARCHAR(50),
  FOREIGN KEY (quote_id) REFERENCES Quote(quote_id)
);

CREATE TABLE IF NOT EXISTS Bill (
  bill_id INT PRIMARY KEY AUTO_INCREMENT,
  installation_order_id INT,
  final_price DECIMAL(10,2),
  note TEXT,
  status VARCHAR(50),
  old_revision INT,
  new_revision INT,
  comment TEXT,
  FOREIGN KEY (installation_order_id) REFERENCES InstallationOrder(installation_order_id)
);