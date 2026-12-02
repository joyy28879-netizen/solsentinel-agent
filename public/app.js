/**
 * SolSentinel Agent — Vanilla ES2022 Mission-Control Frontend
 * Zero external dependencies. Features:
 * - Live SSE streaming autonomous cycle (THINK -> TOOL_CALL -> OBSERVATION -> POLICY_CHECK -> DECISION)
 * - Interactive SVG Guardrail Pass/Fail Matrix & Risk vs Conviction Map
 * - In-memory CoinGecko API Key drawer (zero persistence to disk/cookies/localStorage)
 * - Interactive MCP JSON-RPC 2.0 Tool Playground
 * - Phantom / Solflare wallet detection + Paper Vault simulation preview
 */

const state = {
  presets: [],
  activePresetId: 'longtail-alpha',
  latestRun: null,
  vault: null,
  mcpTools: [],
  // Strictly in-memory CoinGecko key (never persisted anywhere)
  cgApiKey: '',
  cgApiTier: 'demo',
  walletAddress: 'So1Sent1neLPreviewVault11111111111111111111',
  walletConnectedMode: 'preview',
  isRunning: false,
};

const MCP_SAMPLE_ARGS = {
  fetch_coingecko_solana_universe: {
    maxMarketCapUsd: 500000000,
  },
  inspect_solana_mint_onchain: {
    mint: 'DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7',
    symbol: 'DRIFT',
    orderSizeUsd: 2500,
    poolLiquidityUsd: 6850000,
  },
  evaluate_policy_guardrails: {
    symbol: 'SPULSE',
    poolLiquidityUsd: 215000,
    top10HoldersPct: 61.8,
    estimatedSlippageBps: 280,
    fdvMcapRatio: 7.51,
    priorityFeeMicroLamports: 34200,
    priceChange24hPct: 34.6,
  },
  run_autonomous_agent_cycle: {
    presetId: 'longtail-alpha',
    mutateVault: false,
  },
};

const $ = (id) => document.getElementById(id);

function fmtUsd(n, compact = false) {
  const num = Number(n || 0);
  if (compact) {
    if (Math.abs(num) >= 1e9) return `$${(num / 1e9).toFixed(2)}B`;
    if (Math.abs(num) >= 1e6) return `$${(num / 1e6).toFixed(2)}M`;
    if (Math.abs(num) >= 1e3) return `$${(num / 1e3).toFixed(0)}K`;
  }
  return `$${Math.round(num).toLocaleString()}`;
}

function fmtPrice(p) {
  const num = Number(p || 0);
  if (num >= 1) return `$${num.toFixed(2)}`;
  if (num >= 0.01) return `$${num.toFixed(4)}`;
  return `$${num.toFixed(6)}`;
}

function escHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function switchView(viewName) {
  const valid = ['agent', 'trace', 'mcp'].includes(viewName) ? viewName : 'agent';
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.view === valid;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${valid}`);
  });
}

function getPolicyFromSliders() {
  return {
    maxTop10ConcentrationPct: Number($('slider-concentration').value),
    minLiquidityUsd: Number($('slider-liquidity').value),
    maxSlippageBps: Number($('slider-slippage').value),
    maxFdvMcapRatio: Number($('slider-fdv').value),
    orderSizeUsd: Number($('slider-order').value),
  };
}

function syncSliderLabels() {
  $('val-concentration').textContent = `${$('slider-concentration').value}%`;
  const liq = Number($('slider-liquidity').value);
  $('val-liquidity').textContent = liq >= 1_000_000 ? `$${(liq / 1_000_000).toFixed(1)}M` : `$${Math.round(liq / 1000)}K`;
  $('val-slippage').textContent = `${$('slider-slippage').value} bps`;
  $('val-fdv').textContent = `${Number($('slider-fdv').value).toFixed(1)}x`;
  $('val-order').textContent = fmtUsd($('slider-order').value);
}

function applyPreset(presetId) {
  const preset = state.presets.find((p) => p.id === presetId) || state.presets[0];
  if (!preset) return;
  state.activePresetId = preset.id;
  $('mandate-input').value = preset.description;
  $('slider-concentration').value = Math.min(75, Math.max(15, preset.policy.maxTop10ConcentrationPct));
  $('slider-liquidity').value = Math.min(5_000_000, Math.max(100_000, preset.policy.minLiquidityUsd));
  $('slider-slippage').value = Math.min(400, Math.max(30, preset.policy.maxSlippageBps));
  $('slider-fdv').value = Math.min(12, Math.max(1.5, preset.policy.maxFdvMcapRatio));
  $('slider-order').value = Math.min(5000, Math.max(500, preset.policy.orderSizeUsd));
  syncSliderLabels();

  document.querySelectorAll('.preset-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.presetId === preset.id);
  });
}

function renderPresets() {
  const container = $('preset-pills');
  container.innerHTML = state.presets
    .map(
      (p) =>
        `<button class="preset-pill ${p.id === state.activePresetId ? 'active' : ''}" data-preset-id="${escHtml(p.id)}">${escHtml(p.name.split(' ').slice(0, 2).join(' '))}</button>`
    )
    .join('');

  container.querySelectorAll('.preset-pill').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.presetId));
  });
}

function updatePipelinePhase(activePhase, completedPhases = []) {
  const order = ['THINK', 'TOOL_CALL', 'OBSERVATION', 'POLICY_CHECK', 'DECISION'];
  const activeIdx = order.indexOf(activePhase);
  document.querySelectorAll('.pipe-step').forEach((el) => {
    const ph = el.dataset.phase;
    const idx = order.indexOf(ph);
    el.classList.remove('active', 'done');
    if (completedPhases.includes(ph) || (activeIdx >= 0 && idx < activeIdx)) {
      el.classList.add('done');
    } else if (ph === activePhase) {
      el.classList.add('active');
    }
  });
}

function renderTelemetry(telemetry) {
  if (!telemetry) return;
  $('telemetry-slot').textContent = `Slot #${Number(telemetry.slot).toLocaleString()}`;
  const fee = telemetry.fees?.p75MicroLamports ?? 0;
  $('telemetry-fee').textContent = `${Number(fee).toLocaleString()} µL (${telemetry.source === 'solana-rpc-live' ? 'LIVE' : 'SNAP'})`;
}

