import { LanguageSwitch } from '@/components/features/LanguageSwitch';

/** Shared styling for inline links: visible underline + visible keyboard focus. */
export const LINK_CLASS =
  'underline underline-offset-2 rounded-sm hover:text-stone-800 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500';

export function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className={LINK_CLASS} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/**
 * The date line under the title, with the switch to the other language version on its
 * right. This page has no Information dialog, so the switch lives here.
 */
export function DateLine({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <p className="text-xs font-medium leading-4 tracking-[0.005em] text-stone-400">{children}</p>
      <LanguageSwitch inline />
    </div>
  );
}

/** Section heading matching the InfoDialog visual language (20px/700, Stone 800). */
export function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="py-2">
      <h2 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
        {children}
      </h2>
    </div>
  );
}

/** Body prose. Japanese gets more leading than Latin (1.7 instead of 20px at 14px). */
export const BODY =
  'text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 break-words';
