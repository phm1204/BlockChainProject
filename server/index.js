const express = require("express");
const cors = require("cors");
const db = require("./db");
const {
  createTransaction, createSharedExpense, createSettlement,
  getSharedExpenses, getBlocks, getPendingTransactions,
  minePendingTransactions, verifyChain
} = require("./ledger");

const app = express();
app.use(cors());
app.use(express.json());

async function ensureMiningColumns() {
  const [columns] = await db.query("SHOW COLUMNS FROM transactions");
  const existing = new Set(columns.map(column => column.Field));
  const additions = [
    ["nonce", "ALTER TABLE transactions ADD COLUMN nonce BIGINT UNSIGNED NOT NULL DEFAULT 0"],
    ["difficulty", "ALTER TABLE transactions ADD COLUMN difficulty TINYINT UNSIGNED NULL DEFAULT NULL"],
    ["mining_reward", "ALTER TABLE transactions ADD COLUMN mining_reward BIGINT UNSIGNED NOT NULL DEFAULT 0"],
    ["gas_fee", "ALTER TABLE transactions ADD COLUMN gas_fee BIGINT UNSIGNED NULL DEFAULT NULL"],
    ["related_transaction_id", "ALTER TABLE transactions ADD COLUMN related_transaction_id BIGINT UNSIGNED NULL DEFAULT NULL"],
    ["related_participant_id", "ALTER TABLE transactions ADD COLUMN related_participant_id BIGINT UNSIGNED NULL DEFAULT NULL"],
    ["status", "ALTER TABLE transactions ADD COLUMN status ENUM('pending','confirmed') NOT NULL DEFAULT 'confirmed'"],
    ["block_id", "ALTER TABLE transactions ADD COLUMN block_id BIGINT UNSIGNED NULL DEFAULT NULL"]
  ];
  for (const [name, sql] of additions) {
    if (!existing.has(name)) await db.query(sql);
  }
  const [indexes] = await db.query("SHOW INDEX FROM transactions");
  if (!indexes.some(index => index.Key_name === "idx_transaction_status_block")) {
    await db.query(
      "CREATE INDEX idx_transaction_status_block ON transactions(status, block_id)"
    );
  }
  const typeColumn = columns.find(column => column.Field === "type");
  if (typeColumn && !typeColumn.Type.includes("'split'")) {
    await db.query(
      "ALTER TABLE transactions MODIFY COLUMN type ENUM('income','expense','split') NOT NULL"
    );
  }
}

async function ensureBlockSchema() {
  await db.query(`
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
    ) ENGINE=InnoDB
  `);
  const [blockColumns] = await db.query("SHOW COLUMNS FROM blocks");
  const existingBlockColumns = new Set(blockColumns.map(column => column.Field));
  const anchorColumns = [
    ["anchor_tx_hash", "ALTER TABLE blocks ADD COLUMN anchor_tx_hash CHAR(66) NULL DEFAULT NULL"],
    ["anchor_wallet", "ALTER TABLE blocks ADD COLUMN anchor_wallet CHAR(42) NULL DEFAULT NULL"],
    ["anchor_index", "ALTER TABLE blocks ADD COLUMN anchor_index BIGINT UNSIGNED NULL DEFAULT NULL"]
  ];
  for (const [name, sql] of anchorColumns) {
    if (!existingBlockColumns.has(name)) await db.query(sql);
  }
  await db.query(`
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
    ) ENGINE=InnoDB
  `);
  await db.query(`
    INSERT IGNORE INTO blocks
      (id, format_version, legacy_transaction_id, created_at, previous_hash, block_hash,
       nonce, difficulty, mining_reward, gas_fee)
    SELECT t.id, 1, t.id, t.created_at, t.previous_hash, t.block_hash,
           t.nonce, t.difficulty, t.mining_reward, t.gas_fee
    FROM transactions t
    LEFT JOIN blocks b ON b.legacy_transaction_id = t.id
    WHERE t.status = 'confirmed' AND t.block_id IS NULL
      AND t.block_hash <> '' AND b.id IS NULL
  `);
  await db.query(`
    UPDATE transactions t
    JOIN blocks b ON b.legacy_transaction_id = t.id
    SET t.block_id = b.id
    WHERE t.status = 'confirmed' AND t.block_id IS NULL
  `);
  await db.query(`
    INSERT IGNORE INTO block_transactions (block_id, transaction_id, position)
    SELECT b.id, t.id, 0
    FROM blocks b
    JOIN transactions t ON t.id = b.legacy_transaction_id
  `);
}

async function ensureSharedExpenseSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS shared_expenses (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      original_transaction_id BIGINT UNSIGNED NOT NULL UNIQUE,
      split_transaction_id BIGINT UNSIGNED NULL UNIQUE,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT fk_shared_expense_original
        FOREIGN KEY (original_transaction_id) REFERENCES transactions(id),
      CONSTRAINT fk_shared_expense_split_block
        FOREIGN KEY (split_transaction_id) REFERENCES transactions(id)
    ) ENGINE=InnoDB
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS shared_expense_participants (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      shared_expense_id BIGINT UNSIGNED NOT NULL,
      name VARCHAR(30) NOT NULL,
      share_amount BIGINT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_shared_expense_participants_group (shared_expense_id),
      CONSTRAINT fk_shared_expense_participants_group
        FOREIGN KEY (shared_expense_id) REFERENCES shared_expenses(id) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);
}

