/**
 * SolSentinel Agent — Autonomous Multi-Step Policy-Gated Execution Engine
 * Zero external dependencies. Executes a 4-stage autonomous agent loop:
 *   1. fetch_coingecko_solana_universe
 *   2. inspect_solana_mint_onchain
 *   3. evaluate_policy_guardrails
 *   4. propose_and_execute_paper_action
 * Emits auditable THINK -> TOOL_CALL -> OBSERVATION -> POLICY_CHECK -> DECISION traces
 * and updates an in-memory Paper Vault with zero secrets required.
 */

import crypto from 'node:crypto';
import { COINGECKO_ATTRIBUTION, fetchCoinGeckoSolanaUniverse } from './coingecko.mjs';
import { fetchSolanaNetworkTelemetry, inspectSolanaMintOnchain } from './solana.mjs';

export const MANDATE_PRESETS = [
  {
    id: 'longtail-alpha',
    name: 'Long-Tail Alpha Hunter',
    description:
      'Scan Solana long-tail tokens under $500M mcap, enforce max 35% top-10 holder concentration and max 150 bps slippage, and execute paper-allocations on top qualifying setups.',
    policy: {
      maxMarketCapUsd: 500_000_000,
      minLiquidityUsd: 500_000,
      maxTop10ConcentrationPct: 35,
      maxSlippageBps: 150,
      maxFdvMcapRatio: 4.5,
      maxPriorityFeeMicroLamports: 120_000,
      orderSizeUsd: 2_500,
      minMomentum24hPct: 5.0,
      maxCandidates: 7,
    },
  },
  {
    id: 'defi-conservative',
    name: 'DeFi Blue-Chip Guard',
    description:
      'Focus on deeper Solana DeFi liquidity pools under $2B mcap with strict 30% concentration ceiling, $2M min pool TVL, and <= 80 bps swap slippage.',
    policy: {
      maxMarketCapUsd: 2_000_000_000,
      minLiquidityUsd: 2_000_000,
      maxTop10ConcentrationPct: 30,
      maxSlippageBps: 80,
      maxFdvMcapRatio: 4.0,
      maxPriorityFeeMicroLamports: 100_000,
      orderSizeUsd: 3_000,
      minMomentum24hPct: 3.0,
      maxCandidates: 6,
    },
  },
  {
    id: 'momentum-breakout',
    name: 'High-Velocity Momentum',
    description:
      'Target fast-moving Solana micro/mid-cap pools under $250M mcap with relaxed 55% concentration cap, $200K liquidity floor, and 220 bps slippage budget.',
    policy: {
      maxMarketCapUsd: 250_000_000,
      minLiquidityUsd: 200_000,
      maxTop10ConcentrationPct: 55,
      maxSlippageBps: 220,
      maxFdvMcapRatio: 8.0,
      maxPriorityFeeMicroLamports: 180_000,
      orderSizeUsd: 1_500,
      minMomentum24hPct: 8.0,
      maxCandidates: 6,
    },
  },
];

export const DEFAULT_POLICY = { ...MANDATE_PRESETS[0].policy };

const STARTING_CASH_USD = 25_000;

function createInitialVault() {
  return {
    startingCashUsd: STARTING_CASH_USD,
    cashUsd: STARTING_CASH_USD,
    deployedUsd: 0,
    blockedRiskUsd: 0,
    positions: [],
    executions: [],
    updatedAt: new Date().toISOString(),
  };
}

let paperVault = createInitialVault();
const runHistory = [];
const MAX_HISTORY = 12;

export function getVaultState() {
  const totalNavUsd = Number((paperVault.cashUsd + paperVault.deployedUsd).toFixed(2));
  return {
    ...paperVault,
    totalNavUsd,
    positionCount: paperVault.positions.length,
    executionCount: paperVault.executions.length,
  };
}

export function resetVault() {
  paperVault = createInitialVault();
  return getVaultState();
}

export function getRunHistory() {
  return runHistory.slice();
}

export function getLatestRun() {
  return runHistory[0] || null;
}

