const fs = require("node:fs");
const path = require("node:path");
const solc = require("solc");

const root = path.resolve(__dirname, "..");
const sourcePath = path.join(root, "contracts", "BlockLedgerAnchor.sol");
const artifactPath = path.join(root, "src", "blockchain", "BlockLedgerAnchor.json");
const source = fs.readFileSync(sourcePath, "utf8");
const input = {
  language: "Solidity",
  sources: {
    "BlockLedgerAnchor.sol": { content: source }
  },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    outputSelection: {
      "*": {
        "*": ["abi", "evm.bytecode.object"]
      }
    }
  }
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors || []).filter(error => error.severity === "error");
if (errors.length) {
  throw new Error(errors.map(error => error.formattedMessage).join("\n"));
}

const contract = output.contracts["BlockLedgerAnchor.sol"].BlockLedgerAnchor;
fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
fs.writeFileSync(
  artifactPath,
  `${JSON.stringify({
    contractName: "BlockLedgerAnchor",
    compilerVersion: solc.version(),
    abi: contract.abi,
    bytecode: `0x${contract.evm.bytecode.object}`
  }, null, 2)}\n`
);
console.log(`Compiled BlockLedgerAnchor with ${solc.version()}`);
