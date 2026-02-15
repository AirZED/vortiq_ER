"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import * as anchor from "@coral-xyz/anchor"
import {
  Connection,
  Keypair,
  PublicKey,
} from "@solana/web3.js"
import { ConnectionMagicRouter } from "@magicblock-labs/ephemeral-rollups-sdk"
import ObstacleGame, { type GameStats } from "@/components/obstacle-game"
import SolanaAddress from "@/components/solana-address"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { Copy, Check } from "lucide-react"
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
  getCachedBlockhash,
} from "@/lib/solana-utils"
import type { GameEntry, CachedBlockhash } from "@/lib/types"

const derivePlayerPda = (user: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from(PLAYER_SEED), user.toBuffer()], PROGRAM_ID)[0]

export default function ObstacleGamePage() {
  const [isGamePlaying, setIsGamePlaying] = useState(false)
  const [isInitialized, setIsInitialized] = useState(false)
  const [isDelegated, setIsDelegated] = useState(false)
  const [isDelegating, setIsDelegating] = useState(false)
  const [isUndelegating, setIsUndelegating] = useState(false)
  const [gameHistory, setGameHistory] = useState<GameEntry[]>([])
  const [playerAccountData, setPlayerAccountData] = useState<{
    obstaclesKilled: number
    score: number
    totalTimePlayedMs: number
    movementsCount: number
  } | null>(null)
  const [playerPda, setPlayerPda] = useState<PublicKey | null>(null)
  const [copied, setCopied] = useState(false)
  const [ephemeralEndpoint, setEphemeralEndpoint] = useState<string | null>(null)

  const programRef = useRef<anchor.Program | null>(null)
  const ephemeralProgramRef = useRef<anchor.Program | null>(null)
  const connectionRef = useRef<Connection | null>(null)
  const ephemeralConnectionRef = useRef<Connection | null>(null)
  const routerConnectionRef = useRef<ConnectionMagicRouter | null>(null)
  const playerPdaRef = useRef<PublicKey | null>(null)
  const subscriptionIdRef = useRef<number | null>(null)
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const timeoutRef = useRef<NodeJS.Timeout | null>(null)
  const blockhashIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const delegationPollIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const playerKeypairRef = useRef<Keypair | null>(null)
  const cachedBaseBlockhashRef = useRef<CachedBlockhash | null>(null)
  const cachedEphemeralBlockhashRef = useRef<CachedBlockhash | null>(null)

  const clearAllIntervals = useCallback(() => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current)
      timeoutRef.current = null
    }
    if (delegationPollIntervalRef.current) {
      clearInterval(delegationPollIntervalRef.current)
      delegationPollIntervalRef.current = null
    }
  }, [])

  const getBlockhashAsync = useCallback(async (connection: Connection, isEphemeral: boolean): Promise<string> => {
    const cacheRef = isEphemeral ? cachedEphemeralBlockhashRef : cachedBaseBlockhashRef
    const cached = getCachedBlockhash(connection, cacheRef)
    if (cached) return cached
    const { blockhash } = await connection.getLatestBlockhash()
    return blockhash
  }, [])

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
          setPlayerAccountData({
            obstaclesKilled: Number(player.obstaclesKilled),
            score: Number(player.score),
            totalTimePlayedMs: Number(player.totalTimePlayedMs),
            movementsCount: Number(player.movementsCount),
          })
        } catch (error) {
          console.error("[WebSocket] Failed to decode player account:", error)
        }
      },
      { commitment: "processed" }
    )

    await fetchAndCacheBlockhash(newEphemeralConnection, cachedEphemeralBlockhashRef)
  }, [])

  const refreshDelegationStatus = useCallback(async () => {
    if (!routerConnectionRef.current || !playerPdaRef.current) return false
    try {
      const delegationStatus = await routerConnectionRef.current.getDelegationStatus(playerPdaRef.current)
      setIsDelegated(delegationStatus.isDelegated)

      const delegationStatusWithFqdn = delegationStatus as { isDelegated: boolean; fqdn?: string }
      if (delegationStatusWithFqdn.isDelegated && delegationStatusWithFqdn.fqdn) {
        await updateEphemeralConnectionToValidator(delegationStatusWithFqdn.fqdn)
      }

      return delegationStatus.isDelegated
    } catch (error) {
      console.error("Failed to refresh delegation status:", error)
      return false
    }
  }, [updateEphemeralConnectionToValidator])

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

      const routerEndpoint = process.env.NEXT_PUBLIC_ROUTER_ENDPOINT || "https://devnet-router.magicblock.app"
      const routerWsEndpoint = process.env.NEXT_PUBLIC_ROUTER_WS_ENDPOINT || "wss://devnet-router.magicblock.app"
      const routerConnection = new ConnectionMagicRouter(routerEndpoint, {
        wsEndpoint: routerWsEndpoint,
      })
      routerConnectionRef.current = routerConnection

      // Check delegation status BEFORE fetching account - when delegated, account lives on ephemeral validator, not base
      const delegationStatus = await routerConnection.getDelegationStatus(playerPk) as { isDelegated: boolean; fqdn?: string }
      let account: { data: Buffer } | null = null

      if (delegationStatus.isDelegated && delegationStatus.fqdn) {
        // Account is on ephemeral validator - fetch from there to preserve last_result and rollnum
        const ephemeralConn = new Connection(delegationStatus.fqdn, "confirmed")
        account = await ephemeralConn.getAccountInfo(playerPk)
      }

      if (!account) {
        // Not delegated, or account not found on ephemeral - fetch from base layer
        account = await connection.getAccountInfo(playerPk)
        if (!account) {
          await program.methods.initialize().rpc()
          account = await connection.getAccountInfo(playerPk)
        }
      }

      if (account) {
        try {
          const player = program.coder.accounts.decode("player", account.data)
          setPlayerAccountData({
            obstaclesKilled: Number(player.obstaclesKilled),
            score: Number(player.score),
            totalTimePlayedMs: Number(player.totalTimePlayedMs),
            movementsCount: Number(player.movementsCount),
          })
        } catch (error) {
          console.error("Failed to decode player on init:", error)
        }
      }

      const ephemeralEndpoint = process.env.NEXT_PUBLIC_EPHEMERAL_PROVIDER_ENDPOINT || "https://devnet.magicblock.app"
      setEphemeralEndpoint(ephemeralEndpoint)
      const ephemeralWsEndpoint = process.env.NEXT_PUBLIC_EPHEMERAL_WS_ENDPOINT || "wss://devnet.magicblock.app"
      const ephemeralConnection = new Connection(ephemeralEndpoint, {
        wsEndpoint: ephemeralWsEndpoint,
        commitment: "processed",
      })
      ephemeralConnectionRef.current = ephemeralConnection
      const ephemeralProvider = new anchor.AnchorProvider(
        ephemeralConnection,
        walletAdapterFrom(playerKeypairRef.current),
        anchor.AnchorProvider.defaultOptions()
      )
      ephemeralProgramRef.current = new anchor.Program(idl as anchor.Idl, ephemeralProvider)

      if (subscriptionIdRef.current !== null && ephemeralConnection) {
        await ephemeralConnection.removeAccountChangeListener(subscriptionIdRef.current).catch(console.error)
      }
      if (ephemeralConnection && playerPk) {
        subscriptionIdRef.current = ephemeralConnection.onAccountChange(
          playerPk,
          (accountInfo) => {
            if (!ephemeralProgramRef.current || !accountInfo?.data) return
            try {
              const player = ephemeralProgramRef.current.coder.accounts.decode("player", accountInfo.data)
              setPlayerAccountData({
                obstaclesKilled: Number(player.obstaclesKilled),
                score: Number(player.score),
                totalTimePlayedMs: Number(player.totalTimePlayedMs),
                movementsCount: Number(player.movementsCount),
              })
            } catch (error) {
              console.error("[WebSocket] Failed to decode player account:", error)
            }
          },
          { commitment: "processed" }
        )
      }

      const isDelegated = await refreshDelegationStatus()

      if (!isDelegated && routerConnectionRef.current) {
        setIsDelegating(true)
        try {
          const validatorResult = await routerConnectionRef.current.getClosestValidator()
          const validatorIdentity = validatorResult.identity
          const validatorFqdn = validatorResult.fqdn

          if (!validatorIdentity || !validatorFqdn) {
            throw new Error("Validator identity or fqdn not found in getClosestValidator response")
          }

          await updateEphemeralConnectionToValidator(validatorFqdn)

          await ensureFunds(connection, playerKeypairRef.current)
          const validatorPubkey = new PublicKey(validatorIdentity)
          const remainingAccounts = [
            { pubkey: validatorPubkey, isSigner: false, isWritable: false },
          ]
          await program.methods
            .delegate()
            .accounts({ user: playerKeypairRef.current.publicKey })
            .remainingAccounts(remainingAccounts)
            .rpc()

          if (delegationPollIntervalRef.current) {
            clearInterval(delegationPollIntervalRef.current)
          }

          delegationPollIntervalRef.current = setInterval(async () => {
            const delegated = await refreshDelegationStatus()
            if (delegated) {
              if (delegationPollIntervalRef.current) {
                clearInterval(delegationPollIntervalRef.current)
                delegationPollIntervalRef.current = null
              }
              setIsDelegating(false)
            }
          }, 1000)
        } catch (error) {
          console.error("Automatic delegation failed on startup:", error)
          if (delegationPollIntervalRef.current) {
            clearInterval(delegationPollIntervalRef.current)
            delegationPollIntervalRef.current = null
          }
          setIsDelegating(false)
          await fetchAndCacheBlockhash(connection, cachedBaseBlockhashRef)
          if (ephemeralConnectionRef.current) {
            await fetchAndCacheBlockhash(ephemeralConnectionRef.current, cachedEphemeralBlockhashRef)
          }
        }
      } else {
        await fetchAndCacheBlockhash(connection, cachedBaseBlockhashRef)
        if (ephemeralConnectionRef.current) {
          await fetchAndCacheBlockhash(ephemeralConnectionRef.current, cachedEphemeralBlockhashRef)
        }
      }

      if (blockhashIntervalRef.current) {
        clearInterval(blockhashIntervalRef.current)
      }

      blockhashIntervalRef.current = setInterval(() => {
        if (connectionRef.current) {
          fetchAndCacheBlockhash(connectionRef.current, cachedBaseBlockhashRef).catch(console.error)
        }
        if (ephemeralConnectionRef.current) {
          fetchAndCacheBlockhash(ephemeralConnectionRef.current, cachedEphemeralBlockhashRef).catch(console.error)
        }
      }, BLOCKHASH_REFRESH_INTERVAL_MS)

      setIsInitialized(true)
    } catch (error) {
      console.error("Failed to initialize game:", error)
      setIsInitialized(false)
    }
  }, [refreshDelegationStatus, updateEphemeralConnectionToValidator])

  useEffect(() => {
    initializeProgram()

    return () => {
      clearAllIntervals()
      if (blockhashIntervalRef.current) {
        clearInterval(blockhashIntervalRef.current)
        blockhashIntervalRef.current = null
      }
      if (subscriptionIdRef.current !== null && ephemeralConnectionRef.current) {
        ephemeralConnectionRef.current.removeAccountChangeListener(subscriptionIdRef.current).catch(console.error)
        subscriptionIdRef.current = null
      }
    }
  }, [clearAllIntervals, initializeProgram])

  const handleDelegateToValidator = useCallback(async (validatorIdentity: string, validatorFqdn: string) => {
    if (!programRef.current || !connectionRef.current || !playerKeypairRef.current || !playerPdaRef.current) return
    if (isDelegated) return

    setIsDelegating(true)
    try {
      const connection = connectionRef.current
      const playerKeypair = playerKeypairRef.current
      const validatorPubkey = new PublicKey(validatorIdentity)

      await updateEphemeralConnectionToValidator(validatorFqdn)
      await ensureFunds(connection, playerKeypair)
      const remainingAccounts = [
        { pubkey: validatorPubkey, isSigner: false, isWritable: false },
      ]
      await programRef.current.methods
        .delegate()
        .accounts({ user: playerKeypair.publicKey })
        .remainingAccounts(remainingAccounts)
        .rpc()

      if (delegationPollIntervalRef.current) {
        clearInterval(delegationPollIntervalRef.current)
      }

      delegationPollIntervalRef.current = setInterval(async () => {
        const delegated = await refreshDelegationStatus()
        if (delegated) {
          if (delegationPollIntervalRef.current) {
            clearInterval(delegationPollIntervalRef.current)
            delegationPollIntervalRef.current = null
          }
          setIsDelegating(false)
        }
      }, 1000)
    } catch (error) {
      console.error("Delegation failed:", error)
      if (delegationPollIntervalRef.current) {
        clearInterval(delegationPollIntervalRef.current)
        delegationPollIntervalRef.current = null
      }
      setIsDelegating(false)
    }
  }, [isDelegated, refreshDelegationStatus, updateEphemeralConnectionToValidator])

  const handleDelegate = useCallback(async () => {
    if (!programRef.current || !connectionRef.current || !playerKeypairRef.current || !playerPdaRef.current || !routerConnectionRef.current) return
    if (isDelegated) return

    setIsDelegating(true)
    try {
      const validatorResult = await routerConnectionRef.current.getClosestValidator()
      const validatorIdentity = validatorResult.identity
      const validatorFqdn = validatorResult.fqdn

      if (!validatorIdentity || !validatorFqdn) {
        throw new Error("Validator identity or fqdn not found in getClosestValidator response")
      }

      await handleDelegateToValidator(validatorIdentity, validatorFqdn)
    } catch (error) {
      console.error("Delegation failed:", error)
      if (delegationPollIntervalRef.current) {
        clearInterval(delegationPollIntervalRef.current)
        delegationPollIntervalRef.current = null
      }
      setIsDelegating(false)
    }
  }, [isDelegated, handleDelegateToValidator])

  const handleUndelegate = useCallback(async () => {
    if (!programRef.current || !playerKeypairRef.current || !playerPdaRef.current || !routerConnectionRef.current) return
    if (!isDelegated) return

    setIsUndelegating(true)
    try {
      const playerKeypair = playerKeypairRef.current
      const playerPda = playerPdaRef.current
      const program = programRef.current

      if (!playerKeypair || !playerPda || !program) {
        throw new Error("Required refs not available")
      }

      const delegationStatus = await routerConnectionRef.current.getDelegationStatus(playerPda)
      const delegationStatusWithFqdn = delegationStatus as { isDelegated: boolean; fqdn?: string }

      if (!delegationStatusWithFqdn.fqdn) {
        throw new Error("FQDN not found in delegation status")
      }

      const validatorFqdn = delegationStatusWithFqdn.fqdn
      const wsEndpoint = validatorFqdn.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://")

      const connection = new Connection(validatorFqdn, {
        wsEndpoint,
        commitment: "processed",
      })

      const ephemeralProgram = new anchor.Program(idl as anchor.Idl, new anchor.AnchorProvider(
        connection,
        walletAdapterFrom(playerKeypair),
        anchor.AnchorProvider.defaultOptions()
      ))

      await ephemeralProgram.methods
        .undelegate()
        .accounts({
          payer: playerKeypair.publicKey,
          user: playerPda,
        })
        .rpc()

      if (delegationPollIntervalRef.current) {
        clearInterval(delegationPollIntervalRef.current)
      }

      delegationPollIntervalRef.current = setInterval(async () => {
        const delegated = await refreshDelegationStatus()
        if (!delegated) {
          if (delegationPollIntervalRef.current) {
            clearInterval(delegationPollIntervalRef.current)
            delegationPollIntervalRef.current = null
          }
          setIsUndelegating(false)
        }
      }, 1000)
    } catch (error) {
      console.error("Undelegation failed:", error)
      if (delegationPollIntervalRef.current) {
        clearInterval(delegationPollIntervalRef.current)
        delegationPollIntervalRef.current = null
      }
      setIsUndelegating(false)
    }
  }, [isDelegated, refreshDelegationStatus])

  const recordKill = useCallback((scoreDelta: number) => {
    if (!ephemeralProgramRef.current || !playerKeypairRef.current || !playerPdaRef.current || !ephemeralConnectionRef.current) return

    const connection = ephemeralConnectionRef.current
    Promise.all([
      ephemeralProgramRef.current.methods.recordKill(scoreDelta).accounts({
        payer: playerKeypairRef.current.publicKey,
        player: playerPdaRef.current,
      }).transaction(),
      getBlockhashAsync(connection, true),
    ])
      .then(([tx, blockhash]) => {
        tx.recentBlockhash = blockhash
        tx.feePayer = playerKeypairRef.current.publicKey
        tx.sign(playerKeypairRef.current)
        return connection.sendRawTransaction(tx.serialize(), { skipPreflight: true })
      })
      .then(() => fetchAndCacheBlockhash(connection, cachedEphemeralBlockhashRef))
      .catch((error) => console.error("[RecordKill] Transaction error:", error))
  }, [getBlockhashAsync])

  const endSession = useCallback(async (stats: GameStats) => {
    if (!ephemeralProgramRef.current || !playerKeypairRef.current || !playerPdaRef.current || !ephemeralConnectionRef.current) return

    try {
      const connection = ephemeralConnectionRef.current
      const [tx, blockhash] = await Promise.all([
        ephemeralProgramRef.current.methods.endSession(
          new anchor.BN(stats.timePlayedMs),
          stats.movements
        ).accounts({
          payer: playerKeypairRef.current.publicKey,
          player: playerPdaRef.current,
        }).transaction(),
        getBlockhashAsync(connection, true),
      ])

      tx.recentBlockhash = blockhash
      tx.feePayer = playerKeypairRef.current.publicKey
      tx.sign(playerKeypairRef.current)

      const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true })
      fetchAndCacheBlockhash(connection, cachedEphemeralBlockhashRef).catch(console.error)

      setGameHistory(prev => [
        {
          score: stats.score,
          kills: stats.obstaclesKilled,
          timeMs: stats.timePlayedMs,
          movements: stats.movements,
          signature,
        },
        ...prev,
      ])
    } catch (error) {
      console.error("[EndSession] Transaction error:", error)
      setGameHistory(prev => [
        {
          score: stats.score,
          kills: stats.obstaclesKilled,
          timeMs: stats.timePlayedMs,
          movements: stats.movements,
        },
        ...prev,
      ])
    }
  }, [getBlockhashAsync])

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      console.error("Failed to copy:", error)
    }
  }

  const handleGetClosestValidator = useCallback(async () => {
    if (!routerConnectionRef.current) return
    try {
      const result = await routerConnectionRef.current.getClosestValidator()
      console.log("getClosestValidator result:", result)
    } catch (error) {
      console.error("Failed to get closest validator:", error)
    }
  }, [])

  const formatAddress = (addr: string) => {
    if (!addr) return ""
    return `${addr.substring(0, 8)}...${addr.substring(addr.length - 8)}`
  }

  const shortenSignature = (signature: string) => {
    if (!signature) return ""
    return `${signature.substring(0, 4)}...${signature.substring(signature.length - 4)}`
  }

  const getExplorerUrl = (signature: string) => {
    if (ephemeralEndpoint) {
      const encodedUrl = encodeURIComponent(ephemeralEndpoint)
      return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodedUrl}`
    }
    return `https://explorer.solana.com/tx/${signature}?cluster=devnet`
  }

  return (
    <div className="flex flex-col min-h-screen bg-gray-100">
      <div className="absolute top-4 right-4 z-10 flex flex-col gap-2">
        <SolanaAddress />
        {playerPda && (
          <Card className="w-80">
            <Accordion type="single" collapsible className="w-full">
              <AccordionItem value="debug" className="border-none">
                <AccordionTrigger className="px-6 py-3 hover:no-underline">
                  <CardTitle className="text-sm font-medium">Debug</CardTitle>
                </AccordionTrigger>
                <AccordionContent>
                  <CardContent className="space-y-3 pt-0">
                    <div className="space-y-1">
                      <div className="text-xs text-muted-foreground">PDA Address</div>
                      <div
                        className="flex items-center gap-2 cursor-pointer hover:bg-gray-50 rounded px-2 py-1 transition-colors"
                        onClick={() => copyToClipboard(playerPda.toBase58())}
                      >
                        <span className="text-xs font-mono">{formatAddress(playerPda.toBase58())}</span>
                        {copied ? <Check className="h-3 w-3 text-green-500" /> : <Copy className="h-3 w-3 text-gray-400" />}
                      </div>
                    </div>
                    {ephemeralEndpoint && (
                      <div className="space-y-1 pt-2 border-t">
                        <div className="text-xs text-muted-foreground">Ephemeral Connection</div>
                        <div className="text-xs font-mono break-all">{ephemeralEndpoint}</div>
                      </div>
                    )}
                    <div className="pt-2 border-t space-y-2">
                      <button
                        onClick={handleGetClosestValidator}
                        disabled={!isInitialized}
                        className="w-full px-3 py-1.5 bg-gray-600 text-white rounded text-xs font-medium hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Get Closest Validator
                      </button>
                      <div className="grid grid-cols-3 gap-2">
                        <button
                          onClick={() => handleDelegateToValidator("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd", "https://devnet-us.magicblock.app")}
                          disabled={!isInitialized || isDelegated || isDelegating}
                          className="px-2 py-1.5 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          US
                        </button>
                        <button
                          onClick={() => handleDelegateToValidator("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57", "https://devnet-as.magicblock.app")}
                          disabled={!isInitialized || isDelegated || isDelegating}
                          className="px-2 py-1.5 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          AS
                        </button>
                        <button
                          onClick={() => handleDelegateToValidator("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e", "https://devnet-eu.magicblock.app")}
                          disabled={!isInitialized || isDelegated || isDelegating}
                          className="px-2 py-1.5 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          EU
                        </button>
                      </div>
                      <button
                        onClick={handleUndelegate}
                        disabled={!isInitialized || !isDelegated || isUndelegating}
                        className="w-full px-3 py-1.5 bg-red-600 text-white rounded text-xs font-medium hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isUndelegating ? "Undelegating..." : "Undelegate"}
                      </button>
                    </div>
                    {playerAccountData && (
                      <div className="grid grid-cols-2 gap-3 pt-2 border-t">
                        <div className="space-y-1">
                          <div className="text-xs text-muted-foreground">Score</div>
                          <div className="text-sm font-semibold">{playerAccountData.score}</div>
                        </div>
                        <div className="space-y-1">
                          <div className="text-xs text-muted-foreground">Obstacles Killed</div>
                          <div className="text-sm font-semibold">{playerAccountData.obstaclesKilled}</div>
                        </div>
                        <div className="space-y-1">
                          <div className="text-xs text-muted-foreground">Total Time Played</div>
                          <div className="text-sm font-semibold">{(playerAccountData.totalTimePlayedMs / 1000).toFixed(1)}s</div>
                        </div>
                        <div className="space-y-1">
                          <div className="text-xs text-muted-foreground">Movements</div>
                          <div className="text-sm font-semibold">{playerAccountData.movementsCount}</div>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </Card>
        )}
      </div>

      <div className="flex flex-col items-center justify-center px-8 py-8 flex-grow">
        <div className="flex flex-row items-start justify-center gap-16">
          <div className="flex flex-col items-center flex-shrink-0">
            <div className="flex items-center gap-4 mb-6">
              <Badge className={`px-4 py-1.5 text-sm ${isDelegated ? "bg-green-600 text-white border-green-600" : "bg-amber-600 text-white border-amber-600"}`}>
                {isDelegated ? "Delegated" : "Undelegated"}
              </Badge>
              {!isDelegated && (
                <button
                  onClick={handleDelegate}
                  disabled={!isInitialized || isDelegating}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium shadow hover:bg-blue-700 disabled:opacity-50"
                >
                  {isDelegating ? "Delegating..." : "Delegate"}
                </button>
              )}
            </div>

            <ObstacleGame
              isPlaying={isGamePlaying}
              onStart={() => setIsGamePlaying(true)}
              onKill={(scoreDelta) => recordKill(scoreDelta)}
              onGameOver={(stats) => {
                endSession(stats)
                setIsGamePlaying(false)
              }}
              disabled={!isInitialized || !isDelegated}
            />
          </div>

          <div className="flex flex-col w-96 ml-8 -mt-16 flex-shrink-0">
            <div className="bg-white rounded-lg shadow border overflow-hidden">
              <div className="h-[400px] overflow-y-auto custom-scrollbar">
                <Table>
                  <TableHeader className="sticky top-0 bg-white z-10">
                    <TableRow>
                      <TableHead>Score</TableHead>
                      <TableHead>Kills</TableHead>
                      <TableHead>Time</TableHead>
                      <TableHead>Moves</TableHead>
                      <TableHead className="w-16"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {gameHistory.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                          No sessions yet
                        </TableCell>
                      </TableRow>
                    ) : (
                      gameHistory.slice(0, 10).map((entry, index) => (
                        <TableRow key={index}>
                          <TableCell className="font-medium">{entry.score}</TableCell>
                          <TableCell>{entry.kills}</TableCell>
                          <TableCell className="font-mono">{(entry.timeMs / 1000).toFixed(1)}s</TableCell>
                          <TableCell>{entry.movements}</TableCell>
                          <TableCell>
                            {entry.signature && (
                              <a
                                href={getExplorerUrl(entry.signature)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[10px] text-gray-500 hover:text-gray-700 hover:underline font-mono"
                              >
                                {shortenSignature(entry.signature)}
                              </a>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
