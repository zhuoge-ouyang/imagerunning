import { create } from 'zustand';
import { StudioError, makeError } from '@shared/errors';
import type {
  Angle, AppErrorShape, AppInfo, AppSettings, CloudMachineStatus, ConnectionReport, DamagedProject, GpuScan, Id, JobProgress, Project,
  ProjectSummary, QueueSnapshot, RefKey, VideoJob,
} from '@shared/types';

export interface Failure {
  title: string;
  error: AppErrorShape;
}

interface WorkbenchState {
  info: AppInfo | null;
  settings: AppSettings | null;
  projects: ProjectSummary[];
  damaged: DamagedProject[];
  project: Project | null;
  initialized: boolean;
  angle: Angle;
  slot: RefKey | null;
  opening: Id | null;
  queue: QueueSnapshot;
  progress: Record<Id, JobProgress>;
  connection: ConnectionReport | null;
  gpuScan: GpuScan | null;
  cloudMachine: CloudMachineStatus | null;
  videoJobs: VideoJob[];
  failure: Failure | null;
  selectAngle: (angle: Angle) => void;
  selectSlot: (slot: RefKey) => void;
}

export const useWorkbench = create<WorkbenchState>((set) => ({
  info: null,
  settings: null,
  projects: [],
  damaged: [],
  project: null,
  initialized: false,
  angle: 'front',
  slot: null,
  opening: null,
  queue: { items: [] },
  progress: {},
  connection: null,
  gpuScan: null,
  cloudMachine: null,
  videoJobs: [],
  failure: null,
  selectAngle: (angle) => set({ angle }),
  selectSlot: (slot) => set({ slot }),
}));

export function reportFailure(title: string, error: unknown) {
  const detail = error instanceof StudioError
    ? error.appError
    : makeError('UNKNOWN', error instanceof Error ? error.message : String(error));
  useWorkbench.setState({ failure: { title, error: detail } });
}

let openSequence = 0;

export function showProject(project: Project) {
  ++openSequence;
  useWorkbench.setState({ project, angle: 'front', slot: null, opening: null });
}

export async function activateProject(project: Project) {
  showProject(project);
  const { settings, info } = useWorkbench.getState();
  if (info?.demo || settings?.ui.lastProjectId === project.id) return;
  try {
    const saved = await window.api.settings.update({ ui: { lastProjectId: project.id } });
    if (useWorkbench.getState().project?.id === project.id) useWorkbench.setState({ settings: saved });
  } catch (error) {
    reportFailure('保存最近任务失败', error);
  }
}

export async function openProject(id: Id) {
  const request = ++openSequence;
  useWorkbench.setState({ opening: id });
  try {
    const project = await window.api.projects.open(id);
    // A later selection takes precedence over an earlier, slower IPC request.
    if (request !== openSequence) return;
    await activateProject(project);
  } catch (error) {
    if (request !== openSequence) return;
    useWorkbench.setState({ opening: null });
    reportFailure('打开任务失败', error);
  }
}

export async function refreshDamagedProjects(): Promise<void> {
  const damaged = await window.api.projects.listDamaged();
  useWorkbench.setState({ damaged });
}

export function connectWorkbench() {
  const api = window.api;
  let alive = true;
  let listReceived = false;
  let queueReceived = false;

  function setQueue(queue: QueueSnapshot) {
    useWorkbench.setState(({ progress }) => ({
      queue,
      progress: Object.fromEntries(queue.items.flatMap(({ jobId }) =>
        progress[jobId] ? [[jobId, progress[jobId]]] : [],
      )),
    }));
  }

  const unbind = [
    api.on('project:changed', ({ project }) => {
      if (useWorkbench.getState().project?.id === project.id) useWorkbench.setState({ project });
    }),
    api.on('projects:listChanged', ({ projects }) => {
      listReceived = true;
      useWorkbench.setState({ projects });
    }),
    api.on('queue:changed', (queue) => {
      queueReceived = true;
      setQueue(queue);
    }),
    api.on('job:progress', ({ jobId, progress }) =>
      useWorkbench.setState((state) => ({ progress: { ...state.progress, [jobId]: progress } })),
    ),
    api.on('comfy:status', (connection) => useWorkbench.setState({ connection })),
    api.on('gpu:occupied', (gpuScan) => useWorkbench.setState({ gpuScan })),
    api.on('video:machine', (cloudMachine) => useWorkbench.setState({ cloudMachine })),
    api.on('video:jobs', ({ jobs }) => useWorkbench.setState({ videoJobs: jobs })),
  ];

  async function initialize() {
    try {
      const [info, settings, list, cloudMachine, videoJobs] = await Promise.all([
        api.app.info(), api.settings.get(), api.projects.list(), api.video.status(), api.video.listJobs(),
      ]);
      if (!alive) return;
      const projects = listReceived ? useWorkbench.getState().projects : list;
      useWorkbench.setState({ info, settings, projects, cloudMachine, videoJobs });
      const initial = projects.find(({ id }) => id === settings.ui.lastProjectId) ?? projects[0];
      if (initial) await openProject(initial.id);
      if (info.demo && alive) {
        const [connection, queue] = await Promise.all([api.comfy.check(), api.generation.queue()]);
        if (!alive) return;
        useWorkbench.setState({ connection });
        if (!queueReceived) setQueue(queue);
      }
    } catch (error) {
      if (alive) reportFailure('初始化工作台失败', error);
    } finally {
      if (alive) useWorkbench.setState({ initialized: true });
    }
  }

  void initialize();
  void api.projects.listDamaged().then((damaged) => {
    if (alive) useWorkbench.setState({ damaged });
  }, (error: unknown) => {
    if (alive) reportFailure('读取损坏任务失败', error);
  });
  return () => {
    alive = false;
    unbind.forEach((off) => off());
  };
}
