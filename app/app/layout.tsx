import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Obstacle Runner',
  description: 'Dodge and kill obstacles. Stats on Solana.',
  generator: 'v0.dev',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
