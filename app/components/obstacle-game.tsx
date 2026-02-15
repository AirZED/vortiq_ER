"use client"

import { useCallback, useEffect, useRef, useState } from "react"

const CANVAS_WIDTH = 400
const CANVAS_HEIGHT = 500
const PLAYER_WIDTH = 40
const PLAYER_HEIGHT = 20
const OBSTACLE_SIZE = 24
const BULLET_SIZE = 6
const MOVE_SPEED = 8
const OBSTACLE_SPEED = 3
const BULLET_SPEED = 10
const KILL_POINTS = 10

export type GameStats = {
  score: number
  obstaclesKilled: number
  movements: number
  timePlayedMs: number
}

type Obstacle = { x: number; y: number }
type Bullet = { x: number; y: number }

type Props = {
  isPlaying: boolean
  onStart: () => void
  onKill: (scoreDelta: number) => void
  onGameOver: (stats: GameStats) => void
  disabled?: boolean
}

export default function ObstacleGame({ isPlaying, onStart, onKill, onGameOver, disabled }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [gameState, setGameState] = useState<"idle" | "playing" | "over">("idle")
  const playerXRef = useRef(CANVAS_WIDTH / 2 - PLAYER_WIDTH / 2)
  const obstaclesRef = useRef<Obstacle[]>([])
  const bulletsRef = useRef<Bullet[]>([])
  const scoreRef = useRef(0)
  const killsRef = useRef(0)
  const movementsRef = useRef(0)
  const startTimeRef = useRef(0)
  const lastObstacleRef = useRef(0)
  const animationRef = useRef<number>()

  const spawnObstacle = useCallback(() => {
    const x = Math.random() * (CANVAS_WIDTH - OBSTACLE_SIZE)
    obstaclesRef.current.push({ x, y: 0 })
  }, [])

  const gameLoop = useCallback(() => {
    if (gameState !== "playing") return

    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const now = Date.now()
    if (now - lastObstacleRef.current > 1200) {
      spawnObstacle()
      lastObstacleRef.current = now
    }

    // Move obstacles down
    obstaclesRef.current = obstaclesRef.current.map((o) => ({
      ...o,
      y: o.y + OBSTACLE_SPEED,
    }))

    // Move bullets up
    bulletsRef.current = bulletsRef.current
      .map((b) => ({ ...b, y: b.y - BULLET_SPEED }))
      .filter((b) => b.y > 0)

    // Check bullet-obstacle collisions
    const hitObstacleIndices = new Set<number>()
    const hitBulletIndices = new Set<number>()
    for (let oi = 0; oi < obstaclesRef.current.length; oi++) {
      const obs = obstaclesRef.current[oi]
      for (let bi = 0; bi < bulletsRef.current.length; bi++) {
        const b = bulletsRef.current[bi]
        if (
          b.x < obs.x + OBSTACLE_SIZE &&
          b.x + BULLET_SIZE > obs.x &&
          b.y < obs.y + OBSTACLE_SIZE &&
          b.y + BULLET_SIZE > obs.y
        ) {
          hitObstacleIndices.add(oi)
          hitBulletIndices.add(bi)
          scoreRef.current += KILL_POINTS
          killsRef.current += 1
          onKill(KILL_POINTS)
          break
        }
      }
    }
    obstaclesRef.current = obstaclesRef.current.filter((_, i) => !hitObstacleIndices.has(i))
    bulletsRef.current = bulletsRef.current.filter((_, i) => !hitBulletIndices.has(i))

    // Check player-obstacle collision (game over)
    const playerY = CANVAS_HEIGHT - PLAYER_HEIGHT - 10
    for (const obs of obstaclesRef.current) {
      if (obs.y + OBSTACLE_SIZE > playerY && obs.y < playerY + PLAYER_HEIGHT) {
        if (
          playerXRef.current < obs.x + OBSTACLE_SIZE &&
          playerXRef.current + PLAYER_WIDTH > obs.x
        ) {
          setGameState("over")
          onGameOver({
            score: scoreRef.current,
            obstaclesKilled: killsRef.current,
            movements: movementsRef.current,
            timePlayedMs: now - startTimeRef.current,
          })
          return
        }
      }
    }

    // Remove off-screen obstacles
    obstaclesRef.current = obstaclesRef.current.filter((o) => o.y < CANVAS_HEIGHT)

    // Draw
    ctx.fillStyle = "#1a1a2e"
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)

    ctx.fillStyle = "#4ade80"
    ctx.fillRect(playerXRef.current, playerY, PLAYER_WIDTH, PLAYER_HEIGHT)

    ctx.fillStyle = "#f87171"
    for (const obs of obstaclesRef.current) {
      ctx.fillRect(obs.x, obs.y, OBSTACLE_SIZE, OBSTACLE_SIZE)
    }

    ctx.fillStyle = "#fbbf24"
    for (const b of bulletsRef.current) {
      ctx.fillRect(b.x, b.y, BULLET_SIZE, BULLET_SIZE)
    }

    ctx.fillStyle = "#fff"
    ctx.font = "16px monospace"
    ctx.fillText(`Score: ${scoreRef.current}`, 10, 25)

    animationRef.current = requestAnimationFrame(gameLoop)
  }, [gameState, spawnObstacle, onKill, onGameOver])

  useEffect(() => {
    if (gameState === "playing") {
      animationRef.current = requestAnimationFrame(gameLoop)
    }
    return () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current)
    }
  }, [gameState, gameLoop])

  useEffect(() => {
    if (isPlaying && gameState === "idle") {
      setGameState("playing")
      playerXRef.current = CANVAS_WIDTH / 2 - PLAYER_WIDTH / 2
      obstaclesRef.current = []
      bulletsRef.current = []
      scoreRef.current = 0
      killsRef.current = 0
      movementsRef.current = 0
      startTimeRef.current = Date.now()
      lastObstacleRef.current = Date.now()
    }
  }, [isPlaying, gameState])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (gameState !== "playing") return
      if (e.key === "ArrowLeft") {
        e.preventDefault()
        playerXRef.current = Math.max(0, playerXRef.current - MOVE_SPEED)
        movementsRef.current += 1
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        playerXRef.current = Math.min(CANVAS_WIDTH - PLAYER_WIDTH, playerXRef.current + MOVE_SPEED)
        movementsRef.current += 1
      } else if (e.key === " ") {
        e.preventDefault()
        bulletsRef.current.push({
          x: playerXRef.current + PLAYER_WIDTH / 2 - BULLET_SIZE / 2,
          y: CANVAS_HEIGHT - PLAYER_HEIGHT - 10 - BULLET_SIZE,
        })
      }
    },
    [gameState]
  )

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [handleKeyDown])

  const handleStart = () => {
    onStart()
    setGameState("playing")
    playerXRef.current = CANVAS_WIDTH / 2 - PLAYER_WIDTH / 2
    obstaclesRef.current = []
    bulletsRef.current = []
    scoreRef.current = 0
    killsRef.current = 0
    movementsRef.current = 0
    startTimeRef.current = Date.now()
    lastObstacleRef.current = Date.now()
  }

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="rounded-lg overflow-hidden border-2 border-gray-700 shadow-xl bg-[#1a1a2e]">
        <canvas
          ref={canvasRef}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          className="block"
          style={{ imageRendering: "pixelated" }}
        />
      </div>
      <div className="text-sm text-muted-foreground text-center">
        ← → to move &nbsp;|&nbsp; Space to shoot
      </div>
      {gameState === "idle" && (
        <button
          onClick={handleStart}
          disabled={disabled}
          className="px-8 py-3 bg-emerald-600 text-white rounded-lg font-semibold hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Start Game
        </button>
      )}
      {gameState === "over" && (
        <button
          onClick={handleStart}
          disabled={disabled}
          className="px-8 py-3 bg-emerald-600 text-white rounded-lg font-semibold hover:bg-emerald-700 disabled:opacity-50 transition-colors"
        >
          Play Again
        </button>
      )}
    </div>
  )
}
