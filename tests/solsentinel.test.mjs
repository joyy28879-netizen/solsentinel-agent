import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COINGECKO_ATTRIBUTION,
  clearCoinGeckoCache,
  fetchCoinGeckoSolanaUniverse,
  resolveCoinGeckoConfig,
  testCoinGeckoKey,
} from '../lib/coingecko.mjs';
import {
  estimateSwapSlippageBps,
  inspectSolanaMintOnchain,
  parsePriorityFees,
  parseTopHolderConcentration,
} from '../lib/solana.mjs';
import {
  DEFAULT_POLICY,
  evaluatePolicyGuardrails,
  getVaultState,
  resetVault,
  runAutonomousCycle,
} from '../lib/agent.mjs';
import { MCP_TOOLS, handleMcpJsonRpc } from '../lib/mcp.mjs';
import { startServer } from '../server.mjs';

test('1. CoinGecko tier config resolves Pro, Demo, and Public headers accurately', () => {
  const pub = resolveCoinGeckoConfig({ apiKey: '' });
  assert.equal(pub.tier, 'public');
  assert.equal(pub.baseUrl, 'https://api.coingecko.com/api/v3');
  assert.equal(pub.headers['x-cg-pro-api-key'], undefined);

  const demo = resolveCoinGeckoConfig({ apiKey: 'CG-demo-test-1234', apiTier: 'demo' });
  assert.equal(demo.tier, 'demo');
  assert.equal(demo.headers['x-cg-demo-api-key'], 'CG-demo-test-1234');
  assert.equal(demo.baseUrl, 'https://api.coingecko.com/api/v3');

  const pro = resolveCoinGeckoConfig({ apiKey: 'pro-analyst-key-999', apiTier: 'pro' });
  assert.equal(pro.tier, 'pro');
  assert.equal(pro.headers['x-cg-pro-api-key'], 'pro-analyst-key-999');
  assert.equal(pro.baseUrl, 'https://pro-api.coingecko.com/api/v3');
  assert.match(pro.onchainUrl, /pro-api\.coingecko\.com\/api\/v3\/onchain\/networks\/solana/);
});

test('2. CoinGecko universe uses 60s TTL cache, coalescing, fallback, and attribution', async () => {
  clearCoinGeckoCache();
  const [first, second] = await Promise.all([
    fetchCoinGeckoSolanaUniverse({ offline: true }),
    fetchCoinGeckoSolanaUniverse({ offline: true }),
  ]);
  assert.equal(first.attribution.text, COINGECKO_ATTRIBUTION.text);
  assert.equal(first.attribution.url, 'https://www.coingecko.com/en/api');
  assert.ok(first.tokenCount >= 8);
  assert.equal(second.coalesced, true);

  const third = await fetchCoinGeckoSolanaUniverse({ offline: true });
  assert.equal(third.cached, true);
  assert.equal(third.tokenCount, first.tokenCount);
});

test('3. CoinGecko in-memory API key test returns non-persisted verification result', async () => {
  const emptyRes = await testCoinGeckoKey({ apiKey: '', tier: 'demo', offline: true });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.status, 400);

  const okRes = await testCoinGeckoKey({ apiKey: 'CG-memory-only-test', tier: 'demo', offline: true });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.tier, 'demo');
  assert.equal(okRes.persisted, false);
  assert.equal(okRes.attribution.text, 'Powered by CoinGecko API');
});

test('4. Solana parseTopHolderConcentration computes exact top-1, top-5, top-10, and HHI', () => {
  const supply = { decimals: 6, uiAmount: 1_000_000 };
  const accounts = [
    { address: 'Acc1', uiAmount: 100_000 }, // 10%
    { address: 'Acc2', uiAmount: 80_000 },  // 8%
    { address: 'Acc3', uiAmount: 50_000 },  // 5%
    { address: 'Acc4', uiAmount: 40_000 },  // 4%
    { address: 'Acc5', uiAmount: 30_000 },  // 3%
    { address: 'Acc6', uiAmount: 20_000 },  // 2%
    { address: 'Acc7', uiAmount: 10_000 },  // 1%
  ];
  const parsed = parseTopHolderConcentration(supply, accounts);
  assert.equal(parsed.top1HolderPct, 10);
  assert.equal(parsed.top5HoldersPct, 30);
  assert.equal(parsed.top10HoldersPct, 33);
  // HHI = 10^2 + 8^2 + 5^2 + 4^2 + 3^2 + 2^2 + 1^2 = 100 + 64 + 25 + 16 + 9 + 4 + 1 = 219
  assert.equal(parsed.herfindahlIndex, 219);
  assert.equal(parsed.holdersSampled, 7);
});

