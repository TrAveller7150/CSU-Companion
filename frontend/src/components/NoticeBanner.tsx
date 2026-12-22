import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { cx } from '../lib/cx';

export interface Notice {
  tone: 'success' | 'error' | 'info';
  title: string;
  lines?: string[];
}

interface NoticeBannerProps {
  notice: Notice;
  onDismiss?: () => void;
  className?: string;
}

const TONE_BOX: Record<Notice['tone'], string> = {
  success: 'border-[#c6e6d8] bg-good-soft',
  error: 'border-[#f0ccd3] bg-danger-soft',
  info: 'border-accent-line bg-accent-soft/70',
};

const TONE_ICON: Record<Notice['tone'], string> = {
  success: 'text-good',
  error: 'text-danger',
  info: 'text-accent',
};

export function NoticeBanner({ notice, onDismiss, className }: NoticeBannerProps) {
  const Icon = notice.tone === 'error' ? CircleAlert : notice.tone === 'success' ? CircleCheck : Info;
  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={cx(
        'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[12px] leading-5',
        TONE_BOX[notice.tone],
        className,
      )}
    >
      <Icon className={cx('mt-0.5 h-4 w-4 shrink-0', TONE_ICON[notice.tone])} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">{notice.title}</p>
        {notice.lines && notice.lines.length > 0 ? (
          <div className="mt-0.5 space-y-0.5 text-ink-soft">
            {notice.lines.map((line, index) => (
              <p key={`${index}-${line.slice(0, 12)}`} className="break-words">
                {line}
              </p>
            ))}
          </div>
        ) : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="focus-ring -mr-1 -mt-0.5 rounded-md p-1 text-muted transition-colors hover:bg-white/70 hover:text-ink"
          aria-label="关闭提示"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
