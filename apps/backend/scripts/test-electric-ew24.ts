/// <reference types="node" />
import "dotenv/config";
import {
  ELECTRIC_EW24_API_TOKEN,
  ELECTRIC_EW24_API_URL,
  fetchElectricEw24Data,
  resolveElectricEw24Token
} from "../src/services/electric-ew24.service";

async function run() {
  const cliToken = process.argv[2]?.trim() || "";
  const activeToken = resolveElectricEw24Token(cliToken);

  console.log("=== Test Koneksi API electric_ew24 (Bearer) ===");
  console.log("URL          :", ELECTRIC_EW24_API_URL);
  console.log(
    "Token source :",
    cliToken
      ? "CLI argument"
      : ELECTRIC_EW24_API_TOKEN
      ? "const ELECTRIC_EW24_API_TOKEN"
      : activeToken
      ? "WEBDEV_API_TOKEN_PAIRS / env"
      : "BELUM DIISI (kosong)"
  );

  if (!activeToken) {
    console.log("\n[Info] Token masih kosong. Menguji koneksi dasar ke endpoint tanpa token...");
    const res = await fetchElectricEw24Data({ token: "" });
    console.log("HTTP Status  :", res.httpStatus);
    console.log("Response     :", JSON.stringify(res.data));
    console.log("\nLangkah selanjutnya:");
    console.log("  1. Isi token electric_ew24 di WEBDEV_API_TOKEN_PAIRS (apps/backend/src/config/webdev-tokens.config.ts)");
    console.log("     atau di const ELECTRIC_EW24_API_TOKEN (apps/backend/src/services/electric-ew24.service.ts)");
    console.log("  2. Atau jalankan langsung: npx tsx scripts/test-electric-ew24.ts <TOKEN_ANDA>");
    process.exit(res.ok ? 0 : 1);
  }

  console.log("\nMengirim request dengan header Authorization: Bearer <token>...");
  const res = await fetchElectricEw24Data({ token: activeToken });
  console.log("HTTP Status  :", res.httpStatus);

  if (res.ok) {
    console.log("Status       : BERHASIL MENERIMA DATA");
    console.log("Auth Mode    :", res.authMode);
    console.log("Data Preview :", JSON.stringify(res.data, null, 2));
    process.exit(0);
  }

  console.error("Result       :", res.error || "Gagal");
  if (res.data !== null) {
    console.error("Body         :", typeof res.data === "string" ? res.data : JSON.stringify(res.data));
  }
  process.exit(1);
}

run().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});
