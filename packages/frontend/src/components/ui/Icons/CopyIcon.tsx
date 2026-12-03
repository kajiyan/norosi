import type { IconProps } from './Icon';

export const CopyIcon = ({ size = 24, className, ...props }: IconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
    {...props}
  >
    {/* Back sheet: top-left L-shaped edge peeking out behind the front sheet */}
    <path d="M16,3H3v13h2V5h11v-2Z" fill="currentColor" strokeWidth="0" />
    {/* Front sheet: 2px outline square */}
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M21,8h-13v13h13v-13ZM19,10v9h-9v-9h9Z"
      fill="currentColor"
      strokeWidth="0"
    />
  </svg>
);

CopyIcon.displayName = 'CopyIcon';
