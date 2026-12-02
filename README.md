# SolSentinel Agent

**Autonomous policy-gated Solana long-tail risk & execution agent with MCP tool endpoints, live CoinGecko market/on-chain perception, Solana JSON-RPC safety checks, and auditable decision traces.**

> Built for the **Superteam Long Tail Hackathon — Track: AI Agents**
> **Data Attribution**: [Powered by CoinGecko API](https://www.coingecko.com/en/api)

---

## Why SolSentinel Agent?

Autonomous trading and research agents operating on Solana's long tail face a recurring failure mode: they chase 24h momentum spikes into thin liquidity pools, whale-concentrated SPL mints, massive FDV unlock overhangs, or active freeze authorities—turning high-velocity signals into severe slippage and rug losses.

**SolSentinel Agent** solves this by placing a **deterministic, auditable policy gate** inside an autonomous multi-step agent loop—and exposing every risk primitive over an **MCP (Model Context Protocol) JSON-RPC 2.0** server so external AI agents (Claude Desktop, Cursor, or custom orchestrators) inherit the same Solana + CoinGecko guardrails out of the box.

### Key Highlights
- **Zero External npm Dependencies**: Pure Node.js 22 (`node:http`, `node:test`), Vanilla ES2022 frontend, and custom interactive SVG visualizations.
- **Live 4-Stage Autonomous Agent Loop**: Streams `THINK -> TOOL_CALL -> OBSERVATION -> POLICY_CHECK -> DECISION` events in real time via Server-Sent Events (`/api/agent/run/stream`).
- **Deterministic Hard Policy Gate**: Evaluates 5 hard guardrails per mint (`MIN_LIQUIDITY`, `MAX_CONCENTRATION`, `MAX_SLIPPAGE`, `MAX_FDV_OVERHANG`, `MAX_PRIORITY_FEE`, plus `FREEZE_AUTHORITY`) and classifies every candidate into `APPROVE_PAPER_BUY`, `WATCHLIST_ALERT`, or `REJECT_POLICY_BREACH`.
- **Native MCP JSON-RPC 2.0 Tool Server (`POST /api/mcp`)**: Supports `initialize`, `tools/list`, and `tools/call` across 4 tools with interactive testing built right into the UI.
- **Zero-Persistence In-Memory API Key Drawer**: Test and activate a CoinGecko Demo or Pro/Analyst API key (`POST /api/test-coingecko-key`) strictly in active JS memory—never written to disk, cookies, or `localStorage`.

---

## Screenshots

### 1. Autonomous Mission Control & Paper-Vault Execution
![SolSentinel Agent Mission Control](docs/screenshot-agent.png)

### 2. Interactive SVG Guardrail Matrix, Risk vs. Conviction Map & Auditable Tool Trace
![SolSentinel Guardrail Matrix and Trace](docs/screenshot-trace.png)

### 3. Interactive MCP JSON-RPC 2.0 Tool Playground
![SolSentinel MCP Tool Playground](docs/screenshot-mcp.png)

---

## How CoinGecko API is Used

All market discovery, valuation ratios, momentum metrics, and Solana DEX pool liquidity perception are **Powered by CoinGecko API** ([coingecko.com/en/api](https://www.coingecko.com/en/api)) inside [`lib/coingecko.mjs`](lib/coingecko.mjs):

1. **Multi-Tier Authentication Support**:
   - **CoinGecko Pro / Analyst API**: Routes to `https://pro-api.coingecko.com/api/v3` using header `x-cg-pro-api-key` and queries CoinGecko Onchain Pro (`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools`).
   - **CoinGecko Demo API**: Routes to `https://api.coingecko.com/api/v3` using header `x-cg-demo-api-key`.
   - **Unauthenticated Public Tier**: Works immediately out-of-the-box with zero API keys via `/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem` paired with GeckoTerminal's `https://api.geckoterminal.com/api/v2/networks/solana/trending_pools`.
2. **Market & On-Chain Pool Perception (`fetch_coingecko_solana_universe`)**:
   - Pulls Solana ecosystem spot price, 24h & 7d percentage momentum, circulating market cap, FDV (`fdvMcapRatio` overhang calculation), 24h volume, and DEX pool reserve liquidity (Orca Whirlpool, Raydium CLMM/AMM, Meteora DLMM).
   - Maps CoinGecko coin IDs and symbols to mainnet SPL token mint addresses for downstream Solana JSON-RPC inspection.
3. **Production Resilience**:
   - **60-Second TTL Cache** + **Inflight Request Coalescing**: Prevents redundant upstream calls when multiple agent cycles or MCP clients query concurrently.
   - **Deterministic Solana Snapshot Fallback**: If rate-limited or running air-gapped (`SOLSENTINEL_OFFLINE=1`), falls back seamlessly while transparently tagging `dataSources.coingecko`.
4. **In-Memory API Key Drawer (`POST /api/test-coingecko-key`)**:
   - Users can validate and activate a Demo or Pro key against CoinGecko `/ping` in memory during a session with zero persistence to disk, cookies, or `localStorage`.
5. **Clear Attribution**:
   - Every UI view, API response, and MCP tool metadata block includes explicit `Powered by CoinGecko API` attribution linking to `https://www.coingecko.com/en/api`.

---

## How Solana is Used

SolSentinel's on-chain verification and execution safety layer lives in [`lib/solana.mjs`](lib/solana.mjs) and [`lib/agent.mjs`](lib/agent.mjs):

1. **Live Solana JSON-RPC Mint Inspection (`inspect_solana_mint_onchain`)**:
   - `getSlot`: Captures live Solana mainnet-beta slot height for immutable audit trace provenance.
   - `getRecentPrioritizationFees`: Queries recent prioritization fees scoped to the Jupiter v6 swap router (`JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`) to compute median/p75/max micro-lamports, congestion level, and estimated 200k CU swap fee in SOL.
   - `getTokenSupply` + `getTokenLargestAccounts`: Fetches live SPL token supply and top-20 token account balances to compute exact **Top-1**, **Top-5**, **Top-10 holder concentration (%)**, and the **Herfindahl-Hirschman Index (HHI)** concentration score.
2. **AMM Swap Slippage & Authority Safety**:
   - Estimates constant-product AMM price impact + 25 bps DEX LP fee + 24h volatility spread in basis points (`estimateSwapSlippageBps`) for the mandate's target `orderSizeUsd`.
   - Flags active SPL freeze authorities (`FREEZE_AUTHORITY`) as an automatic hard policy rejection.
3. **Paper Vault & Optional Wallet Preview**:
   - Approved setups (`APPROVE_PAPER_BUY`) execute simulated USDC → SPL allocations against the in-memory **$25,000 Paper Vault** and generate structured unsigned swap intent previews (input/output SPL mints, max slippage bps, priority fee micro-lamports, DEX route).
   - Detects browser Phantom (`window.solana`) or Solflare (`window.solflare`) wallets for address attribution, or runs completely wallet-free in Paper Vault preview mode.

---

## Agent & MCP Architecture

```
User Mandate / External MCP Client (Claude, Cursor, Custom Agent)
        │
        ├── Web Mission Control (SSE /api/agent/run/stream)
        └── MCP JSON-RPC 2.0 Server (POST /api/mcp)
                │
                ▼
┌──────────────────────────────────────────────────────────┐
│  1. fetch_coingecko_solana_universe   (CoinGecko API)    │
│  2. inspect_solana_mint_onchain       (Solana JSON-RPC)  │
│  3. evaluate_policy_guardrails        (5 Hard Gates)     │
│  4. propose_and_execute_paper_action  (Paper Vault Log)  │
└──────────────────────────────────────────────────────────┘
                │
                ▼
  APPROVE_PAPER_BUY  |  WATCHLIST_ALERT  |  REJECT_POLICY_BREACH
  + Immutable JSON Decision Trace + Interactive SVG Matrix
```

### Exposed MCP Tools (`POST /api/mcp`)

| MCP Tool | Purpose |
| --- | --- |
| `fetch_coingecko_solana_universe` | Fetch Solana ecosystem markets, FDV/MCap ratios, momentum, and trending on-chain pools from CoinGecko API. |
| `inspect_solana_mint_onchain` | Run Solana JSON-RPC `getTokenSupply`, `getTokenLargestAccounts`, `getRecentPrioritizationFees`, and slippage estimation for an SPL mint. |
| `evaluate_policy_guardrails` | Execute SolSentinel's 5 hard deterministic policy checks and return pass/warn/fail matrix + safety/conviction scores. |
| `run_autonomous_agent_cycle` | Run the complete 4-stage autonomous agent cycle end-to-end and return structured decisions + audit trace. |

#### Example MCP Client Configuration (Claude Desktop / Cursor)
```json
{
  "mcpServers": {
    "solsentinel": {
      "transport": "http",
      "url": "http://127.0.0.1:3000/api/mcp"
    }
  }
}
```

#### Example `curl` MCP `tools/call`
```bash
curl -s -X POST http://127.0.0.1:3000/api/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "evaluate_policy_guardrails",
      "arguments": {
        "symbol": "SPULSE",
        "poolLiquidityUsd": 215000,
        "top10HoldersPct": 61.8,
        "estimatedSlippageBps": 280,
        "fdvMcapRatio": 7.51
      }
    }
  }'
```

---

## Quick Start & Setup

### Prerequisites
- **Node.js >= 22.0.0** (zero `npm install` required—0 external dependencies!)

### 1. Clone & Configure (Optional)
```bash
git clone https://github.com/joyy28879-netizen/solsentinel-agent.git
cd solsentinel-agent
cp .env.example .env   # Optional — works out of the box with zero API keys
```

### 2. Run Locally
```bash
npm start
# Open http://127.0.0.1:3000
```

### 3. Run with Docker
```bash
docker build -t solsentinel-agent .
docker run --rm -p 3000:3000 solsentinel-agent
```

### 4. Run Automated Tests
```bash
npm test
# Runs: node --test tests/solsentinel.test.mjs (10/10 passing)
```

---

## Environment Variables (`.env.example`)

All configuration is optional. SolSentinel runs 100% deterministically out-of-the-box with zero secrets:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | Bind host (`0.0.0.0` in Docker) |
| `COINGECKO_API_TIER` | `public` | `public`, `demo`, or `pro` |
| `COINGECKO_API_KEY` | *(empty)* | Optional CoinGecko Demo or Pro/Analyst key (never committed; can also be tested in-memory in the UI drawer) |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Solana JSON-RPC endpoint |
| `SOLANA_RPC_TIMEOUT_MS` | `4500` | Per-RPC call timeout in ms |
| `OPENAI_API_KEY` / `GEMINI_API_KEY` | *(empty)* | Optional narrative synthesis hook (deterministic synthesis runs by default) |
| `SOLSENTINEL_OFFLINE` | `0` | Set `1` to force deterministic offline snapshot mode |

---

## Project Structure

```text
├── server.mjs               # Zero-dependency Node 22 HTTP, SSE & MCP server
├── lib/
│   ├── coingecko.mjs        # CoinGecko Pro/Demo/Public + Onchain Solana pools, 60s TTL cache & coalescing
│   ├── solana.mjs           # Solana JSON-RPC (supply, largest accounts, priority fees, slot) & slippage model
│   ├── agent.mjs            # 4-stage autonomous agent loop, hard policy engine & Paper Vault ledger
│   └── mcp.mjs              # MCP JSON-RPC 2.0 server (initialize, tools/list, tools/call)
├── public/
│   ├── index.html           # Dark mission-control UI (Mission Control, Trace & Matrix, MCP Playground)
│   ├── styles.css           # Responsive dark command-center styling
│   └── app.js               # Vanilla ES2022 frontend, SSE trace streaming & interactive SVG charts
├── tests/
│   └── solsentinel.test.mjs # 10 automated node:test unit & HTTP integration tests
├── docs/
│   ├── screenshot-agent.png
│   ├── screenshot-trace.png
│   └── screenshot-mcp.png
├── demo.mp4                 # 1280x720 H.264 walkthrough video
├── Dockerfile
├── .env.example
└── SUPERTEAM_SUBMISSION.md
```

---

## License

MIT — Built with zero external dependencies. Data **Powered by [CoinGecko API](https://www.coingecko.com/en/api)**.
