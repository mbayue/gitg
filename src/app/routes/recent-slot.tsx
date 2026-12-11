import type { ReactNode } from 'react';
import { RecentList } from '@/modules/recent';

/**
 * Extension point for the recent-analyses list: the entry screen renders this
 * slot and the recent slice owns everything inside it.
 */
export function RecentSlot(): ReactNode {
  return <RecentList />;
}
