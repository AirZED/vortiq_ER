"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import * as anchor from "@coral-xyz/anchor"
import { Connection, Keypair, PublicKey } from "@solana/web3.js"
import { ConnectionMagicRouter } from "@magicblock-labs/ephemeral-rollups-sdk"
import ObstacleRunner, { type GameStats } from "@/components/obstacle-runner"
import SolanaAddress from "@/components/solana-address"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import {
  PROGRAM_ID,
  PLAYER_SEED,
  BASE_ENDPOINT,
  PLAYER_STORAGE_KEY,
  BLOCKHASH_REFRESH_INTERVAL_MS,
} from "@/lib/config"
import idl from "@/lib/idl/random_dice_delegated.json"
import {
  walletAdapterFrom,
  loadOrCreateKeypair,
  ensureFunds,
  fetchAndCacheBlockhash,
} from "@/lib/solana-utils"
import type { CachedBlockhash } from "@/lib/types"

const derivePlayerPda = (user: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from(PLAYER_SEED), user.toBuffer()], PROGRAM_ID)[0]

type PlayerData = {
  obstaclesKilled: number
  score: number
  totalTimePlayedMs: number
  movementCount: number
}

export default function ObstacleRunnerGame() {
  const [isPlaying, setIsPlaying] = useState(false)
  const [isInitialized, setIsInitialized] = useState(false)
  const [isDelegated, setIsDelegated] = useState(false)
  const [isDelegating, setIsDelegating] = useState(false)
  const [isUndelegating, setIsUndelegating] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  const [playerData, setPlayerData] = useState<PlayerData | null>(null)
  const [playerPda, setPlayerPda] = useState<PublicKey | null>(null)
  const [ephemeralEndpoint, setEphemeralEndpoint] = useState<string | null>(null)
  const [gameOverStats, setGameOverStats] = useState<GameStats | null>(null)

  const programRef = useRef<anchor.Program | null>(null)
  const ephemeralProgramRef = useRef<anchor.Program | null>(null)
  const connectionRef = useRef<Connection | null>(null)
  const ephemeralConnectionRef = useRef<Connection | null>(null)
  const routerConnectionRef = useRef<ConnectionMagicRouter | null>(null)
  const playerPdaRef = useRef<PublicKey | null>(null)
  const playerKeypairRef = useRef<Keypair | null>(null)
  const subscriptionIdRef = useRef<number | null>(null)
  const delegationPollIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const blockhashIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const cachedBaseBlockhashRef = useRef<CachedBlockhash | null>(null)
  const cachedEphemeralBlockhashRef = useRef<CachedBlockhash | null>(null)

  const updateEphemeralConnectionToValidator = useCallback(async (validatorFqdn: string) => {
    if (!playerKeypairRef.current || !playerPdaRef.current || !programRef.current) return
    const ephemeralWsEndpoint = validatorFqdn.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://")
    const newEphemeralConnection = new Connection(validatorFqdn, {
      wsEndpoint: ephemeralWsEndpoint,
      commitment: "processed",
    })
    if (subscriptionIdRef.current !== null && ephemeralConnectionRef.current) {
      await ephemeralConnectionRef.current.removeAccountChangeListener(subscriptionIdRef.current).catch(console.error)
    }
    ephemeralConnectionRef.current = newEphemeralConnection
    setEphemeralEndpoint(validatorFqdn)
    const ephemeralProvider = new anchor.AnchorProvider(
      newEphemeralConnection,
      walletAdapterFrom(playerKeypairRef.current),
      anchor.AnchorProvider.defaultOptions()
    )
    ephemeralProgramRef.current = new anchor.Program(idl as anchor.Idl, ephemeralProvider)
    subscriptionIdRef.current = newEphemeralConnection.onAccountChange(
      playerPdaRef.current,
      (accountInfo) => {
        if (!ephemeralProgramRef.current || !accountInfo?.data) return
        try {
          const player = ephemeralProgramRef.current.coder.accounts.decode("player", accountInfo.data)
          const p = player as { obstacles_killed?: number; score?: number; total_time_played_ms?: number; movement_count?: number }
          setPlayerData({
            obstaclesKilled: Number(p.obstacles_killed ?? 0),
            score: Number(p.score ?? 0),
            totalTimePlayedMs: Number(p.total_time_played_ms ?? 0),
            movementCount: Number(p.movement_count ?? 0),
          })
        } catch (e) {
          console.error("Failed to decode player:", e)
        }
      },
      { commitment: "processed" }
    )
    await fetchAndCacheBlockhash(newEphemeralConnection, cachedEphemeralBlockhashRef)
  }, [])

  const refreshDelegationStatus = useCallback(async () => {
    if (!routerConnectionRef.current || !playerPdaRef.current) return false
    try {
      const status = await routerConnectionRef.current.getDelegationStatus(playerPdaRef.current) as { isDelegated: boolean; fqdn?: string }
      setIsDelegated(status.isDelegated)
      if (status.isDelegated && status.fqdn) {
        await updateEphemeralConnectionToValidator(status.fqdn)
      }
      return status.isDelegated
    } catch (e) {
      console.error("Delegation status:", e)
      return false
    }
  }, [updateEphemeralConnectionToValidator])

  const recordSession = useCallback(async (stats: GameStats) => {
    const program = isDelegated ? ephemeralProgramRef.current : programRef.current
    if (!program || !playerKeypairRef.current || !playerPdaRef.current) return
    setIsRecording(true)
    try {
      await program.methods
        .recordSession(
          stats.obstaclesKilled,
          new anchor.BN(stats.score),
          new anchor.BN(stats.timePlayedMs),
          stats.movementCount
        )
        .accounts({
          payer: playerKeypairRef.current.publicKey,
          player: playerPdaRef.current,
        })
        .rpc()
      setGameOverStats(null)
    } catch (e) {
      console.error("Record session failed:", e)
      setGameOverStats(stats)
    } finally {
      setIsRecording(false)
    }
  }, [isDelegated])

  const handleGameOver = useCallback((stats: GameStats) => {
    setIsPlaying(false)
    setGameOverStats(stats)
    recordSession(stats)
  }, [recordSession])

  const initializeProgram = useCallback(async () => {
    if (typeof window === "undefined") return
    try {
      const connection = new Connection(BASE_ENDPOINT, "confirmed")
      connectionRef.current = connection
      if (!playerKeypairRef.current) {
        playerKeypairRef.current = loadOrCreateKeypair(PLAYER_STORAGE_KEY)
      }
      await ensureFunds(connection, playerKeypairRef.current)

      const provider = new anchor.AnchorProvider(
        connection,
        walletAdapterFrom(playerKeypairRef.current),
        anchor.AnchorProvider.defaultOptions()
      )
      const program = new anchor.Program(idl as anchor.Idl, provider)
      programRef.current = program

      const playerPk = derivePlayerPda(playerKeypairRef.current.publicKey)
      playerPdaRef.current = playerPk
      setPlayerPda(playerPk)

      const routerConnection = new ConnectionMagicRouter(
        process.env.NEXT_PUBLIC_ROUTER_ENDPOINT || "https://devnet-router.magicblock.app",
        { wsEndpoint: process.env.NEXT_PUBLIC_ROUTER_WS_ENDPOINT || "wss://devnet-router.magicblock.app" }
      )
      routerConnectionRef.current = routerConnection

      const delegationStatus = await routerConnection.getDelegationStatus(playerPk) as { isDelegated: boolean; fqdn?: string }
      let account: { data: Buffer } | null = null

      if (delegationStatus.isDelegated && delegationStatus.fqdn) {
        const ephemeralConn = new Connection(delegationStatus.fqdn, "confirmed")
        account = await ephemeralConn.getAccountInfo(playerPk)
      }
      if (!account) {
        account = await connection.getAccountInfo(playerPk)
        if (!account) {
          await program.methods.initialize().rpc()
          account = await connection.getAccountInfo(playerPk)
        }
      }
      if (account) {
        try {
          const player = program.coder.accounts.decode("player", account.data)
          const p = player as { obstacles_killed?: number; score?: number; total_time_played_ms?: number; movement_count?: number }
          setPlayerData({
            obstaclesKilled: Number(p.obstacles_killed ?? 0),
            score: Number(p.score ?? 0),
            totalTimePlayedMs: Number(p.total_time_played_ms ?? 0),
            movementCount: Number(p.movement_count ?? 0),
          })
        } catch (e) {
          console.error("Decode player:", e)
        }
      }

      const ephemeralEndpoint = process.env.NEXT_PUBLIC_EPHEMERAL_PROVIDER_ENDPOINT || "https://devnet.magicblock.app"
      setEphemeralEndpoint(ephemeralEndpoint)
      const ephemeralConnection = new Connection(ephemeralEndpoint, {
        wsEndpoint: process.env.NEXT_PUBLIC_EPHEMERAL_WS_ENDPOINT || "wss://devnet.magicblock.app",
        commitment: "processed",
      })
      ephemeralConnectionRef.current = ephemeralConnection
      ephemeralProgramRef.current = new anchor.Program(idl as anchor.Idl, new anchor.AnchorProvider(
        ephemeralConnection,
        walletAdapterFrom(playerKeypairRef.current),
        anchor.AnchorProvider.defaultOptions()
      ))

      if (subscriptionIdRef.current !== null) {
        await ephemeralConnection.removeAccountChangeListener(subscriptionIdRef.current).catch(() => { })
      }
      subscriptionIdRef.current = ephemeralConnection.onAccountChange(
        playerPk,
        (accountInfo) => {
          if (!ephemeralProgramRef.current || !accountInfo?.data) return
          try {
            const player = ephemeralProgramRef.current.coder.accounts.decode("player", accountInfo.data) as { obstacles_killed?: number; score?: number; total_time_played_ms?: number; movement_count?: number }
            setPlayerData({
              obstaclesKilled: Number(player.obstacles_killed ?? 0),
              score: Number(player.score ?? 0),
              totalTimePlayedMs: Number(player.total_time_played_ms ?? 0),
              movementCount: Number(player.movement_count ?? 0),
            })
          } catch (e) {
            console.error("Decode player:", e)
          }
        },
        { commitment: "processed" }
      )

      const isDelegated = await refreshDelegationStatus()
      if (!isDelegated && routerConnectionRef.current) {
        setIsDelegating(true)
        try {
          const { identity, fqdn } = await routerConnectionRef.current.getClosestValidator()
          if (!identity || !fqdn) throw new Error("Validator not found")
          await updateEphemeralConnectionToValidator(fqdn)
          await ensureFunds(connection, playerKeypairRef.current)
          await program.methods.delegate().accounts({ user: playerKeypairRef.current!.publicKey })
            .remainingAccounts([{ pubkey: new PublicKey(identity), isSigner: false, isWritable: false }])
            .rpc()
          delegationPollIntervalRef.current = setInterval(async () => {
            const d = await refreshDelegationStatus()
            if (d) {
              if (delegationPollIntervalRef.current) {
                clearInterval(delegationPollIntervalRef.current)
                delegationPollIntervalRef.current = null
              }
              setIsDelegating(false)
            }
          }, 1000)
        } catch (e) {
          console.error("Delegation failed:", e)
          setIsDelegating(false)
        }
      }

      blockhashIntervalRef.current = setInterval(() => {
        if (connectionRef.current) fetchAndCacheBlockhash(connectionRef.current, cachedBaseBlockhashRef).catch(() => { })
        if (ephemeralConnectionRef.current) fetchAndCacheBlockhash(ephemeralConnectionRef.current, cachedEphemeralBlockhashRef).catch(() => { })
      }, BLOCKHASH_REFRESH_INTERVAL_MS)

      setIsInitialized(true)
    } catch (e) {
      console.error("Init failed:", e)
      setIsInitialized(false)
    }
  }, [refreshDelegationStatus, updateEphemeralConnectionToValidator])

  useEffect(() => {
    initializeProgram()
    return () => {
      if (blockhashIntervalRef.current) clearInterval(blockhashIntervalRef.current)
      if (subscriptionIdRef.current !== null && ephemeralConnectionRef.current) {
        ephemeralConnectionRef.current.removeAccountChangeListener(subscriptionIdRef.current).catch(() => { })
      }
    }
  }, [initializeProgram])

  const handleDelegate = useCallback(async () => {
    if (!programRef.current || !connectionRef.current || !playerKeypairRef.current || !playerPdaRef.current || !routerConnectionRef.current || isDelegated) return
    setIsDelegating(true)
    try {
      const { identity, fqdn } = await routerConnectionRef.current.getClosestValidator()
      if (!identity || !fqdn) throw new Error("Validator not found")
      await updateEphemeralConnectionToValidator(fqdn)
      await ensureFunds(connectionRef.current, playerKeypairRef.current)
      await programRef.current.methods.delegate().accounts({ user: playerKeypairRef.current.publicKey })
        .remainingAccounts([{ pubkey: new PublicKey(identity), isSigner: false, isWritable: false }])
        .rpc()
      delegationPollIntervalRef.current = setInterval(async () => {
        const d = await refreshDelegationStatus()
        if (d) {
          if (delegationPollIntervalRef.current) {
            clearInterval(delegationPollIntervalRef.current)
            delegationPollIntervalRef.current = null
          }
          setIsDelegating(false)
        }
      }, 1000)
    } catch (e) {
      console.error("Delegation failed:", e)
      setIsDelegating(false)
    }
  }, [isDelegated, refreshDelegationStatus, updateEphemeralConnectionToValidator])

  const handleUndelegate = useCallback(async () => {
    if (!programRef.current || !playerKeypairRef.current || !playerPdaRef.current || !routerConnectionRef.current || !isDelegated) return
    setIsUndelegating(true)
    try {
      const status = await routerConnectionRef.current.getDelegationStatus(playerPdaRef.current) as { fqdn?: string }
      if (!status.fqdn) throw new Error("FQDN not found")
      const conn = new Connection(status.fqdn, { wsEndpoint: status.fqdn.replace(/^https:\/\//, "wss://"), commitment: "processed" })
      const prog = new anchor.Program(idl as anchor.Idl, new anchor.AnchorProvider(conn, walletAdapterFrom(playerKeypairRef.current), anchor.AnchorProvider.defaultOptions()))
      await prog.methods.undelegate().accounts({ payer: playerKeypairRef.current.publicKey, user: playerPdaRef.current }).rpc()
      delegationPollIntervalRef.current = setInterval(async () => {
        const d = await refreshDelegationStatus()
        if (!d) {
          if (delegationPollIntervalRef.current) {
            clearInterval(delegationPollIntervalRef.current)
            delegationPollIntervalRef.current = null
          }
          setIsUndelegating(false)
        }
      }, 1000)
    } catch (e) {
      console.error("Undelegate failed:", e)
      setIsUndelegating(false)
    }
  }, [isDelegated, refreshDelegationStatus])

  const formatTime = (ms: number) => {
    const s = Math.floor(ms / 1000)
    const m = Math.floor(s / 60)
    return `${m}:${(s % 60).toString().padStart(2, "0")}`
  }

  return (
    <div className="flex flex-col min-h-screen bg-slate-950">
      <div className="absolute top-4 right-4 z-10 flex flex-col gap-2">
        <SolanaAddress />
        {playerPda && (
          <Card className="w-80 bg-slate-900 border-slate-700">
            <Accordion type="single" collapsible>
              <AccordionItem value="stats" className="border-slate-700">
                <AccordionTrigger className="px-4 py-3 text-slate-200 hover:no-underline">
                  <span className="font-medium">On-chain stats</span>
                </AccordionTrigger>
                <AccordionContent>
                  <CardContent className="space-y-3 pt-0">
                    {playerData && (
                      <div className="grid grid-cols-2 gap-3 text-sm">
                        <div>
                          <div className="text-slate-500 text-xs">Obstacles killed</div>
                          <div className="font-semibold text-emerald-400">{playerData.obstaclesKilled}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 text-xs">Total score</div>
                          <div className="font-semibold text-emerald-400">{playerData.score}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 text-xs">Time played</div>
                          <div className="font-semibold text-emerald-400">{formatTime(playerData.totalTimePlayedMs)}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 text-xs">Movements</div>
                          <div className="font-semibold text-emerald-400">{playerData.movementCount}</div>
                        </div>
                      </div>
                    )}
                    <div className="flex gap-2 pt-2">
                      <Badge className={isDelegated ? "bg-emerald-600" : "bg-amber-600"}>
                        {isDelegated ? "Delegated" : "Undelegated"}
                      </Badge>
                      {!isDelegated && (
                        <button
                          onClick={handleDelegate}
                          disabled={!isInitialized || isDelegating}
                          className="px-3 py-1 bg-emerald-600 hover:bg-emerald-600/90 rounded text-xs font-medium disabled:opacity-50"
                        >
                          {isDelegating ? "Delegating..." : "Delegate"}
                        </button>
                      )}
                      {isDelegated && (
                        <button
                          onClick={handleUndelegate}
                          disabled={isUndelegating}
                          className="px-3 py-1 bg-red-600 hover:bg-red-600/90 rounded text-xs font-medium disabled:opacity-50"
                        >
                          {isUndelegating ? "Undelegating..." : "Undelegate"}
                        </button>
                      )}
                    </div>
                    {gameOverStats && (
                      <div className="pt-2 border-t border-slate-700">
                        <button
                          onClick={() => recordSession(gameOverStats)}
                          disabled={isRecording}
                          className="w-full px-3 py-2 bg-amber-600 hover:bg-amber-600/90 rounded text-sm font-medium disabled:opacity-50"
                        >
                          {isRecording ? "Recording..." : "Save last session to chain"}
                        </button>
                      </div>
                    )}
                  </CardContent>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </Card>
        )}
      </div>

      <div className="flex flex-col items-center justify-center flex-grow px-4 py-8">
        <h1 className="text-3xl font-bold text-slate-100 mb-2">Obstacle Runner</h1>
        <p className="text-slate-400 text-sm mb-6">Dodge, kill, score. Stats saved on-chain.</p>

        <div className="flex flex-col items-center gap-4">
          <ObstacleRunner
            onGameOver={handleGameOver}
            isPlaying={isPlaying}
            onStart={() => setIsPlaying(true)}
          />
          {!isPlaying && gameOverStats && (
            <div className="text-center text-slate-400 text-sm">
              <p>Session: {gameOverStats.score} pts, {gameOverStats.obstaclesKilled} kills, {formatTime(gameOverStats.timePlayedMs)}</p>
              <p className="mt-1">Record saved to blockchain.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