test('5. Solana parsePriorityFees and estimateSwapSlippageBps compute accurate execution telemetry', () => {
  const fees = parsePriorityFees([
    { slot: 1, prioritizationFee: 5_000 },
    { slot: 2, prioritizationFee: 20_000 },
    { slot: 3, prioritizationFee: 45_000 },
    { slot: 4, prioritizationFee: 120_000 },
    { slot: 5, prioritizationFee: 180_000 },
  ]);
  assert.equal(fees.sampleCount, 5);
  assert.equal(fees.medianMicroLamports, 45_000);
  assert.equal(fees.p75MicroLamports, 120_000);
  assert.equal(fees.maxMicroLamports, 180_000);
  assert.equal(fees.congestionLevel, 'elevated');
  assert.ok(fees.estimatedTxFeeSol > 0);

  const deepPoolSlippage = estimateSwapSlippageBps({
    orderUsd: 2500,
    poolLiquidityUsd: 6_850_000,
    volatility24hPct: 10,
  });
  const thinPoolSlippage = estimateSwapSlippageBps({
    orderUsd: 2500,
    poolLiquidityUsd: 140_000,
    volatility24hPct: 30,
  });
  assert.ok(deepPoolSlippage < 60, `Expected low slippage on deep pool, got ${deepPoolSlippage}`);
  assert.ok(thinPoolSlippage > 300, `Expected high slippage on thin pool, got ${thinPoolSlippage}`);
});

test('6. Policy guardrails approve safe momentum token and hard-reject risky concentration/liquidity breach', () => {
  const safeToken = {
    symbol: 'NOS',
    poolLiquidityUsd: 3_420_000,
    fdvMcapRatio: 1.2,
    priceChange24hPct: 14.3,
    priceChange7dPct: 31.6,
    volume24hUsd: 14_700_000,
    onchain: {
      top10HoldersPct: 28.9,
      estimatedSlippageBps: 49,
      priorityFeeMicroLamports: 34_200,
      freezeAuthorityRevoked: true,
    },
  };
  const safeEval = evaluatePolicyGuardrails(safeToken, DEFAULT_POLICY);
  assert.equal(safeEval.passedHardPolicy, true);
  assert.equal(safeEval.action, 'APPROVE_PAPER_BUY');
  assert.equal(safeEval.failedRuleIds.length, 0);

  const riskyToken = {
    symbol: 'SPULSE',
    poolLiquidityUsd: 180_000,
    fdvMcapRatio: 7.5,
    priceChange24hPct: 40.0,
    priceChange7dPct: 90.0,
    volume24hUsd: 8_000_000,
    onchain: {
      top10HoldersPct: 61.8,
      estimatedSlippageBps: 295,
      priorityFeeMicroLamports: 34_200,
      freezeAuthorityRevoked: false,
    },
  };
  const riskyEval = evaluatePolicyGuardrails(riskyToken, DEFAULT_POLICY);
  assert.equal(riskyEval.passedHardPolicy, false);
  assert.equal(riskyEval.action, 'REJECT_POLICY_BREACH');
  assert.ok(riskyEval.failedRuleIds.includes('MIN_LIQUIDITY'));
  assert.ok(riskyEval.failedRuleIds.includes('MAX_CONCENTRATION'));
  assert.ok(riskyEval.failedRuleIds.includes('MAX_SLIPPAGE'));
  assert.ok(riskyEval.failedRuleIds.includes('MAX_FDV_OVERHANG'));
  assert.ok(riskyEval.failedRuleIds.includes('FREEZE_AUTHORITY'));
});

test('7. Policy guardrails route safe low-momentum token to WATCHLIST_ALERT', () => {
  const calmToken = {
    symbol: 'MPLX',
    poolLiquidityUsd: 2_650_000,
    fdvMcapRatio: 1.32,
    priceChange24hPct: 1.8,
    priceChange7dPct: 4.5,
    volume24hUsd: 11_800_000,
    onchain: {
      top10HoldersPct: 30.6,
      estimatedSlippageBps: 45,
      priorityFeeMicroLamports: 34_200,
      freezeAuthorityRevoked: true,
    },
  };
  const res = evaluatePolicyGuardrails(calmToken, DEFAULT_POLICY);
  assert.equal(res.passedHardPolicy, true);
  assert.equal(res.action, 'WATCHLIST_ALERT');
});