function renderVaultAndKpis(run, vault) {
  const v = vault || run?.vault;
  if (v) {
    $('kpi-nav').textContent = fmtUsd(v.totalNavUsd);
    $('kpi-cash-sub').textContent = `Cash: ${fmtUsd(v.cashUsd)} · Deployed: ${fmtUsd(v.deployedUsd)}`;
  }
  if (run?.summary) {
    const s = run.summary;
    $('kpi-approved').textContent = String(s.approvedCount);
    $('kpi-approved-sub').textContent = `${fmtUsd(s.allocatedUsd)} allocated this cycle`;
    $('kpi-rejected').textContent = String(s.rejectedCount);
    $('kpi-blocked-sub').textContent = `${fmtUsd(v?.blockedRiskUsd ?? s.blockedRiskUsd)} total risk prevented`;
    $('kpi-passrate').textContent = `${s.passRatePct}%`;
    $('kpi-watchlist-sub').textContent = `${s.watchlistCount} watchlist · ${s.scannedCount} scanned`;
  }

  // Vault audit table
  const tbody = $('vault-log-body');
  const rows = v?.executions || [];
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">No executions recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .slice(0, 8)
    .map((ex) => {
      const time = new Date(ex.timestamp).toLocaleTimeString([], { hour12: false });
      const isBuy = ex.action === 'APPROVE_PAPER_BUY';
      const badgeCls = isBuy ? 'badge-emerald' : 'badge-rose';
      const amtText = isBuy
        ? `<span style="color:var(--emerald)">+${fmtUsd(ex.amountUsd)}</span> (${Number(ex.quantity).toLocaleString()} ${escHtml(ex.symbol)})`
        : `<span style="color:var(--rose)">Blocked ${fmtUsd(ex.blockedUsd || 0)}</span>`;
      const detail = isBuy
        ? `<span class="mono" style="color:var(--text-muted)">${escHtml((ex.simulatedSignature || '').slice(0, 18))}…</span>`
        : `<span class="mono" style="color:#fda4af">${escHtml((ex.failedRuleIds || []).join(', '))}</span>`;
      return `
        <tr>
          <td class="mono">${escHtml(time)}</td>
          <td><strong>${escHtml(ex.symbol)}</strong></td>
          <td><span class="badge ${badgeCls}">${escHtml(ex.action)}</span></td>
          <td class="mono">${amtText}</td>
          <td class="mono">${ex.slippageBps != null ? `${ex.slippageBps} bps` : '—'}</td>
          <td class="mono">${ex.safetyScore}/100</td>
          <td>${detail}</td>
        </tr>
      `;
    })
    .join('');
}

