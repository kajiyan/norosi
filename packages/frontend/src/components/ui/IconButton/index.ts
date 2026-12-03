/**
 * IconButton Component Exports
 *
 * Public API for the IconButton component. Exports the main component,
 * CVA variant configurations, and TypeScript types.
 *
 * Usage:
 * ```typescript
 * import { IconButton } from '@/components/IconButton'
 * import { BranchIcon } from '@/components/ui/Icons'
 *
 * <IconButton icon={<BranchIcon />} variant="default" size="md" aria-label="Branch" />
 * ```
 */

export { IconButton } from './IconButton';
export { iconButtonVariants } from './IconButton';
export type { IconButtonProps } from './types';
