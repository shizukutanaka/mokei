import type { ProjectFile, Result, SceneData } from './types';
import { validateScene } from './scene';

export function serializeProject(scene: SceneData): string {
  const project: ProjectFile = { format: 'mokei-project', version: 1, scene };
  return JSON.stringify(project, null, 2);
}

export function parseProject(text: string): Result<SceneData> {
  if (text.length === 0) return { ok: false, error: 'ファイルが空です / The file is empty.' };
  if (text.length > 100 * 1024 * 1024) return { ok: false, error: 'ファイルが大きすぎます / The file is too large.' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSONとして解析できません / The file is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'プロジェクトの形式ではありません / Not a Mokei project.' };
  const record = raw as Record<string, unknown>;
  if (record.format !== 'mokei-project') return { ok: false, error: 'Mokei プロジェクトではありません / Not a Mokei project.' };
  if (record.version !== 1) return { ok: false, error: '未対応のプロジェクト版です / Unsupported project version.' };
  const scene = validateScene(record.scene);
  if (!scene) return { ok: false, error: 'シーンデータが壊れています / Scene data is invalid.' };
  return { ok: true, value: scene };
}
