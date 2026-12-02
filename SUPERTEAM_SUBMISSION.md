# Superteam Long Tail Hackathon Submission — AI Agents Track

**Listing Slug**: `long-tail-ai-agents-with-coingecko-data`
**Project Name**: **SolSentinel Agent**

---

## Copy-Paste Submission Fields

### Project Title
`SolSentinel Agent`

### Tagline / One-Line Pitch
`Autonomous policy-gated Solana long-tail risk & execution agent with MCP tool endpoints, live CoinGecko market/on-chain perception, Solana JSON-RPC safety checks, and auditable decision traces.`

### GitHub Repository URL
`https://github.com/joyy28879-netizen/solsentinel-agent`

### Demo Video
Attach `demo.mp4` (`1280x720`, H.264 `avc1`, ~42.6s, 2.85 MB) from repository root (or upload to YouTube/Loom from `demo.mp4`).

### Track
`AI Agents (Long Tail Hackathon with CoinGecko Data)`

---

### Project Description (Copy-Paste)
**SolSentinel Agent** is an autonomous, policy-gated Solana long-tail risk and execution agent built with zero external npm dependencies on Node.js 22.

Long-tail Solana tokens move fast, and naive AI trading agents routinely get wrecked by thin DEX liquidity pools, high top-10 whale concentration, extreme FDV overhangs, excessive slippage, or active SPL freeze authorities. SolSentinel solves this by fusing **live CoinGecko market & on-chain Solana pool perception** with **live Solana JSON-RPC mint safety inspection** inside a **4-stage deterministic policy-gated agent loop**:

1. **`fetch_coingecko_solana_universe`**: Queries CoinGecko API (`/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem` and CoinGecko Onchain / GeckoTerminal `networks/solana/trending_pools`) with 60s TTL caching, inflight request coalescing, multi-tier auth (Pro/Analyst, Demo, Public), and deterministic fallback.
2. **`inspect_solana_mint_onchain`**: Calls Solana JSON-RPC (`getSlot`, `getRecentPrioritizationFees`, `getTokenSupply`, `getTokenLargestAccounts`) to compute exact top-10 holder concentration, Herfindahl-Hirschman Index (HHI), live network priority fee, and constant-product AMM slippage in bps.
3. **`evaluate_policy_guardrails`**: Applies 5 configurable hard guardrails (`MIN_LIQUIDITY`, `MAX_CONCENTRATION`, `MAX_SLIPPAGE`, `MAX_FDV_OVERHANG`, `MAX_PRIORITY_FEE`, plus `FREEZE_AUTHORITY`) to generate an interactive SVG Guardrail Pass/Fail Matrix and Safety vs. Conviction Decision Map.
4. **`propose_and_execute_paper_action`**: Emits structured `APPROVE_PAPER_BUY`, `WATCHLIST_ALERT`, or `REJECT_POLICY_BREACH` verdicts, updates an in-memory $25,000 Paper Vault, logs blocked risk exposure, and builds unsigned Solana swap intent previews (with optional Phantom/Solflare wallet detection).

Beyond the Mission-Control web console (which streams live `THINK -> TOOL_CALL -> OBSERVATION -> POLICY_CHECK -> DECISION` traces via SSE), SolSentinel runs a native **MCP (Model Context Protocol) JSON-RPC 2.0 Tool Server (`POST /api/mcp`)** supporting `initialize`, `tools/list`, and `tools/call`. External AI agents (Claude Desktop, Cursor, or custom orchestrators) can plug directly into SolSentinel's CoinGecko + Solana guardrail engine in one JSON snippet.

---

### How CoinGecko API is Used (Copy-Paste)
- Supports **CoinGecko Pro/Analyst API** (`x-cg-pro-api-key` -> `pro-api.coingecko.com/api/v3` + `onchain/networks/solana/trending_pools`), **CoinGecko Demo API** (`x-cg-demo-api-key`), and **unauthenticated Public API** (`/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem` + GeckoTerminal Solana trending pools).
- Implements a **60-second TTL cache**, **inflight request coalescing**, and a **deterministic Solana long-tail snapshot fallback** so the agent stays resilient under public rate limits or offline demos.
- Includes an **in-memory CoinGecko API Key Drawer (`POST /api/test-coingecko-key`)** that tests Demo/Pro keys live against `/ping` without persisting keys to disk, cookies, or `localStorage`.
- Features explicit **`Powered by CoinGecko API`** attribution (`https://www.coingecko.com/en/api`) across the dashboard, footer, API payloads, and MCP tool responses.

---

### How Solana is Used (Copy-Paste)
- Executes real **Solana Mainnet-Beta JSON-RPC** calls (`getSlot`, `getRecentPrioritizationFees` scoped to Jupiter v6 router, `getTokenSupply`, and `getTokenLargestAccounts`) to verify on-chain SPL holder distribution (Top-1 / Top-5 / Top-10 % and HHI) and real-time compute priority fee conditions.
- Models constant-product AMM swap slippage in basis points against DEX pool reserves (Orca Whirlpool, Raydium CLMM/AMM, Meteora DLMM) and blocks mints with active freeze authorities.
- Generates structured USDC → SPL unsigned swap intent previews and supports optional Phantom / Solflare browser wallet detection alongside a zero-risk Paper Vault simulator.

---

### Technical Highlights & Verification Checklist
- **Zero External Dependencies**: Pure Node.js 22 + Vanilla ES2022 + custom SVG charts + Dockerfile.
- **Automated Tests**: `npm test` (`node --test tests/solsentinel.test.mjs`) — **10/10 tests passing (100%)** covering CoinGecko tiering/caching, Solana holder/fee/slippage parsing, hard policy approval/watchlist/rejection gates, full autonomous cycle + Paper Vault state, MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`, error handling), and HTTP server endpoints.
- **Zero Secrets Committed**: `.env.example` documents optional variables; no API keys exist anywhere in the repo.
- **Real Visual Proof**: 3 real 1280×720 screenshots embedded in `README.md` (`docs/screenshot-agent.png`, `docs/screenshot-trace.png`, `docs/screenshot-mcp.png`) + verified 1280×720 H.264 `demo.mp4`.
