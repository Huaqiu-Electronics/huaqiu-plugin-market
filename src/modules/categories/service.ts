/**
 * Category service: the server-maintained category catalogue (PRD §6.1).
 */
import type { CategoryListResult } from '@/contracts'
import { invalidInput } from '@/lib/errors'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import type { CategoryRecord } from '../types'

export interface CategoryService {
  listCategories(): Promise<CategoryListResult>
  /** Resolve a category that submissions may use, or refuse `invalid_input`. */
  requireEnabled(id: string): Promise<CategoryRecord>
}

export function createCategoryService(repository: MarketplaceRepository): CategoryService {
  return {
    async listCategories(): Promise<CategoryListResult> {
      const all = await repository.listCategories()
      return {
        items: all
          .filter((category) => category.enabled)
          .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
          .map((category) => ({
            id: category.id,
            name: category.name,
            description: category.description,
            sortOrder: category.sortOrder,
            enabled: category.enabled,
          })),
      }
    },

    async requireEnabled(id: string): Promise<CategoryRecord> {
      const category = await repository.getCategory(id)
      if (category === null || !category.enabled) {
        throw invalidInput('unknown or disabled category', { categoryId: id })
      }
      return category
    },
  }
}
