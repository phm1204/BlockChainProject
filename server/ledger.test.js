const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");
const {
  BLOCK_GAS_FEE, BLOCK_REWARD, MINING_DIFFICULTY,
  allocationMemo, gasFeeForBalance, hashBlock, hashBatchBlock,
  mineBatchBlock, mineBlock
} = require("./ledger");

test("legacy blocks keep their original hash format", () => {
  const block = {
    id: 1,
    title: "Rent",
    category: "Housing",
    type: "expense",
    amount: 650,
    memo: "",
    created_at: new Date("2024-01-01T00:00:00.000Z"),
    previous_hash: "0".repeat(64),
    nonce: 0,
    difficulty: null,
    mining_reward: 0
  };
  const payload = [
    block.id, block.title, block.category, block.type,
    block.amount, block.memo, block.created_at.toISOString(), block.previous_hash
  ].join("|");
  const expected = crypto.createHash("sha256").update(payload, "utf8").digest("hex");

  assert.equal(hashBlock(block), expected);
});

test("previous proof-of-work blocks keep their hash when no gas fee was recorded", () => {
  const block = {
    id: 2,
    title: "Pay",
    category: "Income",
    type: "income",
    amount: 10000,
    memo: "",
    created_at: new Date("2024-01-02T00:00:00.000Z"),
    previous_hash: "a".repeat(64),
    nonce: 42,
    difficulty: MINING_DIFFICULTY,
    mining_reward: BLOCK_REWARD,
    gas_fee: null
  };
  const payload = [
    block.id, block.title, block.category, block.type, block.amount,
    block.memo, block.created_at.toISOString(), block.previous_hash,
    block.nonce, block.mining_reward, block.difficulty
  ].join("|");
  const expected = crypto.createHash("sha256").update(payload, "utf8").digest("hex");

  assert.equal(hashBlock(block), expected);
});

test("gas fee is waived below one BLC and charged when the balance can cover it", () => {
  assert.equal(gasFeeForBalance(0), 0);
  assert.equal(gasFeeForBalance(BLOCK_GAS_FEE - 1), 0);
  assert.equal(gasFeeForBalance(BLOCK_GAS_FEE), BLOCK_GAS_FEE);
});

test("legacy mined blocks satisfy proof of work and commit their reward and fee", () => {
  const block = {
    id: 7,
    title: "Lunch",
    category: "Food",
    type: "expense",
    amount: 1200,
    memo: "",
    created_at: new Date("2024-01-01T00:00:00.000Z"),
    previous_hash: "a".repeat(64),
    difficulty: MINING_DIFFICULTY,
    mining_reward: BLOCK_REWARD,
    gas_fee: 1,
    nonce: 0
  };
  const mined = mineBlock(block);
  const completedBlock = { ...block, ...mined };

  assert.ok(Number.isSafeInteger(mined.nonce));
  assert.ok(mined.blockHash.startsWith("0".repeat(MINING_DIFFICULTY)));
  assert.equal(completedBlock.mining_reward, BLOCK_REWARD);
  assert.equal(completedBlock.gas_fee, BLOCK_GAS_FEE);
  assert.equal(hashBlock(completedBlock), mined.blockHash);
  assert.notEqual(hashBlock({ ...completedBlock, mining_reward: BLOCK_REWARD + 1 }), mined.blockHash);
  assert.notEqual(hashBlock({ ...completedBlock, gas_fee: 0 }), mined.blockHash);
});

test("batch mining commits multiple transactions into one rewarded block", () => {
  const block = {
    id: 12,
    format_version: 2,
    created_at: new Date("2024-01-05T00:00:00.000Z"),
    previous_hash: "c".repeat(64),
    nonce: 0,
    difficulty: MINING_DIFFICULTY,
    mining_reward: BLOCK_REWARD,
    gas_fee: 2
  };
  const transactions = [
    {
      id: 9, title: "Lunch", category: "Food", type: "expense", amount: 2400,
      memo: "", created_at: new Date("2024-01-04T12:00:00.000Z"),
      related_transaction_id: null, related_participant_id: null, gas_fee: 1
    },
    {
      id: 10, title: "Refund", category: "Settlement", type: "income", amount: 1200,
      memo: "Alex", created_at: new Date("2024-01-04T12:01:00.000Z"),
      related_transaction_id: 4, related_participant_id: 2, gas_fee: 1
    }
  ];
  const mined = mineBatchBlock(block, transactions);
  const completedBlock = { ...block, ...mined };

  assert.ok(mined.blockHash.startsWith("0".repeat(MINING_DIFFICULTY)));
  assert.equal(completedBlock.mining_reward, 10);
  assert.equal(hashBatchBlock(completedBlock, transactions), mined.blockHash);
  assert.notEqual(hashBatchBlock(completedBlock, transactions.slice(0, 1)), mined.blockHash);
  assert.notEqual(
    hashBatchBlock(completedBlock, [{ ...transactions[0], amount: 2500 }, transactions[1]]),
    mined.blockHash
  );
});

test("linked transaction references are committed into the block hash", () => {
  const block = {
    id: 8,
    title: "Meal settlement",
    category: "Settlement",
    type: "income",
    amount: 2000,
    memo: "Alex · original #4",
    created_at: new Date("2024-01-03T00:00:00.000Z"),
    previous_hash: "b".repeat(64),
    nonce: 0,
    difficulty: MINING_DIFFICULTY,
    mining_reward: BLOCK_REWARD,
    gas_fee: 1,
    related_transaction_id: 4,
    related_participant_id: 2
  };

  assert.notEqual(hashBlock(block), hashBlock({ ...block, related_transaction_id: 5 }));
  assert.notEqual(hashBlock(block), hashBlock({ ...block, related_participant_id: 3 }));
});

test("split allocation commitment changes when participant shares change", () => {
  const participants = [
    { id: 1, name: "Alex", share_amount: 2000 },
    { id: 2, name: "Jamie", share_amount: 3000 }
  ];

  assert.equal(allocationMemo(7, participants), allocationMemo(7, participants));
  assert.notEqual(
    allocationMemo(7, participants),
    allocationMemo(7, [{ ...participants[0], share_amount: 2500 }, participants[1]])
  );
  assert.notEqual(
    allocationMemo(7, participants),
    allocationMemo(8, participants)
  );
});
