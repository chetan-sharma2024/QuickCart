import Link from 'next/link';
import { ArrowRight, Clock } from 'lucide-react';
import { StageNotice } from './StageNotice';

interface SmokeActionLink {
  readonly label: string;
  readonly href: string;
}

interface SmokePlaceholderViewProps {
  screenId: string;
  title: string;
  summary: string;
  targetStage: string;
  highlights: readonly string[];
  primaryAction?: SmokeActionLink;
  secondaryAction?: SmokeActionLink;
}

export function SmokePlaceholderView({
  screenId,
  title,
  summary,
  targetStage,
  highlights,
  primaryAction,
  secondaryAction,
}: SmokePlaceholderViewProps) {
  return (
    <div className="space-y-6">
      <StageNotice
        areaLabel={`Screen ${screenId}`}
        description={`Stage 01 layout foundation. Interactive API workflows connect in ${targetStage}.`}
      />

      <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-1 text-xs font-medium text-[#3C5750]">
              <Clock aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
              <span>Planned implementation: {targetStage}</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-[#142B26] sm:text-[28px] sm:leading-[36px]">
              {title}
            </h1>
            <p className="text-sm leading-6 text-[#3C5750] sm:text-base">{summary}</p>
          </div>
        </div>

        <div className="mt-6 border-t border-[#D8E4DE] pt-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-[#3C5750]">
            Screen contract & layout readiness
          </h2>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {highlights.map((item) => (
              <li
                key={item}
                className="flex items-start gap-2.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3.5 py-3 text-sm text-[#142B26]"
              >
                <span
                  aria-hidden="true"
                  className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#075E46]"
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        {primaryAction || secondaryAction ? (
          <div className="mt-6 flex flex-wrap items-center gap-3">
            {primaryAction ? (
              <Link
                href={primaryAction.href}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                <span>{primaryAction.label}</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
            ) : null}
            {secondaryAction ? (
              <Link
                href={secondaryAction.href}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                {secondaryAction.label}
              </Link>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