function renderDecisions(run) {
  const grid = $('decisions-grid');
  if (!run?.decisions?.length) {
    grid.innerHTML = '<div class="muted-label">No decisions yet.</div>';
    return;
  }

  $('decision-count-label').textContent = `${run.decisions.length} Solana mints inspected · ${run.dataSources.coingecko}`;
  $('run-id-label').textContent = run.runId;
  $('narrative-output').textContent = run.narrative;
  $('cg-tier-pill').textContent = (run.dataSources.coingeckoTier || 'public').toUpperCase();

  $('provenance-row').innerHTML = [
    `CG: ${run.dataSources.coingecko}`,
    `RPC: ${run.dataSources.solanaRpc}`,
    `Slot: #${Number(run.dataSources.solanaSlot).toLocaleString()}`,
    `Policy: Deterministic`,
  ]
    .map((txt) => `<span class="prov-chip">${escHtml(txt)}</span>`)
    .join('');

  // Populate latest tx preview in wallet modal
  const firstApproved = run.decisions.find((d) => d.txPreview);
  if (firstApproved) {
    $('tx-preview-json').textContent = JSON.stringify(firstApproved.txPreview, null, 2);
  }

  grid.innerHTML = run.decisions
    .map((d) => {
      const actClass =
        d.action === 'APPROVE_PAPER_BUY'
          ? 'act-approve'
          : d.action === 'WATCHLIST_ALERT'
            ? 'act-watchlist'
            : 'act-reject';
      const badgeClass =
        d.action === 'APPROVE_PAPER_BUY'
          ? 'badge-emerald'
          : d.action === 'WATCHLIST_ALERT'
            ? 'badge-amber'
            : 'badge-rose';

      const concCheck = d.evaluation.checks.find((c) => c.id === 'MAX_CONCENTRATION');
      const slipCheck = d.evaluation.checks.find((c) => c.id === 'MAX_SLIPPAGE');
      const liqCheck = d.evaluation.checks.find((c) => c.id === 'MIN_LIQUIDITY');
      const clsFor = (st) => (st === 'FAIL' ? 'bad' : st === 'WARN' ? 'warn' : 'ok');

      return `
        <article class="decision-card ${actClass}">
          <div class="dc-top">
            <div>
              <div class="dc-sym">${escHtml(d.symbol)} <span class="mono" style="font-size:11.5px;color:var(--text-muted)">${fmtPrice(d.priceUsd)}</span></div>
              <div class="dc-meta">${escHtml(d.sector)} · ${escHtml(d.poolDex)}</div>
            </div>
            <span class="badge ${badgeClass}">${escHtml(d.action.replaceAll('_', ' '))}</span>
          </div>

          <div class="dc-metrics">
            <div>
              <span class="dc-m-label">Top-10 Cap</span>
              <span class="dc-m-val ${clsFor(concCheck?.status)}">${d.onchain.top10HoldersPct.toFixed(1)}%</span>
            </div>
            <div>
              <span class="dc-m-label">Slippage</span>
              <span class="dc-m-val ${clsFor(slipCheck?.status)}">${d.onchain.estimatedSlippageBps} bps</span>
            </div>
            <div>
              <span class="dc-m-label">Pool TVL</span>
              <span class="dc-m-val ${clsFor(liqCheck?.status)}">${fmtUsd(d.poolLiquidityUsd, true)}</span>
            </div>
          </div>

          <div class="dc-scores mono">
            <span>24h: <strong style="color:${d.priceChange24hPct >= 0 ? 'var(--emerald)' : 'var(--rose)'}">${d.priceChange24hPct >= 0 ? '+' : ''}${d.priceChange24hPct.toFixed(1)}%</strong></span>
            <span>Safety: <strong>${d.evaluation.safetyScore}</strong></span>
            <span>Conv: <strong>${d.evaluation.convictionScore}</strong></span>
            <span>FDV: <strong>${d.fdvMcapRatio}x</strong></span>
          </div>

          <p class="dc-rationale">${escHtml(d.evaluation.rationale)}</p>

          <div class="dc-footer">
            <span class="mono" style="color:var(--text-muted)">${escHtml(d.mint.slice(0, 6))}…${escHtml(d.mint.slice(-4))}</span>
            ${
              d.txPreview
                ? `<button class="btn-link preview-tx-btn" data-symbol="${escHtml(d.symbol)}">Tx Preview (${fmtUsd(d.executedUsd)})</button>`
                : `<span class="mono" style="color:var(--text-muted)">${escHtml(d.vaultStatus)}</span>`
            }
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('.preview-tx-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sym = btn.dataset.symbol;
      const match = run.decisions.find((d) => d.symbol === sym);
      if (match?.txPreview) {
        $('tx-preview-json').textContent = JSON.stringify(match.txPreview, null, 2);
        $('wallet-modal-backdrop').classList.remove('hidden');
      }
    });
  });
}

/**
 * Render Interactive SVG Guardrail Pass / Fail Matrix
 */
function renderSvgMatrix(run) {
  const el = $('svg-matrix-container');
  const decisions = run?.decisions || [];
  if (!decisions.length) {
    el.innerHTML = '<div class="muted-label">Run an autonomous cycle to populate the guardrail matrix.</div>';
    return;
  }

  const cols = [
    { id: 'MIN_LIQUIDITY', label: 'Pool TVL' },
    { id: 'MAX_CONCENTRATION', label: 'Top-10 %' },
    { id: 'MAX_SLIPPAGE', label: 'Slippage' },
    { id: 'MAX_FDV_OVERHANG', label: 'FDV/MCap' },
    { id: 'MAX_PRIORITY_FEE', label: 'Priority Fee' },
  ];

  const leftPad = 94;
  const colW = 104;
  const actionW = 114;
  const rowH = 38;
  const headerH = 34;
  const width = leftPad + cols.length * colW + actionW + 12;
  const height = headerH + decisions.length * rowH + 14;

  const palette = {
    PASS: { fill: 'rgba(20,241,149,0.16)', stroke: 'rgba(20,241,149,0.5)', text: '#14f195' },
    WARN: { fill: 'rgba(245,158,11,0.18)', stroke: 'rgba(245,158,11,0.55)', text: '#fcd34d' },
    FAIL: { fill: 'rgba(251,113,133,0.18)', stroke: 'rgba(251,113,133,0.55)', text: '#fda4af' },
  };

  let svg = `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Guardrail Pass Fail Matrix">`;
  svg += `<rect width="${width}" height="${height}" rx="10" fill="#070c16" stroke="rgba(148,163,184,0.15)" />`;

  // Column headers
  svg += `<text x="14" y="22" fill="#8ea1bc" font-size="11" font-weight="700" font-family="Inter, sans-serif">TOKEN</text>`;
  cols.forEach((c, ci) => {
    const cx = leftPad + ci * colW + colW / 2;
    svg += `<text x="${cx}" y="22" text-anchor="middle" fill="#8ea1bc" font-size="11" font-weight="700" font-family="Inter, sans-serif">${escHtml(c.label)}</text>`;
  });
  const actHeaderX = leftPad + cols.length * colW + actionW / 2;
  svg += `<text x="${actHeaderX}" y="22" text-anchor="middle" fill="#8ea1bc" font-size="11" font-weight="700" font-family="Inter, sans-serif">DECISION</text>`;

  decisions.forEach((d, ri) => {
    const y = headerH + ri * rowH;
    svg += `<line x1="10" y1="${y}" x2="${width - 10}" y2="${y}" stroke="rgba(148,163,184,0.1)" />`;
    svg += `<text x="14" y="${y + 23}" fill="#e6edf7" font-size="12.5" font-weight="800" font-family="JetBrains Mono, monospace">${escHtml(d.symbol)}</text>`;

    cols.forEach((c, ci) => {
      const chk = d.evaluation.checks.find((x) => x.id === c.id);
      const st = chk?.status || 'PASS';
      const p = palette[st] || palette.PASS;
      const x = leftPad + ci * colW + 5;
      const cellW = colW - 10;
      let valLabel = '';
      if (c.id === 'MIN_LIQUIDITY') valLabel = fmtUsd(chk?.observed, true);
      else if (c.id === 'MAX_CONCENTRATION') valLabel = `${Number(chk?.observed || 0).toFixed(1)}%`;
      else if (c.id === 'MAX_SLIPPAGE') valLabel = `${chk?.observed} bps`;
      else if (c.id === 'MAX_FDV_OVERHANG') valLabel = `${chk?.observed}x`;
      else if (c.id === 'MAX_PRIORITY_FEE') valLabel = `${Math.round(Number(chk?.observed || 0) / 1000)}k µL`;

      svg += `<g>
        <title>${escHtml(d.symbol)} — ${escHtml(chk?.label)}: ${escHtml(chk?.detail)} (${st})</title>
        <rect x="${x}" y="${y + 6}" width="${cellW}" height="${rowH - 12}" rx="6" fill="${p.fill}" stroke="${p.stroke}" />
        <text x="${x + cellW / 2}" y="${y + 23}" text-anchor="middle" fill="${p.text}" font-size="11" font-weight="700" font-family="JetBrains Mono, monospace">${escHtml(valLabel)}</text>
      </g>`;
    });

    const actX = leftPad + cols.length * colW + 6;
    const actCellW = actionW - 10;
    const actColor =
      d.action === 'APPROVE_PAPER_BUY'
        ? palette.PASS
        : d.action === 'WATCHLIST_ALERT'
          ? palette.WARN
          : palette.FAIL;
    const shortAct =
      d.action === 'APPROVE_PAPER_BUY' ? 'APPROVE' : d.action === 'WATCHLIST_ALERT' ? 'WATCHLIST' : 'BLOCKED';

    svg += `<rect x="${actX}" y="${y + 6}" width="${actCellW}" height="${rowH - 12}" rx="6" fill="${actColor.fill}" stroke="${actColor.stroke}" />`;
    svg += `<text x="${actX + actCellW / 2}" y="${y + 23}" text-anchor="middle" fill="${actColor.text}" font-size="10.5" font-weight="800" font-family="JetBrains Mono, monospace">${shortAct}</text>`;
  });

  svg += '</svg>';
  el.innerHTML = svg;
}

/**
 * Render Interactive SVG Risk (Safety Score) vs Conviction Scatter Map
 */
function renderSvgScatter(run) {
  const el = $('svg-scatter-container');
  const decisions = run?.decisions || [];
  if (!decisions.length) {
    el.innerHTML = '<div class="muted-label">Run an autonomous cycle to plot safety vs conviction.</div>';
    return;
  }

  const w = 520;
  const h = 294;
  const padL = 46;
  const padR = 24;
  const padT = 22;
  const padB = 38;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const sx = (score) => padL + (Math.max(0, Math.min(100, score)) / 100) * plotW;
  const sy = (conv) => padT + plotH - (Math.max(0, Math.min(100, conv)) / 100) * plotH;

  // Approval zone: Safety >= 65 and Conviction >= 58
  const zoneX = sx(65);
  const zoneY = sy(100);
  const zoneW = sx(100) - zoneX;
  const zoneH = sy(58) - zoneY;

  let svg = `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Safety vs Conviction Decision Map">`;
  svg += `<rect width="${w}" height="${h}" rx="10" fill="#070c16" stroke="rgba(148,163,184,0.15)" />`;

  // Grid lines
  for (const tick of [20, 40, 60, 80, 100]) {
    const gx = sx(tick);
    const gy = sy(tick);
    svg += `<line x1="${gx}" y1="${padT}" x2="${gx}" y2="${padT + plotH}" stroke="rgba(148,163,184,0.1)" />`;
    svg += `<line x1="${padL}" y1="${gy}" x2="${padL + plotW}" y2="${gy}" stroke="rgba(148,163,184,0.1)" />`;
    svg += `<text x="${gx}" y="${h - 18}" text-anchor="middle" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${tick}</text>`;
    svg += `<text x="${padL - 8}" y="${gy + 3}" text-anchor="end" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${tick}</text>`;
  }

  // Shaded approval zone
  svg += `<rect x="${zoneX}" y="${zoneY}" width="${zoneW}" height="${zoneH}" fill="rgba(20,241,149,0.08)" stroke="rgba(20,241,149,0.35)" stroke-dasharray="4 3" rx="4" />`;
  svg += `<text x="${zoneX + 6}" y="${zoneY + zoneH - 6}" fill="#14f195" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace">POLICY APPROVAL ZONE</text>`;

  // Axis titles
  svg += `<text x="${padL + plotW / 2}" y="${h - 4}" text-anchor="middle" fill="#8ea1bc" font-size="10.5" font-weight="600">Solana On-Chain Safety Score (0–100) →</text>`;
  svg += `<text x="14" y="${padT + plotH / 2}" text-anchor="middle" fill="#8ea1bc" font-size="10.5" font-weight="600" transform="rotate(-90 14 ${padT + plotH / 2})">Momentum Conviction →</text>`;

  // Plot token bubbles with simple label collision avoidance
  const placedLabels = [];
  decisions.forEach((d) => {
    const cx = sx(d.evaluation.safetyScore);
    const cy = sy(d.evaluation.convictionScore);
    const color =
      d.action === 'APPROVE_PAPER_BUY'
        ? '#14f195'
        : d.action === 'WATCHLIST_ALERT'
          ? '#f59e0b'
          : '#fb7185';
    const r = Math.max(7, Math.min(13, Math.log10(Math.max(1e5, d.poolLiquidityUsd)) * 1.8));
    let lx = cx;
    let ly = cy - r - 5;
    let anchor = 'middle';
    if (cx < padL + 26) {
      lx = cx + r + 5;
      ly = cy + 4;
      anchor = 'start';
    } else if (cx > padL + plotW - 26) {
      lx = cx - r - 5;
      ly = cy + 4;
      anchor = 'end';
    }
    for (const prev of placedLabels) {
      if (Math.abs(prev.x - lx) < 42 && Math.abs(prev.y - ly) < 13) {
        ly = prev.y + 14;
      }
    }
    placedLabels.push({ x: lx, y: ly });

    svg += `<g>
      <title>${escHtml(d.symbol)}: Safety ${d.evaluation.safetyScore}, Conviction ${d.evaluation.convictionScore}, Action ${d.action}</title>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" fill-opacity="0.28" stroke="${color}" stroke-width="2" />
      <text x="${lx}" y="${ly}" text-anchor="${anchor}" fill="#e6edf7" font-size="10.5" font-weight="800" font-family="JetBrains Mono, monospace">${escHtml(d.symbol)}</text>
    </g>`;
  });

  svg += '</svg>';
  el.innerHTML = svg;
}

function renderTraceTimeline(steps = []) {
  const container = $('trace-timeline');
  $('trace-step-count').textContent = `${steps.length} trace events`;
  if (!steps.length) {
    container.innerHTML = '<div class="muted-label">No trace steps recorded yet.</div>';
    return;
  }

  const badgeByPhase = {
    THINK: 'badge-purple',
    TOOL_CALL: 'badge-cyan',
    OBSERVATION: 'badge-emerald',
    POLICY_CHECK: 'badge-amber',
    DECISION: 'badge-emerald',
  };

  container.innerHTML = steps
    .map((s) => {
      const t = new Date(s.timestamp).toLocaleTimeString([], { hour12: false });
      const { seq, phase, title, detail, timestamp, ...rest } = s;
      const hasPayload = Object.keys(rest).length > 0;
      return `
        <div class="trace-item">
          <div class="trace-item-head">
            <div class="trace-item-left">
              <span class="trace-seq">#${String(seq).padStart(2, '0')}</span>
              <span class="badge ${badgeByPhase[phase] || 'badge-cyan'}">${escHtml(phase)}</span>
              <span class="trace-title">${escHtml(title)}</span>
            </div>
            <span class="mono muted-label">${escHtml(t)}</span>
          </div>
          <p class="trace-detail">${escHtml(detail)}</p>
          ${
            hasPayload
              ? `<details class="trace-json-details">
                  <summary>Inspect JSON payload</summary>
                  <pre class="mono">${escHtml(JSON.stringify(rest, null, 2))}</pre>
                </details>`
              : ''
          }
        </div>
      `;
    })
    .join('');
}

function applyRunToUi(run) {
  state.latestRun = run;
  state.vault = run.vault;
  renderVaultAndKpis(run, run.vault);
  renderDecisions(run);
  renderSvgMatrix(run);
  renderSvgScatter(run);
  renderTraceTimeline(run.steps);
  updatePipelinePhase('DECISION', ['THINK', 'TOOL_CALL', 'OBSERVATION', 'POLICY_CHECK', 'DECISION']);
  $('cycle-status-badge').textContent = 'COMPLETE';
}

async function runAutonomousCycleLive() {
  if (state.isRunning) return;
  state.isRunning = true;
  const runBtn = $('run-cycle-btn');
  runBtn.disabled = true;
  $('cycle-status-badge').textContent = 'STREAMING…';
  updatePipelinePhase('THINK', []);

  const policy = getPolicyFromSliders();
  const mandate = $('mandate-input').value.trim();

  // If user configured an in-memory CoinGecko key, use POST with headers so key stays out of URL query strings
  if (state.cgApiKey) {
    try {
      updatePipelinePhase('TOOL_CALL', ['THINK']);
      const res = await fetch('/api/agent/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-cg-api-key': state.cgApiKey,
          'x-cg-api-tier': state.cgApiTier,
        },
        body: JSON.stringify({
          presetId: state.activePresetId,
          mandate,
          policy,
          walletAddress: state.walletAddress,
        }),
      });
      const run = await res.json();
      applyRunToUi(run);
    } catch (err) {
      $('narrative-output').textContent = `Cycle error: ${err.message}`;
    } finally {
      state.isRunning = false;
      runBtn.disabled = false;
    }
    return;
  }

  // Stream step-by-step trace via Server-Sent Events
  const params = new URLSearchParams({
    presetId: state.activePresetId,
    mandate,
    policy: JSON.stringify(policy),
    walletAddress: state.walletAddress,
  });

  const liveSteps = [];
  const completedPhases = [];

  await new Promise((resolve) => {
    const es = new EventSource(`/api/agent/run/stream?${params.toString()}`);

    es.addEventListener('step', (ev) => {
      const step = JSON.parse(ev.data);
      liveSteps.push(step);
      if (!completedPhases.includes(step.phase)) {
        updatePipelinePhase(step.phase, completedPhases);
        completedPhases.push(step.phase);
      }
      renderTraceTimeline(liveSteps);
    });

    es.addEventListener('complete', (ev) => {
      const run = JSON.parse(ev.data);
      es.close();
      applyRunToUi(run);
      resolve();
    });

    es.addEventListener('error', () => {
      es.close();
      resolve();
    });
  });

  state.isRunning = false;
  runBtn.disabled = false;
}

