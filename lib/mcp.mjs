/**
 * SolSentinel Agent — MCP (Model Context Protocol) JSON-RPC 2.0 Tool Server
 * Exposes CoinGecko Solana perception, Solana RPC mint safety checks,
 * policy guardrail evaluation, and full autonomous cycles to external AI agents
 * (Claude Desktop, Cursor, custom MCP clients) via POST /api/mcp.
 */

import { COINGECKO_ATTRIBUTION, fetchCoinGeckoSolanaUniverse } from './coingecko.mjs';
import { inspectSolanaMintOnchain } from './solana.mjs';
import {
  DEFAULT_POLICY,
  evaluatePolicyGuardrails,
  runAutonomousCycle,
} from './agent.mjs';

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const MCP_SERVER_INFO = Object.freeze({
  name: 'solsentinel-agent',
  version: '1.0.0',
  description:
    'Autonomous policy-gated Solana long-tail risk & execution agent powered by CoinGecko API + Solana JSON-RPC.',
  attribution: COINGECKO_ATTRIBUTION,
});

export const MCP_TOOLS = [
  {
    name: 'fetch_coingecko_solana_universe',
    description:
      'Fetch Solana ecosystem market data (price, 24h/7d momentum, FDV/MCap ratio, 24h volume) and trending Solana on-chain pools from CoinGecko API with 60s caching and deterministic fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        maxMarketCapUsd: {
          type: 'number',
          description: 'Optional maximum market cap filter in USD (e.g. 500000000).',
          default: 500000000,
        },
        offline: {
          type: 'boolean',
          description: 'Force deterministic offline snapshot fallback.',
          default: false,
        },
      },
    },
  },
  {
    name: 'inspect_solana_mint_onchain',
    description:
      'Inspect a Solana SPL token mint via live Solana JSON-RPC (getTokenSupply, getTokenLargestAccounts, getRecentPrioritizationFees) and estimate AMM swap slippage in bps.',
    inputSchema: {
      type: 'object',
      required: ['mint'],
      properties: {
        mint: {
          type: 'string',
          description: 'Base58 Solana SPL token mint address.',
        },
        symbol: {
          type: 'string',
          description: 'Optional token symbol label.',
        },
        orderSizeUsd: {
          type: 'number',
          description: 'Order size in USD used to compute constant-product AMM slippage.',
          default: 2500,
        },
        poolLiquidityUsd: {
          type: 'number',
          description: 'Known DEX pool reserve liquidity in USD.',
          default: 3500000,
        },
        offline: {
          type: 'boolean',
          description: 'Force deterministic offline snapshot.',
          default: false,
        },
      },
    },
  },
  {
    name: 'evaluate_policy_guardrails',
    description:
      'Run SolSentinel deterministic hard policy guardrails (min liquidity, max top-10 holder concentration, max slippage bps, max FDV/MCap overhang, max Solana priority fee) on a token candidate.',
    inputSchema: {
      type: 'object',
      required: ['symbol', 'poolLiquidityUsd', 'top10HoldersPct', 'estimatedSlippageBps'],
      properties: {
        symbol: { type: 'string', description: 'Token ticker symbol.' },
        poolLiquidityUsd: { type: 'number', description: 'DEX pool liquidity in USD.' },
        top10HoldersPct: { type: 'number', description: 'Top-10 holder share percentage (0-100).' },
        estimatedSlippageBps: { type: 'number', description: 'Estimated swap slippage in basis points.' },
        fdvMcapRatio: { type: 'number', description: 'FDV divided by circulating market cap.', default: 2.0 },
        priorityFeeMicroLamports: {
          type: 'number',
          description: 'Observed Solana priority fee in micro-lamports.',
          default: 30000,
        },
        priceChange24hPct: { type: 'number', description: '24h price change percentage.', default: 10 },
        policy: {
          type: 'object',
          description: 'Optional custom policy threshold overrides.',
        },
      },
    },
  },
  {
    name: 'run_autonomous_agent_cycle',
    description:
      'Execute a complete 4-step SolSentinel autonomous cycle (CoinGecko discovery -> Solana RPC inspection -> policy guardrails -> paper execution proposal) and return full auditable trace.',
    inputSchema: {
      type: 'object',
      properties: {
        presetId: {
          type: 'string',
          enum: ['longtail-alpha', 'defi-conservative', 'momentum-breakout'],
          default: 'longtail-alpha',
        },
        mandate: {
          type: 'string',
          description: 'Optional custom natural-language agent mandate.',
        },
        policy: {
          type: 'object',
          description: 'Optional policy threshold overrides.',
        },
        mutateVault: {
          type: 'boolean',
          description: 'Whether to apply approved paper buys to the in-memory Paper Vault.',
          default: false,
        },
        offline: {
          type: 'boolean',
          description: 'Force offline deterministic snapshot mode.',
          default: false,
        },
      },
    },
  },
];

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

