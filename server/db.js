const mysql = require("mysql2/promise");
const path = require("path");

require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "blockledger",
  waitForConnections: true,
  connectionLimit: 10,
  allowPublicKeyRetrieval: true,
  timezone: "Z",
  decimalNumbers: true
});

module.exports = pool;
