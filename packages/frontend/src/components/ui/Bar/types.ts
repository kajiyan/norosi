import type { ReactNode, CSSProperties } from 'react';

/** Props for the bottom navigation Bar (its slots are passed as children). */
export interface BarProps {
  /** Applied to the outer <nav> */
  readonly className?: string;
  /** Applied to the outer <nav> (prefer className) */
  readonly style?: CSSProperties;
  /** Slots: BarItem / BarCenterButton */
  readonly children?: ReactNode;
}

/** Props shared by both BarItem render modes */
export interface BarItemBaseProps {
  /** Icon element (24px) */
  readonly icon: ReactNode;
  /** Current page — fills the capsule behind the icon */
  readonly isActive?: boolean;
  /** Accessible name (the item is icon-only) */
  readonly label: string;
  /** Applied to the root button / slotted child */
  readonly className?: string;
}

/** BarItem rendered as its own <button> */
export interface BarItemAsButtonProps extends BarItemBaseProps {
  readonly asChild?: false;
  readonly onClick?: (event?: React.MouseEvent<HTMLButtonElement>) => void;
  readonly children?: never;
}

/** BarItem merged into a single child (e.g. Next.js <Link>) */
export interface BarItemAsChildProps extends BarItemBaseProps {
  readonly asChild: true;
  readonly children: React.ReactElement;
  readonly onClick?: never;
}

export type BarItemProps = BarItemAsButtonProps | BarItemAsChildProps;

/** Props for the center mint button */
export interface BarCenterButtonProps {
  /** Pressing mints an NFT on-chain (filled stone look); false = temporary signal (white, dashed ring). See mintsOnChain. */
  readonly onChain: boolean;
  /** Accessible name: Light / Mint / Relay */
  readonly label: string;
  readonly onClick: () => void;
}
