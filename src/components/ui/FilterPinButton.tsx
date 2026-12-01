'use client';

import { Pin, PinOff } from 'lucide-react';
import { cn } from '@/lib/utils';

interface FilterPinButtonProps {
  pinned: boolean;
  onToggle: () => void;
  className?: string;
}

export function FilterPinButton({ pinned, onToggle, className }: FilterPinButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={pinned}
      aria-label={pinned ? '取消固定筛选栏' : '固定筛选栏'}
      title={pinned ? '取消固定筛选栏（恢复随列表滚动）' : '固定筛选栏在顶部'}
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-1 rounded-xl border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2',
        pinned
          ? 'border-primary/40 bg-primary/15 text-primary eink:!border-black eink:!bg-black eink:!text-white'
          : 'border-amber-950/10 bg-white/70 text-muted-foreground hover:bg-white hover:text-foreground dark:border-border dark:bg-card/70 dark:hover:bg-card eink:!border-black eink:!bg-white eink:!text-black',
        className,
      )}
    >
      {pinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
      <span className="hidden sm:inline">{pinned ? '已固定' : '固定'}</span>
    </button>
  );
}
