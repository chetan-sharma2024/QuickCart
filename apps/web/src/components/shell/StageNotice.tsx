import { Info } from 'lucide-react';

interface StageNoticeProps {
  areaLabel: string;
  description: string;
}

export function StageNotice({ areaLabel, description }: StageNoticeProps) {
  return (
    <div
      role="note"
      className="mb-6 flex items-start gap-3 rounded-xl border border-[#D8E4DE] bg-[#FFFFFF] px-4 py-3 text-sm text-[#142B26]"
    >
      <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#075E46]" />
      <div className="min-w-0">
        <span className="font-semibold text-[#075E46]">{areaLabel}</span>
        <span className="mx-1.5 text-[#3C5750]" aria-hidden="true">
          ·
        </span>
        <span className="text-[#3C5750]">{description}</span>
      </div>
    </div>
  );
}
