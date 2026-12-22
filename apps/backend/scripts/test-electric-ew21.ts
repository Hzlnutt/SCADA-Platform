/// <reference types="node" />
import "dotenv/config";
import {
  buildWebdevRequest,
  isWebdevUnauthorizedResponse,
  resolveWebdevAuth
} from "../src/config/webdev-tokens.config";

const ENDPOINT = "electric_ew21";
const TIMEOUT_MS = 5000;

async function run() {
  const cliToken = process.argv[2]?.trim() || "";
  const { token: activeToken, pair } = resolveWebdevAuth(ENDPOINT, cliToken || undefined);
  const req = buildWebdevRequest(ENDPOINT, { token: activeToken || undefined });

  console.log("=== Test Koneksi API electric_ew21 (Bearer) ===");
  console.log("URL          :", req.url);
  console.log("Auth Mode    :", req.appliedMode);
  console.log(
    "Token source :",
    cliToken
      ? "CLI argument"
      : pair?.token
      ? "WEBDEV_API_TOKEN_PAIRS (electric_ew21)"
      : activeToken
      ? "env (WEBDEV_TOKEN_ELECTRIC_EW21 / WEBDEV_API_TOKEN)"
      : "BELUM DIISI (kosong)"
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(req.url, {
      method: "GET",
      headers: req.headers,
      signal: controller.signal
    });
    clearTimeout(timer);

    const rawText = await res.text();
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = rawText;
    }

    const unauthorized = isWebdevUnauthorizedResponse(res.status, parsed);
    const ok =
      res.ok &&
      !unauthorized &&
      parsed !== null &&
      (typeof parsed !== "object" || parsed.success !== false);

    console.log("HTTP Status  :", res.status, res.statusText);

    if (ok) {
      console.log("Status       : BERHASIL MENERIMA DATA");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        console.log("Total Keys   :", Object.keys(parsed).length);
      } else if (Array.isArray(parsed)) {
        console.log("Total Items  :", parsed.length);
      }
      console.log("Data Preview :", JSON.stringify(parsed, null, 2).slice(0, 1500));
      process.exit(0);
    }

    console.error(
      "Status       :",
      unauthorized ? "UNAUTHORIZED (Token ditolak / belum valid)" : `GAGAL (HTTP ${res.status})`
    );
    console.error(
      "Response     :",
      typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2)
    );
    process.exit(1);
  } catch (err: any) {
    clearTimeout(timer);
    console.error(
      "Error        :",
      err?.name === "AbortError" ? `Timeout after ${TIMEOUT_MS}ms` : err?.message || err
    );
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});
