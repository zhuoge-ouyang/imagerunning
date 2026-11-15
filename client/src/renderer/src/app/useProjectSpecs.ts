import { useEffect, useState } from 'react';
import { ANGLES } from '@shared/constants';
import { StudioError } from '@shared/errors';
import type { Angle, JobSpec, Project, Readiness } from '@shared/types';
import { reportFailure } from '../state/workbench';

interface Specs {
  project: Project;
  activity: string;
  readiness: Readiness;
  previews: Partial<Record<Angle, JobSpec>>;
}

export function useProjectSpecs(project: Project | null, enabled: boolean, activity: string) {
  const [snap, setSnap] = useState<Specs>();
  useEffect(() => {
    if (!project || !enabled) return;
    const current = project;
    let alive = true;
    async function load() {
      const api = window.api.generation;
      const previews: Partial<Record<Angle, JobSpec>> = {};
      let readiness: Readiness;
      try {
        readiness = await api.readiness(current.id);
      } catch (error) {
        if (alive) reportFailure('无法检查生成条件', error);
        return;
      }
      await Promise.all(ANGLES.filter((angle) => current.angles[angle].enabled).map(async (angle) => {
        try {
          previews[angle] = await api.preview(current.id, angle);
        } catch (error) {
          // An unprepared angle may have no spec. Its translated blockers are shown by the generate control.
          if (error instanceof StudioError && error.appError.code === 'NOT_READY' && !readiness.angles[angle].ready) return;
          if (alive) reportFailure('无法读取参考列表', error);
        }
      }));
      if (alive) setSnap({ project: current, activity, readiness, previews });
    }
    void load();
    return () => { alive = false; };
  }, [project, enabled, activity]);

  // Avoid exposing another project's data during a task switch.
  if (!snap || snap.project.id !== project?.id) return undefined;
  return {
    previews: snap.previews,
    readiness: snap.project === project && snap.activity === activity ? snap.readiness : undefined,
  };
}