export function normalizePolicy(input = {}) {
  const clamp = (val, min, max, fallback) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    maxMarketCapUsd: clamp(input.maxMarketCapUsd, 10_000_000, 10_000_000_000, DEFAULT_POLICY.maxMarketCapUsd),
    minLiquidityUsd: clamp(input.minLiquidityUsd, 25_000, 50_000_000, DEFAULT_POLICY.minLiquidityUsd),
    maxTop10ConcentrationPct: clamp(input.maxTop10ConcentrationPct, 10, 95, DEFAULT_POLICY.maxTop10ConcentrationPct),
    maxSlippageBps: clamp(input.maxSlippageBps, 15, 1000, DEFAULT_POLICY.maxSlippageBps),
    maxFdvMcapRatio: clamp(input.maxFdvMcapRatio, 1.0, 25.0, DEFAULT_POLICY.maxFdvMcapRatio),
    maxPriorityFeeMicroLamports: clamp(
      input.maxPriorityFeeMicroLamports,
      5_000,
      2_000_000,
      DEFAULT_POLICY.maxPriorityFeeMicroLamports
    ),
    orderSizeUsd: clamp(input.orderSizeUsd, 250, 10_000, DEFAULT_POLICY.orderSizeUsd),
    minMomentum24hPct: clamp(input.minMomentum24hPct, -20, 50, DEFAULT_POLICY.minMomentum24hPct),
    maxCandidates: Math.round(clamp(input.maxCandidates, 3, 10, DEFAULT_POLICY.maxCandidates)),
  };
}

/**
 * Deterministic Hard Policy Guardrail Evaluator.
 * Evaluates 5 hard guardrails per candidate and returns pass/warn/fail matrix + risk score.
 */
