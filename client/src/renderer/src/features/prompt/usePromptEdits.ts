import { useRef, useState } from 'react';
import type { EditCommand } from '@shared/ipc';
import type { Angle, GarmentId, Id, Project } from '@shared/types';
import { reportFailure } from '../../state/workbench';

export type PromptField = 'common' | Angle | GarmentId;
type Draft = { before: string; value: string };
type Edit = { undo: EditCommand; redo: EditCommand };
interface Session {
  pending: Map<PromptField, Draft>;
  failed: Map<PromptField, unknown>;
  timer?: ReturnType<typeof setTimeout>;
  saving?: Promise<void>;
  historyBusy?: boolean;
  undo: Edit[];
  redo: Edit[];
}

function write(field: PromptField, value: string): EditCommand {
  if (field === 'g1' || field === 'g2') return { type: 'setGarmentInfo', garmentId: field, description: value };
  if (field === 'common') return { type: 'setPrompt', common: value };
  return { type: 'setPrompt', perAngle: { [field]: value } };
}

export function usePromptEdits() {
  const sessions = useRef(new Map<Id, Session>());
  const [drafts, setDrafts] = useState<Record<Id, Partial<Record<PromptField, Draft>>>>({});

  function sessionFor(id: Id): Session {
    let session = sessions.current.get(id);
    if (!session) {
      session = { pending: new Map(), failed: new Map(), undo: [], redo: [] };
      sessions.current.set(id, session);
    }
    return session;
  }

  function remember(session: Session, edit: Edit) {
    session.undo.push(edit);
    session.redo.length = 0;
  }

  async function flush(id: Id): Promise<void> {
    const session = sessions.current.get(id);
    if (!session) return;
    clearTimeout(session.timer);
    if (session.saving) {
      try {
        await session.saving;
      } catch (error) {
        // Earlier failures stay recorded. Explicitly entered edits can still be saved.
        if (session.pending.size === 0) throw error;
      }
      return flush(id);
    }
    if (session.pending.size === 0) {
      if (session.failed.size) throw session.failed.values().next().value;
      return;
    }
    const group = [...session.pending];
    session.pending.clear();
    const saving = (async () => {
      for (const [field, draft] of group) {
        try {
          if (draft.before !== draft.value) {
            const redo = write(field, draft.value);
            await window.api.edit.apply(id, redo);
            remember(session, { undo: write(field, draft.before), redo });
          }
          session.failed.delete(field);
          const newer = session.pending.get(field);
          if (newer) newer.before = draft.value;
          setDrafts((current) => {
            if (current[id]?.[field] !== draft) return current;
            return { ...current, [id]: { ...current[id], [field]: undefined } };
          });
        } catch (error) {
          const newer = session.pending.get(field);
          if (newer) newer.before = draft.before;
          // Keep the unsaved text visible so the user can amend it after the error.
          session.failed.set(field, error);
        }
      }
      if (session.failed.size) throw session.failed.values().next().value;
    })();
    session.saving = saving;
    try {
      await saving;
    } finally {
      session.saving = undefined;
    }
  }

  function change(id: Id, field: PromptField, before: string, value: string, composing = false) {
    const session = sessionFor(id);
    const draft = { before: session.pending.get(field)?.before ?? before, value };
    session.pending.set(field, draft);
    setDrafts((current) => ({ ...current, [id]: { ...current[id], [field]: draft } }));
    clearTimeout(session.timer);
    if (composing) return;
    session.timer = setTimeout(() => {
      void flush(id).catch((error: unknown) => reportFailure('保存提示词失败', error));
    }, 400);
  }

  async function applyTemplate(project: Project, kind: 'fitting' | 'output', templateId: string) {
    await flush(project.id);
    const key = kind === 'fitting' ? 'fittingTemplateId' : 'outputPresetId';
    if (project.prompt[key] === templateId) return;
    const redo = { type: 'setPrompt', [key]: templateId } as const;
    await window.api.edit.apply(project.id, redo);
    remember(sessionFor(project.id), { undo: { type: 'setPrompt', [key]: project.prompt[key] }, redo });
  }

  async function move(id: Id, direction: 'undo' | 'redo') {
    const session = sessions.current.get(id);
    if (!session || session.historyBusy) return;
    session.historyBusy = true;
    try {
      await flush(id);
      const source = session[direction];
      const edit = source.at(-1);
      if (!edit) return;
      await window.api.edit.apply(id, edit[direction]);
      source.pop();
      session[direction === 'undo' ? 'redo' : 'undo'].push(edit);
    } catch (error) {
      reportFailure(direction === 'undo' ? '撤销提示词修改失败' : '重做提示词修改失败', error);
    } finally {
      session.historyBusy = false;
    }
  }

  function forgetTemplate(id: string) {
    const mentions = (command: EditCommand) => command.type === 'setPrompt' &&
      (command.fittingTemplateId === id || command.outputPresetId === id);
    for (const session of sessions.current.values()) {
      session.undo = session.undo.filter(({ undo, redo }) => !mentions(undo) && !mentions(redo));
      session.redo = session.redo.filter(({ undo, redo }) => !mentions(undo) && !mentions(redo));
    }
  }

  return { drafts, change, flush, applyTemplate, move, forgetTemplate };
}

export type PromptEditor = ReturnType<typeof usePromptEdits>;
