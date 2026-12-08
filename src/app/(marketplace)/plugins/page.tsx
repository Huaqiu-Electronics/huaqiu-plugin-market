import { pluginListQuerySchema } from '@/contracts'
import { getServices } from '@/lib/container'
import { CategoryFilter, Empty, PluginCard } from '../ui'

export const dynamic = 'force-dynamic'

/** Browse page: search, category filter, and page navigation. */
export default async function PluginsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}): Promise<React.ReactElement> {
  const params = await searchParams
  const first = (key: string): string | undefined => {
    const value = params[key]
    return Array.isArray(value) ? value[0] : value
  }

  const parsed = pluginListQuerySchema.safeParse({
    ...(first('q') === undefined ? {} : { q: first('q') }),
    ...(first('category') === undefined ? {} : { category: first('category') }),
    ...(first('sort') === undefined ? {} : { sort: first('sort') }),
    ...(first('page') === undefined ? {} : { page: first('page') }),
  })
  // A malformed query is not an error page: show the default catalog instead.
  const query = parsed.success ? parsed.data : pluginListQuerySchema.parse({})
  const result = await getServices().catalog.listPlugins(query)

  const pageHref = (page: number): string => {
    const search = new URLSearchParams()
    if (query.q !== undefined) search.set('q', query.q)
    if (query.category !== undefined) search.set('category', query.category)
    if (query.sort !== 'updated') search.set('sort', query.sort)
    search.set('page', String(page))
    return `/plugins?${search.toString()}`
  }

  return (
    <div className="shell">
      <h1>Browse plugins</h1>
      <p className="lede">
        Only approved versions of active plugins appear here. Filering by category narrows the
        catalog; the API offers the same filters.
      </p>

      <CategoryFilter value={query.category} />

      {result.items.length === 0 ? (
        <Empty>No plugin matches this search.</Empty>
      ) : (
        <div className="grid">
          {result.items.map((plugin) => (
            <PluginCard key={plugin.name} plugin={plugin} />
          ))}
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 24 }}>
        {query.page > 1 ? <a href={pageHref(query.page - 1)}>← Previous</a> : null}
        <span className="muted">
          Page {result.page} of {Math.max(1, result.totalPages)} · {result.total} result
          {result.total === 1 ? '' : 's'}
        </span>
        {query.page < result.totalPages ? <a href={pageHref(query.page + 1)}>Next →</a> : null}
      </div>
    </div>
  )
}
