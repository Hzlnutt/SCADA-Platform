#!/usr/bin/env node
/**
 * WidatraOne SCADA Platform — Secure GitHub Webhook Auto-Deploy Listener
 * Zero external dependencies (Node.js built-ins only).
 *
 * Security:
 *  - Verifies GitHub X-Hub-Signature-256 using HMAC-SHA256 + timingSafeEqual
 *  - Only triggers deploy on push events to refs/heads/<GIT_BRANCH> (default: main)
 *  - Binds to 127.0.0.1 by default (put behind Nginx / aaPanel HTTPS reverse proxy)
 */
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load deploy/deploy.env cleanly if present
const envPath = path.join(__dirname, "deploy.env");
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const HOST = process.env.WEBHOOK_HOST || "127.0.0.1";
const PORT = Number(process.env.WEBHOOK_PORT || 9000);
const WEBHOOK_PATH = process.env.WEBHOOK_PATH || "/deploy-webhook";
const SECRET = (process.env.WEBHOOK_SECRET || "").trim();
const GIT_BRANCH = (process.env.GIT_BRANCH || "main").trim();
const DEPLOY_SCRIPT = path.join(__dirname, "auto-deploy.sh");
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB limit

if (!SECRET || SECRET === "CHANGE_ME_TO_STRONG_RANDOM_SECRET") {
  console.error("[SCADA Webhook] ERROR: Set a strong WEBHOOK_SECRET in deploy/deploy.env before starting!");
  process.exit(1);
}

let isDeployRunning = false;
let pendingDeployRequested = false;
let lastDeploySummary = {
  status: "idle",
  startedAt: null,
  finishedAt: null,
  exitCode: null,
  commit: null
};

function verifyGitHubSignature(rawBody, signatureHeader) {
  if (typeof signatureHeader !== "string" || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expected = "sha256=" + crypto.createHmac("sha256", SECRET).update(rawBody).digest("hex");
  const sigBuf = Buffer.from(signatureHeader, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function triggerDeploy(commitLabel = "unknown") {
  if (isDeployRunning) {
    pendingDeployRequested = true;
    console.log(`[SCADA Webhook] Deploy already running; queued follow-up run for ${commitLabel}`);
    return;
  }

  isDeployRunning = true;
  pendingDeployRequested = false;
  lastDeploySummary = {
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exitCode: null,
    commit: commitLabel
  };

  console.log(`[SCADA Webhook] Triggering auto-deploy.sh for ${commitLabel}...`);
  const child = spawn("bash", [DEPLOY_SCRIPT], {
    cwd: path.resolve(__dirname, ".."),
    stdio: "inherit",
    env: process.env
  });

  child.on("close", (code) => {
    isDeployRunning = false;
    lastDeploySummary = {
      ...lastDeploySummary,
      status: code === 0 ? "success" : "failed",
      finishedAt: new Date().toISOString(),
      exitCode: code
    };
    console.log(`[SCADA Webhook] auto-deploy.sh finished with exit code ${code}`);

    if (pendingDeployRequested) {
      pendingDeployRequested = false;
      triggerDeploy("queued-follow-up");
    }
  });

  child.on("error", (err) => {
    isDeployRunning = false;
    lastDeploySummary = {
      ...lastDeploySummary,
      status: "error",
      finishedAt: new Date().toISOString(),
      exitCode: -1
    };
    console.error("[SCADA Webhook] Failed to spawn auto-deploy.sh:", err.message);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (req.method === "GET" && (urlPath === "/health" || urlPath === `${WEBHOOK_PATH}/health`)) {
    return sendJson(res, 200, {
      ok: true,
      branch: GIT_BRANCH,
      isDeployRunning,
      lastDeploy: lastDeploySummary
    });
  }

  if (req.method !== "POST" || urlPath !== WEBHOOK_PATH) {
    return sendJson(res, 404, { error: "Not found" });
  }

  const chunks = [];
  let totalBytes = 0;
  let aborted = false;

  req.on("data", (chunk) => {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { error: "Payload too large" });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on("end", () => {
    if (aborted) return;
    const rawBody = Buffer.concat(chunks);
    const sigHeader = req.headers["x-hub-signature-256"];
    const event = String(req.headers["x-github-event"] || "");

    if (!verifyGitHubSignature(rawBody, sigHeader)) {
      console.warn(`[SCADA Webhook] Rejected invalid signature from ${req.socket.remoteAddress}`);
      return sendJson(res, 401, { error: "Invalid signature" });
    }

    if (event === "ping") {
      return sendJson(res, 200, { ok: true, event: "ping", message: "SCADA Webhook is active!" });
    }

    if (event !== "push") {
      return sendJson(res, 200, { ok: true, ignored: true, reason: `Event '${event}' ignored` });
    }

    let payload = {};
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return sendJson(res, 400, { error: "Malformed JSON payload" });
    }

    const expectedRef = `refs/heads/${GIT_BRANCH}`;
    if (payload.ref !== expectedRef) {
      return sendJson(res, 200, {
        ok: true,
        ignored: true,
        reason: `Push ref '${payload.ref}' does not match '${expectedRef}'`
      });
    }

    const shortSha = typeof payload.after === "string" ? payload.after.slice(0, 7) : "latest";
    const headMsg = payload?.head_commit?.message ? payload.head_commit.message.split("\n")[0] : "";
    triggerDeploy(`${shortSha}${headMsg ? ` (${headMsg})` : ""}`);

    return sendJson(res, 202, {
      ok: true,
      accepted: true,
      branch: GIT_BRANCH,
      commit: shortSha
    });
  });
});

server.listen(PORT, HOST, () => {
  console.log(
    `[SCADA Webhook] Listening on http://${HOST}:${PORT}${WEBHOOK_PATH} (tracking branch: ${GIT_BRANCH})`
  );
});
