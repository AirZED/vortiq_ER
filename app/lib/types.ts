export type GameEntry = {
  score: number
  kills: number
  timeMs: number
  movements: number
  signature?: string
  isPending?: boolean
}

export type CachedBlockhash = {
  blockhash: string
  lastValidBlockHeight: number
  timestamp: number
}

