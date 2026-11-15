import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeError, StudioError } from '@shared/errors';
import { CUSTOM_ID, parseTemplate, templateNotFound, type Template } from './catalog';

export interface TemplateStorage {
  read(id: string): Template | undefined;
  list(): Template[];
  write(template: Template): void;
  remove(id: string): void;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function ioError(action: string, path: string, error: unknown): StudioError {
  return new StudioError(makeError('PROJECT_IO', path + '\n' + String(error), {
    message: action + '自定义模板失败。',
    recovery: '检查数据目录的 templates 文件夹、JSON 格式和读写权限，然后重试。',
  }));
}

export function fileTemplates(dataDir: () => string): TemplateStorage {
  const dir = () => join(dataDir(), 'templates');
  function file(directory: string, id: string) {
    const match = CUSTOM_ID.exec(id);
    if (!match) throw templateNotFound(id);
    return join(directory, match[1] + '.json');
  }
  function read(id: string): Template | undefined {
    const path = file(dir(), id);
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if (missing(error)) return undefined;
      throw ioError('读取', path, error);
    }
    try {
      return parseTemplate(JSON.parse(text), id);
    } catch (error) {
      throw ioError('解析', path, error);
    }
  }
  return {
    read,
    list() {
      const directory = dir();
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch (error) {
        if (missing(error)) return [];
        throw ioError('列出', directory, error);
      }
      return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json') &&
        CUSTOM_ID.test('custom/' + entry.name.slice(0, -5))).flatMap((entry) => {
        const template = read('custom/' + entry.name.slice(0, -5));
        return template ? [template] : [];
      });
    },
    write(template) {
      const directory = dir();
      const path = file(directory, template.id);
      try {
        mkdirSync(directory, { recursive: true });
        // A partially written file is never visible as a template.
        const tmp = path + '.tmp';
        writeFileSync(tmp, JSON.stringify({ version: 1, ...template }, null, 2) + '\n', { flag: 'wx' });
        renameSync(tmp, path);
      } catch (error) {
        throw ioError('保存', path, error);
      }
    },
    remove(id) {
      const path = file(dir(), id);
      try {
        unlinkSync(path);
      } catch (error) {
        if (missing(error)) throw templateNotFound(id);
        throw ioError('删除', path, error);
      }
    },
  };
}

export function memoryTemplates(): TemplateStorage {
  const templates = new Map<string, Template>();
  return {
    read: (id) => templates.get(id),
    list: () => [...templates.values()],
    write: (template) => { templates.set(template.id, template); },
    remove: (id) => { if (!templates.delete(id)) throw templateNotFound(id); },
  };
}