async function executeMcpTool(name, args = {}, context = {}) {
  const started = Date.now();
  const offline = Boolean(args.offline ?? context.offline ?? false);

  if (name === 'fetch_coingecko_solana_universe') {
    const data = await fetchCoinGeckoSolanaUniverse({
      apiKey: context.apiKey,
      apiTier: context.apiTier,
      offline,
    });
    const maxCap = Number(args.maxMarketCapUsd);
    const filtered = Number.isFinite(maxCap) && maxCap > 0
      ? data.tokens.filter((t) => t.marketCapUsd <= maxCap)
      : data.tokens;
    return {
      latencyMs: Date.now() - started,
      payload: {
        source: data.source,
        tier: data.tier,
        cached: Boolean(data.cached),
        attribution: COINGECKO_ATTRIBUTION,
        totalUniverseCount: data.tokenCount,
        filteredCount: filtered.length,
        tokens: filtered,
      },
    };
  }

  if (name === 'inspect_solana_mint_onchain') {
    const mint = String(args.mint || '').trim();
    if (!mint) {
      throw Object.assign(new Error('Missing required parameter: mint'), { rpcCode: -32602 });
    }
    const result = await inspectSolanaMintOnchain({
      mint,
      symbol: args.symbol || 'SPL',
      orderSizeUsd: Number(args.orderSizeUsd || 2500),
      poolLiquidityUsd: Number(args.poolLiquidityUsd || 3_500_000),
      volatility24hPct: Number(args.volatility24hPct || 8),
      offline,
      rpcUrl: context.rpcUrl,
    });
    return {
      latencyMs: Date.now() - started,
      payload: result,
    };
  }

  if (name === 'evaluate_policy_guardrails') {
    const required = ['symbol', 'poolLiquidityUsd', 'top10HoldersPct', 'estimatedSlippageBps'];
    for (const key of required) {
      if (args[key] === undefined || args[key] === null) {
        throw Object.assign(new Error(`Missing required parameter: ${key}`), { rpcCode: -32602 });
      }
    }
    const candidate = {
      symbol: String(args.symbol).toUpperCase(),
      poolLiquidityUsd: Number(args.poolLiquidityUsd),
      fdvMcapRatio: Number(args.fdvMcapRatio ?? 2.0),
      priceChange24hPct: Number(args.priceChange24hPct ?? 10),
      priceChange7dPct: Number(args.priceChange7dPct ?? 15),
      volume24hUsd: Number(args.volume24hUsd ?? Number(args.poolLiquidityUsd) * 2.5),
      onchain: {
        top10HoldersPct: Number(args.top10HoldersPct),
        estimatedSlippageBps: Number(args.estimatedSlippageBps),
        priorityFeeMicroLamports: Number(args.priorityFeeMicroLamports ?? 30_000),
        freezeAuthorityRevoked: args.freezeAuthorityRevoked !== false,
      },
    };
    const evaluation = evaluatePolicyGuardrails(candidate, { ...DEFAULT_POLICY, ...(args.policy || {}) });
    return {
      latencyMs: Date.now() - started,
      payload: {
        symbol: candidate.symbol,
        evaluation,
        attribution: COINGECKO_ATTRIBUTION,
      },
    };
  }

  if (name === 'run_autonomous_agent_cycle') {
    const run = await runAutonomousCycle({
      presetId: args.presetId || 'longtail-alpha',
      mandate: args.mandate,
      policy: args.policy,
      mutateVault: Boolean(args.mutateVault),
      offline,
      apiKey: context.apiKey,
      apiTier: context.apiTier,
      rpcUrl: context.rpcUrl,
    });
    return {
      latencyMs: Date.now() - started,
      payload: {
        runId: run.runId,
        presetId: run.presetId,
        dataSources: run.dataSources,
        summary: run.summary,
        narrative: run.narrative,
        decisions: run.decisions.map((d) => ({
          symbol: d.symbol,
          mint: d.mint,
          action: d.action,
          safetyScore: d.evaluation.safetyScore,
          convictionScore: d.evaluation.convictionScore,
          failedRuleIds: d.evaluation.failedRuleIds,
          executedUsd: d.executedUsd,
        })),
        attribution: COINGECKO_ATTRIBUTION,
      },
    };
  }

  throw Object.assign(new Error(`Unknown MCP tool: ${name}`), { rpcCode: -32601 });
}

/**
 * Handle an incoming MCP JSON-RPC 2.0 request object.
 */
export async function handleMcpJsonRpc(body, context = {}) {
  if (!body || typeof body !== 'object' || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return jsonRpcError(body?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request. Expected { jsonrpc: "2.0", method, id }.');
  }

  const { id, method, params = {} } = body;

  if (method === 'initialize') {
    return jsonRpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: MCP_SERVER_INFO,
      capabilities: {
        tools: { listChanged: false },
      },
    });
  }

  if (method === 'ping') {
    return jsonRpcResult(id, { ok: true, server: MCP_SERVER_INFO.name, timestamp: new Date().toISOString() });
  }

  if (method === 'tools/list') {
    return jsonRpcResult(id, {
      tools: MCP_TOOLS,
    });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (!toolName || typeof toolName !== 'string') {
      return jsonRpcError(id, -32602, 'tools/call requires params.name (string).');
    }
    try {
      const { payload, latencyMs } = await executeMcpTool(toolName, toolArgs, context);
      return jsonRpcResult(id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload, null, 2),
          },
        ],
        structuredContent: payload,
        isError: false,
        _meta: {
          tool: toolName,
          latencyMs,
          attribution: COINGECKO_ATTRIBUTION.text,
        },
      });
    } catch (err) {
      if (err.rpcCode) {
        return jsonRpcError(id, err.rpcCode, err.message);
      }
      return jsonRpcResult(id, {
        content: [{ type: 'text', text: `Tool error: ${err.message}` }],
        isError: true,
      });
    }
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}
