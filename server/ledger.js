const crypto = require("crypto");
const db = require("./db");

const GENESIS = "0".repeat(64);
const MINING_DIFFICULTY = 3;
const BLOCK_REWARD = 10;
const BLOCK_GAS_FEE = 1;
const LEGACY_BLOCK_VERSION = 1;
const BATCH_BLOCK_VERSION = 2;

function hashBlock(block) {
  const fields = [
    block.id, block.title, block.category, block.type,
    Number(block.amount), block.memo || "",
    new Date(block.created_at).toISOString(),
    block.previous_hash
  ];
  if (block.difficulty !== null && block.difficulty !== undefined) {
    fields.push(Number(block.nonce), Number(block.mining_reward), Number(block.difficulty));
    if (block.gas_fee !== null && block.gas_fee !== undefined) {
      fields.push(Number(block.gas_fee));
    }
  }
  if (block.related_transaction_id !== null && block.related_transaction_id !== undefined) {
    fields.push(
      Number(block.related_transaction_id),
      block.related_participant_id === null || block.related_participant_id === undefined
        ? ""
        : Number(block.related_participant_id)
    );
  }
  const payload = fields.join("|");
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function mineBlock(block) {
  const prefix = "0".repeat(MINING_DIFFICULTY);
  for (let nonce = 0; Number.isSafeInteger(nonce); nonce += 1) {
    const candidate = {
      ...block,
      nonce,
      difficulty: MINING_DIFFICULTY,
      mining_reward: BLOCK_REWARD
    };
    const blockHash = hashBlock(candidate);
    if (blockHash.startsWith(prefix)) {
      return { nonce, blockHash };
    }
  }
  throw new Error("Proof-of-work nonce exceeded the safe integer range.");
}

function hashBatchBlock(block, transactions) {
  const transactionPayload = transactions.map(transaction => [
    Number(transaction.id),
    transaction.title,
    transaction.category,
    transaction.type,
    Number(transaction.amount),
    transaction.memo || "",
    new Date(transaction.created_at).toISOString(),
    transaction.related_transaction_id === null || transaction.related_transaction_id === undefined
      ? null
      : Number(transaction.related_transaction_id),
    transaction.related_participant_id === null || transaction.related_participant_id === undefined
      ? null
      : Number(transaction.related_participant_id),
    Number(transaction.gas_fee || 0)
  ]);
  const payload = JSON.stringify([
    "blockledger-batch-v1",
    Number(block.id),
    new Date(block.created_at).toISOString(),
    block.previous_hash,
    transactionPayload,
    Number(block.nonce),
    Number(block.mining_reward),
    Number(block.difficulty),
    Number(block.gas_fee || 0)
  ]);
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function mineBatchBlock(block, transactions) {
  const prefix = "0".repeat(MINING_DIFFICULTY);
  for (let nonce = 0; Number.isSafeInteger(nonce); nonce += 1) {
    const candidate = {
      ...block,
      nonce,
      difficulty: MINING_DIFFICULTY,
      mining_reward: BLOCK_REWARD
    };
    const blockHash = hashBatchBlock(candidate, transactions);
    if (blockHash.startsWith(prefix)) return { nonce, blockHash };
  }
  throw new Error("Proof-of-work nonce exceeded the safe integer range.");
}

function gasFeeForBalance(coinBalance) {
  return Number(coinBalance) >= BLOCK_GAS_FEE ? BLOCK_GAS_FEE : 0;
}

function allocationMemo(groupId, participants) {
  const payload = JSON.stringify(participants.map(participant => [
    Number(participant.id),
    participant.name,
    Number(participant.share_amount)
  ]));
  const allocationHash = crypto.createHash("sha256").update(payload, "utf8").digest("hex");
  return `분할 등록 #${groupId} · ${allocationHash}`;
}

function operationError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function insertPendingTransaction(conn, input) {
  const [result] = await conn.query(
    `INSERT INTO transactions
     (title, category, type, amount, memo, previous_hash, block_hash, nonce, difficulty,
      mining_reward, gas_fee, related_transaction_id, related_participant_id, status, block_id)
     VALUES (?, ?, ?, ?, ?, '', '', 0, NULL, 0, NULL, ?, ?, 'pending', NULL)`,
    [
      input.title, input.category, input.type, input.amount, input.memo || null,
      input.related_transaction_id ?? null, input.related_participant_id ?? null
    ]
  );
  const [rows] = await conn.query("SELECT * FROM transactions WHERE id = ?", [result.insertId]);
  return rows[0];
}

async function createTransaction(input) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const created = await insertPendingTransaction(conn, input);
    await conn.commit();
    return created;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function createSharedExpense(input) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [originalRows] = await conn.query(
      `SELECT t.* FROM transactions t
       WHERE t.id = ? FOR UPDATE`,
      [input.originalTransactionId]
    );
    const original = originalRows[0];
    if (!original) throw operationError(404, "원본 지출 거래를 찾을 수 없습니다.");
    if (original.type !== "expense") {
      throw operationError(400, "공동 지출은 지출 거래에만 연결할 수 있습니다.");
    }
    if (original.status !== "confirmed") {
      throw operationError(409, "블록에 확정된 지출만 공동 지출로 등록할 수 있습니다.");
    }

    const [existingGroups] = await conn.query(
      "SELECT id FROM shared_expenses WHERE original_transaction_id = ?",
      [input.originalTransactionId]
    );
    if (existingGroups.length) {
      throw operationError(409, "이미 공동 지출로 등록된 거래입니다.");
    }

    const shareTotal = input.participants.reduce(
      (total, participant) => total + participant.shareAmount,
      0
    );
    if (!Number.isSafeInteger(shareTotal) || shareTotal > Number(original.amount)) {
      throw operationError(400, "정산 대상 금액의 합은 원본 지출 금액을 넘을 수 없습니다.");
    }

    const [groupResult] = await conn.query(
      "INSERT INTO shared_expenses (original_transaction_id) VALUES (?)",
      [input.originalTransactionId]
    );
    for (const participant of input.participants) {
      await conn.query(
        "INSERT INTO shared_expense_participants (shared_expense_id, name, share_amount) VALUES (?, ?, ?)",
        [groupResult.insertId, participant.name, participant.shareAmount]
      );
    }

    const [participants] = await conn.query(
      `SELECT id, name, share_amount FROM shared_expense_participants
       WHERE shared_expense_id = ? ORDER BY id`,
      [groupResult.insertId]
    );
    const splitTransaction = await insertPendingTransaction(conn, {
      title: `공동 지출 분할 · ${original.title}`.slice(0, 120),
      category: "공동 지출",
      type: "split",
      amount: 0,
      memo: allocationMemo(groupResult.insertId, participants),
      related_transaction_id: original.id
    });
    await conn.query(
      "UPDATE shared_expenses SET split_transaction_id = ? WHERE id = ?",
      [splitTransaction.id, groupResult.insertId]
    );

    await conn.commit();
    return { sharedExpenseId: groupResult.insertId, splitTransaction };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function createSettlement(input) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT p.id, p.name, p.share_amount, se.original_transaction_id,
              original.title AS original_title
       FROM shared_expense_participants p
       JOIN shared_expenses se ON se.id = p.shared_expense_id
       JOIN transactions original ON original.id = se.original_transaction_id
       WHERE p.id = ? FOR UPDATE`,
      [input.participantId]
    );
    const participant = rows[0];
    if (!participant) throw operationError(404, "정산 참여자를 찾을 수 없습니다.");

    const [paidRows] = await conn.query(
      `SELECT COALESCE(SUM(amount), 0) AS paid_amount
       FROM transactions
       WHERE related_participant_id = ? AND related_transaction_id = ?`,
      [participant.id, participant.original_transaction_id]
    );
    const remaining = Number(participant.share_amount) - Number(paidRows[0].paid_amount);
    if (input.amount > remaining) {
      throw operationError(400, `정산 가능 금액은 ${remaining}원 이하입니다.`);
    }

    const settlement = await insertPendingTransaction(conn, {
      title: `정산: ${participant.original_title}`.slice(0, 120),
      category: "정산",
      type: "income",
      amount: input.amount,
      memo: `${participant.name} · 원거래 #${participant.original_transaction_id}`,
      related_transaction_id: participant.original_transaction_id,
      related_participant_id: participant.id
    });
    await conn.commit();
    return settlement;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function minePendingTransactions() {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [pendingRows] = await conn.query(
      "SELECT * FROM transactions WHERE status = 'pending' ORDER BY id ASC FOR UPDATE"
    );
    if (!pendingRows.length) {
      throw operationError(409, "블록에 포함할 대기 거래가 없습니다.");
    }

    const [lastBlocks] = await conn.query(
      "SELECT block_hash FROM blocks ORDER BY id DESC LIMIT 1 FOR UPDATE"
    );
    const previousHash = lastBlocks.length ? lastBlocks[0].block_hash : GENESIS;
    const [balanceRows] = await conn.query(
      "SELECT COALESCE(SUM(mining_reward - COALESCE(gas_fee, 0)), 0) AS balance FROM blocks"
    );
    let availableBalance = Number(balanceRows[0].balance);
    const transactions = pendingRows.map(transaction => {
      const gasFee = gasFeeForBalance(availableBalance);
      availableBalance -= gasFee;
      return { ...transaction, gas_fee: gasFee };
    });
    const totalGasFee = transactions.reduce(
      (total, transaction) => total + Number(transaction.gas_fee),
      0
    );
    const [insertResult] = await conn.query(
      `INSERT INTO blocks
       (format_version, previous_hash, block_hash, nonce, difficulty, mining_reward, gas_fee)
       VALUES (?, ?, '', 0, ?, ?, ?)`,
      [BATCH_BLOCK_VERSION, previousHash, MINING_DIFFICULTY, BLOCK_REWARD, totalGasFee]
    );
    const [blockRows] = await conn.query(
      "SELECT * FROM blocks WHERE id = ?",
      [insertResult.insertId]
    );
    const block = blockRows[0];

    for (let position = 0; position < transactions.length; position += 1) {
      const transaction = transactions[position];
      await conn.query(
        `UPDATE transactions
         SET gas_fee = ?, status = 'confirmed', block_id = ?
         WHERE id = ? AND status = 'pending'`,
        [transaction.gas_fee, block.id, transaction.id]
      );
      await conn.query(
        "INSERT INTO block_transactions (block_id, transaction_id, position) VALUES (?, ?, ?)",
        [block.id, transaction.id, position]
      );
      transaction.status = "confirmed";
      transaction.block_id = block.id;
    }

    const mined = mineBatchBlock(block, transactions);
    await conn.query(
      `UPDATE blocks
       SET nonce = ?, difficulty = ?, mining_reward = ?, block_hash = ?
       WHERE id = ?`,
      [mined.nonce, MINING_DIFFICULTY, BLOCK_REWARD, mined.blockHash, block.id]
    );
    await conn.commit();
    return {
      ...block,
      nonce: mined.nonce,
      difficulty: MINING_DIFFICULTY,
      mining_reward: BLOCK_REWARD,
      gas_fee: totalGasFee,
      block_hash: mined.blockHash,
      transaction_count: transactions.length,
      transactions
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function getPendingTransactions() {
  const [rows] = await db.query(
    "SELECT * FROM transactions WHERE status = 'pending' ORDER BY id ASC"
  );
  return rows;
}

async function getBlocks() {
  const [rows] = await db.query(
    `SELECT b.id, b.format_version, b.legacy_transaction_id, b.created_at,
            b.previous_hash, b.block_hash, b.nonce, b.difficulty,
            b.mining_reward, b.gas_fee, b.anchor_tx_hash, b.anchor_wallet,
            b.anchor_index, bt.position,
            t.id AS transaction_id, t.title, t.category, t.type, t.amount, t.memo,
            t.created_at AS transaction_created_at, t.related_transaction_id,
            t.related_participant_id, t.gas_fee AS transaction_gas_fee, t.status
     FROM blocks b
     LEFT JOIN block_transactions bt ON bt.block_id = b.id
     LEFT JOIN transactions t ON t.id = bt.transaction_id
     ORDER BY b.id DESC, bt.position`
  );
  const blocks = new Map();
  for (const row of rows) {
    let block = blocks.get(String(row.id));
    if (!block) {
      block = {
        id: Number(row.id),
        format_version: Number(row.format_version),
        legacy_transaction_id: row.legacy_transaction_id === null
          ? null
          : Number(row.legacy_transaction_id),
        created_at: row.created_at,
        previous_hash: row.previous_hash,
        block_hash: row.block_hash,
        nonce: Number(row.nonce),
        difficulty: row.difficulty === null ? null : Number(row.difficulty),
        mining_reward: Number(row.mining_reward),
        gas_fee: row.gas_fee === null ? null : Number(row.gas_fee),
        anchor_tx_hash: row.anchor_tx_hash,
        anchor_wallet: row.anchor_wallet,
        anchor_index: row.anchor_index === null ? null : String(row.anchor_index),
        transactions: []
      };
      blocks.set(String(row.id), block);
    }
    if (row.transaction_id !== null) {
      block.transactions.push({
        id: Number(row.transaction_id),
        title: row.title,
        category: row.category,
        type: row.type,
        amount: Number(row.amount),
        memo: row.memo,
        created_at: row.transaction_created_at,
        related_transaction_id: row.related_transaction_id === null
          ? null
          : Number(row.related_transaction_id),
        related_participant_id: row.related_participant_id === null
          ? null
          : Number(row.related_participant_id),
        gas_fee: row.transaction_gas_fee === null
          ? null
          : Number(row.transaction_gas_fee),
        status: row.status
      });
    }
  }
  return Array.from(blocks.values());
}

async function getSharedExpenses() {
  const [rows] = await db.query(
    `SELECT se.id AS shared_expense_id, se.original_transaction_id, se.split_transaction_id,
            original.title AS original_title, original.amount AS original_amount,
            original.created_at AS original_created_at, original_block.id AS original_block_id,
            split_tx.status AS split_status, split_tx.block_id AS split_block_id,
            p.id AS participant_id, p.name AS participant_name, p.share_amount,
            settlement.id AS settlement_id, settlement.amount AS settlement_amount,
            settlement.created_at AS settlement_created_at,
            settlement.status AS settlement_status, settlement.block_id AS settlement_block_id,
            settlement_block.block_hash AS settlement_block_hash
     FROM shared_expenses se
     JOIN transactions original ON original.id = se.original_transaction_id
     LEFT JOIN blocks original_block ON original_block.id = original.block_id
     LEFT JOIN transactions split_tx ON split_tx.id = se.split_transaction_id
     LEFT JOIN shared_expense_participants p ON p.shared_expense_id = se.id
     LEFT JOIN transactions settlement
       ON settlement.related_participant_id = p.id
       AND settlement.related_transaction_id = se.original_transaction_id
       AND settlement.type = 'income'
     LEFT JOIN blocks settlement_block ON settlement_block.id = settlement.block_id
     ORDER BY se.id DESC, p.id, settlement.id`
  );
  const groups = new Map();
  for (const row of rows) {
    let group = groups.get(row.shared_expense_id);
    if (!group) {
      group = {
        id: Number(row.shared_expense_id),
        originalTransactionId: Number(row.original_transaction_id),
        splitTransactionId: Number(row.split_transaction_id),
        originalTitle: row.original_title,
        originalAmount: Number(row.original_amount),
        createdAt: row.original_created_at,
        originalBlockId: row.original_block_id === null
          ? null
          : Number(row.original_block_id),
        splitTransactionStatus: row.split_status,
        splitStatus: row.split_status,
        splitBlockId: row.split_block_id === null ? null : Number(row.split_block_id),
        participants: []
      };
      groups.set(row.shared_expense_id, group);
    }
    if (row.participant_id === null) continue;

    let participant = group.participants.find(
      item => item.id === Number(row.participant_id)
    );
    if (!participant) {
      participant = {
        id: Number(row.participant_id),
        name: row.participant_name,
        shareAmount: Number(row.share_amount),
        paidAmount: 0,
        pendingAmount: 0,
        remainingAmount: Number(row.share_amount),
        settlements: []
      };
      group.participants.push(participant);
    }
    if (row.settlement_id !== null) {
      participant.settlements.push({
        id: Number(row.settlement_id),
        amount: Number(row.settlement_amount),
        createdAt: row.settlement_created_at,
        status: row.settlement_status,
        blockId: row.settlement_block_id === null
          ? null
          : Number(row.settlement_block_id),
        blockHash: row.settlement_block_hash
      });
      if (row.settlement_status === "confirmed") {
        participant.paidAmount += Number(row.settlement_amount);
      } else {
        participant.pendingAmount += Number(row.settlement_amount);
      }
    }
  }
  return Array.from(groups.values()).map(group => ({
    ...group,
    participants: group.participants.map(participant => ({
      ...participant,
      dueAmount: participant.shareAmount -
        participant.paidAmount - participant.pendingAmount,
      remainingAmount: participant.shareAmount -
        participant.paidAmount - participant.pendingAmount
    }))
  }));
}

async function verifyChain() {
  const [blocks] = await db.query("SELECT * FROM blocks ORDER BY id ASC");
  const [mappedRows] = await db.query(
    `SELECT bt.block_id AS mapped_block_id, bt.position AS block_position, t.*
     FROM block_transactions bt
     JOIN transactions t ON t.id = bt.transaction_id
     ORDER BY bt.block_id, bt.position`
  );
  const [allTransactions] = await db.query("SELECT * FROM transactions ORDER BY id ASC");
  const [participantRows] = await db.query(
    `SELECT p.id, se.original_transaction_id
     FROM shared_expense_participants p
     JOIN shared_expenses se ON se.id = p.shared_expense_id`
  );
  const [groupRows] = await db.query(
    `SELECT se.id, se.original_transaction_id, se.split_transaction_id,
            p.id AS participant_id, p.name, p.share_amount
     FROM shared_expenses se
     LEFT JOIN shared_expense_participants p ON p.shared_expense_id = se.id
     ORDER BY p.id`
  );
  const participantParents = new Map(
    participantRows.map(row => [Number(row.id), Number(row.original_transaction_id)])
  );
  const splitGroups = new Map();
  for (const row of groupRows) {
    if (row.split_transaction_id === null) continue;
    const splitId = Number(row.split_transaction_id);
    if (!splitGroups.has(splitId)) {
      splitGroups.set(splitId, {
        id: Number(row.id),
        originalTransactionId: Number(row.original_transaction_id),
        participants: []
      });
    }
    if (row.participant_id !== null) {
      splitGroups.get(splitId).participants.push({
        id: Number(row.participant_id),
        name: row.name,
        share_amount: Number(row.share_amount)
      });
    }
  }
  const transactionsByBlock = new Map();
  const mappedBlockByTransaction = new Map();
  for (const row of mappedRows) {
    const blockId = Number(row.mapped_block_id);
    const transactionId = Number(row.id);
    if (!transactionsByBlock.has(blockId)) transactionsByBlock.set(blockId, []);
    transactionsByBlock.get(blockId).push(row);
    mappedBlockByTransaction.set(transactionId, blockId);
  }
  let expectedPrevious = GENESIS;
  const seenTransactions = new Map();
  let coinBalance = 0;
  for (const block of blocks) {
    if (block.previous_hash !== expectedPrevious) {
      return { valid: false, checked: blocks.length, failedId: block.id, reason: "PREVIOUS_HASH_MISMATCH" };
    }
    const blockId = Number(block.id);
    const transactions = transactionsByBlock.get(blockId) || [];
    if (!transactions.length) {
      return { valid: false, checked: blocks.length, failedId: block.id, reason: "BLOCK_TRANSACTIONS_MISSING" };
    }

    for (let position = 0; position < transactions.length; position += 1) {
      const transaction = transactions[position];
      if (Number(transaction.block_position) !== position ||
          transaction.status !== "confirmed" ||
          Number(transaction.block_id) !== blockId) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "BLOCK_TRANSACTION_LINK_INVALID" };
      }
      const relatedId = transaction.related_transaction_id === null
        ? null
        : Number(transaction.related_transaction_id);
      const relatedParticipantId = transaction.related_participant_id === null
        ? null
        : Number(transaction.related_participant_id);
      if ((transaction.type === "split" || relatedParticipantId !== null) && relatedId === null) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "RELATED_TRANSACTION_INVALID" };
      }
      const relatedTransaction = relatedId === null ? null : seenTransactions.get(relatedId);
      if (relatedId !== null && (
        !relatedTransaction ||
        ((transaction.type === "split" || relatedParticipantId !== null) &&
          relatedTransaction.type !== "expense") ||
        (relatedParticipantId !== null &&
          (transaction.type !== "income" ||
            participantParents.get(relatedParticipantId) !== relatedId)) ||
        (transaction.type === "split" && relatedParticipantId !== null)
      )) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "RELATED_TRANSACTION_INVALID" };
      }
      if (transaction.type === "split") {
        const group = splitGroups.get(Number(transaction.id));
        if (!group ||
            group.originalTransactionId !== relatedId ||
            transaction.memo !== allocationMemo(group.id, group.participants)) {
          return { valid: false, checked: blocks.length, failedId: block.id, reason: "SPLIT_ALLOCATION_INVALID" };
        }
      }
    }

    const formatVersion = Number(block.format_version);
    if (formatVersion === LEGACY_BLOCK_VERSION) {
      const transaction = transactions[0];
      if (transactions.length !== 1 ||
          Number(block.legacy_transaction_id) !== Number(transaction.id) ||
          block.block_hash !== transaction.block_hash ||
          block.previous_hash !== transaction.previous_hash ||
          Number(block.nonce) !== Number(transaction.nonce) ||
          (block.difficulty === null ? transaction.difficulty !== null :
            Number(block.difficulty) !== Number(transaction.difficulty)) ||
          Number(block.mining_reward) !== Number(transaction.mining_reward) ||
          (block.gas_fee === null ? transaction.gas_fee !== null :
            Number(block.gas_fee) !== Number(transaction.gas_fee)) ||
          block.block_hash !== hashBlock(transaction)) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "BLOCK_HASH_MISMATCH" };
      }
      if (transaction.difficulty !== null) {
        const difficulty = Number(transaction.difficulty);
        if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 64 ||
            !block.block_hash.startsWith("0".repeat(difficulty))) {
          return { valid: false, checked: blocks.length, failedId: block.id, reason: "PROOF_OF_WORK_INVALID" };
        }
        if (transaction.gas_fee !== null) {
          const gasFee = Number(transaction.gas_fee);
          if (!Number.isSafeInteger(gasFee) || gasFee < 0 ||
              gasFee !== gasFeeForBalance(coinBalance)) {
            return { valid: false, checked: blocks.length, failedId: block.id, reason: "TOKEN_ECONOMICS_INVALID" };
          }
        }
        coinBalance += Number(block.mining_reward) - Number(block.gas_fee || 0);
      }
    } else if (formatVersion === BATCH_BLOCK_VERSION) {
      const expectedHash = hashBatchBlock(block, transactions);
      if (block.block_hash !== expectedHash) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "BLOCK_HASH_MISMATCH" };
      }
      const difficulty = Number(block.difficulty);
      if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 64 ||
          !block.block_hash.startsWith("0".repeat(difficulty))) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "PROOF_OF_WORK_INVALID" };
      }
      if (Number(block.mining_reward) !== BLOCK_REWARD) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "BLOCK_REWARD_INVALID" };
      }
      let totalGasFee = 0;
      for (const transaction of transactions) {
        const gasFee = Number(transaction.gas_fee);
        if (!Number.isSafeInteger(gasFee) ||
            gasFee !== gasFeeForBalance(coinBalance)) {
          return { valid: false, checked: blocks.length, failedId: block.id, reason: "TOKEN_ECONOMICS_INVALID" };
        }
        totalGasFee += gasFee;
        coinBalance -= gasFee;
      }
      if (!Number.isSafeInteger(totalGasFee) ||
          totalGasFee !== Number(block.gas_fee)) {
        return { valid: false, checked: blocks.length, failedId: block.id, reason: "TOKEN_ECONOMICS_INVALID" };
      }
      coinBalance += Number(block.mining_reward);
    } else {
      return { valid: false, checked: blocks.length, failedId: block.id, reason: "BLOCK_VERSION_INVALID" };
    }

    expectedPrevious = block.block_hash;
    for (const transaction of transactions) {
      seenTransactions.set(Number(transaction.id), transaction);
    }
  }

  for (const transaction of allTransactions) {
    const mappedBlockId = mappedBlockByTransaction.get(Number(transaction.id));
    if ((transaction.status === "pending" &&
         (transaction.block_id !== null || mappedBlockId !== undefined)) ||
        (transaction.status === "confirmed" &&
         (mappedBlockId === undefined || mappedBlockId !== Number(transaction.block_id)))) {
      return { valid: false, checked: blocks.length, failedId: transaction.block_id, reason: "TRANSACTION_CONFIRMATION_INVALID" };
    }
  }
  return { valid: true, checked: blocks.length, failedId: null, reason: null };
}

module.exports = {
  createTransaction, createSharedExpense, createSettlement, getSharedExpenses,
  minePendingTransactions, getBlocks, getPendingTransactions,
  verifyChain, hashBlock, mineBlock, hashBatchBlock, mineBatchBlock, allocationMemo,
  gasFeeForBalance, GENESIS, BLOCK_REWARD, BLOCK_GAS_FEE, MINING_DIFFICULTY
};
