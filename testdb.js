import pg from "pg";
import dotenv from "dotenv";
import { databaseConfig } from "./src/services/db-config.js";

dotenv.config();

const { Pool } = pg;

const pool = new Pool({
  ...databaseConfig(),
});

try {
  const result = await pool.query("SELECT NOW()");
  console.log("Connection successful! Current time from DB:", result.rows[0]);
} catch (err) {
  console.error("Database connection query failed");
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log("Database connection pool closed.");
}