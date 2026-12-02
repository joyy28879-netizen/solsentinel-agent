/**
 * SolSentinel Agent — Zero-Dependency HTTP & MCP Server (Node.js 22)
 * Serves Mission-Control UI (public/), Autonomous Agent API, SSE Trace Stream,
 * In-Memory CoinGecko API Key Tester, and MCP JSON-RPC 2.0 Tool Server.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COINGECKO_ATTRIBUTION, testCoinGeckoKey } from './lib/coingecko.mjs';
import { fetchSolanaNetworkTelemetry } from './lib/solana.mjs';
import {
  DEFAULT_POLICY,
  MANDATE_PRESETS,
  getLatestRun,
  getRunHistory,
  getVaultState,
  resetVault,
  runAutonomousCycle,
} from './lib/agent.mjs';
import { MCP_SERVER_INFO, MCP_TOOLS, handleMcpJsonRpc } from './lib/mcp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Powered-By': 'SolSentinel-Agent',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 128 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request payload too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 });
  }
}

async function serveStatic(res, pathname) {
  let cleanPath = pathname === '/' ? '/index.html' : pathname;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    sendJson(res, 400, { error: 'Malformed URL path' });
    return;
  }

  const normalized = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, normalized);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden path' });
    return;
  }

  try {
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const content = await fs.readFile(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // Allow local MCP clients / browsers CORS preflight on /api/*
    if (pathname.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-cg-api-key, x-cg-api-tier');
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    try {
      // GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'solsentinel-agent',
          version: MCP_SERVER_INFO.version,
          node: process.version,
          offline: process.env.SOLSENTINEL_OFFLINE === '1',
          attribution: COINGECKO_ATTRIBUTION,
          timestamp: new Date().toISOString(),
        });
      }

      // GET /api/state
      if (method === 'GET' && pathname === '/api/state') {
        const offline = url.searchParams.get('offline') === '1';
        const telemetry = await fetchSolanaNetworkTelemetry({ offline });
        return sendJson(res, 200, {
          server: MCP_SERVER_INFO,
          presets: MANDATE_PRESETS,
          defaultPolicy: DEFAULT_POLICY,
          telemetry,
          vault: getVaultState(),
          latestRun: getLatestRun(),
          runCount: getRunHistory().length,
          mcpToolCount: MCP_TOOLS.length,
          attribution: COINGECKO_ATTRIBUTION,
        });
      }

      // POST /api/agent/run
      if (method === 'POST' && pathname === '/api/agent/run') {
        const body = await readJsonBody(req);
        const apiKey = body.apiKey || req.headers['x-cg-api-key'] || undefined;
        const apiTier = body.apiTier || req.headers['x-cg-api-tier'] || undefined;
        const run = await runAutonomousCycle({
          presetId: body.presetId,
          mandate: body.mandate,
          policy: body.policy,
          walletAddress: body.walletAddress,
          mutateVault: body.mutateVault !== false,
          offline: Boolean(body.offline),
          apiKey,
          apiTier,
        });
        return sendJson(res, 200, run);
      }

      // GET /api/agent/run/stream (Server-Sent Events live trace streaming)
      if (method === 'GET' && pathname === '/api/agent/run/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const sendSse = (event, data) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        const presetId = url.searchParams.get('presetId') || 'longtail-alpha';
        const mandate = url.searchParams.get('mandate') || undefined;
        const walletAddress = url.searchParams.get('walletAddress') || undefined;
        const offline = url.searchParams.get('offline') === '1';
        let policy = {};
        const policyParam = url.searchParams.get('policy');
        if (policyParam) {
          try {
            policy = JSON.parse(policyParam);
          } catch {
            policy = {};
          }
        }

        const apiKey = req.headers['x-cg-api-key'] || undefined;
        const apiTier = req.headers['x-cg-api-tier'] || undefined;

        try {
          const run = await runAutonomousCycle({
            presetId,
            mandate,
            policy,
            walletAddress,
            offline,
            apiKey,
            apiTier,
            onStep: (step) => sendSse('step', step),
          });
          sendSse('complete', run);
        } catch (err) {
          sendSse('error', { message: err.message || 'Autonomous cycle failed' });
        } finally {
          res.end();
        }
        return;
      }

      // POST /api/vault/reset
      if (method === 'POST' && pathname === '/api/vault/reset') {
        const vault = resetVault();
        return sendJson(res, 200, { ok: true, vault });
      }

      // POST /api/test-coingecko-key (strictly in-memory, zero persistence)
      if (method === 'POST' && pathname === '/api/test-coingecko-key') {
        const body = await readJsonBody(req);
        const result = await testCoinGeckoKey({
          apiKey: body.apiKey,
          tier: body.tier || body.apiTier || 'demo',
          offline: Boolean(body.offline),
        });
        return sendJson(res, result.ok ? 200 : result.status === 400 ? 400 : 200, result);
      }

      // GET /api/mcp/tools
      if (method === 'GET' && pathname === '/api/mcp/tools') {
        return sendJson(res, 200, {
          server: MCP_SERVER_INFO,
          tools: MCP_TOOLS,
        });
      }

      // POST /api/mcp (MCP JSON-RPC 2.0 Tool Server)
      if (method === 'POST' && pathname === '/api/mcp') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-cg-api-key'] || undefined;
        const apiTier = req.headers['x-cg-api-tier'] || undefined;
        const rpcResponse = await handleMcpJsonRpc(body, { apiKey, apiTier });
        return sendJson(res, 200, rpcResponse);
      }

      // Static assets
      if (method === 'GET' || method === 'HEAD') {
        return await serveStatic(res, pathname);
      }

      return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      const code = err.statusCode || 500;
      return sendJson(res, code, { error: err.message || 'Internal server error' });
    }
  });
}

export async function startServer(port = Number(process.env.PORT || 3000), host = process.env.HOST || '127.0.0.1') {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  startServer(port, host)
    .then(() => {
      console.log(`SolSentinel Agent listening on http://${host}:${port}`);
      console.log(`MCP JSON-RPC endpoint: http://${host}:${port}/api/mcp`);
      console.log(`Attribution: ${COINGECKO_ATTRIBUTION.text} (${COINGECKO_ATTRIBUTION.url})`);
    })
    .catch((err) => {
      console.error('Failed to start SolSentinel Agent:', err);
      process.exit(1);
    });
}