/* ==================== MCP PLAYGROUND ==================== */
function renderMcpTools() {
  const listEl = $('mcp-tool-list');
  const selEl = $('mcp-tool-select');
  $('mcp-tool-count').textContent = `${state.mcpTools.length} tools`;

  listEl.innerHTML = state.mcpTools
    .map(
      (t, idx) => `
      <button class="mcp-tool-card ${idx === 0 ? 'active' : ''}" data-tool="${escHtml(t.name)}">
        <div class="mcp-tool-name">${escHtml(t.name)}</div>
        <div class="mcp-tool-desc">${escHtml(t.description)}</div>
      </button>
    `
    )
    .join('');

  selEl.innerHTML = state.mcpTools
    .map((t) => `<option value="${escHtml(t.name)}">${escHtml(t.name)}</option>`)
    .join('');

  const selectTool = (name) => {
    $('mcp-method-select').value = 'tools/call';
    selEl.value = name;
    $('mcp-args-input').value = JSON.stringify(MCP_SAMPLE_ARGS[name] || {}, null, 2);
    listEl.querySelectorAll('.mcp-tool-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.tool === name);
    });
    updateMcpRequestPreview();
  };

  listEl.querySelectorAll('.mcp-tool-card').forEach((btn) => {
    btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  });

  selEl.addEventListener('change', () => selectTool(selEl.value));
  if (state.mcpTools[0]) selectTool(state.mcpTools[0].name);
}

