import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { RandomDiceDelegated } from "../target/types/random_dice_delegated";

describe("roll-dice-delegated (Obstacle Runner)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.RandomDiceDelegated as Program<RandomDiceDelegated>;

  const providerEphemeralRollup = new anchor.AnchorProvider(
    new anchor.web3.Connection(
      process.env.PROVIDER_ENDPOINT || "https://devnet.magicblock.app/",
      { wsEndpoint: process.env.WS_ENDPOINT || "wss://devnet.magicblock.app/" }
    ),
    anchor.Wallet.local()
  );
  const ephemeralProgram = new Program(program.idl, providerEphemeralRollup);

  const playerPda = PublicKey.findProgramAddressSync(
    [Buffer.from("playerd2"), anchor.Wallet.local().publicKey.toBytes()],
    program.programId
  )[0];

  before(async function () {
    const balance = await provider.connection.getBalance(anchor.Wallet.local().publicKey);
    console.log("Current balance is", balance / LAMPORTS_PER_SOL, " SOL");
  });

  it("Initialize player!", async () => {
    const tx = await program.methods.initialize().rpc({ skipPreflight: true });
    console.log("Initialize tx:", tx);
  });

  it("Delegate!", async () => {
    const remainingAccounts =
      providerEphemeralRollup.connection.rpcEndpoint.includes("localhost") ||
        providerEphemeralRollup.connection.rpcEndpoint.includes("127.0.0.1")
        ? [{ pubkey: new PublicKey("mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev"), isSigner: false, isWritable: false }]
        : [];
    const tx = await program.methods
      .delegate()
      .accounts({ user: anchor.Wallet.local().publicKey })
      .remainingAccounts(remainingAccounts)
      .rpc();
    console.log("Delegate tx:", tx);
  });

  it("Record game session!", async () => {
    const tx = await ephemeralProgram.methods
      .recordSession(5, new anchor.BN(250), new anchor.BN(60000), 42)
      .accounts({
        payer: anchor.Wallet.local().publicKey,
        player: playerPda,
      })
      .rpc({ skipPreflight: true });
    console.log("Record session tx:", tx);
  });

  it("Undelegate!", async () => {
    const tx = await ephemeralProgram.methods.undelegate().rpc({ skipPreflight: true });
    console.log("Undelegate tx:", tx);
  });
});