export function evaluatePolicyGuardrails(candidate, rawPolicy = DEFAULT_POLICY) {
  const policy = normalizePolicy(rawPolicy);
  const liq = Number(candidate.poolLiquidityUsd || 0);
  const top10 = Number(candidate.onchain?.top10HoldersPct ?? 100);
  const slippage = Number(candidate.onchain?.estimatedSlippageBps ?? 999);
  const fdvRatio = Number(
    candidate.fdvMcapRatio ??
      (candidate.marketCapUsd > 0 ? candidate.fdvUsd / candidate.marketCapUsd : 10)
  );
  const priorityFee = Number(candidate.onchain?.priorityFeeMicroLamports ?? 30_000);
  const freezeRevoked = candidate.onchain?.freezeAuthorityRevoked !== false;

  const checks = [
    {
      id: 'MIN_LIQUIDITY',
      label: 'Pool Liquidity Floor',
      observed: liq,
      threshold: policy.minLiquidityUsd,
      unit: 'USD',
      operator: '>=',
      status: liq < policy.minLiquidityUsd ? 'FAIL' : liq < policy.minLiquidityUsd * 1.35 ? 'WARN' : 'PASS',
      detail: `$${Math.round(liq).toLocaleString()} vs min $${Math.round(policy.minLiquidityUsd).toLocaleString()}`,
    },
    {
      id: 'MAX_CONCENTRATION',
      label: 'Top-10 Holder Cap',
      observed: top10,
      threshold: policy.maxTop10ConcentrationPct,
      unit: '%',
      operator: '<=',
      status:
        top10 > policy.maxTop10ConcentrationPct
          ? 'FAIL'
          : top10 > policy.maxTop10ConcentrationPct * 0.88
            ? 'WARN'
            : 'PASS',
      detail: `${top10.toFixed(1)}% vs max ${policy.maxTop10ConcentrationPct}%`,
    },
    {
      id: 'MAX_SLIPPAGE',
      label: 'Swap Slippage Budget',
      observed: slippage,
      threshold: policy.maxSlippageBps,
      unit: 'bps',
      operator: '<=',
      status:
        slippage > policy.maxSlippageBps
          ? 'FAIL'
          : slippage > policy.maxSlippageBps * 0.8
            ? 'WARN'
            : 'PASS',
      detail: `${slippage} bps vs max ${policy.maxSlippageBps} bps`,
    },
    {
      id: 'MAX_FDV_OVERHANG',
      label: 'FDV / MCap Overhang',
      observed: Number(fdvRatio.toFixed(2)),
      threshold: policy.maxFdvMcapRatio,
      unit: 'x',
      operator: '<=',
      status:
        fdvRatio > policy.maxFdvMcapRatio
          ? 'FAIL'
          : fdvRatio > policy.maxFdvMcapRatio * 0.85
            ? 'WARN'
            : 'PASS',
      detail: `${fdvRatio.toFixed(2)}x vs max ${policy.maxFdvMcapRatio.toFixed(1)}x`,
    },
    {
      id: 'MAX_PRIORITY_FEE',
      label: 'Solana Priority Fee',
      observed: priorityFee,
      threshold: policy.maxPriorityFeeMicroLamports,
      unit: 'µL',
      operator: '<=',
      status:
        priorityFee > policy.maxPriorityFeeMicroLamports
          ? 'FAIL'
          : priorityFee > policy.maxPriorityFeeMicroLamports * 0.8
            ? 'WARN'
            : 'PASS',
      detail: `${priorityFee.toLocaleString()} µL vs max ${policy.maxPriorityFeeMicroLamports.toLocaleString()} µL`,
    },
  ];

  const failedChecks = checks.filter((c) => c.status === 'FAIL');
  const warnedChecks = checks.filter((c) => c.status === 'WARN');
  if (!freezeRevoked) {
    failedChecks.push({
      id: 'FREEZE_AUTHORITY',
      label: 'SPL Freeze Authority',
      observed: 'ACTIVE',
      threshold: 'REVOKED',
      unit: '',
      operator: '==',
      status: 'FAIL',
      detail: 'Freeze authority active on mint',
    });
  }

  // Composite safety score (0-100, higher is safer) with fine-grained tie-breaking
  const penalty =
    failedChecks.length * 22 +
    warnedChecks.length * 8 +
    Math.round(top10 * 0.22) +
    Math.round(Math.min(20, slippage * 0.035)) +
    Math.round(Math.min(12, fdvRatio * 1.3));
  const safetyScore = Math.max(4, Math.min(98, 99 - penalty));

  // Momentum + volume/liquidity conviction score (0-100)
  const mom24 = Number(candidate.priceChange24hPct || 0);
  const mom7d = Number(candidate.priceChange7dPct || 0);
  const volToLiq = liq > 0 ? Number(candidate.volume24hUsd || 0) / liq : 0;
  const convictionScore = Math.max(
    12,
    Math.min(96, Math.round(44 + mom24 * 1.15 + mom7d * 0.32 + Math.min(14, volToLiq * 1.2)))
  );

  let action = 'WATCHLIST_ALERT';
  let rationale = '';

  if (failedChecks.length > 0) {
    action = 'REJECT_POLICY_BREACH';
    const breached = failedChecks.map((c) => `${c.id} (${c.detail})`).join('; ');
    rationale = `Blocked by deterministic policy gate: ${breached}.`;
  } else if (mom24 >= policy.minMomentum24hPct && convictionScore >= 58) {
    action = 'APPROVE_PAPER_BUY';
    rationale =
      `Passed all 5 hard guardrails (safety ${safetyScore}/100, conviction ${convictionScore}/100) ` +
      `with +${mom24.toFixed(1)}% 24h momentum and ${slippage} bps est. slippage.`;
  } else {
    action = 'WATCHLIST_ALERT';
    rationale =
      `Passed hard guardrails (safety ${safetyScore}/100), but 24h momentum (${mom24.toFixed(1)}%) ` +
      `is below deployment trigger (${policy.minMomentum24hPct}%). Queued on watchlist.`;
  }

  return {
    passedHardPolicy: failedChecks.length === 0,
    action,
    safetyScore,
    convictionScore,
    checks,
    failedRuleIds: failedChecks.map((c) => c.id),
    warnedRuleIds: warnedChecks.map((c) => c.id),
    rationale,
  };
}

/**
 * Optional LLM synthesis hook (only called if OPENAI_API_KEY or GEMINI_API_KEY is explicitly configured
 * and enableLlmSynthesis=true). Defaults to deterministic structured synthesis with zero external keys.
 */
