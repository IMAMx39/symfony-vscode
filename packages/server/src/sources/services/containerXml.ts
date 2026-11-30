// Lecture du XML du conteneur compilé (var/cache/dev/*DebugContainer.xml), en streaming :
// le fichier peut peser plusieurs Mo sur un gros projet, on ne le charge jamais en entier.

import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import sax from 'sax';
import type { ParameterInfo, ParameterValue, ServiceData, ServiceDefinition } from '../../index/serviceIndex';
import type { SymfonySettings } from '../../project/settings';

/** XML du conteneur : réglage symfony.containerXmlPath, sinon le plus récent de var/cache/dev/. */
export async function findContainerXml(projectRoot: string, settings: SymfonySettings): Promise<string | undefined> {
  if (settings.containerXmlPath) {
    const file = path.resolve(projectRoot, settings.containerXmlPath);
    try {
      return (await stat(file)).isFile() ? file : undefined;
    } catch {
      return undefined;
    }
  }
  const cacheDir = path.join(projectRoot, 'var/cache/dev');
  let names: string[];
  try {
    names = (await readdir(cacheDir)).filter((n) => n.endsWith('DebugContainer.xml'));
  } catch {
    return undefined;
  }
  let best: { file: string; mtime: number } | undefined;
  for (const name of names) {
    const file = path.join(cacheDir, name);
    try {
      const mtime = (await stat(file)).mtimeMs;
      if (!best || mtime > best.mtime) best = { file, mtime };
    } catch {
      // supprimé entre-temps
    }
  }
  return best?.file;
}

interface ParameterFrame {
  key: string | undefined;
  type: string | undefined;
  text: string;
  children: Array<{ key: string | undefined; value: ParameterValue }>;
}

function frameValue(frame: ParameterFrame): ParameterValue {
  if (frame.type === 'collection') {
    if (frame.children.length > 0 && frame.children.every((c) => c.key !== undefined)) {
      return Object.fromEntries(frame.children.map((c) => [c.key!, c.value]));
    }
    return frame.children.map((c) => c.value);
  }
  return frame.text;
}

/** Lit services (alias, classes, tags) et paramètres. Rejette si le XML est illisible ou invalide. */
export function readContainerXml(file: string): Promise<ServiceData> {
  return new Promise((resolve, reject) => {
    const services = new Map<string, ServiceDefinition>();
    const parameters = new Map<string, ParameterInfo>();
    const stack: string[] = [];
    const paramFrames: ParameterFrame[] = [];
    let current: ServiceDefinition | undefined;

    const parser = sax.createStream(true, { trim: false });
    const fail = (err: unknown): void => {
      stream.destroy();
      reject(new Error(`XML du conteneur illisible (${file}) : ${err instanceof Error ? err.message : String(err)}`));
    };

    parser.on('opentag', (tag) => {
      const attrs = tag.attributes as Record<string, string>;
      const parent = stack[stack.length - 1];
      const grandParent = stack[stack.length - 2];
      stack.push(tag.name);

      if (tag.name === 'service' && parent === 'services' && grandParent === 'container' && attrs['id']) {
        current = {
          id: attrs['id'],
          ...(attrs['class'] ? { class: attrs['class'] } : {}),
          ...(attrs['alias'] ? { alias: attrs['alias'] } : {}),
          public: attrs['public'] === 'true',
          abstract: attrs['abstract'] === 'true',
          tags: [],
          source: 'container',
        };
      } else if (tag.name === 'tag' && parent === 'service' && current && stack.length === 4) {
        // container > services > service > tag
        if (attrs['name']) current.tags.push(attrs['name']);
      } else if (tag.name === 'parameter' && (parent === 'parameters' || paramFrames.length > 0)) {
        paramFrames.push({ key: attrs['key'], type: attrs['type'], text: '', children: [] });
      }
    });

    parser.on('text', (text) => {
      const frame = paramFrames[paramFrames.length - 1];
      if (frame) frame.text += text;
    });

    parser.on('closetag', (name) => {
      stack.pop();
      if (name === 'service' && current && stack.length === 2) {
        services.set(current.id, current);
        current = undefined;
      } else if (name === 'parameter' && paramFrames.length > 0) {
        const frame = paramFrames.pop()!;
        const value = frameValue(frame);
        const parentFrame = paramFrames[paramFrames.length - 1];
        if (parentFrame) parentFrame.children.push({ key: frame.key, value });
        else if (frame.key !== undefined) parameters.set(frame.key, { name: frame.key, value, source: 'container' });
      }
    });

    parser.on('error', fail);
    parser.on('end', () => {
      if (stack.length > 0) fail(new Error('document tronqué'));
      else resolve({ services, parameters });
    });

    const stream = createReadStream(file, { encoding: 'utf8' });
    stream.on('error', fail);
    stream.pipe(parser);
  });
}