function buildMcpPayload() {
  const method = $('mcp-method-select').value;
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
  }
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'solsentinel-playground', version: '1.0.0' } },
    };
  }
  let parsedArgs = {};
  try {
    parsedArgs = JSON.parse($('mcp-args-input').value || '{}');
  } catch {
    parsedArgs = { _parseError: 'Invalid JSON arguments' };
  }
  return {
    jsonrpc: '2.0',
    id: Date.now(),
    method: 'tools/call',
    params: {
      name: $('mcp-tool-select').value,
      arguments: parsedArgs,
    },
  };
}

function updateMcpRequestPreview() {
  const isCall = $('mcp-method-select').value === 'tools/call';
  $('mcp-tool-select-wrap').style.opacity = isCall ? '1' : '0.45';
  $('mcp-request-preview').textContent = JSON.stringify(buildMcpPayload(), null, 2);
}

async function executeMcpRequest() {
  const payload = buildMcpPayload();
  $('mcp-request-preview').textContent = JSON.stringify(payload, null, 2);
  $('mcp-response-status').textContent = 'Calling…';
  const started = performance.now();

  const headers = { 'Content-Type': 'application/json' };
  if (state.cgApiKey) {
    headers['x-cg-api-key'] = state.cgApiKey;
    headers['x-cg-api-tier'] = state.cgApiTier;
  }

  try {
    const res = await fetch('/api/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    const ms = Math.round(performance.now() - started);
    $('mcp-latency-label').textContent = `${ms} ms · HTTP ${res.status}`;
    $('mcp-response-status').textContent = data.error ? `RPC Error ${data.error.code}` : '200 OK · JSON-RPC 2.0';
    $('mcp-response-output').textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    $('mcp-response-status').textContent = 'Network Error';
    $('mcp-response-output').textContent = err.message;
  }
}

/* ==================== COINGECKO IN-MEMORY KEY DRAWER ==================== */
function initCoinGeckoDrawer() {
  const backdrop = $('cg-drawer-backdrop');
  const open = () => backdrop.classList.remove('hidden');
  const close = () => backdrop.classList.add('hidden');

  $('open-cg-drawer').addEventListener('click', open);
  $('close-cg-drawer').addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  $('test-cg-key-btn').addEventListener('click', async () => {
    const apiKey = $('cg-key-input').value.trim();
    const tier = $('cg-tier-select').value;
    const resultEl = $('cg-test-result');
    resultEl.className = 'test-result';
    resultEl.textContent = 'Testing key in memory against CoinGecko /ping…';

    try {
      const res = await fetch('/api/test-coingecko-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, tier }),
      });
      const data = await res.json();
      if (data.ok) {
        state.cgApiKey = apiKey;
        state.cgApiTier = data.tier || tier;
        $('cg-tier-pill').textContent = `${state.cgApiTier.toUpperCase()} (MEM)`;
        resultEl.className = 'test-result ok';
        resultEl.textContent = `✓ ${data.message} (${data.latencyMs}ms · ${data.geckoSays})`;
      } else {
        resultEl.className = 'test-result err';
        resultEl.textContent = `✕ ${data.message}`;
      }
    } catch (err) {
      resultEl.className = 'test-result err';
      resultEl.textContent = `✕ ${err.message}`;
    }
  });

  $('clear-cg-key-btn').addEventListener('click', () => {
    state.cgApiKey = '';
    $('cg-key-input').value = '';
    $('cg-tier-pill').textContent = 'PUBLIC';
    const resultEl = $('cg-test-result');
    resultEl.className = 'test-result ok';
    resultEl.textContent = 'Cleared in-memory CoinGecko API key. Reverted to Public API tier.';
  });
}

