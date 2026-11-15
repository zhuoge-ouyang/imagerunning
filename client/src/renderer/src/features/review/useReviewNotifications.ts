import { useEffect } from 'react';
import { ANGLE_LABEL } from '@shared/constants';
import { isAppError } from '@shared/errors';
import type { Angle, AppErrorShape, Id } from '@shared/types';
import { useWorkbench } from '../../state/workbench';

export function useReviewNotifications(showNotice: (message: string) => void) {
  useEffect(() => {
    const active = new Set<Id>();
    const completed = new Set<Id>();
    function finished(id: Id, projectId: Id, name: string, angle: Angle, failed: boolean, error: AppErrorShape | null) {
      if (!active.delete(id)) return;
      completed.add(id);
      const label = ANGLE_LABEL[angle] + (failed ? '生成失败' : '生成完成');
      const front = document.hasFocus() && document.visibilityState === 'visible';
      if (!front && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(label, { body: name + (error ? '\n' + error.message : ''), tag: id });
      }
      if (error && useWorkbench.getState().project?.id === projectId) {
        useWorkbench.setState({ failure: { title: failed ? label : ANGLE_LABEL[angle] + '部分候选生成失败', error } });
      } else if (front) {
        showNotice(name + ' · ' + label);
      }
    }

    const offQueue = window.api.on('queue:changed', ({ items }) => {
      for (const item of items) {
        if (completed.has(item.jobId)) continue;
        if (item.status === 'queued' || item.status === 'preparing' || item.status === 'running') active.add(item.jobId);
        else if (item.status === 'canceled') active.delete(item.jobId);
        else if (item.status === 'failed' || item.status === 'done') {
          const error = 'error' in item && isAppError(item.error) ? item.error : null;
          finished(item.jobId, item.projectId, item.projectName, item.angle, item.status === 'failed', error);
        }
      }
    });
    // 成功作业写入任务后直接从队列移除。用任务事件取得终态与错误详情。
    const offProject = window.api.on('project:changed', ({ project }) => {
      for (const id of active) {
        const job = project.jobs[id];
        if (job?.status === 'done' || job?.status === 'failed') {
          finished(id, project.id, project.name, job.spec.angle, job.status === 'failed', job.error);
        } else if (job?.status === 'canceled') {
          active.delete(id);
        }
      }
    });
    return () => { offQueue(); offProject(); };
  }, [showNotice]);
}
