import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Huaqiu Plugin Market',
  description: 'Approved DSH plugins for hardware engineering, published by Huaqiu.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