/* ==================== WALLET PREVIEW MODAL ==================== */
function initWalletModal() {
  const backdrop = $('wallet-modal-backdrop');
  const open = () => backdrop.classList.remove('hidden');
  const close = () => backdrop.classList.add('hidden');

  $('open-wallet-modal').addEventListener('click', open);
  $('close-wallet-modal').addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  $('connect-phantom-btn').addEventListener('click', async () => {
    const provider = window.solana || window.solflare;
    if (!provider) {
      $('wallet-msg').textContent =
        'No browser wallet extension detected (Phantom/Solflare). Continuing safely in Paper Vault Simulation mode.';
      return;
    }
    try {
      const resp = await provider.connect();
      const pubkey = resp?.publicKey?.toString() || provider.publicKey?.toString();
      if (pubkey) {
        state.walletAddress = pubkey;
        state.walletConnectedMode = 'connected';
        $('modal-wallet-address').textContent = pubkey;
        $('modal-wallet-mode').textContent = 'WALLET CONNECTED (PAPER-GATED)';
        $('wallet-label').textContent = `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
        $('wallet-msg').textContent = 'Wallet connected for address attribution & unsigned swap previews.';
      }
    } catch (err) {
      $('wallet-msg').textContent = `Wallet connection cancelled: ${err.message}`;
    }
  });

  $('use-preview-wallet-btn').addEventListener('click', () => {
    state.walletAddress = 'So1Sent1neLPreviewVault11111111111111111111';
    state.walletConnectedMode = 'preview';
    $('modal-wallet-address').textContent = state.walletAddress;
    $('modal-wallet-mode').textContent = 'PAPER VAULT SIMULATION';
    $('wallet-label').textContent = 'Preview Vault';
    $('wallet-msg').textContent = 'Switched to deterministic Paper Vault simulation wallet.';
  });
}

/* ==================== BOOTSTRAP ==================== */
async function init() {
  // Tab navigation
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  $('jump-trace-btn').addEventListener('click', () => switchView('trace'));

  // Sliders
  ['slider-concentration', 'slider-liquidity', 'slider-slippage', 'slider-fdv', 'slider-order'].forEach((id) => {
    $(id).addEventListener('input', syncSliderLabels);
  });

  $('run-cycle-btn').addEventListener('click', runAutonomousCycleLive);
  $('rerun-from-trace-btn').addEventListener('click', runAutonomousCycleLive);

  $('reset-vault-btn').addEventListener('click', async () => {
    const res = await fetch('/api/vault/reset', { method: 'POST' });
    const data = await res.json();
    state.vault = data.vault;
    renderVaultAndKpis(state.latestRun, data.vault);
  });

  // MCP bindings
  $('mcp-method-select').addEventListener('change', updateMcpRequestPreview);
  $('mcp-args-input').addEventListener('input', updateMcpRequestPreview);
  $('mcp-exec-btn').addEventListener('click', executeMcpRequest);
  $('mcp-list-btn').addEventListener('click', () => {
    $('mcp-method-select').value = 'tools/list';
    updateMcpRequestPreview();
    executeMcpRequest();
  });

  initCoinGeckoDrawer();
  initWalletModal();

  // Load initial state + MCP tools
  const [stateRes, mcpRes] = await Promise.all([
    fetch('/api/state').then((r) => r.json()),
    fetch('/api/mcp/tools').then((r) => r.json()),
  ]);

  state.presets = stateRes.presets || [];
  state.vault = stateRes.vault;
  state.mcpTools = mcpRes.tools || [];

  renderPresets();
  applyPreset(state.presets[0]?.id || 'longtail-alpha');
  renderTelemetry(stateRes.telemetry);
  renderMcpTools();

  const urlParams = new URLSearchParams(window.location.search);
  const initialView = urlParams.get('view') || 'agent';
  switchView(initialView);

  if (stateRes.latestRun) {
    applyRunToUi(stateRes.latestRun);
  } else {
    await runAutonomousCycleLive();
  }

  // If MCP view is opened via query string, automatically execute a live MCP tools/call so inspector is populated
  if (initialView === 'mcp') {
    $('mcp-method-select').value = 'tools/call';
    $('mcp-tool-select').value = 'evaluate_policy_guardrails';
    $('mcp-args-input').value = JSON.stringify(MCP_SAMPLE_ARGS.evaluate_policy_guardrails, null, 2);
    document.querySelectorAll('.mcp-tool-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.tool === 'evaluate_policy_guardrails');
    });
    updateMcpRequestPreview();
    await executeMcpRequest();
  }
}

init().catch((err) => {
  console.error('SolSentinel bootstrap failed:', err);
});
