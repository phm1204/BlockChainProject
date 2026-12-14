CREATE DATABASE IF NOT EXISTS blockledger
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE blockledger;

CREATE TABLE IF NOT EXISTS transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(120) NOT NULL,
  category VARCHAR(60) NOT NULL,
  type ENUM('income','expense','split') NOT NULL,
  amount BIGINT UNSIGNED NOT NULL,
  memo VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  previous_hash CHAR(64) NOT NULL,
  block_hash CHAR(64) NOT NULL,
  nonce BIGINT UNSIGNED NOT NULL DEFAULT 0,
  difficulty TINYINT UNSIGNED NULL DEFAULT NULL,
  mining_reward BIGINT UNSIGNED NOT NULL DEFAULT 0,
  gas_fee BIGINT UNSIGNED NULL DEFAULT NULL,
  related_transaction_id BIGINT UNSIGNED NULL DEFAULT NULL,
  related_participant_id BIGINT UNSIGNED NULL DEFAULT NULL,
  status ENUM('pending','confirmed') NOT NULL DEFAULT 'confirmed',
  block_id BIGINT UNSIGNED NULL DEFAULT NULL,
  INDEX idx_created_at (created_at),
  INDEX idx_type (type),
  INDEX idx_related_transaction (related_transaction_id),
  INDEX idx_related_participant (related_participant_id),
  INDEX idx_transaction_status_block (status, block_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS blocks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  format_version TINYINT UNSIGNED NOT NULL DEFAULT 2,
  legacy_transaction_id BIGINT UNSIGNED NULL UNIQUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  previous_hash CHAR(64) NOT NULL,
  block_hash CHAR(64) NOT NULL,
  nonce BIGINT UNSIGNED NOT NULL DEFAULT 0,
  difficulty TINYINT UNSIGNED NULL DEFAULT NULL,
  mining_reward BIGINT UNSIGNED NOT NULL DEFAULT 0,
  gas_fee BIGINT UNSIGNED NULL DEFAULT NULL,
  anchor_tx_hash CHAR(66) NULL DEFAULT NULL,
  anchor_wallet CHAR(42) NULL DEFAULT NULL,
  anchor_index BIGINT UNSIGNED NULL DEFAULT NULL,
  INDEX idx_block_created_at (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS block_transactions (
  block_id BIGINT UNSIGNED NOT NULL,
  transaction_id BIGINT UNSIGNED NOT NULL,
  position INT UNSIGNED NOT NULL,
  PRIMARY KEY (block_id, position),
  UNIQUE KEY idx_block_transaction_unique (transaction_id),
  CONSTRAINT fk_block_transactions_block
    FOREIGN KEY (block_id) REFERENCES blocks(id),
  CONSTRAINT fk_block_transactions_transaction
    FOREIGN KEY (transaction_id) REFERENCES transactions(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_settings (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  opening_balance BIGINT UNSIGNED NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS shared_expenses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  original_transaction_id BIGINT UNSIGNED NOT NULL UNIQUE,
  split_transaction_id BIGINT UNSIGNED NULL UNIQUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_shared_expense_original
    FOREIGN KEY (original_transaction_id) REFERENCES transactions(id),
  CONSTRAINT fk_shared_expense_split_block
    FOREIGN KEY (split_transaction_id) REFERENCES transactions(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS shared_expense_participants (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shared_expense_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(30) NOT NULL,
  share_amount BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_shared_expense_participants_group (shared_expense_id),
  CONSTRAINT fk_shared_expense_participants_group
    FOREIGN KEY (shared_expense_id) REFERENCES shared_expenses(id) ON DELETE CASCADE
) ENGINE=InnoDB;