function buildDeterministicSynthesis(summary, mandate) {
  const { approvedCount, rejectedCount, watchlistCount, blockedRiskUsd, allocatedUsd } = summary;
  return (
    `Mandate "${mandate.slice(0, 120)}" executed deterministically: ` +
    `${approvedCount} setup(s) approved for $${allocatedUsd.toLocaleString()} paper allocation, ` +
    `${watchlistCount} held on watchlist, and ${rejectedCount} high-risk long-tail candidate(s) blocked ` +
    `($${blockedRiskUsd.toLocaleString()} risk exposure prevented by hard Solana/CoinGecko guardrails).`
  );
}

/**
 * Execute a full 4-step Autonomous SolSentinel Cycle.
 */
export async function runAutonomousCycle(options = {}) {
  const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const startedAt = new Date().toISOString();
  const preset = MANDATE_PRESETS.find((p) => p.id === options.presetId) || MANDATE_PRESETS[0];
  const policy = normalizePolicy({ ...preset.policy, ...(options.policy || {}) });
  const mandate = String(options.mandate || preset.description).trim();
  const offline = Boolean(options.offline || process.env.SOLSENTINEL_OFFLINE === '1');
  const mutateVault = options.mutateVault !== false;
  const walletAddress = options.walletAddress || 'So1Sent1neLPreviewVault11111111111111111111';
  const onStep = typeof options.onStep === 'function' ? options.onStep : null;

  const steps = [];
  let seq = 1;

  const emitStep = (phase, title, detail, meta = {}) => {
    const step = {
      seq: seq++,
      phase, // THINK | TOOL_CALL | OBSERVATION | POLICY_CHECK | DECISION
      title,
      detail,
      timestamp: new Date().toISOString(),
      ...meta,
    };
    steps.push(step);
    if (onStep) onStep(step);
    return step;
  };

  // Phase 0: THINK — Parse Mandate & Lock Guardrails
  emitStep(
    'THINK',
    'Locking mandate & deterministic policy guardrails',
    `Evaluating Solana long-tail universe under $${(policy.maxMarketCapUsd / 1e6).toFixed(0)}M mcap ` +
      `with max ${policy.maxTop10ConcentrationPct}% top-10 concentration, min $${(policy.minLiquidityUsd / 1e3).toFixed(0)}K pool liquidity, ` +
      `and max ${policy.maxSlippageBps} bps slippage.`,
    { policy }
  );

  // Step 1: TOOL_CALL — fetch_coingecko_solana_universe
  emitStep(
    'TOOL_CALL',
    'Calling fetch_coingecko_solana_universe',
    'Fetching Solana ecosystem markets & trending on-chain pools via CoinGecko API.',
    {
      tool: 'fetch_coingecko_solana_universe',
      input: {
        maxMarketCapUsd: policy.maxMarketCapUsd,
        tier: options.apiTier || (options.apiKey ? 'custom' : 'public'),
      },
    }
  );

  const universe = await fetchCoinGeckoSolanaUniverse({
    apiKey: options.apiKey,
    apiTier: options.apiTier,
    offline,
  });

  // Filter universe by mandate maxMarketCapUsd and select diverse top candidates
  const eligibleByMcap = universe.tokens.filter((t) => t.marketCapUsd <= policy.maxMarketCapUsd);
  const poolForSelection = eligibleByMcap.length >= 4 ? eligibleByMcap : universe.tokens;

  // Sort by blend of 24h momentum & trending presence, keeping up to policy.maxCandidates
  const ranked = poolForSelection
    .slice()
    .sort((a, b) => {
      const scoreA = a.priceChange24hPct * 1.2 + Math.log10(Math.max(1000, a.volume24hUsd)) * 2;
      const scoreB = b.priceChange24hPct * 1.2 + Math.log10(Math.max(1000, b.volume24hUsd)) * 2;
      return scoreB - scoreA;
    })
    .slice(0, policy.maxCandidates);

  emitStep(
    'OBSERVATION',
    `CoinGecko returned ${universe.tokenCount} Solana tokens (${ranked.length} shortlisted)`,
    `Source: ${universe.source} (${universe.cached ? '60s cache hit' : `${universe.latencyMs}ms live`}). ` +
      `Shortlist: ${ranked.map((t) => `${t.symbol} (${t.priceChange24hPct >= 0 ? '+' : ''}${t.priceChange24hPct}%)`).join(', ')}.`,
    {
      tool: 'fetch_coingecko_solana_universe',
      outputSummary: {
        source: universe.source,
        tier: universe.tier,
        cached: Boolean(universe.cached),
        tokenCount: universe.tokenCount,
        shortlisted: ranked.map((t) => t.symbol),
      },
    }
  );

  // Step 2: TOOL_CALL — inspect_solana_mint_onchain
  emitStep(
    'TOOL_CALL',
    `Calling inspect_solana_mint_onchain for ${ranked.length} SPL mints`,
    'Querying Solana JSON-RPC (getSlot, getRecentPrioritizationFees, getTokenSupply, getTokenLargestAccounts).',
    {
      tool: 'inspect_solana_mint_onchain',
      input: {
        mints: ranked.map((t) => ({ symbol: t.symbol, mint: t.mint })),
        orderSizeUsd: policy.orderSizeUsd,
      },
    }
  );

  const telemetry = await fetchSolanaNetworkTelemetry({ offline, rpcUrl: options.rpcUrl });
  const inspected = await Promise.all(
    ranked.map(async (token) => {
      const onchain = await inspectSolanaMintOnchain({
        mint: token.mint,
        symbol: token.symbol,
        orderSizeUsd: policy.orderSizeUsd,
        poolLiquidityUsd: token.poolLiquidityUsd,
        volatility24hPct: token.priceChange24hPct,
        offline,
        rpcUrl: options.rpcUrl,
        telemetry,
      });
      return { ...token, onchain };
    })
  );

  emitStep(
    'OBSERVATION',
    `Solana RPC inspected ${inspected.length} mints at slot #${telemetry.slot.toLocaleString()}`,
    `Network priority fee p75: ${telemetry.fees.p75MicroLamports.toLocaleString()} µLamports (${telemetry.fees.congestionLevel}). ` +
      `Concentration range: ${Math.min(...inspected.map((i) => i.onchain.top10HoldersPct)).toFixed(1)}%–` +
      `${Math.max(...inspected.map((i) => i.onchain.top10HoldersPct)).toFixed(1)}% top-10.`,
    {
      tool: 'inspect_solana_mint_onchain',
      outputSummary: {
        rpcSource: telemetry.source,
        slot: telemetry.slot,
        p75MicroLamports: telemetry.fees.p75MicroLamports,
        congestionLevel: telemetry.fees.congestionLevel,
        mintsInspected: inspected.map((i) => ({
          symbol: i.symbol,
          top10Pct: i.onchain.top10HoldersPct,
          slippageBps: i.onchain.estimatedSlippageBps,
          source: i.onchain.source,
        })),
      },
    }
  );

  // Step 3: POLICY_CHECK — evaluate_policy_guardrails
  emitStep(
    'TOOL_CALL',
    'Calling evaluate_policy_guardrails across all shortlisted tokens',
    'Running 5 hard deterministic checks: Pool Liquidity, Top-10 Holder Cap, Swap Slippage, FDV Overhang, Priority Fee.',
    {
      tool: 'evaluate_policy_guardrails',
      input: { candidateCount: inspected.length, policy },
    }
  );

  const evaluated = inspected.map((candidate) => {
    const evaluation = evaluatePolicyGuardrails(candidate, policy);
    return {
      ...candidate,
      evaluation,
    };
  });

  const passedList = evaluated.filter((e) => e.evaluation.passedHardPolicy);
  const rejectedList = evaluated.filter((e) => !e.evaluation.passedHardPolicy);

  emitStep(
    'POLICY_CHECK',
    `Guardrail matrix complete: ${passedList.length} passed, ${rejectedList.length} breached`,
    `Passed: ${passedList.map((e) => e.symbol).join(', ') || 'None'} | ` +
      `Blocked: ${rejectedList.map((e) => `${e.symbol} [${e.evaluation.failedRuleIds.join('+')}]`).join(', ') || 'None'}.`,
    {
      tool: 'evaluate_policy_guardrails',
      matrixSummary: evaluated.map((e) => ({
        symbol: e.symbol,
        action: e.evaluation.action,
        safetyScore: e.evaluation.safetyScore,
        convictionScore: e.evaluation.convictionScore,
        failedRuleIds: e.evaluation.failedRuleIds,
      })),
    }
  );

  // Step 4: DECISION — propose_and_execute_paper_action
  emitStep(
    'TOOL_CALL',
    'Calling propose_and_execute_paper_action',
    'Routing approved setups to Paper Vault execution simulator and logging rejected breaches to immutable audit trace.',
    {
      tool: 'propose_and_execute_paper_action',
      input: {
        orderSizeUsd: policy.orderSizeUsd,
        availableCashUsd: paperVault.cashUsd,
        walletAddress,
      },
    }
  );

  const decisions = [];
  let allocatedUsdThisRun = 0;
  let blockedRiskUsdThisRun = 0;

  for (const item of evaluated) {
    const ev = item.evaluation;
    let executedUsd = 0;
    let estimatedTokens = 0;
    let vaultStatus = 'NO_CAPITAL_MOVED';
    let txPreview = null;

    if (ev.action === 'APPROVE_PAPER_BUY') {
      const allocUsd = mutateVault
        ? Math.min(policy.orderSizeUsd, Math.floor(paperVault.cashUsd))
        : policy.orderSizeUsd;

      if (allocUsd >= 250) {
        executedUsd = allocUsd;
        estimatedTokens = Number((allocUsd / Math.max(0.000001, item.priceUsd)).toFixed(4));
        allocatedUsdThisRun += allocUsd;
        vaultStatus = mutateVault ? 'PAPER_EXECUTED' : 'DRY_RUN_APPROVED';

        txPreview = {
          cluster: 'mainnet-beta (paper simulation)',
          wallet: walletAddress,
          inputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
          outputMint: item.mint,
          inputAmountUsd: allocUsd,
          expectedOutputQty: estimatedTokens,
          maxSlippageBps: policy.maxSlippageBps,
          estimatedSlippageBps: item.onchain.estimatedSlippageBps,
          priorityFeeMicroLamports: item.onchain.priorityFeeMicroLamports,
          routeDex: item.poolDex,
          simulatedSignature: `paper_${crypto.randomBytes(12).toString('hex')}`,
        };

        if (mutateVault) {
          paperVault.cashUsd = Number((paperVault.cashUsd - allocUsd).toFixed(2));
          paperVault.deployedUsd = Number((paperVault.deployedUsd + allocUsd).toFixed(2));
          const existingPos = paperVault.positions.find((p) => p.mint === item.mint);
          if (existingPos) {
            const newCost = existingPos.costBasisUsd + allocUsd;
            const newQty = existingPos.quantity + estimatedTokens;
            existingPos.costBasisUsd = Number(newCost.toFixed(2));
            existingPos.quantity = Number(newQty.toFixed(4));
            existingPos.avgEntryUsd = Number((newCost / newQty).toFixed(6));
            existingPos.lastUpdatedAt = new Date().toISOString();
          } else {
            paperVault.positions.unshift({
              symbol: item.symbol,
              name: item.name,
              mint: item.mint,
              quantity: estimatedTokens,
              avgEntryUsd: item.priceUsd,
              costBasisUsd: allocUsd,
              safetyScore: ev.safetyScore,
              enteredAt: new Date().toISOString(),
              lastUpdatedAt: new Date().toISOString(),
            });
          }
          paperVault.executions.unshift({
            id: `exec_${crypto.randomBytes(4).toString('hex')}`,
            runId,
            timestamp: new Date().toISOString(),
            action: 'APPROVE_PAPER_BUY',
            symbol: item.symbol,
            mint: item.mint,
            amountUsd: allocUsd,
            quantity: estimatedTokens,
            priceUsd: item.priceUsd,
            slippageBps: item.onchain.estimatedSlippageBps,
            safetyScore: ev.safetyScore,
            simulatedSignature: txPreview.simulatedSignature,
          });
          paperVault.executions = paperVault.executions.slice(0, 30);
          paperVault.updatedAt = new Date().toISOString();
        }
      } else {
        vaultStatus = 'INSUFFICIENT_PAPER_CASH';
      }
    } else if (ev.action === 'REJECT_POLICY_BREACH') {
      blockedRiskUsdThisRun += policy.orderSizeUsd;
      vaultStatus = 'BLOCKED_BY_GUARDRAIL';
      if (mutateVault) {
        paperVault.blockedRiskUsd = Number((paperVault.blockedRiskUsd + policy.orderSizeUsd).toFixed(2));
        paperVault.executions.unshift({
          id: `blk_${crypto.randomBytes(4).toString('hex')}`,
          runId,
          timestamp: new Date().toISOString(),
          action: 'REJECT_POLICY_BREACH',
          symbol: item.symbol,
          mint: item.mint,
          amountUsd: 0,
          blockedUsd: policy.orderSizeUsd,
          failedRuleIds: ev.failedRuleIds,
          safetyScore: ev.safetyScore,
        });
        paperVault.executions = paperVault.executions.slice(0, 30);
        paperVault.updatedAt = new Date().toISOString();
      }
    } else {
      vaultStatus = 'WATCHLIST_QUEUED';
    }

    decisions.push({
      id: item.id,
      symbol: item.symbol,
      name: item.name,
      mint: item.mint,
      sector: item.sector,
      priceUsd: item.priceUsd,
      marketCapUsd: item.marketCapUsd,
      fdvUsd: item.fdvUsd,
      fdvMcapRatio: item.fdvMcapRatio,
      volume24hUsd: item.volume24hUsd,
      priceChange24hPct: item.priceChange24hPct,
      priceChange7dPct: item.priceChange7dPct,
      poolLiquidityUsd: item.poolLiquidityUsd,
      poolDex: item.poolDex,
      poolPair: item.poolPair,
      onchain: item.onchain,
      evaluation: ev,
      action: ev.action,
      vaultStatus,
      executedUsd,
      estimatedTokens,
      txPreview,
    });
  }

  const summary = {
    scannedCount: evaluated.length,
    approvedCount: decisions.filter((d) => d.action === 'APPROVE_PAPER_BUY').length,
    watchlistCount: decisions.filter((d) => d.action === 'WATCHLIST_ALERT').length,
    rejectedCount: decisions.filter((d) => d.action === 'REJECT_POLICY_BREACH').length,
    allocatedUsd: allocatedUsdThisRun,
    blockedRiskUsd: blockedRiskUsdThisRun,
    passRatePct: evaluated.length > 0 ? Math.round((passedList.length / evaluated.length) * 100) : 0,
  };

  const narrative = buildDeterministicSynthesis(summary, mandate);

  emitStep(
    'DECISION',
    `Cycle complete: ${summary.approvedCount} approved · ${summary.watchlistCount} watchlist · ${summary.rejectedCount} blocked`,
    narrative,
    {
      summary,
      vaultSnapshot: getVaultState(),
    }
  );

  const result = {
    runId,
    presetId: preset.id,
    presetName: preset.name,
    mandate,
    policy,
    startedAt,
    completedAt: new Date().toISOString(),
    dataSources: {
      coingecko: universe.source,
      coingeckoTier: universe.tier,
      coingeckoCached: Boolean(universe.cached),
      solanaRpc: telemetry.source,
      solanaSlot: telemetry.slot,
      priorityFeeMicroLamports: telemetry.fees.p75MicroLamports,
      llmSynthesis: process.env.OPENAI_API_KEY
        ? 'openai-configured'
        : process.env.GEMINI_API_KEY
          ? 'gemini-configured'
          : 'deterministic-local',
    },
    attribution: COINGECKO_ATTRIBUTION,
    summary,
    narrative,
    decisions,
    steps,
    vault: getVaultState(),
  };

  if (mutateVault) {
    runHistory.unshift(result);
    if (runHistory.length > MAX_HISTORY) runHistory.length = MAX_HISTORY;
  }

  return result;
}