app.get("/api/health", async (_req, res) => {
  try {
    await db.query("SELECT 1");
    res.json({
      ok: true,
      database: "connected",
      mode: "proof-of-work batch ledger with optional Sepolia hash anchoring"
    });
  } catch {
    res.status(503).json({ ok: false, database: "disconnected" });
  }
});

app.get("/api/settings", async (_req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT opening_balance FROM app_settings WHERE id = 1"
    );
    if (!rows.length) return res.json({ configured: false, openingBalance: null });
    res.json({ configured: true, openingBalance: Number(rows[0].opening_balance) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "자산 설정을 불러오지 못했습니다." });
  }
});

app.put("/api/settings", async (req, res) => {
  const rawOpeningBalance = req.body?.openingBalance;
  const openingBalance = typeof rawOpeningBalance === "number"
    ? rawOpeningBalance
    : typeof rawOpeningBalance === "string" && rawOpeningBalance.trim()
      ? Number(rawOpeningBalance)
      : NaN;
  if (!Number.isSafeInteger(openingBalance) || openingBalance < 0) {
    return res.status(400).json({ error: "시작 자산은 0원 이상의 정수로 입력해주세요." });
  }
  try {
    await db.query(
      `INSERT INTO app_settings (id, opening_balance) VALUES (1, ?)
       ON DUPLICATE KEY UPDATE opening_balance = VALUES(opening_balance)`,
      [openingBalance]
    );
    res.json({ configured: true, openingBalance });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "자산 설정을 저장하지 못했습니다." });
  }
});

app.get("/api/transactions", async (req, res) => {
  try {
    const { type, q } = req.query;
    let sql = `SELECT t.*, se.id AS shared_expense_id,
                      b.block_hash AS canonical_block_hash
               FROM transactions t
               LEFT JOIN shared_expenses se ON se.original_transaction_id = t.id
               LEFT JOIN blocks b ON b.id = t.block_id
               WHERE 1=1`;
    const params = [];
    if (type && ["income", "expense", "split"].includes(type)) {
      sql += " AND t.type = ?";
      params.push(type);
    }
    if (req.query.unshared === "1") {
      sql += " AND se.id IS NULL AND t.status = 'confirmed'";
    }
    if (q) {
      sql += " AND (t.title LIKE ? OR t.category LIKE ? OR t.memo LIKE ?)";
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    sql += " ORDER BY t.id DESC";
    const [rows] = await db.query(sql, params);
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "거래 내역을 불러오지 못했습니다." });
  }
});

app.get("/api/blocks", async (_req, res) => {
  try {
    res.json(await getBlocks());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "블록 목록을 불러오지 못했습니다." });
  }
});

app.post("/api/blocks/:blockId/anchor", async (req, res) => {
  const blockId = Number(req.params.blockId);
  const transactionHash = req.body?.transactionHash;
  const walletAddress = req.body?.walletAddress;
  const anchorIndex = req.body?.anchorIndex;
  if (!Number.isSafeInteger(blockId) || blockId <= 0 ||
      typeof transactionHash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(transactionHash) ||
      typeof walletAddress !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(walletAddress) ||
      typeof anchorIndex !== "string" || !/^[1-9]\d{0,19}$/.test(anchorIndex)) {
    return res.status(400).json({ error: "온체인 앵커 기록 정보를 확인해주세요." });
  }
  try {
    const [rows] = await db.query(
      "SELECT anchor_tx_hash FROM blocks WHERE id = ?",
      [blockId]
    );
    if (!rows.length) return res.status(404).json({ error: "블록을 찾을 수 없습니다." });
    if (rows[0].anchor_tx_hash) {
      if (rows[0].anchor_tx_hash.toLowerCase() === transactionHash.toLowerCase()) {
        return res.json({ saved: true, blockId });
      }
      return res.status(409).json({ error: "이미 다른 온체인 트랜잭션에 연결된 블록입니다." });
    }
    const [result] = await db.query(
      `UPDATE blocks
       SET anchor_tx_hash = ?, anchor_wallet = ?, anchor_index = ?
       WHERE id = ? AND anchor_tx_hash IS NULL`,
      [transactionHash, walletAddress, anchorIndex, blockId]
    );
    if (result.affectedRows !== 1) {
      return res.status(409).json({ error: "블록 앵커 기록이 동시에 변경되었습니다. 새로고침해주세요." });
    }
    res.json({ saved: true, blockId });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "온체인 앵커 정보를 저장하지 못했습니다." });
  }
});

app.get("/api/pending-transactions", async (_req, res) => {
  try {
    res.json(await getPendingTransactions());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "대기 거래를 불러오지 못했습니다." });
  }
});

