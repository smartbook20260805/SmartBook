import fs from "node:fs";

const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
const databaseId = String(process.env.CLOUDFLARE_D1_DATABASE_ID || "").trim();
if (!/^[a-f0-9]{32}$/i.test(accountId)) {
  throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character Cloudflare account ID.");
}
if (!/^[a-f0-9-]{36}$/i.test(databaseId)) {
  throw new Error("CLOUDFLARE_D1_DATABASE_ID must be a D1 database UUID.");
}

const config = JSON.parse(fs.readFileSync("wrangler.jsonc", "utf8"));
const database = (config.d1_databases || []).find((item) => item.binding === "DB");
if (!database) throw new Error("The D1 binding named DB is missing.");
config.account_id = accountId;
database.database_id = databaseId;
fs.writeFileSync("wrangler.deploy.jsonc", JSON.stringify(config, null, 2) + "\n");
console.log("Cloudflare deployment config prepared.");
