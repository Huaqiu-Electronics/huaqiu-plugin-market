import { TopBar } from './ui'

export default function MarketplaceLayout({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <>
      <TopBar active="browse" />
      {children}
    </>
  )
}