test('8. Autonomous agent loop executes all 4 stages, emits ordered trace, and updates Paper Vault', async () => {
  resetVault();
  const initialVault = getVaultState();
  assert.equal(initialVault.cashUsd, 25_000);

  const streamedPhases = [];
  const run = await runAutonomousCycle({
    presetId: 'longtail-alpha',
    offline: true,
    mutateVault: true,
    onStep: (step) => streamedPhases.push(step.phase),
  });

  assert.ok(run.runId.startsWith('run_'));
  assert.ok(streamedPhases.includes('THINK'));
  assert.ok(streamedPhases.includes('TOOL_CALL'));
  assert.ok(streamedPhases.includes('OBSERVATION'));
  assert.ok(streamedPhases.includes('POLICY_CHECK'));
  assert.equal(streamedPhases[streamedPhases.length - 1], 'DECISION');

  assert.ok(run.summary.approvedCount >= 1, 'Expected at least 1 approved paper buy');
  assert.ok(run.summary.rejectedCount >= 1, 'Expected at least 1 rejected policy breach');
  assert.ok(run.summary.allocatedUsd > 0);
  assert.ok(run.summary.blockedRiskUsd > 0);
  assert.equal(run.vault.cashUsd, 25_000 - run.summary.allocatedUsd);
  assert.equal(run.vault.deployedUsd, run.summary.allocatedUsd);
  assert.equal(run.attribution.text, 'Powered by CoinGecko API');
});

test('9. MCP JSON-RPC 2.0 handles initialize, tools/list, tools/call, and unknown tool errors', async () => {
  const initResp = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(initResp.result.serverInfo.name, 'solsentinel-agent');
  assert.equal(initResp.result.protocolVersion, '2024-11-05');

  const listResp = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.equal(listResp.result.tools.length, MCP_TOOLS.length);
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.ok(toolNames.includes('fetch_coingecko_solana_universe'));
  assert.ok(toolNames.includes('inspect_solana_mint_onchain'));
  assert.ok(toolNames.includes('evaluate_policy_guardrails'));
  assert.ok(toolNames.includes('run_autonomous_agent_cycle'));

  const callResp = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'evaluate_policy_guardrails',
        arguments: {
          symbol: 'SPULSE',
          poolLiquidityUsd: 215000,
          top10HoldersPct: 61.8,
          estimatedSlippageBps: 280,
          fdvMcapRatio: 7.5,
        },
      },
    },
    { offline: true }
  );
  assert.equal(callResp.result.isError, false);
  assert.equal(callResp.result.structuredContent.evaluation.action, 'REJECT_POLICY_BREACH');

  const errResp = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'nonexistent_tool', arguments: {} },
  });
  assert.equal(errResp.error.code, -32601);
});

test('10. HTTP Server exposes health, state, agent run, CoinGecko key test, MCP, and static UI', async () => {
  const server = await startServer(0, '127.0.0.1');
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.service, 'solsentinel-agent');
    assert.equal(health.attribution.text, 'Powered by CoinGecko API');

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /SolSentinel/);
    assert.match(html, /Powered by CoinGecko API/);

    const runRes = await fetch(`${base}/api/agent/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'longtail-alpha', offline: true, mutateVault: false }),
    }).then((r) => r.json());
    assert.ok(runRes.decisions.length >= 4);
    assert.ok(runRes.steps.length >= 6);

    const keyRes = await fetch(`${base}/api/test-coingecko-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'CG-http-test-key', tier: 'demo', offline: true }),
    }).then((r) => r.json());
    assert.equal(keyRes.ok, true);
    assert.equal(keyRes.persisted, false);

    const mcpRes = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'inspect_solana_mint_onchain',
          arguments: {
            mint: 'DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7',
            symbol: 'DRIFT',
            offline: true,
          },
        },
      }),
    }).then((r) => r.json());
    assert.equal(mcpRes.result.structuredContent.symbol, 'DRIFT');
    assert.equal(mcpRes.result.structuredContent.top10HoldersPct, 29.4);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
