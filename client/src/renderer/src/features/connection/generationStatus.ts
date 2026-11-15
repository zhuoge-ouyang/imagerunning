import { useEffect } from 'react';
import { ANGLE_LABEL } from '@shared/constants';
import { isAppError } from '@shared/errors';
import type { QueueItem, QueueSnapshot } from '@shared/types';
import { useWorkbench } from '../../state/workbench';

export function waitsForComfy(item: QueueItem): boolean {
  return 'waitingForComfy' in item && item.waitingForComfy === true;
}

export function useGenerationStatus() {
  useEffect(() => window.api.on('queue:changed', ({ items }) => {
    const projectId = useWorkbench.getState().project?.id;
    for (const item of items) {
      if (item.projectId !== projectId || (item.status !== 'failed' && item.status !== 'done')) continue;
      if ('error' in item && isAppError(item.error)) {
        useWorkbench.setState({ failure: { title: ANGLE_LABEL[item.angle] + '生成失败', error: item.error } });
      }
    }
  }), []);
}

export function waitingCount(queue: QueueSnapshot, projectId: string): number {
  return queue.items.filter((item) => item.projectId === projectId && waitsForComfy(item)).length;
}
