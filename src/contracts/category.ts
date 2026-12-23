/**
 * Category contract (PRD §6.1): maintained server-side, served in display order.
 */
import { z } from 'zod'
import { categoryIdSchema } from './common'

export const categoryViewSchema = z.object({
  id: categoryIdSchema,
  name: z.string().min(1),
  description: z.string().nullable(),
  sortOrder: z.number().int(),
  enabled: z.boolean(),
})
export type CategoryView = z.infer<typeof categoryViewSchema>

export const categoryListResultSchema = z.object({
  items: z.array(categoryViewSchema),
})
export type CategoryListResult = z.infer<typeof categoryListResultSchema>