app.post("/api/mine", async (_req, res) => {
  try {
    res.status(201).json(await minePendingTransactions());
  } catch (e) {
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: "대기 거래를 블록에 기록하지 못했습니다." });
  }
});

app.get("/api/shared-expenses", async (_req, res) => {
  try {
    res.json(await getSharedExpenses());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "공동 지출 내역을 불러오지 못했습니다." });
  }
});

app.post("/api/shared-expenses", async (req, res) => {
  const originalTransactionId = Number(req.body?.originalTransactionId);
  const participants = req.body?.participants;
  if (!Number.isSafeInteger(originalTransactionId) || originalTransactionId <= 0 ||
      !Array.isArray(participants) || participants.length < 1 || participants.length > 5) {
    return res.status(400).json({ error: "원본 지출과 참여자 1~5명을 선택해주세요." });
  }

  const normalizedParticipants = [];
  const participantNames = new Set();
  for (const participant of participants) {
    const name = typeof participant?.name === "string" ? participant.name.trim() : "";
    const shareAmount = Number(participant?.shareAmount);
    const normalizedName = name.toLocaleLowerCase("ko-KR");
    if (!name || name.length > 30 ||
        !Number.isSafeInteger(shareAmount) || shareAmount <= 0 ||
        participantNames.has(normalizedName)) {
      return res.status(400).json({ error: "참여자 이름과 분담 금액을 확인해주세요. 이름은 중복될 수 없습니다." });
    }
    participantNames.add(normalizedName);
    normalizedParticipants.push({ name, shareAmount });
  }

  try {
    const created = await createSharedExpense({
      originalTransactionId,
      participants: normalizedParticipants
    });
    res.status(201).json(created);
  } catch (e) {
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    if (e.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "이미 공동 지출로 등록된 거래입니다." });
    }
    console.error(e);
    res.status(500).json({ error: "공동 지출 등록에 실패했습니다." });
  }
});

app.post("/api/shared-expenses/participants/:participantId/settlements", async (req, res) => {
  const participantId = Number(req.params.participantId);
  const amount = Number(req.body?.amount);
  if (!Number.isSafeInteger(participantId) || participantId <= 0 ||
      !Number.isSafeInteger(amount) || amount <= 0) {
    return res.status(400).json({ error: "정산 참여자와 금액을 확인해주세요." });
  }
  try {
    const settlement = await createSettlement({ participantId, amount });
    res.status(201).json(settlement);
  } catch (e) {
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: "정산 기록에 실패했습니다." });
  }
});

app.get("/api/summary", async (_req, res) => {
  try {
    const [[financialRows], [chainRows], [settings]] = await Promise.all([
      db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN type='income' THEN amount ELSE 0 END),0) income,
        COALESCE(SUM(CASE WHEN type='expense' THEN amount ELSE 0 END),0) expense
      FROM transactions WHERE status = 'confirmed'
      `),
      db.query(`
      SELECT COALESCE(SUM(mining_reward - COALESCE(gas_fee, 0)),0) coinBalance,
             COUNT(*) total
      FROM blocks
      `),
      db.query("SELECT opening_balance FROM app_settings WHERE id = 1")
    ]);
    const openingBalance = settings.length ? Number(settings[0].opening_balance) : 0;
    res.json({ ...financialRows[0], ...chainRows[0], openingBalance });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "요약 정보를 불러오지 못했습니다." });
  }
});

app.post("/api/transactions", async (req, res) => {
  const { title, category, type, amount, memo } = req.body || {};
  const numericAmount = Number(amount);
  if (!title?.trim() || title.length > 120 ||
      !category?.trim() || category.length > 60 ||
      !["income", "expense"].includes(type) ||
      !Number.isSafeInteger(numericAmount) || numericAmount <= 0 ||
      (memo && memo.length > 500)) {
    return res.status(400).json({ error: "입력값을 확인해주세요. 금액은 1원 이상의 정수여야 합니다." });
  }
  try {
    const created = await createTransaction({
      title: title.trim(), category: category.trim(), type,
      amount: numericAmount, memo: memo?.trim() || ""
    });
    res.status(201).json(created);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "거래 저장에 실패했습니다." });
  }
});

app.get("/api/verify", async (_req, res) => {
  try { res.json(await verifyChain()); }
  catch { res.status(500).json({ error: "검증 중 오류가 발생했습니다." }); }
});

const port = Number(process.env.PORT || 4000);
async function start() {
  try {
    await db.query("SELECT 1");
    await ensureMiningColumns();
    await ensureBlockSchema();
    await ensureSharedExpenseSchema();
    await db.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
        opening_balance BIGINT UNSIGNED NOT NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
          ON UPDATE CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB
    `);
    app.listen(port, () => console.log(`BlockLedger API: http://localhost:${port}`));
  } catch (e) {
    console.error("MySQL 연결 실패. .env와 database/schema.sql을 확인하세요.", e.message);
    process.exit(1);
  }
}
start();
