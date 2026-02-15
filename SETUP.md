# Roll Dice - Setup Guide

## Prerequisites

- **Solana** 2.1.6
- **Rust** 1.82
- **Anchor** 0.32.1
- **Node.js** 22.x (via nvm)
- **Yarn** 1.22+

## Quick Setup

### 1. Install Dependencies

```bash
# Root (Anchor/TypeScript deps)
yarn install

# App (Next.js frontend)
cd app && yarn install
```

### 2. Build Programs

```bash
anchor build
```

### 3. Solana Configuration

The app uses **devnet** by default. Ensure your Solana CLI is configured:

```bash
solana config set --url devnet
solana config get
```

Your wallet needs SOL for transactions. Airdrop (devnet only):

```bash
solana airdrop 2
```

### 4. Deployment

**Note:** The `roll-dice-delegated` program is already deployed on devnet by MagicBlock at:

- `D74Ho1cWBHgZNpVG4FnBBA4JtjX4HFZ5QqqRXXVKA8gM`

The app (`app/lib/config.ts`) points to this address. **No deployment is required** to test.

To deploy your own program (e.g. after changes), you need the program keypair that matches the `declare_id!` in the source. The existing deployment is owned by MagicBlock.

### 5. Run Locally

```bash
cd app
yarn dev
```

- **App:** http://localhost:3000 (ephemeral rollup dice roller)

## Testing

Run Anchor tests (uses existing devnet deployment):

```bash
anchor test --skip-deploy --skip-build --skip-local-validator
```

## Troubleshooting

### Node/Yarn not found

Source nvm before running:

```bash
source ~/.nvm/nvm.sh
```

### Build fails

Ensure Rust and Anchor versions:

```bash
rustup show
avm use 0.32.1
```

### RPC issues

The app uses MagicBlock's devnet RPC: `https://rpc.magicblock.app/devnet`
