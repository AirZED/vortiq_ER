"use client"

import { useCallback, useEffect, useRef, useState } from "react"

const LANE_COUNT = 4
const LANE_HEIGHT = 80
const PLAYER_SIZE = 50
const OBSTACLE_SIZE = 45
const GAME_WIDTH = 400
const GAME_HEIGHT = LANE_COUNT * LANE_HEIGHT
const MOVE_SPEED = 8
const OBSTACLE_SPEED = 4
const SPAWN_INTERVAL_MS = 1200
const KILL_SCORE = 50
const DODGE_SCORE = 5
const SURVIVE_SCORE_PER_MS = 0.01

export type GameStats = {
  obstaclesKilled: number
  score: number
  timePlayedMs: number
  movementCount: number
}

type Obstacle = {
  id: number
  lane: number
  x: number
  type: "dodge" | "kill"
}

export default function ObstacleRunner({
  onGameOver,
  isPlaying,
  onStart,
}: {
  onGameOver: (stats: GameStats) => void
  isPlaying: boolean
  onStart: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [playerLane, setPlayerLane] = useState(1)
  const [displayStats, setDisplayStats] = useState({ score: 0, obstaclesKilled: 0, movementCount: 0 })
  const obstaclesRef = useRef<Obstacle[]>([])
  const obstacleIdRef = useRef(0)
  const statsRef = useRef({ obstaclesKilled: 0, score: 0, timePlayedMs: 0, movementCount: 0 })
  const startTimeRef = useRef<number>(0)
  const animationRef = useRef<number>(0)
  const lastSpawnRef = useRef<number>(0)
  const lastStatsUpdateRef = useRef<number>(0)

  const getLaneY = (lane: number) => lane * LANE_HEIGHT + LANE_HEIGHT / 2 - PLAYER_SIZE / 2

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !isPlaying) return

    const ctx = canvas.getContext("2d")
    if (!ctx) return

    ctx.fillStyle = "#0f172a"
    ctx.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT)

    // Lanes
    ctx.strokeStyle = "#334155"
    ctx.lineWidth = 1
    for (let i = 1; i < LANE_COUNT; i++) {
      ctx.beginPath()
      ctx.moveTo(0, i * LANE_HEIGHT)
      ctx.lineTo(GAME_WIDTH, i * LANE_HEIGHT)
      ctx.stroke()
    }

    // Player
    ctx.fillStyle = "#22c55e"
    ctx.shadowColor = "#22c55e"
    ctx.shadowBlur = 10
    ctx.fillRect(30, getLaneY(playerLane), PLAYER_SIZE, PLAYER_SIZE)
    ctx.shadowBlur = 0

    // Obstacles
    obstaclesRef.current.forEach((obs) => {
      ctx.fillStyle = obs.type === "kill" ? "#ef4444" : "#f59e0b"
      ctx.fillRect(obs.x, getLaneY(obs.lane), OBSTACLE_SIZE, OBSTACLE_SIZE)
    })

    animationRef.current = requestAnimationFrame(draw)
  }, [isPlaying, playerLane])

  useEffect(() => {
    if (isPlaying) {
      draw()
    }
    return () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current)
    }
  }, [draw, isPlaying])

  useEffect(() => {
    if (!isPlaying) return

    startTimeRef.current = Date.now()
    lastSpawnRef.current = Date.now()
    obstaclesRef.current = []
    statsRef.current = { obstaclesKilled: 0, score: 0, timePlayedMs: 0, movementCount: 0 }

    const gameLoop = () => {
      const now = Date.now()
      statsRef.current.timePlayedMs = now - startTimeRef.current
      statsRef.current.score = Math.floor(
        statsRef.current.obstaclesKilled * KILL_SCORE +
        statsRef.current.timePlayedMs * SURVIVE_SCORE_PER_MS
      )
      if (now - lastStatsUpdateRef.current > 100) {
        lastStatsUpdateRef.current = now
        setDisplayStats({
          score: statsRef.current.score,
          obstaclesKilled: statsRef.current.obstaclesKilled,
          movementCount: statsRef.current.movementCount,
        })
      }

      // Spawn obstacles
      if (now - lastSpawnRef.current > SPAWN_INTERVAL_MS) {
        lastSpawnRef.current = now
        const lane = Math.floor(Math.random() * LANE_COUNT)
        const type = Math.random() > 0.5 ? "kill" : "dodge"
        obstaclesRef.current.push({
          id: obstacleIdRef.current++,
          lane,
          x: GAME_WIDTH,
          type,
        })
      }

      // Move obstacles & collision
      obstaclesRef.current = obstaclesRef.current
        .map((obs) => ({ ...obs, x: obs.x - OBSTACLE_SPEED }))
        .filter((obs) => {
          const inPlayerZone = obs.x < 30 + PLAYER_SIZE && obs.x + OBSTACLE_SIZE > 30
          const sameLane = obs.lane === playerLane
          if (inPlayerZone && sameLane) {
            if (obs.type === "dodge") {
              onGameOver(statsRef.current)
            }
            return false
          }
          return obs.x > -OBSTACLE_SIZE
        })
    }

    const interval = setInterval(gameLoop, 16)
    return () => clearInterval(interval)
  }, [isPlaying, playerLane, onGameOver])

  const killObstacle = useCallback(() => {
    const inRange = obstaclesRef.current.find(
      (o) => o.type === "kill" && o.x < 120 && o.x > 40 && o.lane === playerLane
    )
    if (inRange) {
      statsRef.current.obstaclesKilled++
      obstaclesRef.current = obstaclesRef.current.filter((o) => o.id !== inRange.id)
    }
  }, [playerLane])

  useEffect(() => {
    if (!isPlaying) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp" || e.key === "w") {
        e.preventDefault()
        setPlayerLane((p) => Math.max(0, p - 1))
        statsRef.current.movementCount++
      } else if (e.key === "ArrowDown" || e.key === "s") {
        e.preventDefault()
        setPlayerLane((p) => Math.min(LANE_COUNT - 1, p + 1))
        statsRef.current.movementCount++
      } else if (e.key === " " || e.key === "x") {
        e.preventDefault()
        killObstacle()
        statsRef.current.movementCount++
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isPlaying, killObstacle])

  if (!isPlaying) {
    return (
      <div className="flex flex-col items-center gap-4">
        <div
          className="w-[400px] h-[320px] bg-slate-900 rounded-lg border-2 border-slate-600 flex items-center justify-center cursor-pointer hover:border-slate-500 transition-colors"
          onClick={onStart}
        >
          <div className="text-center">
            <p className="text-2xl font-bold text-slate-300 mb-2">Obstacle Runner</p>
            <p className="text-slate-400 text-sm">Click to start</p>
            <p className="text-slate-500 text-xs mt-4">↑↓ or W/S to move lanes</p>
            <p className="text-slate-500 text-xs">SPACE or X to kill red obstacles</p>
            <p className="text-slate-500 text-xs">Dodge orange obstacles</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <canvas
        ref={canvasRef}
        width={GAME_WIDTH}
        height={GAME_HEIGHT}
        className="rounded-lg border-2 border-slate-600 bg-slate-900 cursor-crosshair"
        tabIndex={0}
        onClick={killObstacle}
      />
      <p className="text-slate-400 text-sm">
        Score: {displayStats.score} | Kills: {displayStats.obstaclesKilled} | Moves:{" "}
        {displayStats.movementCount}
      </p>
    </div>
  )
}
